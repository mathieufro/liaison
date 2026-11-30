// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The media server's webhook (spec C3 "Webhook", R1-S6, R1-A10, R1-C5, S31).
//
// LiveKit posts room and participant events to `POST /webhooks/livekit`
// (webhook-routes.ts verifies the signature over the raw body). This file
// applies one verified event:
//
//   - REPLAYS ARE NO-OPS. The event id goes into `kernel.call_webhook_events`
//     first, in the same transaction as its effect; a duplicate id answers 200
//     and changes nothing. Events older than 5 minutes are refused.
//   - ORDER DOES NOT MATTER. Deliveries may arrive out of order (a left before
//     its joined, room_finished before the last left), so every write is
//     monotonic: `joined_at = least(joined_at, t)`, `left_at = greatest(left_at, t)`,
//     a joined older than the recorded leave does not bring the person back,
//     and a call never moves back from ended.
//   - participant_joined RE-CHECKS who is in (D19): a member identity whose
//     user is no longer an active human member of the thread, any identity on
//     the denied list, and a guest identity the call has no row for are taken
//     out again (self-hosted LiveKit does not revoke a token it accepted).
//   - participant_joined is what makes someone a call member (D16): /join
//     only mints a token and leaves joined_at NULL, so a person who fetched a
//     token and never connected gets none of the call's content.
//   - participant_left / participant_connection_aborted mark the identity out;
//     the last one out ends the call. room_finished ends the call.
//   - AN ENDED CALL STAYS ENDED for its rows too: a late join adds no identity
//     and a late leave never moves left_at past ended_at, since the chunk
//     window rests on left_at (SK3).
//   - The dedupe table keeps a day of event ids (`pruneWebhookEvents`, run by
//     the minute stale sweep): the replay window is 5 minutes.
//
// Call end never relies on webhooks alone: /leave, /end and the stale sweep
// (reconcile.ts) end calls too.
import { and, sql as drizzleSql, eq, isNotNull, isNull, lt, or } from "drizzle-orm"
import type { PrivilegedDb } from "~/db"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import {
  callParticipants,
  calls,
  callWebhookEvents,
  clientActions,
  threadParticipants,
  users,
} from "~/db/schema/kernel"
import { rootLogger } from "~/lib/logger"
import { UUID_RE } from "~/lib/uuid"
import { kickFromRoom } from "~/modules/calls/removal"
import {
  afterEnd,
  type CallsDeps,
  callsDeps,
  denyIdentities,
  endCallTx,
  lockCall,
  refreshLiveCallCard,
} from "~/modules/calls/service"

const log = rootLogger.child({ module: "calls-webhook" })

/** A delivery older than this is refused (replay window, spec C3). */
export const WEBHOOK_MAX_AGE_MS = 5 * 60_000

export const HANDLED_WEBHOOK_EVENTS = [
  "participant_joined",
  "participant_left",
  "participant_connection_aborted",
  "room_finished",
] as const
type HandledEvent = (typeof HANDLED_WEBHOOK_EVENTS)[number]

/** A verified LiveKit webhook event, reduced to what calls use. */
export interface LiveKitWebhookEvent {
  id: string
  event: string
  /** Seconds since the epoch (LiveKit `created_at`). */
  createdAtSec: number
  roomName: string | null
  participant: { identity: string; joinedAtMs: number | null } | null
}

export type WebhookOutcome =
  | { outcome: "applied"; kicked: boolean; callEnded: boolean }
  | { outcome: "duplicate" }
  | { outcome: "ignored"; reason: string }
  | { outcome: "stale" }

type Party = { kind: "member"; userId: string; deviceId: string } | { kind: "guest" }

/** `<userId>:<deviceId>` or `guest:<clientActionId>` (tokens.ts), else null. */
export function parseIdentity(identity: string): Party | null {
  if (identity.startsWith("guest:")) {
    return UUID_RE.test(identity.slice("guest:".length)) ? { kind: "guest" } : null
  }
  const at = identity.indexOf(":")
  if (at < 0) return null
  const userId = identity.slice(0, at)
  const deviceId = identity.slice(at + 1)
  if (!UUID_RE.test(userId) || deviceId.length === 0) return null
  return { kind: "member", userId, deviceId }
}

function isHandled(event: string): event is HandledEvent {
  return (HANDLED_WEBHOOK_EVENTS as readonly string[]).includes(event)
}

