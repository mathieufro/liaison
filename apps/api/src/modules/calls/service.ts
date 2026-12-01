// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Calls in chat threads (spec C3): start, join, ring, decline, leave, end,
// transcription off, ring expiry, the stale-call sweep.
//
// WHO MAY CALL (R1-P9): a human member of a thread that has at least one other
// active human member: DMs between people, groups, channels (a channel joiner
// joins the channel first). Not an agent-only DM, not a hidden sub-run,
// routine or approval thread. Agents are never rung and never get a token.
//
// ALL WRITES ARE PRIVILEGED. Request sessions only read the calls tables
// (migration 0365): most writers have no user (ring expiry, the sweep, the
// media server's webhook), so every write here runs on the privileged pool and
// each entry point re-checks the caller's thread membership and that they are
// active, itself.
//
// ONE CALL PER THREAD (S25). A start inserts with ON CONFLICT DO NOTHING on the
// partial unique index `calls_one_live_per_thread` and re-selects on conflict,
// so two people pressing Call at once get the same call; the second press is a
// join.
//
// RINGS ARE COMPARE-AND-SET (D18, S2). One `call_rings` row per person rung;
// answer, decline, the caller hanging up and expiry each move it out of
// `ringing` with `WHERE state = 'ringing'`, so exactly one of them wins and
// only the winner posts the missed or declined line and emits the event.
//
// After a commit: ring frames to every device (frames.ts), the phone push
// (push/ring.ts) and the 45 s expiry job; the media server's room is created
// before any token is handed out (`auto_create` is off, R1-S5).
import { randomUUID } from "node:crypto"
import { and, sql as drizzleSql, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm"
import { HTTPException } from "hono/http-exception"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import type { PrivilegedDb } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import {
  type Call,
  type CallRingState,
  callParticipants,
  callRings,
  calls,
  messages,
  threadParticipants,
  threads,
  users,
} from "~/db/schema/kernel"
import { env } from "~/lib/env"
import { rootLogger } from "~/lib/logger"
import { redis } from "~/lib/redis"
import { type CallsCapability, callsCapability } from "~/modules/calls/capability"
import { type LiveKitConfig, liveKitConfig } from "~/modules/calls/config"
import {
  defaultFrameSink,
  type FrameSink,
  sendRingCancelFrames,
  sendRingFrames,
} from "~/modules/calls/frames"
import {
  announceTranscriptionOff,
  CALL_ROOM_EMPTY_TIMEOUT_SEC,
  CALL_ROOM_MAX_PARTICIPANTS,
  callRoomMetadata,
  type LiveKitApi,
  liveKitApi,
} from "~/modules/calls/livekit"
import { oneToOneLeftBehind } from "~/modules/calls/one-to-one"
import { memberIdentity, mintCallToken, mintLeaveToken } from "~/modules/calls/tokens"
import { serverT } from "~/modules/i18n/server-i18n"
import { sendRing } from "~/modules/push/ring"
import { postThreadSystemMessage, updateThreadSystemMessage } from "~/modules/threads/message"

const log = rootLogger.child({ module: "calls" })

/** A ring lasts this long (spec §2). */
export const RING_TTL_MS = 45_000
/** An expiry job that runs a little early still expires its ring. */
const EXPIRY_TOLERANCE = drizzleSql`interval '2 seconds'`
/** Thread types a call can happen in (R1-P9). */
const CALLABLE_THREAD_TYPES = new Set(["thread", "agent_chat"])

export class CallError extends HTTPException {
  readonly code: string
  constructor(status: ContentfulStatusCode, code: string, message: string) {
    super(status, { message })
    this.code = code
  }
}

export interface CallsDeps {
  liveKit: () => LiveKitApi | null
  config: () => LiveKitConfig | null
  capability: (orgId: string) => Promise<CallsCapability>
  frames: FrameSink
  /** Ring the person's phones (VoIP push, data-only FCM) after the ring row committed. */
  ringPush: (ring: {
    orgId: string
    userId: string
    callId: string
    threadId: string
    callerName: string
    expiresAt: Date
  }) => Promise<unknown>
  /** Arm the ring's expiry (the `call-ring-expiry` job). */
  scheduleRingExpiry: (ring: {
    orgId: string
    callId: string
    userId: string
    expiresAt: Date
  }) => Promise<void>
  isDenied: (callId: string, identity: string) => Promise<boolean>
  /** The call ended: arm its finaliser and its orphan sweep (finalise.ts). */
  afterCallEnded: (orgId: string, callId: string) => Promise<void>
  now: () => number
  leaveSecret: string
}

export const defaultCallsDeps: CallsDeps = {
  liveKit: liveKitApi,
  config: liveKitConfig,
  capability: callsCapability,
  frames: defaultFrameSink,
  ringPush: (ring) =>
    withPrivilegedDb(ring.orgId, "calls:ring-push", (db) => sendRing(db, ring), { pool: "jobs" }),
  scheduleRingExpiry: async (ring) => {
    const { enqueueAppJob } = await import("~/infra/jobs/jobs")
    await enqueueAppJob(
      "kernel",
      "call-ring-expiry",
      { orgId: ring.orgId, callId: ring.callId, userId: ring.userId },
      {
        jobId: `call-ring-expiry:${ring.callId}:${ring.userId}:${ring.expiresAt.getTime()}`,
        delay: Math.max(0, ring.expiresAt.getTime() - Date.now()),
      },
    )
  },
  isDenied: isIdentityDenied,
  afterCallEnded: async (orgId, callId) => {
    const { scheduleFinalise } = await import("~/modules/calls/finalise")
    await scheduleFinalise(orgId, callId)
  },
  now: () => Date.now(),
  leaveSecret: env.JWT_SECRET,
}

let depsOverride: Partial<CallsDeps> | null = null

export function callsDeps(): CallsDeps {
  return depsOverride ? { ...defaultCallsDeps, ...depsOverride } : defaultCallsDeps
}

export const CallsServiceTestAccess = {
  set(overrides: Partial<CallsDeps> | null): void {
    depsOverride = overrides
  },
}

// ---------------------------------------------------------------------------
// The denied list (D19): identities removed from a call may never mint again.
// The removal path (removal.ts) adds to it; /join and the media server's
// participant_joined webhook (webhook.ts) read it. It lives while the call
// does and 10 minutes after it ends.
// ---------------------------------------------------------------------------

export const deniedKey = (callId: string) => `calls:denied:${callId}`
/** While the call is live: longer than any call runs (the stale sweep ends idle ones). */
const DENIED_LIVE_TTL_SEC = 24 * 60 * 60
/** After the call ended (spec C3: call end + 10 min). */
export const DENIED_AFTER_END_TTL_SEC = 10 * 60

export async function denyIdentities(callId: string, identities: string[]): Promise<void> {
  if (identities.length === 0) return
  await redis
    .multi()
    .sadd(deniedKey(callId), ...identities)
    .expire(deniedKey(callId), DENIED_LIVE_TTL_SEC)
    .exec()
}

export async function isIdentityDenied(callId: string, identity: string): Promise<boolean> {
  try {
    return (await redis.sismember(deniedKey(callId), identity)) === 1
  } catch (err) {
    // Fails closed: a removed person must never get back in on a Redis blip.
    log.error({ err, callId }, "denied list unreadable; join refused")
    return true
  }
}

/** Whether any identity of this person (`<userId>:<device>`) is on the call's denied list. */
export async function isUserDeniedFromCall(callId: string, userId: string): Promise<boolean> {
  try {
    const denied = await redis.smembers(deniedKey(callId))
    return denied.some((identity) => identity.startsWith(`${userId}:`))
  } catch (err) {
    // Fails closed, as isIdentityDenied.
    log.error({ err, callId }, "denied list unreadable; refused")
    return true
  }
}

// ---------------------------------------------------------------------------
// The ring throttle (SK9): Ring… sends sockets frames and a VoIP or FCM push
// each time, and iOS throttles an app whose VoIP pushes are reported but never
// answered. So a person is rung at most once per call every 30 s (the first
// ring of a call counts), and one caller rings at most 10 people a minute.
// ---------------------------------------------------------------------------

export const RING_REPEAT_MS = 30_000
export const RING_CALLER_MAX_PER_MINUTE = 10
export const ringCalleeKey = (callId: string, userId: string) =>
  `calls:ring-callee:${callId}:${userId}`
export const ringCallerKey = (orgId: string, userId: string) =>
  `calls:ring-caller:${orgId}:${userId}`

/** Note that these people were just rung in this call (the start's first ring). */
async function markRung(callId: string, userIds: string[]): Promise<void> {
  if (userIds.length === 0) return
  try {
    const multi = redis.multi()
    for (const u of userIds) multi.set(ringCalleeKey(callId, u), "1", "PX", RING_REPEAT_MS)
    await multi.exec()
  } catch (err) {
    log.warn({ err, callId }, "ring throttle not recorded")
  }
}

/**
 * Take the right to ring `calleeIds` now, or refuse with 429. Redis down: the
 * ring goes ahead (logged); the throttle protects the callee's phone, not a
 * security boundary.
 */
async function takeRingAllowance(
  orgId: string,
  callId: string,
  callerId: string,
  calleeIds: string[],
): Promise<void> {
  if (calleeIds.length === 0) return
  const taken: string[] = []
  try {
    const callerKey = ringCallerKey(orgId, callerId)
    const count = await redis.incrby(callerKey, calleeIds.length)
    if (count === calleeIds.length) await redis.pexpire(callerKey, 60_000)
    if (count > RING_CALLER_MAX_PER_MINUTE) {
      throw new CallError(429, "ring_rate_limited", "Too many rings; try again in a minute")
    }
    for (const u of calleeIds) {
      const ok = await redis.set(ringCalleeKey(callId, u), "1", "PX", RING_REPEAT_MS, "NX")
      if (ok !== "OK") {
        throw new CallError(429, "ring_rate_limited", "This person was just rung; try again soon")
      }
      taken.push(u)
    }
  } catch (err) {
    if (err instanceof CallError) {
      // Give back the callees this refused request took, so they stay ringable.
      if (taken.length > 0) {
        await redis.del(...taken.map((u) => ringCalleeKey(callId, u))).catch(() => 0)
      }
      throw err
    }
    log.warn({ err, callId }, "ring throttle unreadable; ring allowed")
  }
}

// ---------------------------------------------------------------------------
// Views.
// ---------------------------------------------------------------------------

export interface CallView {
  id: string
  threadId: string
  status: Call["status"]
  startedBy: string | null
  startedAt: string | null
  endedAt: string | null
  transcription: boolean
  transcriptionOffAt: string | null
}

export function callView(call: Call): CallView {
  return {
    id: call.id,
    threadId: call.threadId,
    status: call.status,
    startedBy: call.startedBy,
    startedAt: call.startedAt?.toISOString() ?? null,
    endedAt: call.endedAt?.toISOString() ?? null,
    transcription: call.transcription,
    transcriptionOffAt: call.transcriptionOffAt?.toISOString() ?? null,
  }
}

export interface JoinGrant {
  call: CallView
  token: string
  url: string
  identity: string
  serverNowMs: number
  /** Authenticates the closing `sendBeacon` to /api/call-beacon/leave (no bearer there). */
  leaveToken: string
}

// ---------------------------------------------------------------------------
// Thread facts.
// ---------------------------------------------------------------------------

interface ThreadHuman {
  userId: string
  name: string
  active: boolean
}

interface ThreadFacts {
  id: string
  type: string
  hidden: boolean
  humans: ThreadHuman[]
}

export async function loadThread(tx: PrivilegedDb, orgId: string, threadId: string) {
  const [thread] = await tx
    .select({ id: threads.id, type: threads.type, hidden: threads.hiddenFromList })
    .from(threads)
    .where(and(eq(threads.id, threadId), eq(threads.orgId, orgId)))
    .limit(1)
  if (!thread) return null
  const rows = await tx
    .select({ userId: threadParticipants.userId, name: users.name, status: users.status })
    .from(threadParticipants)
    .innerJoin(users, eq(users.id, threadParticipants.userId))
    .where(
      and(
        eq(threadParticipants.threadId, threadId),
        eq(threadParticipants.orgId, orgId),
        eq(threadParticipants.participantType, "user"),
        isNotNull(threadParticipants.userId),
        // A call is between the org's people: an external (portal) participant is never rung,
        // never a caller, and a system row is no person.
        eq(users.userType, "member"),
      ),
    )
  const humans: ThreadHuman[] = rows.map((r) => ({
    userId: r.userId as string,
    name: r.name ?? "",
    active: r.status === "active",
  }))
  return { ...thread, humans } satisfies ThreadFacts
}

/** The caller is an active human member of the thread, else 404 / 403. */
export function memberOf(thread: ThreadFacts | null, userId: string): ThreadHuman {
  if (!thread) throw new CallError(404, "thread_not_found", "Conversation not found")
  const me = thread.humans.find((h) => h.userId === userId)
  if (!me?.active) {
    throw new CallError(403, "not_thread_member", "Only people in this conversation can call")
  }
  return me
}

/** Who may call here (R1-P9): the other active humans, at least one. */
function othersToCall(thread: ThreadFacts, userId: string): ThreadHuman[] {
  if (!CALLABLE_THREAD_TYPES.has(thread.type) || thread.hidden) {
    throw new CallError(422, "call_not_allowed", "Calls are not available in this conversation")
  }
  const others = thread.humans.filter((h) => h.userId !== userId && h.active)
  if (others.length === 0) {
    throw new CallError(422, "no_one_to_call", "There is no one else in this conversation to call")
  }
  return others
}

export async function assertAvailable(deps: CallsDeps, orgId: string): Promise<CallsCapability> {
  const cap = await deps.capability(orgId)
  if (!cap.available) {
    throw new CallError(503, "calls_unavailable", `Calls are unavailable (${cap.reason})`)
  }
  return cap
}

export async function lockCall(
  tx: PrivilegedDb,
  orgId: string,
  callId: string,
): Promise<Call | null> {
  const [row] = await tx
    .select()
    .from(calls)
    .where(and(eq(calls.id, callId), eq(calls.orgId, orgId)))
    .for("update")
    .limit(1)
  return row ?? null
}

export function isLive(call: Call): boolean {
  return call.status === "ringing" || call.status === "active"
}

async function userName(tx: PrivilegedDb, userId: string | null): Promise<string> {
  if (!userId) return ""
  const [row] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId))
  return row?.name ?? ""
}

