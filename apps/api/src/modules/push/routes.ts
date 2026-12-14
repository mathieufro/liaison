// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Device registration for the wrapped mobile app.
//
//   POST   /api/push/tokens      -> { data: { id, receiptCredential } }
//                                    (body may say `multiServer`, `app`)
//   DELETE /api/push/tokens      -> 204
//   POST   /api/push/unregister  -> 204   (receipt credential, NO session)
//
// A registration records the sign-in it was made under (the bearer's session
// family, 0364) on the row and on its receipt credential, so ending that
// sign-in (sign-out, reuse revocation) removes the device (end-user-push.ts).
// The unregister route is the app's own way to say the same after it signed
// out locally and holds no session: it presents the receipt credential.
//
// The POST is an UPSERT, not an insert. A Capacitor client calls
// `PushNotifications.register()` on every cold start and posts whatever token
// the platform hands back, which is usually the same one: an insert would grow
// a row per launch and the fanout would then send one notification per row to
// the same handset.
//
// The body may name the APNs environment the build was signed for (S11): an
// Xcode build posts `sandbox`, a TestFlight or App Store build `production`.
// A client from before that field posts none and is recorded as `production`.
// A re-register rewrites it, since the same device can move from an Xcode
// install to a TestFlight one.
//
// The body may name the token's `kind` (D20): `alert` (the default, every
// notification) or `voip`, an iPhone's PushKit token that only rings calls
// (sendRing, ring.ts). A phone holds one of each, as two rows. A VoIP row gets
// no receipt credential: rings write no receipts. A VoIP row names its phone's
// alert row (`pairedTokenId`, D34), so the phone signing out drops both.
//
// The row's owner is the authenticated caller, never a user id in the body.
// The body names the device; who it belongs to is the session's business, and
// accepting a userId here would let any member point a colleague's
// notifications at their own phone.
//
// A registration first takes the token from any other user's row on this
// server (`claimPushToken`, privileged: those rows are not the caller's): the
// phone holds one session per server, so such a row is a session that ended
// on this handset without its sign-out reaching us.
//
// Both writes run on the caller's OWN request RLS handle. kernel.push_tokens
// carries full row level security on (org_id, user_id) granted to liaison_rls,
// and these two routes touch nothing but the caller's own rows, so the
// database enforces the ownership rule the route states above instead of the
// route being trusted to state it correctly. The fan-out consumer and the
// badge count are the privileged half of this module: they resolve ANOTHER
// user's tokens off the outbox with no actor to borrow a context from.
import { and, eq } from "drizzle-orm"
import { Hono } from "hono"
import { HTTPException } from "hono/http-exception"
import type { AppEnv } from "~/app-env"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import { withRlsContext } from "~/db/rls"
import { isNativePushApp, pushTokens, sessions } from "~/db/schema/kernel"
import { rootLogger } from "~/lib/logger"
import { success } from "~/lib/response"
import { zValidator } from "~/lib/validate"
import { assertUnrestrictedSession } from "~/modules/auth/session-ceiling"
import {
  claimPushToken,
  issueDeviceCredential,
  revokeDeviceCredentials,
  verifyDeviceCredential,
} from "~/modules/notifications/devices"
// The request schemas, and the routes' native contract (lib/native-contract.ts).
import { pushRegisterSchema, pushTokenSchema } from "~/modules/push/native-contract"

export const pushRoutes = new Hono<AppEnv>()

const log = rootLogger.child({ module: "push-routes" })

/** Said once per process: an iOS client too old to report its environment. */
let missingEnvironmentNoticed = false

function callerContext(c: {
  get: (key: "orgId" | "userId" | "scopes" | "dimensionGrants") => unknown
}) {
  return {
    actorType: "user" as const,
    orgId: c.get("orgId") as string,
    userId: c.get("userId") as string,
    scopes: (c.get("scopes") as string[]) ?? [],
    dimensionGrants: (c.get("dimensionGrants") as Record<string, string[]>) ?? {},
  }
}

/**
 * The sign-in a bearer belongs to: its session's refresh family (a session row
 * from before 0224 is its own family). Null for a bearer with no session.
 */
async function sessionFamilyOf(sessionId: string | undefined): Promise<string | null> {
  if (!sessionId) return null
  const [row] = await withSystemDb("push:session-family", (db) =>
    db
      .select({ id: sessions.id, familyId: sessions.familyId })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .limit(1),
  )
  return row ? (row.familyId ?? row.id) : null
}

