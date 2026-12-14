// SPDX-License-Identifier: FSL-1.1-ALv2
//
// ONE RUN PER IDEMPOTENCY KEY, DURABLY.
//
// A phone loses answers: the write reached the server, the reply never reached
// the app, and the person taps again. A write that may be sent again takes an
// `Idempotency-Key` header (a uuid the app keeps until it has an answer). The
// first request claims the key through the primary key of
// kernel.client_request_keys (org, subject, request path, key), runs, and keeps
// its status and a MINIMAL replay: the created entity's `id`, an answer's
// `state`, or a parked call's `{ blocked: { approvalRequestId } }`. Never the
// answer itself: an answer can carry a secret (a created API key) or personal
// data, and none of that is kept. The same key again:
//   - after a 2xx answer, with the same permissions: the status and that minimal
//     replay (header `Idempotent-Replay: true`); nothing runs; the app re-reads
//     the entity by its id under its current access;
//   - after a 2xx answer, once the caller's scopes or grants changed: 409
//     `idempotency_permissions_changed`; nothing is replayed;
//   - while the first still runs: 409 `idempotency_in_flight` (retry later); a
//     claim older than twice the request timeout is a crashed run and is taken over;
//   - with a different body: 422 `idempotency_conflict`; nothing runs.
// A first request that answered anything but 2xx frees its key, so a retry runs
// (a refusal wrote nothing). No header: the route runs as before. Rows live 7 days
// (the hourly `client-request-key-retention` job deletes older ones; a person's
// rows go with the person).
//
// Unlike `withIdempotency` (Redis, open when Redis is down), this holds across a
// Redis restart: a send, a sign-off or a create is never done twice for one key.
import { createHash } from "node:crypto"
import { and, eq, isNull, lt, sql } from "drizzle-orm"
import type { Context, Next } from "hono"
import { createMiddleware } from "hono/factory"
import type { AppEnv } from "~/app-env"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import { clientRequestKeys } from "~/db/schema/kernel"
import { env } from "~/lib/env"
import { rootLogger } from "~/lib/logger"

const log = rootLogger.child({ module: "lib/client-request-key" })

export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key"
export const CLIENT_REQUEST_KEY_RETENTION_DAYS = 7
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface ClientRequestKeyScope {
  orgId: string
  /** The signed-in user the key is theirs, or null for a signing link. */
  userId: string | null
  /** `user:<id>`, `device:<id>` (a restricted device session) or `link:<token hash>`. */
  subject: string
  /** The concrete request, `<METHOD> <path>`: a key is the subject's own per path. */
  route: string
  /** A hash of the caller's scopes and grants; a replay needs the same. Null for a link. */
  permissionHash: string | null
}

type Claim =
  | { kind: "claimed" }
  | { kind: "replay"; status: number; body: unknown }
  | { kind: "in_flight" }
  | { kind: "conflict" }
  | { kind: "permissions_changed" }

/** The header's key: undefined when absent, null when present but not a uuid. */
export function readIdempotencyKey(c: Context): string | null | undefined {
  const raw = c.req.header(IDEMPOTENCY_KEY_HEADER)
  if (raw === undefined || raw === "") return undefined
  return raw.length === 36 && UUID.test(raw) ? raw.toLowerCase() : null
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex")
}

/** What a run that crashed mid-way left: its claim is taken over after this long. */
function inFlightLeaseMs(): number {
  return 2 * env.REQUEST_TIMEOUT_MS
}

function keyWhere(scope: ClientRequestKeyScope, key: string) {
  return and(
    eq(clientRequestKeys.orgId, scope.orgId),
    eq(clientRequestKeys.subject, scope.subject),
    eq(clientRequestKeys.route, scope.route),
    eq(clientRequestKeys.clientKey, key),
  )
}