/** The callee's own live call, if they are in one (the "in another call" ring). */
async function liveCallOf(
  tx: PrivilegedDb,
  orgId: string,
  userId: string,
  except: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ id: calls.id })
    .from(callParticipants)
    .innerJoin(calls, eq(calls.id, callParticipants.callId))
    .where(
      and(
        eq(callParticipants.orgId, orgId),
        eq(callParticipants.userId, userId),
        isNotNull(callParticipants.joinedAt),
        isNull(callParticipants.leftAt),
        inArray(calls.status, ["ringing", "active"]),
        ne(calls.id, except),
      ),
    )
    .limit(1)
  return row?.id ?? null
}

// ---------------------------------------------------------------------------
// The call card (R1-H7) and the system lines.
// ---------------------------------------------------------------------------

async function findCard(tx: PrivilegedDb, call: Call): Promise<string | null> {
  const [row] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.threadId, call.threadId),
        eq(messages.orgId, call.orgId),
        eq(messages.authorType, "system"),
        drizzleSql`${messages.metadata}->>'type' = 'call'`,
        drizzleSql`${messages.metadata}->>'callId' = ${call.id}`,
      ),
    )
    .limit(1)
  return row?.id ?? null
}

/**
 * What the card says about the transcript once the call is over: `pending`
 * until the finaliser ran, then `available` (the transcript document exists;
 * only call members can open it, through the card's ids) or `off` with its reason.
 */
