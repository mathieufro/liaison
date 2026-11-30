// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Ringing a person's phones for a call (D20).
//
// A ring goes to the phones the WS frame may not reach: an iPhone through its
// PushKit (VoIP) token, so CallKit rings even when the app is not running; an
// Android phone through its ordinary token, as a data-only high-priority FCM
// message. An iPhone's alert token gets nothing: a ring is never a banner.
//
// The VoIP token is exactly why `push_tokens.kind` exists: it may carry a ring
// and nothing else (every notification reader filters `kind = 'alert'`, the
// S32 guard holds them to it). There is no cancel push; a cancelled or
// answered ring stops through the WS frame and the phone's ring poll (D18).
import { and, eq, lt, or } from "drizzle-orm"
import type { PrivilegedDb } from "~/db"
import { pushTokens } from "~/db/schema/kernel"
import { rootLogger } from "~/lib/logger"
import { type RingPush, type SendPushDeps, sendRingPush } from "~/modules/push/sender"
import type { PushSendResult, PushTokenRow } from "~/modules/push/types"

const log = rootLogger.child({ module: "push-ring" })

export interface RingTarget extends RingPush {
  orgId: string
  /** The person rung. */
  userId: string
}

/** How many ring pushes each provider accepted. */
export interface RingPushCounts {
  apns: number
  fcm: number
}

/**
 * The phones that can ring for `userId` in `orgId`: iOS VoIP tokens and
 * Android tokens.
 */
async function ringTokens(db: PrivilegedDb, orgId: string, userId: string) {
  return db
    .select({
      id: pushTokens.id,
      platform: pushTokens.platform,
      token: pushTokens.token,
      environment: pushTokens.environment,
      updatedAt: pushTokens.updatedAt,
    })
    .from(pushTokens)
    .where(
      and(
        eq(pushTokens.orgId, orgId),
        eq(pushTokens.userId, userId),
        or(
          and(eq(pushTokens.platform, "ios"), eq(pushTokens.kind, "voip")),
          and(eq(pushTokens.platform, "android"), eq(pushTokens.kind, "alert")),
        ),
      ),
    )
}

/**
 * Push one ring to every phone of the person rung. `db` is a privileged handle
 * (the ring is the caller's act on another person's devices); it reads the
 * tokens and afterwards prunes a dead one (the same rule as the fanout: a row
 * re-registered after the send started is kept) or records the APNs host that
 * accepted it. Run it after the ring row has committed and outside any long
 * transaction: it holds `db` across the provider round trips. A failure of one
 * phone never fails the ring: the WS frame still rings every open app.
 */
export async function sendRing(
  db: PrivilegedDb,
  ring: RingTarget,
  deps: SendPushDeps = {},
): Promise<RingPushCounts> {
  const counts: RingPushCounts = { apns: 0, fcm: 0 }
  const tokens = await ringTokens(db, ring.orgId, ring.userId)
  if (tokens.length === 0) return counts
  const sendStartedAt = new Date(deps.now ? deps.now() : Date.now())
  const push: RingPush = {
    callId: ring.callId,
    threadId: ring.threadId,
    callerName: ring.callerName,
    expiresAt: ring.expiresAt,
  }

  const results = await Promise.all(
    tokens.map(async (row): Promise<[typeof row, PushSendResult]> => {
      const token: PushTokenRow = {
        id: row.id,
        platform: row.platform,
        token: row.token,
        environment: row.environment,
      }
      try {
        return [row, await sendRingPush(token, push, deps)]
      } catch (err) {
        log.error(
          { err, orgId: ring.orgId, callId: ring.callId, tokenId: row.id },
          "ring push threw",
        )
        return [
          row,
          { kind: "transient", detail: err instanceof Error ? err.message : String(err) },
        ]
      }
    }),
  )

  for (const [row, result] of results) {
    if (result.kind === "sent") {
      if (row.platform === "ios") counts.apns++
      else counts.fcm++
      if (result.environment) {
        await db
          .update(pushTokens)
          .set({ environment: result.environment, updatedAt: new Date() })
          .where(and(eq(pushTokens.id, row.id), eq(pushTokens.orgId, ring.orgId)))
      }
      continue
    }
    if (result.kind === "invalid_token") {
      const cutoff =
        result.unregisteredAt && result.unregisteredAt.getTime() < sendStartedAt.getTime()
          ? result.unregisteredAt
          : sendStartedAt
      await db
        .delete(pushTokens)
        .where(
          and(
            eq(pushTokens.id, row.id),
            eq(pushTokens.orgId, ring.orgId),
            lt(pushTokens.updatedAt, cutoff),
          ),
        )
    }
    if (result.kind !== "disabled") {
      log.warn(
        {
          orgId: ring.orgId,
          callId: ring.callId,
          tokenId: row.id,
          platform: row.platform,
          result: result.kind,
          detail: result.detail,
          hosts: result.hosts,
        },
        "ring push not delivered",
      )
    }
  }
  return counts
}