async function isActiveThreadMember(
  tx: PrivilegedDb,
  orgId: string,
  threadId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: threadParticipants.id })
    .from(threadParticipants)
    .innerJoin(users, eq(users.id, threadParticipants.userId))
    .where(
      and(
        eq(threadParticipants.orgId, orgId),
        eq(threadParticipants.threadId, threadId),
        eq(threadParticipants.userId, userId),
        eq(threadParticipants.participantType, "user"),
        eq(users.status, "active"),
      ),
    )
    .limit(1)
  return Boolean(row)
}

async function someoneIn(tx: PrivilegedDb, callId: string, byGuest = false): Promise<boolean> {
  const [row] = await tx
    .select({ id: callParticipants.id })
    .from(callParticipants)
    .where(
      and(
        eq(callParticipants.callId, callId),
        // A guest going out never ends a call a member was let into, connected or not yet
        // (M2, as removal.ts markOutAndMaybeEnd); the idle sweep ends an empty one.
        byGuest
          ? or(isNotNull(callParticipants.joinedAt), isNotNull(callParticipants.userId))
          : isNotNull(callParticipants.joinedAt),
        isNull(callParticipants.leftAt),
      ),
    )
    .limit(1)
  return Boolean(row)
}

/** Apply one verified event (see the header for the rules). */
export async function handleLiveKitEvent(
  ev: LiveKitWebhookEvent,
  deps: CallsDeps = callsDeps(),
): Promise<WebhookOutcome> {
  if (!isHandled(ev.event)) return { outcome: "ignored", reason: "event_not_used" }
  if (!ev.id) return { outcome: "ignored", reason: "no_event_id" }
  if (deps.now() - ev.createdAtSec * 1000 > WEBHOOK_MAX_AGE_MS) return { outcome: "stale" }
  const callId = ev.roomName
  if (!callId || !UUID_RE.test(callId)) return { outcome: "ignored", reason: "not_a_call_room" }
  // The room name is the call id; the call row names the org.
  const [found] = await withSystemDb("calls:webhook-room", (db) =>
    db.select({ orgId: calls.orgId }).from(calls).where(eq(calls.id, callId)).limit(1),
  )
  if (!found) return { outcome: "ignored", reason: "unknown_call" }
  const orgId = found.orgId
  const at = new Date(ev.createdAtSec * 1000)
  const atSql = drizzleSql`${at.toISOString()}::timestamptz`

  const result = await withPrivilegedDb(orgId, "calls:webhook", async (tx) => {
    const fresh = await tx
      .insert(callWebhookEvents)
      .values({ eventId: ev.id, orgId })
      .onConflictDoNothing()
      .returning({ eventId: callWebhookEvents.eventId })
    if (fresh.length === 0) return { duplicate: true as const }
    const call = await lockCall(tx, orgId, callId)
    if (!call) return { duplicate: false as const, kick: null, ended: null }
    const live = call.status === "ringing" || call.status === "active"

    if (ev.event === "room_finished") {
      return {
        duplicate: false as const,
        kick: null,
        ended: await endCallTx(tx, call, { actorUserId: null }),
      }
    }

    const identity = ev.participant?.identity
    if (!identity) return { duplicate: false as const, kick: null, ended: null }
    const party = parseIdentity(identity)

    if (ev.event === "participant_joined") {
      const joinedAt = new Date(ev.participant?.joinedAtMs ?? at.getTime())
      const joinedSql = drizzleSql`${joinedAt.toISOString()}::timestamptz`
      const allowed =
        party !== null &&
        !(await deps.isDenied(callId, identity)) &&
        (party.kind === "member"
          ? await isActiveThreadMember(tx, orgId, call.threadId, party.userId)
          : await hasGuestRow(tx, callId, identity))
      if (!allowed) {
        // Out again; the row (if any) records them out at this moment.
        await tx
          .update(callParticipants)
          .set({
            leftAt: drizzleSql`GREATEST(COALESCE(${callParticipants.leftAt}, ${atSql}), ${atSql})`,
          })
          .where(and(eq(callParticipants.callId, callId), eq(callParticipants.identity, identity)))
        return { duplicate: false as const, kick: identity, ended: null }
      }
      if (!live) {
        // A join reported after the call ended: no new identity row, and an
        // existing one only records a connection made before the end (a late
        // delivery). Nothing here reopens anyone's part of an ended call.
        if (call.endedAt && joinedAt <= call.endedAt) {
          await tx
            .update(callParticipants)
            .set({
              joinedAt: drizzleSql`LEAST(COALESCE(${callParticipants.joinedAt}, ${joinedSql}), ${joinedSql})`,
            })
            .where(
              and(eq(callParticipants.callId, callId), eq(callParticipants.identity, identity)),
            )
        }
      } else if (party?.kind === "member") {
        await tx
          .insert(callParticipants)
          .values({
            orgId,
            callId,
            userId: party.userId,
            identity,
            deviceId: party.deviceId,
            joinedAt,
          })
          .onConflictDoUpdate({
            target: [callParticipants.callId, callParticipants.identity],
            set: {
              joinedAt: drizzleSql`LEAST(COALESCE(${callParticipants.joinedAt}, ${joinedSql}), ${joinedSql})`,
              // Back in only when this join is newer than the recorded leave
              // and the call is still live (never revives an ended call).
              leftAt: live
                ? drizzleSql`CASE WHEN ${callParticipants.leftAt} < ${atSql} THEN NULL ELSE ${callParticipants.leftAt} END`
                : drizzleSql`${callParticipants.leftAt}`,
            },
          })
      } else {
        await tx
          .update(callParticipants)
          .set({
            joinedAt: drizzleSql`LEAST(COALESCE(${callParticipants.joinedAt}, ${joinedSql}), ${joinedSql})`,
          })
          .where(and(eq(callParticipants.callId, callId), eq(callParticipants.identity, identity)))
      }
      // The card's "who is in the call" follows a (re)join the app did not see.
      if (live && party?.kind === "member") await refreshLiveCallCard(tx, call, party.userId)
      return { duplicate: false as const, kick: null, ended: null }
    }

    // participant_left / participant_connection_aborted. After the end, a
    // leave never moves left_at past ended_at: the chunk window rests on it.
    const leftSql =
      !live && call.endedAt
        ? drizzleSql`LEAST(GREATEST(COALESCE(${callParticipants.leftAt}, ${atSql}), ${atSql}), ${call.endedAt.toISOString()}::timestamptz)`
        : drizzleSql`GREATEST(COALESCE(${callParticipants.leftAt}, ${atSql}), ${atSql})`
    const out = await tx
      .update(callParticipants)
      .set({ leftAt: leftSql })
      .where(and(eq(callParticipants.callId, callId), eq(callParticipants.identity, identity)))
      .returning({ id: callParticipants.id })
    if (out.length === 0 || !live) return { duplicate: false as const, kick: null, ended: null }
    if (await someoneIn(tx, callId, party?.kind === "guest")) {
      // Someone left and the call goes on: the card stops listing them.
      await refreshLiveCallCard(tx, call, party?.kind === "member" ? party.userId : null)
      return { duplicate: false as const, kick: null, ended: null }
    }
    // The last one out: the call ends (a 1:1 still ringing ends as missed).
    return {
      duplicate: false as const,
      kick: null,
      ended: await endCallTx(tx, call, { actorUserId: null }),
    }
  })

  if (result.duplicate) return { outcome: "duplicate" }
  if (result.kick) {
    await denyIdentities(callId, [result.kick]).catch((err) =>
      log.error({ err, callId }, "removed identity not added to the denied list"),
    )
    await kickFromRoom(deps, callId, [result.kick])
    log.info({ orgId, callId }, "participant_joined re-check: identity removed from the room")
  }
  const callEnded = Boolean(result.ended?.ended)
  if (result.ended?.ended) await afterEnd(deps, orgId, callId, result.ended.cancelled)
  return { outcome: "applied", kicked: Boolean(result.kick), callEnded }
}