export type CardTranscript =
  | { transcript: "pending" }
  | { transcript: "available" }
  | {
      transcript: "off"
      transcriptOffReason: "transcription_off" | "knowledge_app_off" | "nothing_transcribed"
    }

export async function cardMetadata(
  tx: PrivilegedDb,
  call: Call,
  extra: Partial<CardTranscript> & { hasSummary?: boolean } = {},
): Promise<Record<string, unknown>> {
  const joined = await tx
    .selectDistinct({ userId: callParticipants.userId, out: isNotNull(callParticipants.leftAt) })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, call.id), isNotNull(callParticipants.joinedAt)))
  const ids = (rows: typeof joined) => [
    ...new Set(rows.map((j) => j.userId).filter((id): id is string => !!id)),
  ]
  // Who is in the call right now (a device still in, not left): the "Call in
  // progress" bar and the live card read this; none once the call ended.
  const inCallIds = isLive(call) ? ids(joined.filter((j) => !j.out)) : []
  const durationSec =
    call.startedAt && call.endedAt
      ? Math.max(0, Math.round((call.endedAt.getTime() - call.startedAt.getTime()) / 1000))
      : null
  return {
    type: "call",
    callId: call.id,
    status: call.status,
    startedBy: call.startedBy,
    startedAt: call.startedAt?.toISOString() ?? null,
    scheduledAt: call.scheduledAt?.toISOString() ?? null,
    endedAt: call.endedAt?.toISOString() ?? null,
    durationSec,
    participantIds: ids(joined),
    inCallIds,
    transcriptionOffAt: call.transcriptionOffAt?.toISOString() ?? null,
    // The finaliser sets these. The card links the call's documents (D64) and
    // never carries summary or transcript text itself (D16): an id opens
    // nothing for someone who was not in the call.
    hasSummary: false,
    transcriptDocumentId: call.documentId ?? null,
    summaryDocumentId: call.summaryDocumentId ?? null,
    transcript: call.transcription ? "pending" : "off",
    ...(call.transcription ? {} : { transcriptOffReason: "transcription_off" }),
    ...extra,
  }
}

export async function refreshCard(
  tx: PrivilegedDb,
  call: Call,
  actorUserId: string | null,
  extra: Partial<CardTranscript> & { hasSummary?: boolean } = {},
) {
  const messageId = await findCard(tx, call)
  if (!messageId) return
  const scheduled = call.status === "scheduled"
  const ended = !isLive(call) && !scheduled
  await updateThreadSystemMessage(tx, {
    orgId: call.orgId,
    threadId: call.threadId,
    messageId,
    actorUserId: actorUserId ?? call.startedBy ?? call.id,
    metadata: await cardMetadata(tx, call, extra),
    ...(ended
      ? {
          content: serverT("en", call.status === "failed" ? "calls.cardFailed" : "calls.cardEnded"),
        }
      : {}),
    // A scheduled call's card says when it is (a moved event moves it, m2).
    ...(scheduled && call.scheduledAt
      ? {
          content: serverT("en", "calls.cardScheduled", {
            caller: await userName(tx, call.startedBy),
            when: call.scheduledAt.toISOString(),
          }),
        }
      : {}),
  })
}

/** A live call's card after someone joined or left outside a request (media webhook). */
export async function refreshLiveCallCard(
  tx: PrivilegedDb,
  call: Call,
  actorUserId: string | null,
): Promise<void> {
  if (isLive(call)) await refreshCard(tx, call, actorUserId)
}

/** The finaliser's card update: the transcript's state and whether a summary exists. */
export async function refreshCallCard(
  tx: PrivilegedDb,
  call: Call,
  extra: CardTranscript & { hasSummary: boolean },
): Promise<void> {
  await refreshCard(tx, call, null, extra)
}

async function postRingLine(
  tx: PrivilegedDb,
  call: Call,
  kind: "missed" | "declined",
  calleeId: string,
) {
  const callerName = await userName(tx, call.startedBy)
  const calleeName = await userName(tx, calleeId)
  const content =
    kind === "missed"
      ? serverT("en", "calls.lineMissed", { caller: callerName })
      : serverT("en", "calls.lineDeclined", { callee: calleeName })
  await postThreadSystemMessage(tx, {
    orgId: call.orgId,
    threadId: call.threadId,
    actorUserId: kind === "missed" ? (call.startedBy ?? calleeId) : calleeId,
    authorName: kind === "missed" ? callerName : calleeName,
    content,
    metadata: {
      type: kind === "missed" ? "call_missed" : "call_declined",
      callId: call.id,
      callerId: call.startedBy,
      calleeId,
    },
  })
}

// ---------------------------------------------------------------------------
// Events (R1-H6): thread-scoped, `data.threadId` always, no summary.
// ---------------------------------------------------------------------------

function eventData(call: Call, extra: Record<string, unknown> = {}) {
  return {
    callId: call.id,
    threadId: call.threadId,
    status: call.status,
    startedBy: call.startedBy,
    transcription: call.transcription,
    transcriptionOffAt: call.transcriptionOffAt?.toISOString() ?? null,
    ...extra,
  }
}

export async function queueCallUpdated(
  tx: PrivilegedDb,
  call: Call,
  actorUserId: string | null,
  extra: Record<string, unknown>,
) {
  await tx.queueEvent({
    app: "kernel",
    entity: "call",
    action: "updated",
    entityId: call.id,
    orgId: call.orgId,
    actorId: actorUserId ?? undefined,
    actorType: actorUserId ? "user" : "system",
    data: eventData(call, extra),
  })
}

