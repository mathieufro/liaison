// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Call chunks: ingest, transcription worker, re-enqueue sweep (spec C3
// "Chunks" and "Transcription worker"; D17, D21, D32; S9, S10, S27, S28, S30).
//
// INGEST (`ingestChunk`, POST /api/calls/:id/chunks). One participant's ~30 s
// of their own microphone, its raw bytes as the body (2 MB at most, the
// route's own body limit in app.ts). Refused, before anything is stored or
// sent to a model:
//   400  headers missing or malformed;
//   415  a container other than WebM or MP4 (D21);
//   413  a body over CALL_CHUNK_MAX_BYTES;
//   403  the caller is not a participant of this call (a member identity that
//        never joined, a thread member who left the thread, a removed identity,
//        a guest session bound to another room);
//   409  one user on two devices: only their most recently joined identity is
//        transcribed (D32, `transcribing_on_other_device`);
//   409  outside the participant's window (D17): captured before the call or
//        more than 5 min from server time, at or after their `left_at` or the
//        call's `transcription_off_at`, a seq past the final seq they gave, or
//        more than 2 min after they left;
//   429  more than CHUNK_RATE_BURST chunks within CHUNK_RATE_WINDOW_SECONDS per identity;
//   422  empty, or longer than 45 s by its container (or by its bytes).
// An accepted chunk is idempotent per (call, identity, seq): a repeat answers
// 200 and stores no second object. The ORDER is row (`pending`) -> object ->
// job, so a crash leaves at worst a pending row: the minute sweep re-enqueues
// pending rows older than 2 min whose object exists, and a client's retry of
// the same seq writes the missing object under the same key.
//
// WORKER (`transcribeCallChunk`, kernel job `call-chunk-transcribe`, the calls
// lane: its own queue and slots, CALLS_TRANSCRIBE_CONCURRENCY). The voice
// layer's `transcribeChunk` (purpose `call`: one model, each request cut off at
// CALLS_CHUNK_TIMEOUT_MS, and a slow or failed one gets ONE backup request,
// D63; once the call has ended a settled chunk runs the finaliser at once,
// S11). Up to CHUNK_MAX_ATTEMPTS
// attempts, counted on the row: a passing failure (provider down, rate limited) is retried, then the chunk is
// `failed` (the transcript shows "[inaudible]" there). A demo visitor whose
// transcription reservation is spent switches transcription off for the call
// (spec C2). The object is deleted once the chunk is `done` or `failed`: after
// the call only text remains (S10; the finaliser and the orphan sweep purge
// whatever is left under the call's prefix).
//
// Every write is on the privileged pool (call_chunks has no request-role
// write policy, migration 0365); the org is the caller's session org, or the
// org of the row a job or sweep was handed.
import { type TranscribeAudioType, transcribeAudioTypeOf } from "@liaison/shared"
import { and, sql as drizzleSql, eq, isNotNull, lt } from "drizzle-orm"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import {
  type Call,
  callChunks,
  callParticipants,
  calls,
  clientActions,
  threadParticipants,
  users,
} from "~/db/schema/kernel"
import { env } from "~/lib/env"
import { rootLogger } from "~/lib/logger"
import { redis } from "~/lib/redis"
import { checkRateLimit } from "~/middleware/rate-limiter"
import { CALL_CHUNK_MAX_BYTES } from "~/modules/calls/native-contract"
import { CallError, isIdentityDenied, stopTranscriptionForCall } from "~/modules/calls/service"
import { memberIdentity } from "~/modules/calls/tokens"
import { sweepSkippingMoving } from "~/modules/org/transfer-state/skip-moving"
import { containerDurationSeconds, minimumSecondsOf } from "~/modules/voice/audio-duration"
import {
  CALL_CHUNK_AUDIO_TYPES,
  CALL_CHUNK_MAX_SECONDS,
  type CallChunkAudioType,
  type ChunkBackup,
  type ChunkTranscript,
  TranscribeError,
  transcribeChunk,
} from "~/modules/voice/transcribe-service"

const log = rootLogger.child({ module: "calls-chunks" })

