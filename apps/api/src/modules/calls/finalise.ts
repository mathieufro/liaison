// SPDX-License-Identifier: FSL-1.1-ALv2
//
// After a call: its transcript, document, summary and card (spec C3
// "Finaliser", "Call document"; D16, D17, D23; S10, S11, S13, S27).
//
// WHEN. The call ended and every participant's chunks are settled: each
// identity gave its final seq, every seq up to it arrived, and none is still
// pending. A participant whose final never comes (a crashed browser) holds the
// finaliser until FINALISE_CAP_MS after the end, then the call is written with
// what exists. A chunk still PENDING (stored, queued or being transcribed)
// holds it longer, up to FINALISE_PENDING_CAP_MS after the end (S11, D63): a
// transcription backlog delays the card, it never costs words. "[inaudible]"
// is a chunk whose transcription failed for good (its retries spent, or its
// audio never arrived: the chunk sweep fails a row whose object is missing
// once its window closed), and, past that ceiling only, a chunk still pending
// (no worker took it for 8 minutes: an outage). The end arms a
// `call-finalise` job (re-armed every FINALISE_RETRY_MS while it waits) and a
// `call-orphan-sweep` job ORPHAN_SWEEP_DELAY_MS after the end (it waits for
// the finaliser while chunks are pending); the minute `calls-finalise-sweep`
// runs whatever a lost job left.
//
// WHAT, once per call (`finalised_at`):
//   1. every object under the call's prefix is deleted (S10), whatever its row;
//   2. the transcript: lines in capture order across speakers, each speaker's
//      seam repeat dropped (transcript.ts), guest lines fenced as outside text;
//   3. the summary and up to 5 follow-ups from the side-call model
//      (summary.ts) into `call_summaries` with the transcript's lines, read by
//      call members only (D16; GET /summary and /transcript, the phone apps);
//   4. the call's documents (D23, D64; call-documents.ts): its transcript and
//      its summary, two Knowledge documents in the org's "Call transcripts"
//      folder, each with `org_access none` and `author_reads false`, so
//      exactly their grants read them: one viewer grant per call member still
//      in the thread. A member removed from the thread later loses the grants
//      (removal.ts);
//   5. `call_chunks.text` is nulled: after the call only the documents and the
//      members' copy hold the words;
//   6. the documents are linked to the thread (`thread_references`) and the
//      call card carries their ids (never their text): its Transcript and
//      Summary links open them in the document viewer.
// Without the Knowledge app (or with transcription off) there is no document
// and no summary: the card says transcripts are off and why.
//
// Every write is on the privileged pool (the finaliser has no user); who may
// read what afterwards is decided by RLS alone (call_summaries policy, the
// Knowledge read policy over the grants).

import { randomUUID } from "node:crypto"
import { and, sql as drizzleSql, eq, inArray, isNotNull, isNull, lt } from "drizzle-orm"
import type { PrivilegedDb } from "~/db"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import {
  type Call,
  callChunks,
  callParticipants,
  callSummaries,
  calls,
  clientActions,
  threadParticipants,
  users,
} from "~/db/schema/kernel"
import { rootLogger } from "~/lib/logger"
import { isAppActiveForOrgAsync } from "~/modules/apps/org-apps"
import {
  type CallDocumentNaming,
  callDocumentCreatorId,
  callDocumentIds,
  loadCallNaming,
  revokeDocumentGrants,
  writeCallDocuments,
} from "~/modules/calls/call-documents"
import { callObjectPrefix } from "~/modules/calls/chunks"
import { guestSpeakerName } from "~/modules/calls/guest-target"
import { type CardTranscript, lockCall, refreshCallCard } from "~/modules/calls/service"
import {
  asCallSummary,
  type CallFollowup,
  type CallSummaryResult,
  defaultSummaryComplete,
  type SummaryComplete,
  summariseTranscript,
} from "~/modules/calls/summary"
import {
  asStoredLines,
  plainTranscript,
  type Speaker,
  storedLines,
  type TranscriptChunk,
  type TranscriptLine,
  transcriptLines,
} from "~/modules/calls/transcript"
import { dashboardTimezone } from "~/modules/dashboards/org-timezone"
import { orgLocale } from "~/modules/org/caps"
import { sweepSkippingMoving } from "~/modules/org/transfer-state/skip-moving"