// ---------------------------------------------------------------------------
// Joining (the participant row and the tokens).
// ---------------------------------------------------------------------------

async function upsertParticipant(
  tx: PrivilegedDb,
  call: Call,
  userId: string,
  deviceId: string,
): Promise<string> {
  const identity = memberIdentity(userId, deviceId)
  await tx
    .insert(callParticipants)
    .values({
      orgId: call.orgId,
      callId: call.id,
      userId,
      identity,
      deviceId,
      // Not joined yet: a token is not a connection. The media server's
      // participant_joined webhook sets joined_at (webhook.ts), and only then
      // is this person a call member (D16, kernel.is_call_member) and their
      // device a source of transcript chunks (chunks.ts).
      joinedAt: null,
    })
    .onConflictDoUpdate({
      target: [callParticipants.callId, callParticipants.identity],
      // A rejoin from the same device: a fresh connection to come. joined_at
      // waits for its webhook again, so this identity becomes the user's most
      // recently joined one once it connects (D32: only that identity's chunks
      // are transcribed, so returning to the first device moves transcription
      // back to it).
      set: {
        joinedAt: null,
        leftAt: null,
        finalSeq: null,
      },
    })
  return identity
}

async function grant(
  deps: CallsDeps,
  call: Call,
  userId: string,
  identity: string,
  name: string,
): Promise<JoinGrant> {
  const config = deps.config()
  if (!config)
    throw new CallError(503, "calls_unavailable", "Calls are unavailable (not_configured)")
  const token = await mintCallToken(config, { callId: call.id, identity, userId, name })
  return {
    call: callView(call),
    token,
    url: config.publicUrl,
    identity,
    serverNowMs: deps.now(),
    leaveToken: mintLeaveToken(
      deps.leaveSecret,
      { orgId: call.orgId, userId, callId: call.id, identity },
      deps.now(),
    ),
  }
}

// ---------------------------------------------------------------------------
// Rings after commit.
// ---------------------------------------------------------------------------

interface RingOut {
  userId: string
  expiresAt: Date
  inCallId: string | null
}

async function fanOutRings(
  deps: CallsDeps,
  call: Call,
  caller: { id: string; name: string },
  rings: RingOut[],
): Promise<void> {
  await Promise.all(
    rings.map(async (ring) => {
      await sendRingFrames(deps.frames, {
        orgId: call.orgId,
        userId: ring.userId,
        callId: call.id,
        threadId: call.threadId,
        callerId: caller.id,
        callerName: caller.name,
        expiresAt: ring.expiresAt,
        inCallId: ring.inCallId,
      })
      try {
        await deps.scheduleRingExpiry({
          orgId: call.orgId,
          callId: call.id,
          userId: ring.userId,
          expiresAt: ring.expiresAt,
        })
      } catch (err) {
        // The stale-call sweep ends a call whose rings outlived it.
        log.error({ err, callId: call.id, userId: ring.userId }, "ring expiry not scheduled")
      }
      try {
        await deps.ringPush({
          orgId: call.orgId,
          userId: ring.userId,
          callId: call.id,
          threadId: call.threadId,
          callerName: caller.name,
          expiresAt: ring.expiresAt,
        })
      } catch (err) {
        log.error({ err, callId: call.id, userId: ring.userId }, "ring push failed")
      }
    }),
  )
}

async function insertRings(
  tx: PrivilegedDb,
  call: Call,
  userIds: string[],
  now: number,
): Promise<RingOut[]> {
  if (userIds.length === 0) return []
  const expiresAt = new Date(now + RING_TTL_MS)
  const rows = await tx
    .insert(callRings)
    .values(userIds.map((userId) => ({ callId: call.id, orgId: call.orgId, userId, expiresAt })))
    .onConflictDoUpdate({
      target: [callRings.callId, callRings.userId],
      // Ringing someone again ("Ring…" after a decline or a miss); a ring that
      // is still ringing keeps its deadline.
      set: { state: "ringing", expiresAt, answeredDevice: null, updatedAt: new Date() },
      setWhere: drizzleSql`${callRings.state} <> 'ringing'`,
    })
    .returning({ userId: callRings.userId, expiresAt: callRings.expiresAt })
  const out: RingOut[] = []
  for (const r of rows) {
    out.push({
      userId: r.userId,
      expiresAt: r.expiresAt,
      inCallId: await liveCallOf(tx, call.orgId, r.userId, call.id),
    })
  }
  return out
}

/** Stop the media room; best effort (an empty room closes by itself). */
async function closeRoom(deps: CallsDeps, callId: string): Promise<void> {
  try {
    await deps.liveKit()?.deleteRoom(callId)
  } catch (err) {
    log.warn({ err, callId }, "media room not deleted; it closes when empty")
  }
}

// ---------------------------------------------------------------------------
// Start.
// ---------------------------------------------------------------------------

export interface StartInput {
  orgId: string
  userId: string
  threadId: string
  deviceId: string
  /** Group threads: the members to ring (D24). Ignored in a 1:1. */
  ring?: string[]
}

/** A scheduled meeting can be joined from its thread this long before its start (S16, D26). */
export const SCHEDULED_JOIN_EARLY_MS = 15 * 60_000
/** ... and until this long after it, while no one has started it. */
export const SCHEDULED_JOIN_LATE_MS = 12 * 60 * 60_000

/**
 * The thread's scheduled call that is due now (from 15 minutes before its start to 12 hours
 * after), when no call is live on the thread: Call in the meeting's thread joins it, and the
 * first join starts it (activateScheduled). The nearest start wins.
 */
async function dueScheduledCallId(
  orgId: string,
  threadId: string,
  now: number,
): Promise<string | null> {
  const [row] = await withPrivilegedDb(orgId, "calls:start-scheduled", (tx) =>
    tx
      .select({ id: calls.id })
      .from(calls)
      .where(
        and(
          eq(calls.orgId, orgId),
          eq(calls.threadId, threadId),
          eq(calls.status, "scheduled"),
          drizzleSql`${calls.scheduledAt} <= ${new Date(now + SCHEDULED_JOIN_EARLY_MS).toISOString()}::timestamptz`,
          drizzleSql`${calls.scheduledAt} >= ${new Date(now - SCHEDULED_JOIN_LATE_MS).toISOString()}::timestamptz`,
          drizzleSql`NOT EXISTS (SELECT 1 FROM ${calls} live
            WHERE live.org_id = ${orgId} AND live.thread_id = ${threadId}
              AND live.status IN ('ringing', 'active'))`,
        ),
      )
      .orderBy(
        drizzleSql`abs(extract(epoch FROM ${calls.scheduledAt} - ${new Date(now).toISOString()}::timestamptz))`,
      )
      .limit(1),
  )
  return row?.id ?? null
}

