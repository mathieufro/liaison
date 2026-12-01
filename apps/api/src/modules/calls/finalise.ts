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
//   3. the summary and up to 5 suggested follow-ups from the side-call model
//      (summary.ts) into `call_summaries` with the transcript's lines, read by
//      call members only (D16; GET /transcript and the agent's call_get, D38);
//   4. the call document (D23): an organization Knowledge document with
//      `org_access none` and `author_reads false`, so exactly its grants read
//      it: one viewer grant per call member still in the thread, the search
//      projection recomputed from them. The caller is its author and owner,
//      and reads it only as a call member, like everyone else; a member
//      removed from the thread later loses the grant (removal.ts);
//   5. `call_chunks.text` is nulled: after the call only the document holds
//      the words;
//   6. the document is linked to the thread (`thread_references`) and the
//      call card says what there is (no summary text on it, ever).
// Without the Knowledge app (or with transcription off) there is no document
// and no summary: the card says transcripts are off and why.
//
// Every write is on the privileged pool (the finaliser has no user); who may
// read what afterwards is decided by RLS alone (call_summaries policy, the
// Knowledge read policy over the grants).

import { createHash, randomUUID } from "node:crypto"
import { and, sql as drizzleSql, eq, inArray, isNotNull, isNull, lt } from "drizzle-orm"
import { knowledgeRel } from "~/apps/knowledge/schema-refs"
import type { PrivilegedDb } from "~/db"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import {
  type Call,
  callChunks,
  callParticipants,
  callSummaries,
  calls,
  clientActions,
  resourceGrants,
  threadParticipants,
  threadReferences,
  users,
} from "~/db/schema/kernel"
import { schemaRef } from "~/db/schema-ref"
import { rootLogger } from "~/lib/logger"
import { isAppActiveForOrgAsync } from "~/modules/apps/org-apps"
import { callObjectPrefix } from "~/modules/calls/chunks"
import { guestSpeakerName } from "~/modules/calls/guest-target"
import { type CardTranscript, lockCall, refreshCallCard } from "~/modules/calls/service"
import {
  type CallSummaryResult,
  defaultSummaryComplete,
  type SummaryComplete,
  summariseTranscript,
} from "~/modules/calls/summary"
import {
  plainTranscript,
  renderTranscript,
  type Speaker,
  storedLines,
  type TranscriptChunk,
  transcriptLines,
} from "~/modules/calls/transcript"
import { serverT } from "~/modules/i18n/server-i18n"
import { sweepSkippingMoving } from "~/modules/org/transfer-state/skip-moving"
import { SYSTEM_USER_TYPE } from "~/modules/users/system-user"

const log = rootLogger.child({ module: "calls-finalise" })

/**
 * The document's search projection from its grants (sharing/service.ts
 * `recomputeSearchAcl`), with the org named: the finaliser's transaction is
 * the privileged one.
 */
async function recomputeDocumentAcl(
  tx: PrivilegedDb,
  orgId: string,
  documentId: string,
): Promise<void> {
  await tx.execute(
    drizzleSql`SELECT ${drizzleSql.raw(schemaRef("kernel"))}.recompute_search_acl(${CALL_DOCUMENT_RESOURCE}, ${documentId}::uuid, ${orgId}::uuid)`,
  )
}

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

export const CALL_DOCUMENT_RESOURCE = "knowledge.document"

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

function documentBody(input: { summary: CallSummaryResult | null; transcript: string }): string {
  const parts: string[] = []
  if (input.summary) {
    parts.push(`## ${serverT("en", "calls.documentSummary")}`, input.summary.summary.text)
    if (input.summary.summary.points.length > 0) {
      parts.push(input.summary.summary.points.map((p) => `- ${p}`).join("\n"))
    }
    if (input.summary.followups.length > 0) {
      parts.push(
        `## ${serverT("en", "calls.documentFollowups")}`,
        input.summary.followups
          .map((f) => `- ${f.kind === "task" ? f.title : `${f.subject} (email)`}`)
          .join("\n"),
      )
    }
  }
  parts.push(`## ${serverT("en", "calls.documentTranscript")}`, input.transcript)
  return parts.join("\n\n")
}