const log = rootLogger.child({ module: "calls-finalise" })

/** The finaliser waits this long after the end for participants' final chunks (D17). */
export const FINALISE_CAP_MS = 2 * 60_000
/**
 * While a chunk is still pending (stored and queued, or being transcribed) the
 * finaliser waits up to this long after the end (S11, D63). A chunk's own
 * retries (CHUNK_MAX_ATTEMPTS, each request with a timeout and one backup)
 * settle it well within this; past it a worker outage is the only cause, and
 * the call is written with what exists. Below S10's 10 minutes, so the
 * finaliser's purge still leaves nothing under the call's prefix by then.
 */
export const FINALISE_PENDING_CAP_MS = 8 * 60_000
/**
 * While it waits, it looks again this often: the backstop, since a chunk of an
 * ended call that settles runs it at once (kickFinalise).
 */
export const FINALISE_RETRY_MS = 10_000
/** One finaliser holds a call this long at most (summary included); then the sweep may take over. */
export const FINALISE_LEASE_MS = 3 * 60_000
/** Everything left under the call's prefix is deleted this long after the end (S10). */
export const ORPHAN_SWEEP_DELAY_MS = 5 * 60_000
/** An unfinalised call's orphan sweep comes back this long after the pending ceiling. */
const ORPHAN_SWEEP_SLACK_MS = 30_000
/** The minute sweep looks back this far for calls a lost job never finalised. */
const SWEEP_LOOKBACK_MS = 24 * 60 * 60_000

export interface FinaliseJob {
  orgId: string
  callId: string
  /**
   * A kick (kickFinalise): it finalises when the call is ready and otherwise
   * stops; the waiting look already re-arms itself, so a kick never starts a
   * second re-arm chain.
   */
  kick?: boolean
}

export interface FinaliseDeps {
  /** Delete every object under the call's prefix; how many went. */
  purge: (orgId: string, callId: string) => Promise<number>
  knowledgeOn: (orgId: string) => Promise<boolean>
  complete: SummaryComplete
  /** `key` names a kick (kickFinalise); without it, one job per call and second. */
  enqueueFinalise: (job: FinaliseJob, delayMs: number, key?: string) => Promise<void>
  /**
   * Hold the call's finalisation (one finaliser writes the summary at a time:
   * a kick, the waiting look and the minute sweep may meet); a release
   * function, or null when another holds it.
   */
  claim: (callId: string) => Promise<(() => Promise<void>) | null>
  /** `key` names a later look (the job id of the first one is still taken while it runs). */
  enqueueOrphanSweep: (job: FinaliseJob, delayMs: number, key?: string) => Promise<void>
  now: () => number
  /**
   * After the commit: email the summary and transcript to the guests who were
   * asked for it (D66, guest-mail.ts). Never in the way of finalisation.
   */
  mailGuests: (orgId: string, callId: string) => Promise<unknown>
}

export const defaultFinaliseDeps: FinaliseDeps = {
  purge: async (orgId, callId) => {
    const { deleteOrgPrefix } = await import("~/infra/storage/object-storage")
    return deleteOrgPrefix({ orgId, sub: `calls/${callId}/` })
  },
  knowledgeOn: (orgId) => isAppActiveForOrgAsync(orgId, "knowledge"),
  complete: defaultSummaryComplete,
  enqueueFinalise: async (job, delayMs, key) => {
    const { enqueueAppJob } = await import("~/infra/jobs/jobs")
    await enqueueAppJob("kernel", "call-finalise", job, {
      // One waiting job per call and moment: a re-arm is a new job. A kick has
      // its own id, so it never folds into a delayed re-arm of the same second.
      jobId: key
        ? `call-finalise:${job.callId}:kick:${key}`
        : `call-finalise:${job.callId}:${Math.floor(Date.now() / 1000)}`,
      delay: delayMs,
      attempts: 3,
      backoff: { type: "exponential", delay: 5_000 },
    })
  },
  enqueueOrphanSweep: async (job, delayMs, key) => {
    const { enqueueAppJob } = await import("~/infra/jobs/jobs")
    await enqueueAppJob("kernel", "call-orphan-sweep", job, {
      jobId: key ? `call-orphan-sweep:${job.callId}:${key}` : `call-orphan-sweep:${job.callId}`,
      delay: delayMs,
      attempts: 3,
      backoff: { type: "exponential", delay: 30_000 },
    })
  },
  claim: async (callId) => {
    const { redis } = await import("~/lib/redis")
    const key = `calls:finalising:${callId}`
    const token = randomUUID()
    const got = await redis.set(key, token, "PX", FINALISE_LEASE_MS, "NX")
    if (got !== "OK") return null
    return async () => {
      await redis.eval(
        'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) end return 0',
        1,
        key,
        token,
      )
    }
  },
  now: () => Date.now(),
  mailGuests: async (orgId, callId) => {
    const { mailGuestCallNotes } = await import("~/modules/calls/guest-mail")
    return mailGuestCallNotes(orgId, callId)
  },
}