/** The largest chunk body (D21): ~30 s of Opus or AAC is far below it. */
export { CALL_CHUNK_MAX_BYTES }
/** Chunks per identity per window (D21: one per 10 s, burst 3). */
export const CHUNK_RATE_BURST = 3
export const CHUNK_RATE_WINDOW_SECONDS = 10
/** How far a chunk's capture time may sit from the call window and the server clock. */
export const CHUNK_CLOCK_TOLERANCE_MS = 5 * 60_000
/** A participant who left without a final seq: their window closes this long after (D17). */
export const CHUNK_LATE_WINDOW_MS = 2 * 60_000
/** Attempts per chunk before it is `failed`. */
export const CHUNK_MAX_ATTEMPTS = 3
/** A pending row this old whose object exists is re-enqueued by the sweep. */
export const CHUNK_SWEEP_AGE_MS = 2 * 60_000

// ---------------------------------------------------------------------------
// Boundaries (object store, transcription, the job queue), swappable in tests.
// ---------------------------------------------------------------------------

/** The chunk's job: which row to transcribe. */
export interface ChunkJob {
  orgId: string
  callId: string
  participantKey: string
  seq: number
}

export interface ChunkStore {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>
  /** The object's bytes, or null when there is none. */
  get(key: string): Promise<Uint8Array | null>
  exists(key: string): Promise<boolean>
  delete(key: string): Promise<void>
}

export interface ChunkDeps {
  store: ChunkStore
  transcribe: (input: Parameters<typeof transcribeChunk>[0]) => Promise<ChunkTranscript>
  enqueue: (job: ChunkJob) => Promise<void>
  /** Transcription off for the whole call (a visitor's reservation is spent). */
  stopTranscription: (orgId: string, callId: string) => Promise<void>
  /** Has the call ended (the finaliser now waits on its chunks)? */
  callEnded: (orgId: string, callId: string) => Promise<boolean>
  /** Run the finaliser now (finalise.ts `kickFinalise`); `key` names this kick. */
  kickFinalise: (orgId: string, callId: string, key: string) => Promise<void>
  /** A slow chunk gets a backup request after this long; 0: never (ChunkBackup). */
  backupAfterMs: number
  /** Each upstream request of a chunk is cut off after this long (CALLS_CHUNK_TIMEOUT_MS). */
  upstreamTimeoutMs: number
  now: () => number
}

function isMissingObject(err: unknown): boolean {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } } | null
  return e?.name === "NoSuchKey" || e?.name === "NotFound" || e?.$metadata?.httpStatusCode === 404
}

const objectStore: ChunkStore = {
  put: async (key, body, contentType) => {
    const { putObject } = await import("~/infra/storage/object-storage")
    await putObject({ key, body, contentType })
  },
  get: async (key) => {
    const { getObjectBuffer } = await import("~/infra/storage/object-storage")
    try {
      return new Uint8Array(
        await getObjectBuffer(key, undefined, { maxBytes: CALL_CHUNK_MAX_BYTES }),
      )
    } catch (err) {
      if (isMissingObject(err)) return null
      throw err
    }
  },
  exists: async (key) => {
    const { headObject } = await import("~/infra/storage/object-storage")
    try {
      await headObject(key)
      return true
    } catch (err) {
      if (isMissingObject(err)) return false
      throw err
    }
  },
  delete: async (key) => {
    const { deleteObject } = await import("~/infra/storage/object-storage")
    await deleteObject(key)
  },
}

export const defaultChunkDeps: ChunkDeps = {
  store: objectStore,
  transcribe: (input) => transcribeChunk(input),
  enqueue: async (job) => {
    const { enqueueAppJob } = await import("~/infra/jobs/jobs")
    await enqueueAppJob("kernel", "call-chunk-transcribe", job, {
      jobId: chunkJobId(job),
      attempts: CHUNK_MAX_ATTEMPTS,
      backoff: { type: "exponential", delay: 5_000 },
    })
  },
  stopTranscription: stopTranscriptionForCall,
  callEnded: async (orgId, callId) => {
    const [row] = await withPrivilegedDb(orgId, "calls:chunk-call-ended", (tx) =>
      tx
        .select({ endedAt: calls.endedAt })
        .from(calls)
        .where(and(eq(calls.id, callId), eq(calls.orgId, orgId)))
        .limit(1),
    )
    return !!row?.endedAt
  },
  kickFinalise: async (orgId, callId, key) => {
    const { kickFinalise } = await import("~/modules/calls/finalise")
    await kickFinalise({ orgId, callId }, key)
  },
  get backupAfterMs() {
    return env.CALLS_CHUNK_BACKUP_AFTER_MS
  },
  get upstreamTimeoutMs() {
    return env.CALLS_CHUNK_TIMEOUT_MS
  },
  now: () => Date.now(),
}