function documentTitle(call: Call): string {
  const at = call.startedAt ?? call.createdAt
  const when = `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`
  return serverT("en", "calls.documentTitle", { when })
}

/**
 * The call document's creator: the org's calls system identity, never a
 * person (SK5). No person owns or created the document, so no person may edit
 * the transcript or widen who reads it: Knowledge lets only the owner, the
 * creator, an editor share, an org-wide editor audience or an edit scope
 * write or reshare a document (apps/knowledge/service.ts
 * `assertCanWriteDocumentRow`), and a call document has none of those. Every
 * call member, the starter included, holds a viewer grant and nothing more.
 *
 * `documents.created_by` references a user row, so the identity is one: a
 * deactivated, deterministic per-org system user named "Liaison" that cannot
 * sign in, the same shape as the erasure's "deleted user" sentinel
 * (modules/erasure/erase-user.ts). As a system user (modules/users/system-user.ts)
 * no list, count or picker of people shows it, and it can never be reactivated.
 */
const CALL_DOCUMENT_CREATOR_NAMESPACE = "c4115000-0000-4000-8000-00000000ca11"

export function callDocumentCreatorId(orgId: string): string {
  const h = createHash("sha1").update(`${CALL_DOCUMENT_CREATOR_NAMESPACE}:${orgId}`).digest("hex")
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    `5${h.slice(13, 16)}`,
    ((Number.parseInt(h.slice(16, 17), 16) & 0x3) | 0x8).toString(16) + h.slice(17, 20),
    h.slice(20, 32),
  ].join("-")
}

export async function ensureCallDocumentCreator(tx: PrivilegedDb, orgId: string): Promise<string> {
  const id = callDocumentCreatorId(orgId)
  await tx.execute(drizzleSql`
    INSERT INTO ${drizzleSql.raw(schemaRef("kernel"))}.users (id, org_id, email, name, status, user_type)
    VALUES (${id}::uuid, ${orgId}::uuid, ${`calls-system-${id}`}, 'Liaison', 'deactivated', ${SYSTEM_USER_TYPE})
    ON CONFLICT (id) DO NOTHING`)
  return id
}

/** Write the call document, readable through its grants alone, and link it to the thread. */
async function writeCallDocument(
  tx: PrivilegedDb,
  call: Call,
  input: { authorId: string; members: string[]; body: string },
): Promise<string> {
  const id = randomUUID()
  const creator = await ensureCallDocumentCreator(tx, call.orgId)
  await tx.execute(drizzleSql`
    INSERT INTO ${knowledgeRel("documents")}
      (id, org_id, title, summary, body, document_scope, owner_user_id, participant_ids,
       team, sensitivity, review_status, revision, created_by, org_access, edit_scope,
       required_scopes, author_reads, links_indexed_at)
    VALUES (
      ${id}::uuid, ${call.orgId}::uuid, ${documentTitle(call)}, NULL, ${input.body},
      'organization', NULL, NULL, '[]'::jsonb, 'confidential', 'unverified',
      1, ${creator}::uuid, 'none', NULL, ARRAY[]::text[], false, now()
    )`)
  await grantCallDocument(tx, call.orgId, id, input.members, null)
  await tx
    .insert(threadReferences)
    .values({
      threadId: call.threadId,
      orgId: call.orgId,
      app: "knowledge",
      entityType: "document",
      entityId: id,
      addedBy: input.authorId,
    })
    .onConflictDoNothing()
  await tx.queueEvent({
    app: "knowledge",
    entity: "document",
    action: "create",
    entityId: id,
    data: { id, documentScope: "organization", callId: call.id },
    actorType: "system",
    orgId: call.orgId,
  })
  return id
}

/**
 * The document's user grants are exactly `members` (viewer), then the search
 * projection is recomputed from them (sharing/service.ts `recomputeSearchAcl`).
 * The same shape as `replaceGrants` for the user kind, on the finaliser's
 * privileged transaction (it has no request actor whose sharing rights the
 * grants table's policy could check).
 */