export async function startCall(
  input: StartInput,
  deps: CallsDeps = callsDeps(),
): Promise<JoinGrant & { created: boolean }> {
  const cap = await assertAvailable(deps, input.orgId)
  const now = deps.now()
  // A meeting scheduled on this thread and due now: Call joins (and so starts) it.
  const due = await dueScheduledCallId(input.orgId, input.threadId, now)
  if (due) {
    const grant = await joinCall(
      { orgId: input.orgId, userId: input.userId, callId: due, deviceId: input.deviceId },
      deps,
    )
    return { ...grant, created: false }
  }
  const outcome = await withPrivilegedDb(input.orgId, "calls:start", async (tx) => {
    const thread = await loadThread(tx, input.orgId, input.threadId)
    const me = memberOf(thread, input.userId)
    const others = othersToCall(thread as ThreadFacts, input.userId)
    const group = others.length >= 2
    const id = randomUUID()
    const [created] = await tx
      .insert(calls)
      .values({
        id,
        orgId: input.orgId,
        threadId: input.threadId,
        room: id,
        startedBy: input.userId,
        startedAt: new Date(now),
        status: group ? "active" : "ringing",
        transcription: cap.transcription.available,
      })
      .onConflictDoNothing({
        target: calls.threadId,
        where: drizzleSql`status IN ('ringing', 'active')`,
      })
      .returning()
    if (!created) return { created: null, me }

    let toRing: string[]
    if (group) {
      const allowed = new Set(others.map((o) => o.userId))
      const asked = [...new Set(input.ring ?? [])]
      const bad = asked.filter((u) => !allowed.has(u))
      if (bad.length > 0) {
        throw new CallError(422, "not_ringable", "Only people in this conversation can be rung")
      }
      toRing = asked
    } else {
      toRing = others.map((o) => o.userId)
    }
    await upsertParticipant(tx, created, input.userId, input.deviceId)
    const rings = await insertRings(tx, created, toRing, now)
    await markRung(
      created.id,
      rings.map((r) => r.userId),
    )
    await postThreadSystemMessage(tx, {
      orgId: input.orgId,
      threadId: input.threadId,
      actorUserId: input.userId,
      authorName: me.name,
      content: serverT("en", "calls.cardStarted", { caller: me.name }),
      metadata: await cardMetadata(tx, created),
    })
    await tx.queueEvent({
      app: "kernel",
      entity: "call",
      action: "started",
      entityId: created.id,
      orgId: input.orgId,
      actorId: input.userId,
      actorType: "user",
      data: eventData(created, { rungUserIds: rings.map((r) => r.userId) }),
    })
    return { created, me, rings }
  })

  if (!outcome.created) {
    // Someone started this thread's call a moment earlier: this press joins it.
    const joined = await joinLiveCallOfThread(input, deps)
    return { ...joined, created: false }
  }
  const call = outcome.created
  try {
    const api = deps.liveKit()
    if (!api) throw new Error("media server not configured")
    await api.createRoom({
      name: call.id,
      maxParticipants: CALL_ROOM_MAX_PARTICIPANTS,
      emptyTimeoutSec: CALL_ROOM_EMPTY_TIMEOUT_SEC,
      // Late joiners read the transcription state from here on connect (S8).
      metadata: callRoomMetadata(call),
    })
  } catch (err) {
    log.error({ err, callId: call.id, orgId: input.orgId }, "media room not created; call failed")
    await endCallInternal(
      input.orgId,
      call.id,
      { status: "failed", actorUserId: input.userId },
      deps,
    )
    throw new CallError(503, "media_server_error", "The call could not be started")
  }
  await fanOutRings(deps, call, { id: input.userId, name: outcome.me.name }, outcome.rings ?? [])
  return {
    ...(await grant(
      deps,
      call,
      input.userId,
      memberIdentity(input.userId, input.deviceId),
      outcome.me.name,
    )),
    created: true,
  }
}

async function joinLiveCallOfThread(input: StartInput, deps: CallsDeps): Promise<JoinGrant> {
  const [live] = await withPrivilegedDb(input.orgId, "calls:start-existing", (tx) =>
    tx
      .select({ id: calls.id })
      .from(calls)
      .where(
        and(
          eq(calls.threadId, input.threadId),
          eq(calls.orgId, input.orgId),
          inArray(calls.status, ["ringing", "active"]),
        ),
      )
      .limit(1),
  )
  // The live call ended between our conflict and this read: start a fresh one.
  if (!live) return startCall(input, deps)
  return joinCall(
    { orgId: input.orgId, userId: input.userId, callId: live.id, deviceId: input.deviceId },
    deps,
  )
}

// ---------------------------------------------------------------------------
// Join, decline, ring, ring state.
// ---------------------------------------------------------------------------
// Scheduled calls (D26): the first join makes the call active.
// ---------------------------------------------------------------------------

/**
 * The media room of a scheduled call that just became active: created on its first join, as a
 * start creates it (`auto_create` is off). LiveKit's CreateRoom of an existing room is a no-op.
 */
export async function openRoomOfActivatedCall(deps: CallsDeps, call: Call): Promise<void> {
  try {
    const api = deps.liveKit()
    if (!api) throw new Error("media server not configured")
    await api.createRoom({
      name: call.id,
      maxParticipants: CALL_ROOM_MAX_PARTICIPANTS,
      emptyTimeoutSec: CALL_ROOM_EMPTY_TIMEOUT_SEC,
      // Late joiners read the transcription state from here on connect (S8).
      metadata: callRoomMetadata(call),
    })
  } catch (err) {
    log.error(
      { err, callId: call.id, orgId: call.orgId },
      "media room of a scheduled call not created",
    )
    throw new CallError(503, "media_server_error", "The call could not be started")
  }
}

/**
 * A locked scheduled call becomes active (started now, by the member who joined or by no one
 * for a guest). The thread may hold another live call already: then 409, nothing moves.
 */