/**
 * A guest stays only while the call holds their row (written by the guest
 * join, D22), their join link is not withdrawn (the database says so even when
 * the denied list in Redis is gone) and they are not denied (removal.ts).
 */
async function hasGuestRow(tx: PrivilegedDb, callId: string, identity: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: callParticipants.id })
    .from(callParticipants)
    .innerJoin(clientActions, eq(clientActions.id, callParticipants.clientActionId))
    .where(
      and(
        eq(callParticipants.callId, callId),
        eq(callParticipants.identity, identity),
        isNotNull(callParticipants.clientActionId),
        isNull(clientActions.revokedAt),
      ),
    )
    .limit(1)
  return Boolean(row)
}

/** The dedupe rows outlive the 5 minute replay window by a day, then go (SK7). */
export const WEBHOOK_EVENT_RETENTION_MS = 24 * 60 * 60 * 1000

export async function pruneWebhookEvents(now: number = Date.now()): Promise<number> {
  const cutoff = new Date(now - WEBHOOK_EVENT_RETENTION_MS)
  const gone = await withSystemDb("calls:webhook-events-prune", (db) =>
    db
      .delete(callWebhookEvents)
      .where(lt(callWebhookEvents.receivedAt, cutoff))
      .returning({ eventId: callWebhookEvents.eventId }),
  )
  return gone.length
}