async function claim(scope: ClientRequestKeyScope, key: string, hash: string): Promise<Claim> {
  return withPrivilegedDb(scope.orgId, "client-request-key-claim", async (tx) => {
    // A claim whose run died (a crash, a deploy) is taken over, not waited on forever.
    await tx
      .delete(clientRequestKeys)
      .where(
        and(
          keyWhere(scope, key),
          isNull(clientRequestKeys.status),
          lt(clientRequestKeys.createdAt, new Date(Date.now() - inFlightLeaseMs())),
        ),
      )
    const inserted = await tx
      .insert(clientRequestKeys)
      .values({
        orgId: scope.orgId,
        userId: scope.userId,
        subject: scope.subject,
        route: scope.route,
        clientKey: key,
        requestHash: hash,
        permissionHash: scope.permissionHash,
      })
      .onConflictDoNothing()
      .returning({ key: clientRequestKeys.clientKey })
    if (inserted.length > 0) return { kind: "claimed" }
    const [row] = await tx
      .select({
        requestHash: clientRequestKeys.requestHash,
        permissionHash: clientRequestKeys.permissionHash,
        status: clientRequestKeys.status,
        replay: clientRequestKeys.replay,
      })
      .from(clientRequestKeys)
      .where(keyWhere(scope, key))
    // Freed between the insert and this read (the first request failed): ask for a retry.
    if (!row) return { kind: "in_flight" }
    if (row.requestHash !== hash) return { kind: "conflict" }
    if (row.status === null) return { kind: "in_flight" }
    if (row.permissionHash !== scope.permissionHash) return { kind: "permissions_changed" }
    return { kind: "replay", status: row.status, body: row.replay }
  })
}

/** An approval request id (a parked call's or a parked settings save's), or the created entity's id: ids only, never content. */
function minimalOf(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {}
  const v = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  if (typeof v.id === "string" && v.id.length <= 64) out.id = v.id
  if (typeof v.state === "string" && v.state.length <= 32) out.state = v.state
  const blocked = v.blocked as Record<string, unknown> | null | undefined
  if (blocked && typeof blocked === "object" && typeof blocked.approvalRequestId === "string") {
    out.blocked = { approvalRequestId: blocked.approvalRequestId }
  }
  // A settings save parked for approval (`{ pending: { approvalRequestId } }`): its id only.
  const pending = v.pending as Record<string, unknown> | null | undefined
  if (pending && typeof pending === "object" && typeof pending.approvalRequestId === "string") {
    out.pending = { approvalRequestId: pending.approvalRequestId }
  }
  return out
}

/**
 * The replay kept for an answer: in its `{ data }` envelope when it had one. Exported for
 * the tests: it keeps ids and a state word only.
 */
export function minimalReplay(body: unknown): unknown {
  if (body !== null && typeof body === "object" && !Array.isArray(body) && "data" in body) {
    return { data: minimalOf((body as { data: unknown }).data) }
  }
  return minimalOf(body)
}

async function settle(scope: ClientRequestKeyScope, key: string, res: Response): Promise<void> {
  const ok = res.status >= 200 && res.status < 300
  let replay: unknown
  if (ok) {
    try {
      const text = await res.clone().text()
      replay = minimalReplay(text === "" ? null : JSON.parse(text))
    } catch {
      replay = undefined
    }
  }
  await withPrivilegedDb(scope.orgId, "client-request-key-settle", async (tx) => {
    if (ok && replay !== undefined) {
      await tx
        .update(clientRequestKeys)
        .set({ status: res.status, replay })
        .where(keyWhere(scope, key))
    } else {
      // A refusal (or an answer that is not JSON) is not kept: a retry runs again.
      await tx.delete(clientRequestKeys).where(keyWhere(scope, key))
    }
  })
}

function refusal(status: 400 | 409 | 422, code: string, message: string): Response {
  return Response.json(
    { error: { message, code } },
    { status, headers: { "Cache-Control": "no-store" } },
  )
}

/**
 * Runs `run` once per key: the minimal replay for a key already answered. `bodyText`
 * is the request body as sent (its hash pins the key to one request). No key: runs.
 */