export async function activateScheduled(
  tx: PrivilegedDb,
  call: Call,
  byUserId: string | null,
): Promise<Call> {
  if (call.status !== "scheduled") return call
  const [busy] = await tx
    .select({ id: calls.id })
    .from(calls)
    .where(
      and(
        eq(calls.threadId, call.threadId),
        eq(calls.orgId, call.orgId),
        drizzleSql`${calls.status} IN ('ringing', 'active')`,
      ),
    )
    .limit(1)
  if (busy) {
    throw new CallError(409, "call_busy", "Another call is going on in this conversation")
  }
  let active: Call | undefined
  try {
    ;[active] = await tx
      .update(calls)
      .set({
        status: "active",
        startedAt: drizzleSql`now()`,
        ...(byUserId
          ? { startedBy: drizzleSql`COALESCE(${calls.startedBy}, ${byUserId}::uuid)` }
          : {}),
      })
      .where(and(eq(calls.id, call.id), eq(calls.status, "scheduled"), isNull(calls.endedAt)))
      .returning()
  } catch (err) {
    // Two scheduled calls of one thread started at once (m8): the second one's start hits the
    // one-live-call index. Mapped and rethrown, so no caller keeps using the transaction.
    const code =
      (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code
    if (code === "23505") {
      throw new CallError(409, "call_busy", "Another call is going on in this conversation")
    }
    throw err
  }
  if (!active) return call
  await refreshCard(tx, active, byUserId)
  log.info({ orgId: call.orgId, callId: call.id }, "scheduled call started by its first join")
  return active
}

export interface CallActor {
  orgId: string
  userId: string
  callId: string
}

export async function joinCall(
  input: CallActor & { deviceId: string },
  deps: CallsDeps = callsDeps(),
): Promise<JoinGrant> {
  await assertAvailable(deps, input.orgId)
  const identity = memberIdentity(input.userId, input.deviceId)
  if (await deps.isDenied(input.callId, identity)) {
    throw new CallError(403, "removed_from_call", "You were removed from this call")
  }
  const outcome = await withPrivilegedDb(input.orgId, "calls:join", async (tx) => {
    const locked = await lockCall(tx, input.orgId, input.callId)
    if (!locked) throw new CallError(404, "call_not_found", "Call not found")
    const me = memberOf(await loadThread(tx, input.orgId, locked.threadId), input.userId)
    // D26: the first join of a scheduled call starts it.
    const call = await activateScheduled(tx, locked, input.userId)
    if (!isLive(call)) throw new CallError(409, "call_ended", "This call has ended")
    await upsertParticipant(tx, call, input.userId, input.deviceId)
    const answered = await tx
      .update(callRings)
      .set({ state: "answered", answeredDevice: input.deviceId, updatedAt: new Date() })
      .where(
        and(
          eq(callRings.callId, call.id),
          eq(callRings.userId, input.userId),
          eq(callRings.state, "ringing"),
        ),
      )
      .returning({ userId: callRings.userId })
    let current = call
    if (call.status === "ringing" && input.userId !== call.startedBy) {
      const [active] = await tx
        .update(calls)
        .set({ status: "active" })
        .where(eq(calls.id, call.id))
        .returning()
      current = active ?? call
    }
    // Every join: the card's "who is in the call" (inCallIds) follows it, and
    // one event names the identity, so this person's older device learns at
    // once that the newest one is transcribed now (D32).
    await refreshCard(tx, current, input.userId)
    await queueCallUpdated(tx, current, input.userId, {
      joinedUserId: input.userId,
      joinedIdentity: identity,
      joinedAtMs: deps.now(),
      ...(answered.length > 0 ? { answeredBy: input.userId } : {}),
    })
    return {
      call: current,
      me,
      answered: answered.length > 0,
      activated: locked.status === "scheduled" && current.status === "active",
    }
  })
  if (outcome.activated) await openRoomOfActivatedCall(deps, outcome.call)
  if (outcome.answered) {
    // Answered here: every other device of this person stops ringing (S2).
    await sendRingCancelFrames(deps.frames, {
      orgId: input.orgId,
      userId: input.userId,
      callId: input.callId,
      reason: "answered",
    })
  }
  return grant(deps, outcome.call, input.userId, identity, outcome.me.name)
}

export async function declineCall(
  input: CallActor,
  deps: CallsDeps = callsDeps(),
): Promise<{ declined: boolean; callEnded: boolean }> {
  const outcome = await withPrivilegedDb(input.orgId, "calls:decline", async (tx) => {
    const call = await lockCall(tx, input.orgId, input.callId)
    if (!call) throw new CallError(404, "call_not_found", "Call not found")
    memberOf(await loadThread(tx, input.orgId, call.threadId), input.userId)
    const won = await tx
      .update(callRings)
      .set({ state: "declined", updatedAt: new Date() })
      .where(
        and(
          eq(callRings.callId, call.id),
          eq(callRings.userId, input.userId),
          eq(callRings.state, "ringing"),
        ),
      )
      .returning({ userId: callRings.userId })
    if (won.length === 0) return { declined: false, callEnded: false }
    await postRingLine(tx, call, "declined", input.userId)
    const ended = await endIfNobodyAnswers(tx, call, "declined", input.userId)
    if (!ended) await queueCallUpdated(tx, call, input.userId, { declinedBy: input.userId })
    return { declined: true, callEnded: ended }
  })
  if (outcome.declined) {
    await sendRingCancelFrames(deps.frames, {
      orgId: input.orgId,
      userId: input.userId,
      callId: input.callId,
      reason: "declined",
    })
  }
  // Ended as declined: the same after-end work as every other end (the
  // finaliser, the orphan sweep of the caller's chunks, the denied list's
  // shorter life), S10.
  if (outcome.callEnded) await afterEnd(deps, input.orgId, input.callId, [])
  return outcome
}

/**
 * A 1:1 call still ringing whose last ring just stopped (declined or expired)
 * with nobody but the caller in it ends, as declined or missed.
 */
async function endIfNobodyAnswers(
  tx: PrivilegedDb,
  call: Call,
  status: "declined" | "missed",
  actorUserId: string | null,
): Promise<boolean> {
  if (call.status !== "ringing") return false
  const [stillRinging] = await tx
    .select({ userId: callRings.userId })
    .from(callRings)
    .where(and(eq(callRings.callId, call.id), eq(callRings.state, "ringing")))
    .limit(1)
  if (stillRinging) return false
  return (await endCallTx(tx, call, { status, actorUserId })).ended
}

export async function ringUsers(
  input: CallActor & { userIds: string[] },
  deps: CallsDeps = callsDeps(),
): Promise<{ rung: string[] }> {
  await assertAvailable(deps, input.orgId)
  const now = deps.now()
  const outcome = await withPrivilegedDb(input.orgId, "calls:ring", async (tx) => {
    const call = await lockCall(tx, input.orgId, input.callId)
    if (!call) throw new CallError(404, "call_not_found", "Call not found")
    const thread = await loadThread(tx, input.orgId, call.threadId)
    const me = memberOf(thread, input.userId)
    if (!isLive(call)) throw new CallError(409, "call_ended", "This call has ended")
    const [inCall] = await tx
      .select({ id: callParticipants.id })
      .from(callParticipants)
      .where(
        and(
          eq(callParticipants.callId, call.id),
          eq(callParticipants.userId, input.userId),
          isNotNull(callParticipants.joinedAt),
          isNull(callParticipants.leftAt),
        ),
      )
      .limit(1)
    if (!inCall) throw new CallError(403, "not_in_call", "Only people in the call can ring others")
    const allowed = new Set(
      (thread as ThreadFacts).humans
        .filter((h) => h.active && h.userId !== input.userId)
        .map((h) => h.userId),
    )
    const asked = [...new Set(input.userIds)]
    if (asked.some((u) => !allowed.has(u))) {
      throw new CallError(422, "not_ringable", "Only people in this conversation can be rung")
    }
    const present = await tx
      .select({ userId: callParticipants.userId })
      .from(callParticipants)
      .where(
        and(
          eq(callParticipants.callId, call.id),
          isNotNull(callParticipants.joinedAt),
          isNull(callParticipants.leftAt),
        ),
      )
    const here = new Set(present.map((p) => p.userId))
    const targets = asked.filter((u) => !here.has(u))
    // Only a re-ring moves a ring (one still ringing keeps its deadline), so
    // only those are throttled.
    const ringingNow = new Set(
      (
        await tx
          .select({ userId: callRings.userId })
          .from(callRings)
          .where(and(eq(callRings.callId, call.id), eq(callRings.state, "ringing")))
      ).map((r) => r.userId),
    )
    await takeRingAllowance(
      input.orgId,
      call.id,
      input.userId,
      targets.filter((u) => !ringingNow.has(u)),
    )
    const rings = await insertRings(tx, call, targets, now)
    if (rings.length > 0) {
      await queueCallUpdated(tx, call, input.userId, { rungUserIds: rings.map((r) => r.userId) })
    }
    return { call, me, rings }
  })
  await fanOutRings(deps, outcome.call, { id: input.userId, name: outcome.me.name }, outcome.rings)
  return { rung: outcome.rings.map((r) => r.userId) }
}

/** The caller's own ring of a call (the phone's 2 s poll while it rings, D18). */
export async function getMyRing(
  input: CallActor,
): Promise<{ state: CallRingState; expiresAt: string; callStatus: Call["status"] } | null> {
  return withPrivilegedDb(input.orgId, "calls:ring-state", async (tx) => {
    const [call] = await tx
      .select()
      .from(calls)
      .where(and(eq(calls.id, input.callId), eq(calls.orgId, input.orgId)))
      .limit(1)
    if (!call) throw new CallError(404, "call_not_found", "Call not found")
    memberOf(await loadThread(tx, input.orgId, call.threadId), input.userId)
    const [ring] = await tx
      .select({ state: callRings.state, expiresAt: callRings.expiresAt })
      .from(callRings)
      .where(and(eq(callRings.callId, call.id), eq(callRings.userId, input.userId)))
      .limit(1)
    if (!ring) return null
    return { state: ring.state, expiresAt: ring.expiresAt.toISOString(), callStatus: call.status }
  })
}

// ---------------------------------------------------------------------------
// Transcription off (R1-C7, S8).
// ---------------------------------------------------------------------------

export async function switchTranscriptionOff(
  input: CallActor,
  deps: CallsDeps = callsDeps(),
): Promise<CallView> {
  const outcome = await withPrivilegedDb(input.orgId, "calls:transcription-off", async (tx) => {
    const call = await lockCall(tx, input.orgId, input.callId)
    if (!call) throw new CallError(404, "call_not_found", "Call not found")
    memberOf(await loadThread(tx, input.orgId, call.threadId), input.userId)
    const [participant] = await tx
      .select({ id: callParticipants.id })
      .from(callParticipants)
      .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.userId, input.userId)))
      .limit(1)
    if (!participant) {
      throw new CallError(403, "not_in_call", "Only people in the call can change this")
    }
    // Set once: the first switch-off is the moment the transcript stops.
    const [changed] = await tx
      .update(calls)
      .set({ transcriptionOffAt: new Date() })
      .where(and(eq(calls.id, call.id), isNull(calls.transcriptionOffAt)))
      .returning()
    if (changed) {
      await queueCallUpdated(tx, changed, input.userId, { transcriptionOffBy: input.userId })
      return { call: changed, changed: true }
    }
    return { call, changed: false }
  })
  // After the commit: every device in the room hears it over its media
  // connection, a locked phone whose app socket sleeps included (S8).
  if (outcome.changed && outcome.call.transcriptionOffAt) {
    await announceTranscriptionOff(deps.liveKit(), {
      id: outcome.call.id,
      transcriptionOffAt: outcome.call.transcriptionOffAt,
    })
  }
  return callView(outcome.call)
}