let depsOverride: Partial<ChunkDeps> | null = null

export function chunkDeps(): ChunkDeps {
  return depsOverride ? { ...defaultChunkDeps, ...depsOverride } : defaultChunkDeps
}

export const CallChunksTestAccess = {
  set(overrides: Partial<ChunkDeps> | null): void {
    depsOverride = overrides
  },
}

const chunkJobId = (job: ChunkJob) => `call-chunk:${job.callId}:${job.participantKey}:${job.seq}`

// ---------------------------------------------------------------------------
// Object keys. Everything of a call sits under `orgs/<org>/calls/<call>/`, the
// prefix the finaliser and the orphan sweep purge (S10).
// ---------------------------------------------------------------------------

const EXTENSION: Record<CallChunkAudioType, string> = { "audio/webm": "webm", "audio/mp4": "mp4" }
const TYPE_OF_EXTENSION: Record<string, CallChunkAudioType> = {
  webm: "audio/webm",
  mp4: "audio/mp4",
}

/** `orgs/<org>/calls/<call>/` (the call's whole prefix). */
export function callObjectPrefix(orgId: string, callId: string): string {
  return `orgs/${orgId}/calls/${callId}/`
}

/** One chunk's key: the identity's `:` becomes `_` (a folder name), the seq names the file. */
export function chunkObjectKey(
  orgId: string,
  callId: string,
  participantKey: string,
  seq: number,
  contentType: CallChunkAudioType,
): string {
  return `${callObjectPrefix(orgId, callId)}${participantKey.replaceAll(":", "_")}/${seq}.${EXTENSION[contentType]}`
}

function contentTypeOfKey(key: string): CallChunkAudioType | null {
  return TYPE_OF_EXTENSION[key.slice(key.lastIndexOf(".") + 1)] ?? null
}

// ---------------------------------------------------------------------------
// Ingest.
// ---------------------------------------------------------------------------

/** Who posts a chunk: a member's session, or a guest's room-bound session (D22). */
export type ChunkCaller =
  | { kind: "member"; userId: string; deviceId: string }
  /** A guest's room-bound session (guest-session.ts, guest-routes.ts). */
  | { kind: "guest"; clientActionId: string; callId: string }

export interface ChunkHeaders {
  seq: number
  capturedAtMs: number
  durationMs: number
  final: boolean
}

const INT = /^\d{1,15}$/

/** The chunk headers (spec C3), or a 400. */
export function parseChunkHeaders(get: (name: string) => string | undefined): ChunkHeaders {
  const seq = get("x-call-seq")
  const captured = get("x-call-captured-at")
  const duration = get("x-call-duration-ms")
  const final = get("x-call-final")
  if (
    !seq ||
    !INT.test(seq) ||
    !captured ||
    !INT.test(captured) ||
    !duration ||
    !INT.test(duration)
  ) {
    throw new CallError(
      400,
      "bad_chunk_headers",
      "x-call-seq, x-call-captured-at and x-call-duration-ms must be whole numbers",
    )
  }
  const n = Number(seq)
  if (n > 2_147_483_647) throw new CallError(400, "bad_chunk_headers", "x-call-seq is too large")
  if (
    final !== undefined &&
    final !== "1" &&
    final !== "true" &&
    final !== "0" &&
    final !== "false"
  ) {
    throw new CallError(400, "bad_chunk_headers", "x-call-final must be 1 or 0")
  }
  return {
    seq: n,
    capturedAtMs: Number(captured),
    durationMs: Number(duration),
    final: final === "1" || final === "true",
  }
}

/** The chunk's container, or a 415 (D21: WebM/Opus and MP4 only). */
export function chunkContentType(header: string | undefined): CallChunkAudioType {
  const base: TranscribeAudioType | null = transcribeAudioTypeOf(header)
  const accepted = (CALL_CHUNK_AUDIO_TYPES as readonly string[]).includes(base ?? "")
  if (!base || !accepted) {
    throw new CallError(415, "unsupported_format", "A call chunk is audio/webm or audio/mp4")
  }
  return base as CallChunkAudioType
}