pushRoutes.post("/tokens", zValidator("json", pushRegisterSchema), async (c) => {
  // A push address receives the user's notifications at their stored grants,
  // beyond a restricted (device-flow) session's ceiling: refused.
  assertUnrestrictedSession(c, "register a push device")
  const orgId = c.get("orgId")
  const userId = c.get("userId")
  const { platform, token } = c.req.valid("json")
  const reported = c.req.valid("json").environment
  if (reported === undefined && platform === "ios" && !missingEnvironmentNoticed) {
    missingEnvironmentNoticed = true
    log.info("An iOS client registered a push token without an environment; recorded as production")
  }
  const environment = reported ?? "production"
  const multiServer = c.req.valid("json").multiServer === true
  const kind = c.req.valid("json").kind ?? "alert"
  // D34, "a signed-out phone never rings": a VoIP token is reachable only
  // through its phone's alert row, which sign-out and "forget this device"
  // drop (with the VoIP row, by id or by pair, and by the FK cascade). An
  // unpaired VoIP row would outlive both, so none is taken. No client before
  // this release sends `kind: "voip"`, so this refuses no older app.
  if (kind === "voip" && !c.req.valid("json").pairedTokenId) {
    throw new HTTPException(422, {
      message: "A voip token names its phone's alert token (pairedTokenId)",
    })
  }
  const pushApp = c.req.valid("json").app ?? "capacitor"
  // The sign-in this registration is made under: re-registering moves the row
  // to the current one, so the device follows whoever is signed in on it now.
  const sessionFamilyId = await sessionFamilyOf(c.get("sessionId"))
  // A native app always signs in with a session, and its row must end with that
  // sign-in (S18): a row with no family is one nothing could ever remove.
  if (isNativePushApp(pushApp) && !sessionFamilyId) {
    return c.json(
      {
        error: {
          message: "A native app registers push under a signed-in session",
          code: "SESSION_REQUIRED",
        },
      },
      400,
    )
  }
  // The handset is this caller's now: a previous user's row for the same token
  // is a session that ended on it, and goes (notifications/devices.ts).
  await claimPushToken({ orgId, userId, platform, token })
  const requestedPair = c.req.valid("json").pairedTokenId
  const id = await withRlsContext(callerContext(c), async (tx) => {
    // The pair must be the caller's own alert row on an iPhone: RLS shows no
    // other user's row, and an unknown id is refused rather than dropped.
    let pairedTokenId: string | null = null
    if (requestedPair) {
      const [alertRow] = await tx
        .select({ id: pushTokens.id })
        .from(pushTokens)
        .where(
          and(
            eq(pushTokens.id, requestedPair),
            eq(pushTokens.orgId, orgId),
            eq(pushTokens.userId, userId),
            eq(pushTokens.platform, "ios"),
            eq(pushTokens.kind, "alert"),
          ),
        )
        .limit(1)
      if (!alertRow) {
        throw new HTTPException(422, { message: "pairedTokenId is not this phone's alert token" })
      }
      pairedTokenId = alertRow.id
    }
    const [row] = await tx
      .insert(pushTokens)
      .values({
        orgId,
        userId,
        platform,
        token,
        environment,
        multiServer,
        app: pushApp,
        sessionFamilyId,
        kind,
        pairedTokenId,
      })
      .onConflictDoUpdate({
        // One row per token and kind (0365).
        target: [pushTokens.userId, pushTokens.platform, pushTokens.kind, pushTokens.token],
        set: {
          environment,
          multiServer,
          app: pushApp,
          sessionFamilyId,
          lastSeenAt: new Date(),
          updatedAt: new Date(),
          // A re-registration that names no pair keeps the stored one.
          ...(pairedTokenId ? { pairedTokenId } : {}),
        },
      })
      .returning({ id: pushTokens.id })
    return row.id
  })
  if (kind === "voip") return success(c, { id, receiptCredential: null }, undefined, 201)
  // The device's receipt-only credential (A7): the token row id is its device
  // id. Every registration rotates it, so the previous one stops working.
  const receiptCredential = await issueDeviceCredential({
    orgId,
    userId,
    deviceId: id,
    surface: platform,
    sessionFamilyId,
  })
  return success(c, { id, receiptCredential }, undefined, 201)
})

// Sign-out, and the "this device no longer wants notifications" toggle. Scoped
// to the caller's own rows: naming a token never deletes another user's row.
pushRoutes.delete("/tokens", zValidator("json", pushTokenSchema), async (c) => {
  const orgId = c.get("orgId")
  const userId = c.get("userId")
  const { platform, token } = c.req.valid("json")
  const deleted = await withRlsContext(callerContext(c), (tx) =>
    tx
      .delete(pushTokens)
      .where(
        and(
          eq(pushTokens.orgId, orgId),
          eq(pushTokens.userId, userId),
          eq(pushTokens.platform, platform),
          eq(pushTokens.token, token),
        ),
      )
      .returning({ id: pushTokens.id }),
  )
  // A deleted device's receipt credential dies with it (A7).
  for (const row of deleted) await revokeDeviceCredentials({ orgId, userId, deviceId: row.id })
  return c.body(null, 204)
})

/** The receipt-credential door: mounted at /api/push ahead of the session middleware (app.ts). */
export const PUSH_UNREGISTER_PATH = "/api/push/unregister"

export const pushUnregisterRoutes = new Hono<AppEnv>()

/**
 * AFTER A LOCAL SIGN-OUT (S18). The app dropped its tokens (a reuse revocation
 * signed it out, or the person removed the server) and holds no session to
 * DELETE its row with, but it still holds the device's receipt credential. That
 * credential speaks for one device and nothing else (notifications/devices.ts),
 * so it may end that device's delivery: the push row goes and every credential
 * of the device is revoked. The answer is 204 whether or not the credential
 * was known, live, or a phone's at all, so the route tells a caller nothing;
 * it is rate limited per address (middleware/public-surface-limits.ts).
 */
pushUnregisterRoutes.post("/unregister", async (c) => {
  const header = c.req.header("Authorization") ?? ""
  const presented = header.startsWith("Bearer ") ? header.slice(7).trim() : ""
  const device = presented ? await verifyDeviceCredential(presented) : null
  if (device && (device.surface === "ios" || device.surface === "android")) {
    await withPrivilegedDb(device.orgId, "push:unregister", (tx) =>
      tx
        .delete(pushTokens)
        .where(
          and(
            eq(pushTokens.orgId, device.orgId),
            eq(pushTokens.userId, device.userId),
            eq(pushTokens.id, device.deviceId),
          ),
        ),
    )
    await revokeDeviceCredentials(device)
  }
  return c.body(null, 204)
})