export async function onceByClientKey(
  scope: ClientRequestKeyScope,
  key: string | null | undefined,
  bodyText: string,
  run: () => Promise<Response>,
): Promise<Response> {
  if (key === undefined) return run()
  if (key === null) {
    return refusal(400, "invalid_idempotency_key", `${IDEMPOTENCY_KEY_HEADER} must be a uuid`)
  }
  const claimed = await claim(scope, key, sha256(bodyText))
  if (claimed.kind === "conflict") {
    return refusal(
      422,
      "idempotency_conflict",
      "This key was already used for a different request.",
    )
  }
  if (claimed.kind === "in_flight") {
    return refusal(
      409,
      "idempotency_in_flight",
      "The first request with this key is still running.",
    )
  }
  if (claimed.kind === "permissions_changed") {
    return refusal(
      409,
      "idempotency_permissions_changed",
      "Your access changed since the first request with this key; read the result again.",
    )
  }
  if (claimed.kind === "replay") {
    const replay = Response.json(claimed.body, { status: claimed.status })
    replay.headers.set("Idempotent-Replay", "true")
    replay.headers.set("Cache-Control", "no-store")
    return replay
  }
  let res: Response
  try {
    res = await run()
  } catch (err) {
    await withPrivilegedDb(scope.orgId, "client-request-key-free", (tx) =>
      tx.delete(clientRequestKeys).where(keyWhere(scope, key)),
    ).catch((e: unknown) => log.error({ err: e, route: scope.route }, "freeing a key failed"))
    throw err
  }
  try {
    await settle(scope, key, res)
  } catch (err) {
    // The write is done and answered; a retry with this key is taken over after the lease.
    log.error(
      { err, route: scope.route, orgId: scope.orgId },
      "storing an idempotent answer failed",
    )
  }
  return res
}

/** A hash of what the caller may do now: scopes, grants and the session's class. */
function permissionHashOf(c: Context<AppEnv>): string {
  const scopes = [...((c.get("scopes") as string[] | undefined) ?? [])].sort()
  const grants = (c.get("dimensionGrants") as Record<string, string[]> | undefined) ?? {}
  const sortedGrants = Object.keys(grants)
    .sort()
    .map((k) => [k, [...(grants[k] ?? [])].sort()])
  return sha256(
    JSON.stringify({
      scopes,
      grants: sortedGrants,
      restricted: c.get("sessionRestricted") === true,
    }),
  )
}

/**
 * The middleware form, for a write route behind `authMw`: the key is the signed-in
 * user's own (a restricted device session's apart) for this concrete path.
 */
export const clientRequestKeyMiddleware = createMiddleware<AppEnv>(
  async (c: Context<AppEnv>, next: Next) => {
    const key = readIdempotencyKey(c)
    if (key === undefined) return next()
    const orgId = c.get("orgId")
    const userId = c.get("userId")
    const restricted = c.get("sessionRestricted") === true
    const bodyText = await c.req.raw.clone().text()
    const res = await onceByClientKey(
      {
        orgId,
        userId,
        subject: `${restricted ? "device" : "user"}:${userId}`,
        route: `${c.req.method} ${c.req.path}`,
        permissionHash: permissionHashOf(c),
      },
      key,
      bodyText,
      async () => {
        await next()
        return c.res
      },
    )
    if (res !== c.res) c.res = res
  },
)

/** A read takes no key: refuse one, so an app never believes a read was deduped. */
export const refuseClientRequestKey = createMiddleware<AppEnv>(async (c, next) => {
  if (readIdempotencyKey(c) !== undefined) {
    return refusal(400, "idempotency_not_supported", "A read takes no Idempotency-Key.")
  }
  await next()
})

/** Deletes keys older than the retention (the hourly kernel job). */
export async function pruneClientRequestKeys(
  days: number = CLIENT_REQUEST_KEY_RETENTION_DAYS,
): Promise<{ deleted: number }> {
  const rows = await withSystemDb("client-request-key-retention", (tx) =>
    tx
      .delete(clientRequestKeys)
      .where(lt(clientRequestKeys.createdAt, sql`now() - make_interval(days => ${days})`))
      .returning({ key: clientRequestKeys.clientKey }),
  )
  return { deleted: rows.length }
}