let depsOverride: Partial<FinaliseDeps> | null = null

export function finaliseDeps(): FinaliseDeps {
  return depsOverride ? { ...defaultFinaliseDeps, ...depsOverride } : defaultFinaliseDeps
}

export const CallFinaliseTestAccess = {
  set(overrides: Partial<FinaliseDeps> | null): void {
    depsOverride = overrides
  },
}

/** The call ended: try to finalise now, and sweep its prefix after ORPHAN_SWEEP_DELAY_MS. */
export async function scheduleFinalise(
  orgId: string,
  callId: string,
  deps: FinaliseDeps = finaliseDeps(),
): Promise<void> {
  await deps.enqueueFinalise({ orgId, callId }, 0)
  await deps.enqueueOrphanSweep({ orgId, callId }, ORPHAN_SWEEP_DELAY_MS)
}

/**
 * A chunk of the ended call settled: look now, not at the next re-arm (S11).
 * `key` (the chunk) makes each kick its own job.
 */
export async function kickFinalise(
  job: FinaliseJob,
  key: string,
  deps: FinaliseDeps = finaliseDeps(),
): Promise<void> {
  await deps.enqueueFinalise({ orgId: job.orgId, callId: job.callId, kick: true }, 0, key)
}

// ---------------------------------------------------------------------------
// Readiness.
// ---------------------------------------------------------------------------

interface Participant {
  identity: string
  userId: string | null
  clientActionId: string | null
  joinedAt: Date | null
  finalSeq: number | null
}

/**
 * The identity each member is transcribed from: the one they joined on last
 * (D32, the same order chunk ingest uses). A member's older device gets 409 on
 * every chunk once a newer one joined, so its final seq can never be met and
 * waiting for it would only hold the card until the 2-min cap.
 */
function transcribedIdentities(participants: Participant[]): Set<string> {
  const newest = new Map<string, Participant>()
  for (const p of participants) {
    if (!p.joinedAt || !p.userId) continue
    const cur = newest.get(p.userId)
    const later =
      !cur ||
      (cur.joinedAt as Date).getTime() < p.joinedAt.getTime() ||
      ((cur.joinedAt as Date).getTime() === p.joinedAt.getTime() && cur.identity < p.identity)
    if (later) newest.set(p.userId, p)
  }
  return new Set([...newest.values()].map((p) => p.identity))
}

/**
 * Until when the finaliser waits for this call's chunks (epoch ms): the 2-min
 * cap for finals that never came, longer while a stored chunk is still pending
 * (FINALISE_PENDING_CAP_MS).
 */
export function finaliseWaitUntil(endedAtMs: number, chunks: TranscriptChunk[]): number {
  const pending = chunks.some((c) => c.status === "pending")
  return endedAtMs + (pending ? FINALISE_PENDING_CAP_MS : FINALISE_CAP_MS)
}

/** Every identity said its last seq, and every chunk up to it is in and settled. */
export function chunksSettled(participants: Participant[], chunks: TranscriptChunk[]): boolean {
  if (chunks.some((c) => c.status === "pending")) return false
  const transcribed = transcribedIdentities(participants)
  for (const p of participants) {
    if (!p.joinedAt) continue
    // a member's superseded device: its chunks are refused, none will come (D32)
    if (p.userId && !transcribed.has(p.identity)) continue
    if (p.finalSeq === null) return false
    const seqs = new Set(chunks.filter((c) => c.participantKey === p.identity).map((c) => c.seq))
    for (let s = 0; s <= p.finalSeq; s++) if (!seqs.has(s)) return false
  }
  return true
}