export async function grantCallDocument(
  tx: PrivilegedDb,
  orgId: string,
  documentId: string,
  members: string[],
  grantedBy: string | null,
): Promise<void> {
  const keep = [...new Set(members.map((m) => m.toLowerCase()))]
  await tx.delete(resourceGrants).where(
    and(
      eq(resourceGrants.orgId, orgId),
      eq(resourceGrants.resourceType, CALL_DOCUMENT_RESOURCE),
      eq(resourceGrants.resourceId, documentId),
      eq(resourceGrants.granteeKind, "user"),
      ...(keep.length > 0
        ? [
            drizzleSql`${resourceGrants.grantee} NOT IN (${drizzleSql.join(
              keep.map((k) => drizzleSql`${k}`),
              drizzleSql`, `,
            )})`,
          ]
        : []),
    ),
  )
  if (keep.length > 0) {
    await tx
      .insert(resourceGrants)
      .values(
        keep.map((grantee) => ({
          orgId,
          resourceType: CALL_DOCUMENT_RESOURCE,
          resourceId: documentId,
          granteeKind: "user" as const,
          grantee,
          role: "viewer" as const,
          createdBy: grantedBy,
        })),
      )
      .onConflictDoNothing()
  }
  await recomputeDocumentAcl(tx, orgId, documentId)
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

  // 4-6. Once, under the call's lock.
  const outcome = await withPrivilegedDb(job.orgId, "calls:finalise-write", async (tx) => {
    const locked = await lockCall(tx, job.orgId, job.callId)
    if (!locked) return "missing" as const
    if (locked.finalisedAt) return "already" as const
    const members = await currentCallMembers(tx, locked)
    const authorId = author && members.includes(author) ? author : (members[0] ?? null)

    let documentId: string | null = null
    let card: CardTranscript
    if (!locked.transcription) {
      card = { transcript: "off", transcriptOffReason: "transcription_off" }
    } else if (!knowledge) {
      card = { transcript: "off", transcriptOffReason: "knowledge_app_off" }
    } else if (lines.length === 0 || !authorId) {
      card = { transcript: "off", transcriptOffReason: "nothing_transcribed" }
    } else {
      documentId = await writeCallDocument(tx, locked, {
        authorId,
        members,
        body: documentBody({ summary, transcript: renderTranscript(lines) }),
      })
      card = { transcript: "available", documentId }
    }

    const hasSummary = documentId !== null && summary !== null
    if (documentId !== null) {
      // The call members' copy (D16, D38): the summary when the model gave one, and the
      // transcript's lines, which GET /transcript and the agent's call_get read.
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
      .set({ finalisedAt: new Date(), ...(documentId ? { documentId } : {}) })
      .where(and(eq(calls.id, locked.id), isNull(calls.finalisedAt)))
      .returning()
    await refreshCallCard(tx, done ?? locked, { ...card, hasSummary })
    return "finalised" as const
  })
  if (outcome === "finalised") {
    log.info({ orgId: job.orgId, callId: job.callId, lines: lines.length }, "call finalised")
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
    const docs = await tx
      .select({ documentId: calls.documentId })
      .from(calls)
      .where(
        and(
          eq(calls.orgId, input.orgId),
          eq(calls.threadId, input.threadId),
          isNotNull(calls.documentId),
        ),
      )
    let revoked = 0
    for (const { documentId } of docs) {
      if (!documentId) continue
      const gone = await tx
        .delete(resourceGrants)
        .where(
          and(
            eq(resourceGrants.orgId, input.orgId),
            eq(resourceGrants.resourceType, CALL_DOCUMENT_RESOURCE),
            eq(resourceGrants.resourceId, documentId),
            eq(resourceGrants.granteeKind, "user"),
            eq(resourceGrants.grantee, input.userId.toLowerCase()),
          ),
        )
        .returning({ id: resourceGrants.id })
      if (gone.length > 0) {
        revoked += gone.length
        await recomputeDocumentAcl(tx, input.orgId, documentId)
      }
    }
    return revoked
  })
}