export interface IngestInput {
  orgId: string
  callId: string
  caller: ChunkCaller
  headers: ChunkHeaders
  contentType: CallChunkAudioType
  audio: Uint8Array
}

export interface IngestResult {
  seq: number
  /** False when this seq was already stored (an idempotent repeat). */
  stored: boolean
}

interface ParticipantRow {
  identity: string
  userId: string | null
  clientActionId: string | null
  joinedAt: Date | null
  leftAt: Date | null
  finalSeq: number | null
}

const outside = (message: string) => new CallError(409, "outside_window", message)

/**
 * The caller's participant row in this call, checked: a member identity that
 * joined, whose user is still an active member of the call's thread, and is
 * their most recently joined identity (D32); a guest bound to this room.
 */
async function authorizeCaller(
  tx: Parameters<Parameters<typeof withPrivilegedDb>[2]>[0],
  call: Call,
  caller: ChunkCaller,
): Promise<ParticipantRow> {
  const notInCall = () => new CallError(403, "not_in_call", "You are not in this call")
  if (caller.kind === "guest") {
    if (caller.callId !== call.id) throw notInCall()
    const identity = `guest:${caller.clientActionId}`
    const [row] = await tx
      .select()
      .from(callParticipants)
      .where(
        and(
          eq(callParticipants.callId, call.id),
          eq(callParticipants.identity, identity),
          eq(callParticipants.clientActionId, caller.clientActionId),
          isNotNull(callParticipants.joinedAt),
        ),
      )
      .limit(1)
    if (!row) throw notInCall()
    return row
  }

  const [member] = await tx
    .select({ status: users.status })
    .from(threadParticipants)
    .innerJoin(users, eq(users.id, threadParticipants.userId))
    .where(
      and(
        eq(threadParticipants.threadId, call.threadId),
        eq(threadParticipants.orgId, call.orgId),
        eq(threadParticipants.userId, caller.userId),
        eq(threadParticipants.participantType, "user"),
      ),
    )
    .limit(1)
  if (member?.status !== "active") throw notInCall()

  // Every identity of this user that joined, newest join first.
  const mine = await tx
    .select()
    .from(callParticipants)
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.userId, caller.userId),
        isNotNull(callParticipants.joinedAt),
      ),
    )
    .orderBy(drizzleSql`${callParticipants.joinedAt} DESC, ${callParticipants.identity} DESC`)
  const identity = memberIdentity(caller.userId, caller.deviceId)
  const row = mine.find((p) => p.identity === identity)
  if (!row) throw notInCall()
  // D32: one user on two devices is transcribed from the device they joined on last.
  if (mine[0]?.identity !== identity) {
    throw new CallError(409, "transcribing_on_other_device", "Transcribing on your other device")
  }
  return row
}

/**
 * A leave reported by the media server is in whole seconds (webhook.ts), so
 * `left_at` can sit up to a second before the real leave: a chunk the device
 * started in that second (its final one) is still part of the call (S11).
 */
export const LEAVE_SLACK_MS = 2_000

/** The chunk was started after its participant left (beyond LEAVE_SLACK_MS). */
export function capturedAfterLeaving(capturedAtMs: number, leftAt: Date): boolean {
  return capturedAtMs >= leftAt.getTime() + LEAVE_SLACK_MS
}

/** D17 and the clock bounds: the chunk belongs to this participant's part of the call. */
function assertInWindow(call: Call, p: ParticipantRow, h: ChunkHeaders, now: number): void {
  if (!call.transcription) {
    throw new CallError(409, "transcription_off", "This call is not being transcribed")
  }
  const start = (call.startedAt ?? call.createdAt).getTime()
  if (
    h.capturedAtMs < start - CHUNK_CLOCK_TOLERANCE_MS ||
    h.capturedAtMs > now + CHUNK_CLOCK_TOLERANCE_MS
  ) {
    throw outside("This chunk was not captured during the call")
  }
  if (call.transcriptionOffAt && h.capturedAtMs >= call.transcriptionOffAt.getTime()) {
    throw new CallError(
      409,
      "transcription_off",
      "Transcription was switched off before this chunk",
    )
  }
  if (p.finalSeq !== null && h.seq > p.finalSeq) {
    throw outside("This chunk comes after the last one the device announced")
  }
  if (p.leftAt) {
    if (capturedAfterLeaving(h.capturedAtMs, p.leftAt)) {
      throw outside("This chunk was captured after leaving the call")
    }
    if (now > p.leftAt.getTime() + CHUNK_LATE_WINDOW_MS) {
      throw outside("Chunks are accepted up to 2 minutes after leaving")
    }
  }
}