// ---------------------------------------------------------------------------
// The finaliser.
// ---------------------------------------------------------------------------

export type FinaliseOutcome =
  | "finalised"
  | "waiting"
  | "not_ended"
  | "already"
  | "missing"
  /** Another finaliser holds this call (its lease); it writes the summary. */
  | "busy"

const ENDED = new Set<Call["status"]>(["ended", "failed", "missed", "declined"])

async function readCallState(orgId: string, callId: string) {
  return withPrivilegedDb(orgId, "calls:finalise-read", async (tx) => {
    const [call] = await tx
      .select()
      .from(calls)
      .where(and(eq(calls.id, callId), eq(calls.orgId, orgId)))
      .limit(1)
    if (!call) return null
    const participants = await tx
      .select({
        identity: callParticipants.identity,
        userId: callParticipants.userId,
        clientActionId: callParticipants.clientActionId,
        joinedAt: callParticipants.joinedAt,
        finalSeq: callParticipants.finalSeq,
        name: users.name,
        guestName: drizzleSql<
          string | null
        >`coalesce(${clientActions.typedName}, ${clientActions.invitedName})`,
      })
      .from(callParticipants)
      .leftJoin(users, eq(users.id, callParticipants.userId))
      .leftJoin(clientActions, eq(clientActions.id, callParticipants.clientActionId))
      .where(eq(callParticipants.callId, callId))
    const chunks: TranscriptChunk[] = await tx
      .select({
        participantKey: callChunks.participantKey,
        seq: callChunks.seq,
        capturedAtMs: callChunks.capturedAtMs,
        durationMs: callChunks.durationMs,
        status: callChunks.status,
        text: callChunks.text,
      })
      .from(callChunks)
      .where(eq(callChunks.callId, callId))
    return { call, participants, chunks }
  })
}

/** The users who joined and are still active members of the call's thread (D16, D23). */
async function currentCallMembers(tx: PrivilegedDb, call: Call): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ userId: callParticipants.userId })
    .from(callParticipants)
    .innerJoin(
      threadParticipants,
      and(
        eq(threadParticipants.threadId, call.threadId),
        eq(threadParticipants.userId, callParticipants.userId),
        eq(threadParticipants.participantType, "user"),
      ),
    )
    .innerJoin(users, eq(users.id, callParticipants.userId))
    .where(
      and(
        eq(callParticipants.callId, call.id),
        isNotNull(callParticipants.joinedAt),
        isNotNull(callParticipants.userId),
        eq(users.status, "active"),
      ),
    )
  return rows.map((r) => r.userId).filter((id): id is string => !!id)
}

/**
 * Finalise one ended call (idempotent). `waiting` re-arms itself while the
 * participants' finals may still come (unless `rearm` is false: the sweep).
 */
export async function finaliseCall(
  job: FinaliseJob & { rearm?: boolean },
  deps: FinaliseDeps = finaliseDeps(),
): Promise<FinaliseOutcome> {
  const state = await readCallState(job.orgId, job.callId)
  if (!state) return "missing"
  const { call, participants, chunks } = state
  if (call.finalisedAt) return "already"
  if (!ENDED.has(call.status) || !call.endedAt) return "not_ended"

  const capAt = finaliseWaitUntil(call.endedAt.getTime(), chunks)
  const now = deps.now()
  if (call.transcription && now < capAt && !chunksSettled(participants, chunks)) {
    if (job.rearm !== false) {
      await deps.enqueueFinalise(
        { orgId: job.orgId, callId: job.callId },
        Math.min(FINALISE_RETRY_MS, Math.max(0, capAt - now)),
      )
    }
    return "waiting"
  }

  const stillPending = chunks.filter((c) => c.status === "pending").length
  if (call.transcription && stillPending > 0) {
    log.warn(
      { callId: job.callId, pending: stillPending },
      "call finalised with chunks still pending past the ceiling: their spans are [inaudible]",
    )
  }
  const release = await deps.claim(job.callId)
  if (!release) return "busy"
  try {
    return await writeFinal(job, state, deps)
  } finally {
    await release().catch((err: unknown) =>
      log.warn({ err, callId: job.callId }, "finalise lease not released; it expires"),
    )
  }
}

