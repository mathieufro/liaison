// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Keeping `kernel.calls` true to what is really happening (PS7, A25).
//
// The media room of a live call can vanish without a webhook: a LiveKit
// restart drops every room it held, and never says `room_finished` (grounding
// facts, OPEN-1). The health probe runs `reconcileLiveCalls` when the server
// comes back and every 5 minutes: a live call whose room is missing gets its
// room back (room auto-create is off, so a client could not rejoin without it)
// and is marked; if 30 s later the room is still empty, the clients failed to
// rejoin and the call ends as `failed` ("Call ended: connection lost").
//
// `sweepStaleCalls` (the `calls-stale-sweep` job, every minute) ends calls
// nobody is in: still ringing 2 minutes after the start, or active with no one
// in it for 10 minutes, and an active 1:1 where one side has been out on
// every device for 30 s (one-to-one.ts: a side only the webhook marked out).
// Call end never relies on webhooks alone.
import { and, sql as drizzleSql, eq, inArray, lt } from "drizzle-orm"
import { extractRows } from "~/db"
import { withSystemDb } from "~/db/privileged"
import { calls } from "~/db/schema/kernel"
import { schemaRef } from "~/db/schema-ref"
import { rootLogger } from "~/lib/logger"
import { redis } from "~/lib/redis"
import {
  CALL_ROOM_EMPTY_TIMEOUT_SEC,
  CALL_ROOM_MAX_PARTICIPANTS,
  callRoomMetadata,
} from "~/modules/calls/livekit"
import { ONE_TO_ONE_GONE_GRACE_MS, oneToOneSideGoneSql } from "~/modules/calls/one-to-one"
import { type CallsDeps, callsDeps, endCallInternal } from "~/modules/calls/service"
import { pruneWebhookEvents } from "~/modules/calls/webhook"
import { sweepSkippingMoving } from "~/modules/org/transfer-state/skip-moving"

const log = rootLogger.child({ module: "calls-reconcile" })

/** Clients have this long to rejoin a room the media server lost. */
export const REJOIN_GRACE_MS = 30_000
/** A call this young may not have its first participant connected yet. */
const YOUNG_CALL_MS = 30_000
const missingKey = (callId: string) => `calls:room-missing:${callId}`

interface LiveCall {
  id: string
  orgId: string
  createdAt: Date
  transcription: boolean
  transcriptionOffAt: Date | null
}

async function liveCalls(): Promise<LiveCall[]> {
  return sweepSkippingMoving((notMoving) =>
    withSystemDb("calls:reconcile-list", (db) =>
      db
        .select({
          id: calls.id,
          orgId: calls.orgId,
          createdAt: calls.createdAt,
          transcription: calls.transcription,
          transcriptionOffAt: calls.transcriptionOffAt,
        })
        .from(calls)
        .where(and(inArray(calls.status, ["ringing", "active"]), notMoving(calls.orgId))),
    ),
  )
}

export async function reconcileLiveCalls(
  deps: CallsDeps = callsDeps(),
): Promise<{ checked: number; missing: number; ended: number }> {
  const api = deps.liveKit()
  if (!api) return { checked: 0, missing: 0, ended: 0 }
  const live = await liveCalls()
  if (live.length === 0) return { checked: 0, missing: 0, ended: 0 }
  const rooms = new Map(
    (await api.listRooms(live.map((c) => c.id))).map((r) => [r.name, r.numParticipants]),
  )
  const now = deps.now()
  let missing = 0
  let ended = 0
  for (const call of live) {
    if (now - call.createdAt.getTime() < YOUNG_CALL_MS) continue
    const people = rooms.get(call.id)
    const markedRaw = await redis.get(missingKey(call.id))
    const markedAt = markedRaw ? Number(markedRaw) : null
    if (people === undefined) {
      // Lost with a restart: give it back its room so clients can rejoin.
      missing++
      try {
        await api.createRoom({
          name: call.id,
          maxParticipants: CALL_ROOM_MAX_PARTICIPANTS,
          emptyTimeoutSec: CALL_ROOM_EMPTY_TIMEOUT_SEC,
          metadata: callRoomMetadata(call),
        })
      } catch (err) {
        log.warn({ err, callId: call.id }, "lost media room not recreated")
      }
      if (markedAt === null) {
        await redis.set(missingKey(call.id), String(now), "EX", 600)
      } else if (now - markedAt >= REJOIN_GRACE_MS) {
        ended += await endLost(call, deps)
      }
      continue
    }
    if (markedAt === null) continue
    if (people > 0) {
      await redis.del(missingKey(call.id))
    } else if (now - markedAt >= REJOIN_GRACE_MS) {
      ended += await endLost(call, deps)
    } else {
      missing++
    }
  }
  if (missing > 0 || ended > 0)
    log.info({ checked: live.length, missing, ended }, "calls reconciled")
  return { checked: live.length, missing, ended }
}