/**
 * Transcription off for a call with no participant behind it: a demo
 * visitor's transcription reservation ran out (spec C2). Same once-only
 * moment as a participant's switch; the call itself goes on.
 */
export async function stopTranscriptionForCall(
  orgId: string,
  callId: string,
  deps: CallsDeps = callsDeps(),
): Promise<void> {
  const changed = await withPrivilegedDb(orgId, "calls:transcription-off-system", async (tx) => {
    const call = await lockCall(tx, orgId, callId)
    if (!call) return null
    const [row] = await tx
      .update(calls)
      .set({ transcriptionOffAt: new Date() })
      .where(and(eq(calls.id, call.id), isNull(calls.transcriptionOffAt)))
      .returning()
    if (row) {
      await queueCallUpdated(tx, row, null, { transcriptionOffReason: "reservation_exhausted" })
    }
    return row ?? null
  })
  if (changed?.transcriptionOffAt) {
    await announceTranscriptionOff(deps.liveKit(), {
      id: changed.id,
      transcriptionOffAt: changed.transcriptionOffAt,
    })
  }
}

// ---------------------------------------------------------------------------
// Leave and end.
// ---------------------------------------------------------------------------

export async function leaveCall(
  input: CallActor & { identity: string; finalSeq?: number | null },
  deps: CallsDeps = callsDeps(),
): Promise<{ left: boolean; callEnded: boolean }> {
  const outcome = await withPrivilegedDb(input.orgId, "calls:leave", async (tx) => {
    const call = await lockCall(tx, input.orgId, input.callId)
    if (!call) throw new CallError(404, "call_not_found", "Call not found")
    const left = await tx
      .update(callParticipants)
      .set({
        leftAt: drizzleSql`COALESCE(${callParticipants.leftAt}, now())`,
        // The first final this device announced stands (D17): a leave or a
        // beacon replayed later, or from an earlier session's leave token,
        // never moves it (the chunk path keeps the first the same way).
        ...(typeof input.finalSeq === "number"
          ? { finalSeq: drizzleSql`COALESCE(${callParticipants.finalSeq}, ${input.finalSeq})` }
          : {}),
      })
      .where(
        and(
          eq(callParticipants.callId, call.id),
          eq(callParticipants.userId, input.userId),
          eq(callParticipants.identity, input.identity),
        ),
      )
      .returning({ id: callParticipants.id })
    const none: string[] = []
    if (left.length === 0) return { left: false, callEnded: false, cancelled: none }
    if (!isLive(call)) return { left: true, callEnded: false, cancelled: none }
    const [remaining] = await tx
      .select({ id: callParticipants.id })
      .from(callParticipants)
      .where(
        and(
          eq(callParticipants.callId, call.id),
          isNotNull(callParticipants.joinedAt),
          isNull(callParticipants.leftAt),
        ),
      )
      .limit(1)
    // A 1:1 ends when either person is out on every device (CH-CALL-PANEL):
    // the one left is not kept alone in a live call.
    if (remaining && !(await oneToOneLeftBehind(tx, call, input.userId))) {
      await refreshCard(tx, call, input.userId)
      await queueCallUpdated(tx, call, input.userId, { leftUserId: input.userId })
      return { left: true, callEnded: false, cancelled: none }
    }
    // The last one out (or a 1:1 side out): the call ends (a 1:1 still
    // ringing ends as missed). Late chunks stay accepted inside D17's window
    // and the finaliser still waits for every final seq.
    const ended = await endCallTx(tx, call, { actorUserId: input.userId })
    return { left: true, callEnded: ended.ended, cancelled: ended.cancelled }
  })
  if (outcome.callEnded) await afterEnd(deps, input.orgId, input.callId, outcome.cancelled)
  return { left: outcome.left, callEnded: outcome.callEnded }
}