/** The chunk's length is within the 45 s bound by its header and its container (or bytes). */
function assertDuration(h: ChunkHeaders, audio: Uint8Array, contentType: CallChunkAudioType): void {
  if (audio.byteLength === 0) throw new CallError(422, "empty_chunk", "The chunk is empty")
  const seconds = containerDurationSeconds(audio, contentType) ?? minimumSecondsOf(audio.byteLength)
  if (h.durationMs > CALL_CHUNK_MAX_SECONDS * 1000 || seconds > CALL_CHUNK_MAX_SECONDS) {
    throw new CallError(
      422,
      "chunk_too_long",
      `A call chunk is at most ${CALL_CHUNK_MAX_SECONDS} seconds`,
    )
  }
}

async function underRateLimit(identity: string): Promise<void> {
  const limited = await checkRateLimit(redis, [
    {
      identifier: `call-chunks:${identity}`,
      limit: CHUNK_RATE_BURST,
      windowSeconds: CHUNK_RATE_WINDOW_SECONDS,
    },
  ])
  if (!limited.allowed) {
    throw new CallError(429, "rate_limited", "Too many chunks; slow down")
  }
}

export async function ingestChunk(
  input: IngestInput,
  deps: ChunkDeps = chunkDeps(),
): Promise<IngestResult> {
  const { orgId, callId, headers: h } = input
  if (input.audio.byteLength > CALL_CHUNK_MAX_BYTES) {
    throw new CallError(413, "too_large", "A call chunk is at most 2 MB")
  }

  // 1. Who: a participant of this call, the user's newest identity (D32).
  const checked = await withPrivilegedDb(orgId, "calls:chunk-authorize", async (tx) => {
    const [call] = await tx
      .select()
      .from(calls)
      .where(and(eq(calls.id, callId), eq(calls.orgId, orgId)))
      .limit(1)
    if (!call) throw new CallError(404, "call_not_found", "Call not found")
    // Once the document holds the words, the chunks' text is gone for good
    // (finalise.ts): a chunk now would put text back that nothing ever clears.
    if (call.finalisedAt) {
      throw new CallError(409, "call_finalised", "This call's transcript is already written")
    }
    const participant = await authorizeCaller(tx, call, input.caller)
    const [existing] = await tx
      .select({ status: callChunks.status, objectKey: callChunks.objectKey })
      .from(callChunks)
      .where(
        and(
          eq(callChunks.callId, callId),
          eq(callChunks.participantKey, participant.identity),
          eq(callChunks.seq, h.seq),
        ),
      )
      .limit(1)
    return { call, participant, existing: existing ?? null }
  })
  const { call, participant } = checked
  const identity = participant.identity
  if (await isIdentityDenied(callId, identity)) {
    throw new CallError(403, "removed_from_call", "You were removed from this call")
  }

  // 2. A repeat of a stored seq: 200, no second object (R1-C8). A pending row
  //    whose object never landed (the first upload died between row and
  //    object) gets it now, under the same key.
  if (checked.existing) {
    if (
      checked.existing.status === "pending" &&
      !(await deps.store.exists(checked.existing.objectKey))
    ) {
      await deps.store.put(checked.existing.objectKey, input.audio, input.contentType)
      await deps.enqueue({ orgId, callId, participantKey: identity, seq: h.seq })
    }
    return { seq: h.seq, stored: false }
  }

  // 3. When, how often, how long.
  assertInWindow(call, participant, h, deps.now())
  await underRateLimit(identity)
  assertDuration(h, input.audio, input.contentType)

  // 4. Row, then object, then job.
  const objectKey = chunkObjectKey(orgId, callId, identity, h.seq, input.contentType)
  const inserted = await withPrivilegedDb(orgId, "calls:chunk-insert", async (tx) => {
    const rows = await tx
      .insert(callChunks)
      .values({
        orgId,
        callId,
        participantKey: identity,
        seq: h.seq,
        capturedAtMs: h.capturedAtMs,
        durationMs: h.durationMs,
        objectKey,
      })
      .onConflictDoNothing()
      .returning({ seq: callChunks.seq })
    if (rows.length > 0 && h.final) {
      // The device says this is its last chunk (D17): later seqs are refused.
      await tx
        .update(callParticipants)
        .set({ finalSeq: drizzleSql`COALESCE(${callParticipants.finalSeq}, ${h.seq})` })
        .where(and(eq(callParticipants.callId, callId), eq(callParticipants.identity, identity)))
    }
    return rows.length > 0
  })
  if (!inserted) return { seq: h.seq, stored: false }
  await deps.store.put(objectKey, input.audio, input.contentType)
  await deps.enqueue({ orgId, callId, participantKey: identity, seq: h.seq })
  return { seq: h.seq, stored: true }
}