async function endLost(call: LiveCall, deps: CallsDeps): Promise<number> {
  await redis.del(missingKey(call.id))
  const ended = await endCallInternal(call.orgId, call.id, { status: "failed" }, deps)
  return ended ? 1 : 0
}

/** Ringing this long with nobody but the caller: the call ends. */
export const STALE_RINGING_MS = 2 * 60_000
/** Active with nobody in it this long: the call ends. */
export const STALE_EMPTY_MS = 10 * 60_000

export async function sweepStaleCalls(
  deps: CallsDeps = callsDeps(),
): Promise<{ ended: number; prunedEvents: number }> {
  // The webhook's dedupe rows older than a day (SK7); a failure here never
  // holds the sweep up.
  let prunedEvents = 0
  try {
    prunedEvents = await pruneWebhookEvents(deps.now())
  } catch (err) {
    log.error({ err }, "call webhook events not pruned")
  }
  const k = drizzleSql.raw(schemaRef("kernel"))
  const stale = await sweepSkippingMoving((notMoving) =>
    withSystemDb("calls:stale-sweep", async (db) => {
      const ringing = await db
        .select({ id: calls.id, orgId: calls.orgId })
        .from(calls)
        .where(
          and(
            eq(calls.status, "ringing"),
            lt(calls.createdAt, new Date(deps.now() - STALE_RINGING_MS)),
            notMoving(calls.orgId),
          ),
        )
      const cutoff = new Date(deps.now() - STALE_EMPTY_MS).toISOString()
      const empty = extractRows<{ id: string; org_id: string }>(
        await db.execute(drizzleSql`
          SELECT c.id, c.org_id FROM ${k}.calls c
          WHERE c.status = 'active' AND ${notMoving(drizzleSql`c.org_id`)}
            AND NOT EXISTS (
              SELECT 1 FROM ${k}.call_participants p
              WHERE p.call_id = c.id AND p.joined_at IS NOT NULL AND p.left_at IS NULL)
            AND GREATEST(
              COALESCE(c.started_at, c.created_at),
              COALESCE((SELECT max(p.left_at) FROM ${k}.call_participants p WHERE p.call_id = c.id),
                c.created_at)
            ) < ${cutoff}::timestamptz`),
      )
      const goneCutoff = new Date(deps.now() - ONE_TO_ONE_GONE_GRACE_MS).toISOString()
      const alone = extractRows<{ id: string; org_id: string }>(
        await db.execute(drizzleSql`
          SELECT c.id, c.org_id FROM ${k}.calls c
          WHERE ${notMoving(drizzleSql`c.org_id`)} AND ${oneToOneSideGoneSql(k, goneCutoff)}`),
      )
      return [...ringing, ...[...empty, ...alone].map((r) => ({ id: r.id, orgId: r.org_id }))]
    }),
  )
  let ended = 0
  for (const call of stale) {
    try {
      if (await endCallInternal(call.orgId, call.id, {}, deps)) ended++
    } catch (err) {
      log.error({ err, callId: call.id }, "stale call not ended")
    }
  }
  return { ended, prunedEvents }
}