/** The person who started the call ends it for everyone (or cancels it while it rings). */
export async function endCall(
  input: CallActor,
  deps: CallsDeps = callsDeps(),
): Promise<{ ended: boolean }> {
  const outcome = await withPrivilegedDb(input.orgId, "calls:end", async (tx) => {
    const call = await lockCall(tx, input.orgId, input.callId)
    if (!call) throw new CallError(404, "call_not_found", "Call not found")
    memberOf(await loadThread(tx, input.orgId, call.threadId), input.userId)
    if (call.startedBy !== input.userId) {
      throw new CallError(
        403,
        "not_call_starter",
        "Only the person who started the call can end it",
      )
    }
    return endCallTx(tx, call, { actorUserId: input.userId })
  })
  if (outcome.ended) await afterEnd(deps, input.orgId, input.callId, outcome.cancelled)
  return { ended: outcome.ended }
}

/** End a call outside a request (media room lost, sweep, failed start). */
export async function endCallInternal(
  orgId: string,
  callId: string,
  opts: { status?: "ended" | "failed" | "missed"; actorUserId?: string | null },
  deps: CallsDeps = callsDeps(),
): Promise<boolean> {
  const outcome = await withPrivilegedDb(orgId, "calls:end-internal", async (tx) => {
    const call = await lockCall(tx, orgId, callId)
    if (!call) return { ended: false, cancelled: [] as string[] }
    return endCallTx(tx, call, { status: opts.status, actorUserId: opts.actorUserId ?? null })
  })
  if (outcome.ended) await afterEnd(deps, orgId, callId, outcome.cancelled)
  return outcome.ended
}

export async function afterEnd(
  deps: CallsDeps,
  orgId: string,
  callId: string,
  cancelled: string[],
) {
  try {
    await redis.expire(deniedKey(callId), DENIED_AFTER_END_TTL_SEC)
  } catch (err) {
    log.warn({ err, callId }, "denied list expiry not shortened; it expires on its own")
  }
  await Promise.all(
    cancelled.map((userId) =>
      sendRingCancelFrames(deps.frames, { orgId, userId, callId, reason: "cancelled" }),
    ),
  )
  await closeRoom(deps, callId)
  try {
    await deps.afterCallEnded(orgId, callId)
  } catch (err) {
    // The minute finalise sweep picks the call up anyway.
    log.warn({ err, callId }, "call finaliser not scheduled; the sweep will run it")
  }
}

/**
 * End a locked call, once (an ended call never moves again). Rings still
 * ringing are cancelled by compare-and-set, each with its "Missed call" line;
 * participants still in are marked out; the card shows the outcome; one
 * `call:ended`. Status: `failed` when asked, `missed` / `declined` for a 1:1
 * nobody answered, else `ended`.
 */
export async function endCallTx(
  tx: PrivilegedDb,
  call: Call,
  opts: { status?: "ended" | "failed" | "missed" | "declined"; actorUserId: string | null },
): Promise<{ ended: boolean; cancelled: string[] }> {
  if (!isLive(call)) return { ended: false, cancelled: [] }
  const cancelledRows = await tx
    .update(callRings)
    .set({ state: "cancelled", updatedAt: new Date() })
    .where(and(eq(callRings.callId, call.id), eq(callRings.state, "ringing")))
    .returning({ userId: callRings.userId })
  for (const r of cancelledRows) await postRingLine(tx, call, "missed", r.userId)
  const status =
    opts.status === "failed"
      ? "failed"
      : call.status === "ringing"
        ? opts.status === "declined"
          ? "declined"
          : "missed"
        : "ended"
  const [ended] = await tx
    .update(calls)
    .set({ status, endedAt: new Date() })
    .where(and(eq(calls.id, call.id), inArray(calls.status, ["ringing", "active"])))
    .returning()
  if (!ended) return { ended: false, cancelled: [] }
  await tx
    .update(callParticipants)
    .set({ leftAt: drizzleSql`COALESCE(${callParticipants.leftAt}, now())` })
    .where(and(eq(callParticipants.callId, call.id), isNull(callParticipants.leftAt)))
  await refreshCard(tx, ended, opts.actorUserId)
  await tx.queueEvent({
    app: "kernel",
    entity: "call",
    action: "ended",
    entityId: ended.id,
    orgId: ended.orgId,
    actorId: opts.actorUserId ?? undefined,
    actorType: opts.actorUserId ? "user" : "system",
    data: eventData(ended, { endedAt: ended.endedAt?.toISOString() ?? null }),
  })
  return { ended: true, cancelled: cancelledRows.map((r) => r.userId) }
}

// ---------------------------------------------------------------------------
// Ring expiry (the delayed `call-ring-expiry` job, D18).
// ---------------------------------------------------------------------------

export async function expireRing(
  input: { orgId: string; callId: string; userId: string },
  deps: CallsDeps = callsDeps(),
): Promise<{ expired: boolean; callEnded: boolean }> {
  const outcome = await withPrivilegedDb(input.orgId, "calls:ring-expiry", async (tx) => {
    const call = await lockCall(tx, input.orgId, input.callId)
    if (!call) return { expired: false, callEnded: false }
    const won = await tx
      .update(callRings)
      .set({ state: "expired", updatedAt: new Date() })
      .where(
        and(
          eq(callRings.callId, call.id),
          eq(callRings.userId, input.userId),
          eq(callRings.state, "ringing"),
          drizzleSql`${callRings.expiresAt} <= now() + ${EXPIRY_TOLERANCE}`,
        ),
      )
      .returning({ userId: callRings.userId })
    if (won.length === 0) return { expired: false, callEnded: false }
    await postRingLine(tx, call, "missed", input.userId)
    const ended = await endIfNobodyAnswers(tx, call, "missed", null)
    if (!ended) await queueCallUpdated(tx, call, null, { expiredUserId: input.userId })
    return { expired: true, callEnded: ended }
  })
  if (outcome.expired) {
    await sendRingCancelFrames(deps.frames, {
      orgId: input.orgId,
      userId: input.userId,
      callId: input.callId,
      reason: "expired",
    })
  }
  // Ended as missed: the finaliser and the orphan sweep, as for any end (S10).
  if (outcome.callEnded) await afterEnd(deps, input.orgId, input.callId, [])
  return outcome
}

// ---------------------------------------------------------------------------
// Membership reads for routes.
// ---------------------------------------------------------------------------

/** The call, for a member of its thread (404 otherwise: never confirm it exists). */
export async function readCallForMember(input: CallActor): Promise<CallView> {
  return withPrivilegedDb(input.orgId, "calls:read", async (tx) => {
    const [call] = await tx
      .select()
      .from(calls)
      .where(and(eq(calls.id, input.callId), eq(calls.orgId, input.orgId)))
      .limit(1)
    if (!call) throw new CallError(404, "call_not_found", "Call not found")
    const thread = await loadThread(tx, input.orgId, call.threadId)
    if (!thread?.humans.some((h) => h.userId === input.userId && h.active)) {
      throw new CallError(404, "call_not_found", "Call not found")
    }
    return callView(call)
  })
}