// ---------------------------------------------------------------------------
// The worker.
// ---------------------------------------------------------------------------

/** A failure worth another attempt: the provider or the network, not the chunk itself. */
function isPassing(err: unknown): boolean {
  if (err instanceof TranscribeError) return err.status === 429 || err.status >= 500
  return true
}

export type ChunkOutcome = "done" | "failed" | "retry" | "skipped"

async function settle(
  job: ChunkJob,
  objectKey: string,
  status: "done" | "failed",
  text: string | null,
  deps: ChunkDeps,
): Promise<void> {
  await withPrivilegedDb(job.orgId, "calls:chunk-settle", (tx) =>
    tx
      .update(callChunks)
      .set({ status, text })
      .where(
        and(
          eq(callChunks.orgId, job.orgId),
          eq(callChunks.callId, job.callId),
          eq(callChunks.participantKey, job.participantKey),
          eq(callChunks.seq, job.seq),
          eq(callChunks.status, "pending"),
        ),
      ),
  )
  try {
    await deps.store.delete(objectKey)
  } catch (err) {
    // The finaliser's purge and the orphan sweep delete what is left (S10).
    log.warn({ err, callId: job.callId }, "call chunk object not deleted")
  }
  await afterChunkSettled(job, deps)
}

/**
 * A chunk of an ended call settled: the finaliser may be waiting on it alone,
 * so it runs now instead of at its next 10 s look (S11). Its look stays the
 * backstop: a failure here only logs.
 */
export async function afterChunkSettled(job: ChunkJob, deps: ChunkDeps): Promise<void> {
  try {
    if (!(await deps.callEnded(job.orgId, job.callId))) return
    await deps.kickFinalise(job.orgId, job.callId, `${job.participantKey}:${job.seq}`)
  } catch (err) {
    log.warn({ err, callId: job.callId, seq: job.seq }, "finaliser not run after a chunk settled")
  }
}

/** How a chunk's transcription guards against a slow provider: timeout per request, one backup. */
export function chunkRequestPolicy(deps: ChunkDeps): {
  backup?: ChunkBackup
  upstreamTimeoutMs: number
} {
  return {
    upstreamTimeoutMs: deps.upstreamTimeoutMs,
    ...(deps.backupAfterMs > 0 ? { backup: { afterMs: deps.backupAfterMs } } : {}),
  }
}

/**
 * Transcribe one chunk. Returns what became of it; throws only to have the
 * job retried (a passing failure before the last attempt).
 */