async function writeFinal(
  job: FinaliseJob,
  state: NonNullable<Awaited<ReturnType<typeof readCallState>>>,
  deps: FinaliseDeps,
): Promise<FinaliseOutcome> {
  const { call, participants, chunks } = state
  // 1. Nothing but text remains (S10), deleted while the summary is written.
  const purged = deps.purge(job.orgId, job.callId).catch((err: unknown) => {
    log.warn({ err, callId: job.callId }, "call objects not purged; the orphan sweep retries")
  })

  // 2-3. The transcript and its summary, outside any transaction (the model is slow).
  const knowledge = call.transcription
    ? await deps.knowledgeOn(job.orgId).catch(() => false)
    : false
  const speakers = new Map<string, Speaker>(
    participants.map((p) => [
      p.identity,
      p.userId
        ? { name: p.name || "Member", guest: false }
        : { name: guestSpeakerName(p.guestName), guest: true },
    ]),
  )
  const startMs = (call.startedAt ?? call.createdAt).getTime()
  const lines = knowledge && chunks.length > 0 ? transcriptLines(chunks, speakers, startMs) : []
  const author = call.startedBy
  let summary: CallSummaryResult | null = null
  if (lines.length > 0 && author) {
    summary = await summariseTranscript(
      {
        orgId: job.orgId,
        userId: author,
        threadId: call.threadId,
        transcript: plainTranscript(lines),
      },
      deps.complete,
    )
  }
  await purged
  const { locale, timeZone } = await namingContext(job.orgId)

  // 4-6. Once, under the call's lock.
  const outcome = await withPrivilegedDb(job.orgId, "calls:finalise-write", async (tx) => {
    const locked = await lockCall(tx, job.orgId, job.callId)
    if (!locked) return "missing" as const
    if (locked.finalisedAt) return "already" as const
    const members = await currentCallMembers(tx, locked)
    const authorId = author && members.includes(author) ? author : (members[0] ?? null)

    let docs: { transcriptDocumentId: string; summaryDocumentId: string | null } | null = null
    let card: CardTranscript
    if (!locked.transcription) {
      card = { transcript: "off", transcriptOffReason: "transcription_off" }
    } else if (!knowledge) {
      card = { transcript: "off", transcriptOffReason: "knowledge_app_off" }
    } else if (lines.length === 0 || !authorId) {
      card = { transcript: "off", transcriptOffReason: "nothing_transcribed" }
    } else {
      docs = await writeCallDocuments(tx, locked, {
        members,
        addedBy: authorId,
        lines,
        summary,
        naming: await loadCallNaming(tx, locked, locale, timeZone),
      })
      card = { transcript: "available" }
    }

    const hasSummary = docs?.summaryDocumentId != null
    if (docs !== null) {
      // The call members' copy (D16, D38): the summary when the model gave one, and the
      // transcript's lines, which GET /summary and /transcript read.
      await tx
        .insert(callSummaries)
        .values({
          callId: locked.id,
          orgId: locked.orgId,
          summary: summary?.summary ?? null,
          followups: summary?.followups ?? null,
          transcript: storedLines(lines),
        })
        .onConflictDoNothing()
    }
    await tx
      .update(callChunks)
      .set({ text: null })
      .where(and(eq(callChunks.callId, locked.id), isNotNull(callChunks.text)))
    const [done] = await tx
      .update(calls)
      .set({
        finalisedAt: new Date(),
        ...(docs
          ? {
              documentId: docs.transcriptDocumentId,
              summaryDocumentId: docs.summaryDocumentId,
              documentsAt: new Date(),
            }
          : {}),
      })
      .where(and(eq(calls.id, locked.id), isNull(calls.finalisedAt)))
      .returning()
    await refreshCallCard(tx, done ?? locked, { ...card, hasSummary })
    return "finalised" as const
  })
  if (outcome === "finalised") {
    log.info({ orgId: job.orgId, callId: job.callId, lines: lines.length }, "call finalised")
    // The guests' email leaves after the commit and never fails the finaliser (D66).
    void deps
      .mailGuests(job.orgId, job.callId)
      .catch((err: unknown) =>
        log.error(
          { err, orgId: job.orgId, callId: job.callId },
          "call notes email to guests failed",
        ),
      )
  }
  return outcome
}

// ---------------------------------------------------------------------------
// The orphan sweep (S10) and the minute sweep.
// ---------------------------------------------------------------------------

/**
 * Delete whatever is left under an ended call's prefix (an upload that crashed,
 * a retried one). While the call is not finalised and its chunks may still be
 * pending (FINALISE_PENDING_CAP_MS), their audio is still needed: the sweep
 * comes back just after that ceiling instead (the finaliser purges first).
 */
export async function sweepCallObjects(
  job: FinaliseJob,
  deps: FinaliseDeps = finaliseDeps(),
): Promise<number> {
  const [row] = await withPrivilegedDb(job.orgId, "calls:orphan-sweep-read", (tx) =>
    tx
      .select({ endedAt: calls.endedAt, finalisedAt: calls.finalisedAt })
      .from(calls)
      .where(and(eq(calls.id, job.callId), eq(calls.orgId, job.orgId)))
      .limit(1),
  )
  if (row?.endedAt && !row.finalisedAt) {
    const after =
      row.endedAt.getTime() + FINALISE_PENDING_CAP_MS + ORPHAN_SWEEP_SLACK_MS - deps.now()
    if (after > 0) {
      await deps.enqueueOrphanSweep({ orgId: job.orgId, callId: job.callId }, after, "late")
      return 0
    }
  }
  const removed = await deps.purge(job.orgId, job.callId)
  if (removed > 0) {
    log.info(
      { callId: job.callId, removed, prefix: callObjectPrefix(job.orgId, job.callId) },
      "orphaned call objects deleted",
    )
  }
  return removed
}

/** Ended calls a lost job never finalised. */
export async function sweepUnfinalisedCalls(
  deps: FinaliseDeps = finaliseDeps(),
): Promise<{ finalised: number }> {
  const since = new Date(deps.now() - SWEEP_LOOKBACK_MS)
  const pending = await sweepSkippingMoving((notMoving) =>
    withSystemDb("calls:finalise-sweep", (db) =>
      db
        .select({ orgId: calls.orgId, callId: calls.id })
        .from(calls)
        .where(
          and(
            isNull(calls.finalisedAt),
            inArray(calls.status, ["ended", "failed", "missed", "declined"]),
            isNotNull(calls.endedAt),
            lt(calls.endedAt, new Date(deps.now())),
            drizzleSql`${calls.endedAt} > ${since.toISOString()}::timestamptz`,
            notMoving(calls.orgId),
          ),
        )
        .limit(100),
    ),
  )
  let finalised = 0
  for (const row of pending) {
    try {
      if ((await finaliseCall({ ...row, rearm: false }, deps)) === "finalised") finalised++
    } catch (err) {
      log.error({ err, callId: row.callId }, "call not finalised by the sweep")
    }
  }
  return { finalised }
}

/**
 * A member removed from a thread (`kernel/participant/remove`) loses the
 * grants on every call document of that thread (D23). Their content reads
 * (call_summaries, call_chunks) already stop at RLS, which requires the
 * thread membership.
 */
export async function revokeCallDocumentGrants(input: {
  orgId: string
  threadId: string
  userId: string
}): Promise<number> {
  return withPrivilegedDb(input.orgId, "calls:revoke-document-grants", async (tx) => {
    const rows = await tx
      .select({ documentId: calls.documentId, summaryDocumentId: calls.summaryDocumentId })
      .from(calls)
      .where(
        and(
          eq(calls.orgId, input.orgId),
          eq(calls.threadId, input.threadId),
          isNotNull(calls.documentId),
        ),
      )
    return revokeDocumentGrants(tx, input.orgId, rows.flatMap(callDocumentIds), input.userId)
  })
}

// ---------------------------------------------------------------------------
// The documents of calls finalised before D64 (migration 0377).
// ---------------------------------------------------------------------------

/** Calls rewritten per sweep at most: the backlog drains a few a minute. */
const DOCUMENTS_BACKFILL_BATCH = 20