export async function transcribeCallChunk(
  job: ChunkJob,
  deps: ChunkDeps = chunkDeps(),
): Promise<ChunkOutcome> {
  const claimed = await withPrivilegedDb(job.orgId, "calls:chunk-claim", async (tx) => {
    const [row] = await tx
      .update(callChunks)
      .set({ attempts: drizzleSql`${callChunks.attempts} + 1` })
      .where(
        and(
          eq(callChunks.orgId, job.orgId),
          eq(callChunks.callId, job.callId),
          eq(callChunks.participantKey, job.participantKey),
          eq(callChunks.seq, job.seq),
          eq(callChunks.status, "pending"),
        ),
      )
      .returning({ attempts: callChunks.attempts, objectKey: callChunks.objectKey })
    if (!row) return null
    const [who] = await tx
      .select({
        userId: callParticipants.userId,
        inviter: clientActions.createdByUserId,
      })
      .from(callParticipants)
      .leftJoin(clientActions, eq(clientActions.id, callParticipants.clientActionId))
      .where(
        and(
          eq(callParticipants.callId, job.callId),
          eq(callParticipants.identity, job.participantKey),
        ),
      )
      .limit(1)
    return { ...row, userId: who?.userId ?? null, inviter: who?.inviter ?? null }
  })
  if (!claimed) return "skipped"
  const { objectKey } = claimed
  if (claimed.attempts > CHUNK_MAX_ATTEMPTS) {
    await settle(job, objectKey, "failed", null, deps)
    return "failed"
  }
  const contentType = contentTypeOfKey(objectKey)
  const audio = contentType ? await deps.store.get(objectKey) : null
  if (!contentType || !audio) {
    log.warn({ callId: job.callId, seq: job.seq }, "call chunk object missing; chunk failed")
    await settle(job, objectKey, "failed", null, deps)
    return "failed"
  }

  let result: ChunkTranscript
  try {
    result = await deps.transcribe({
      // The policy first: the request's own fields below are the last writers.
      ...chunkRequestPolicy(deps),
      orgId: job.orgId,
      userId: claimed.userId,
      ...(claimed.userId === null && claimed.inviter ? { inviterUserId: claimed.inviter } : {}),
      audio,
      contentType,
      purpose: "call",
    })
  } catch (err) {
    if (isPassing(err) && claimed.attempts < CHUNK_MAX_ATTEMPTS) throw err
    log.warn(
      {
        callId: job.callId,
        seq: job.seq,
        attempts: claimed.attempts,
        code: (err as TranscribeError)?.code,
      },
      "call chunk transcription failed for good",
    )
    await settle(job, objectKey, "failed", null, deps)
    return "failed"
  }
  if (result.status === "transcribed") {
    await settle(job, objectKey, "done", result.text, deps)
    return "done"
  }
  await settle(job, objectKey, "failed", null, deps)
  if (result.reason === "reservation_exhausted") {
    await deps.stopTranscription(job.orgId, job.callId)
  } else {
    log.warn(
      { callId: job.callId, reason: result.reason, detail: result.detail },
      "call chunk not transcribed",
    )
  }
  return "failed"
}

// ---------------------------------------------------------------------------
// The minute sweep: pending rows whose job was lost (a crash between object
// and enqueue, a Redis loss) and whose object exists go back on the queue.
// The job id deduplicates against a job still waiting or retrying. A pending
// row whose object never landed, once its call ended more than
// CHUNK_LATE_WINDOW_MS ago (no retry of that upload can be accepted any more),
// is failed: its audio never arrived, so the finaliser stops waiting for it
// (finalise.ts holds pending chunks up to FINALISE_PENDING_CAP_MS).
// ---------------------------------------------------------------------------

export async function sweepPendingChunks(
  deps: ChunkDeps = chunkDeps(),
): Promise<{ requeued: number }> {
  const stale = await sweepSkippingMoving((notMoving) =>
    withSystemDb("calls:chunks-sweep", (db) =>
      db
        .select({
          orgId: callChunks.orgId,
          callId: callChunks.callId,
          participantKey: callChunks.participantKey,
          seq: callChunks.seq,
          objectKey: callChunks.objectKey,
          callEndedAt: calls.endedAt,
        })
        .from(callChunks)
        .leftJoin(calls, eq(calls.id, callChunks.callId))
        .where(
          and(
            eq(callChunks.status, "pending"),
            lt(callChunks.createdAt, new Date(deps.now() - CHUNK_SWEEP_AGE_MS)),
            notMoving(callChunks.orgId),
          ),
        )
        .limit(500),
    ),
  )
  let requeued = 0
  for (const row of stale) {
    try {
      if (!(await deps.store.exists(row.objectKey))) {
        const windowClosed =
          row.callEndedAt !== null && deps.now() > row.callEndedAt.getTime() + CHUNK_LATE_WINDOW_MS
        if (windowClosed) {
          const job = {
            orgId: row.orgId,
            callId: row.callId,
            participantKey: row.participantKey,
            seq: row.seq,
          }
          log.warn({ callId: row.callId, seq: row.seq }, "call chunk audio never arrived; failed")
          await settle(job, row.objectKey, "failed", null, deps)
        }
        continue
      }
      await deps.enqueue({
        orgId: row.orgId,
        callId: row.callId,
        participantKey: row.participantKey,
        seq: row.seq,
      })
      requeued++
    } catch (err) {
      log.error({ err, callId: row.callId }, "pending call chunk not re-enqueued")
    }
  }
  return { requeued }
}