/** The members' copy of a transcript (`call_summaries.transcript`) with each speaker's name as it is now. */
export async function namedStoredLines(
  tx: PrivilegedDb,
  callId: string,
  transcript: unknown,
): Promise<TranscriptLine[]> {
  const speakers = await tx
    .select({
      identity: callParticipants.identity,
      userId: callParticipants.userId,
      name: users.name,
      guestName: drizzleSql<
        string | null
      >`coalesce(${clientActions.typedName}, ${clientActions.invitedName})`,
    })
    .from(callParticipants)
    .leftJoin(users, eq(users.id, callParticipants.userId))
    .leftJoin(clientActions, eq(clientActions.id, callParticipants.clientActionId))
    .where(eq(callParticipants.callId, callId))
  const names = new Map(
    speakers.map((p) => [
      p.identity,
      p.userId ? p.name || "Member" : guestSpeakerName(p.guestName),
    ]),
  )
  return asStoredLines(transcript).map((l) => ({
    ...l,
    speaker: names.get(l.participantKey) ?? "Unknown speaker",
  }))
}

/** The org's language and zone the document names are written in. */
export async function namingContext(
  orgId: string,
): Promise<Pick<CallDocumentNaming, "locale" | "timeZone">> {
  const [locale, timeZone] = await Promise.all([orgLocale(orgId), dashboardTimezone(orgId)])
  return { locale, timeZone }
}

/**
 * Write a finalised call's documents from the members' copy (`call_summaries`),
 * so nothing is asked of the model again, then stamp `documents_at`. For a call
 * finalised before the transcript and summary were two documents, its single
 * document becomes the transcript document (same id, new name and body) and a
 * summary document is added when it has a summary. False when there is nothing
 * to write (no members' copy) or it is already done.
 */
export async function rewriteCallDocuments(orgId: string, callId: string): Promise<boolean> {
  const { locale, timeZone } = await namingContext(orgId)
  return withPrivilegedDb(orgId, "calls:documents-backfill", async (tx) => {
    const call = await lockCall(tx, orgId, callId)
    if (!call?.finalisedAt || call.documentsAt) return false
    const [stored] = await tx
      .select()
      .from(callSummaries)
      .where(eq(callSummaries.callId, callId))
      .limit(1)
    if (!stored) return false
    const members = await currentCallMembers(tx, call)
    const lines = await namedStoredLines(tx, callId, stored.transcript)
    const summary = asCallSummary(stored.summary)
    const docs = await writeCallDocuments(tx, call, {
      members,
      addedBy:
        call.startedBy && members.includes(call.startedBy)
          ? call.startedBy
          : (members[0] ?? callDocumentCreatorId(orgId)),
      lines,
      summary: summary
        ? {
            summary,
            followups: Array.isArray(stored.followups) ? (stored.followups as CallFollowup[]) : [],
          }
        : null,
      naming: await loadCallNaming(tx, call, locale, timeZone),
    })
    const [done] = await tx
      .update(calls)
      .set({
        documentId: docs.transcriptDocumentId,
        summaryDocumentId: docs.summaryDocumentId,
        documentsAt: new Date(),
      })
      .where(eq(calls.id, callId))
      .returning()
    if (done) {
      await refreshCallCard(tx, done, {
        transcript: "available",
        hasSummary: docs.summaryDocumentId !== null,
      })
    }
    return true
  })
}

/** A few calls finalised before D64 a minute (the calls sweep), until none is left. */
export async function backfillCallDocuments(): Promise<{ rewritten: number }> {
  const pending = await sweepSkippingMoving((notMoving) =>
    withSystemDb("calls:documents-backfill-scan", (db) =>
      db
        .select({ orgId: calls.orgId, callId: calls.id })
        .from(calls)
        .where(
          and(
            isNotNull(calls.finalisedAt),
            isNotNull(calls.documentId),
            isNull(calls.documentsAt),
            notMoving(calls.orgId),
          ),
        )
        .orderBy(calls.finalisedAt)
        .limit(DOCUMENTS_BACKFILL_BATCH),
    ),
  )
  let rewritten = 0
  for (const row of pending) {
    try {
      if (await rewriteCallDocuments(row.orgId, row.callId)) rewritten++
    } catch (err) {
      log.error({ err, callId: row.callId }, "call documents not rewritten; the next sweep retries")
    }
  }
  return { rewritten }
}
