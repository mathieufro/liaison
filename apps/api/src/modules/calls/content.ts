// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A call's content for the people who were in it (D16, D25; S12, S13):
//   GET  /api/calls/:id/summary              the summary and follow-ups
//   GET  /api/calls/:id/transcript           the transcript's lines (D38)
//   POST /api/calls/:id/followups/:n/apply   make the n-th follow-up real
//   POST /api/calls/:id/summary/share        post the summary as the caller's message
//
// The summary and the transcript are read through the CALLER'S row security:
// `call_summaries` answers a call member only (kernel.is_call_member: joined,
// still in the thread), so the policy alone decides who reads them. The
// transcript needs no Knowledge scope (D38): the call document stays the
// agent and search copy, behind its own grants. When it answers nothing,
// a privileged look says why: 404 to someone outside the thread (the call is
// never confirmed), 403 `not_call_member` to a thread member who was not in
// the call, 404 `summary_not_found` to a call member while there is none.
//
// Applying a follow-up is the clicking member's own act: a task is created
// as them through the projects create tool (their scopes, their name on it,
// the request's provenance from restToolCall: a restricted session's call is
// judged as a program's, not a click),
// its description ending with the call document's link, ONCE per (call, n):
// the summary row is locked and a second click answers the first task. An
// email follow-up creates nothing: it returns the draft the composer opens,
// and sending goes through the normal gated mail path.
import { randomUUID } from "node:crypto"
import { and, sql as drizzleSql, eq, isNotNull } from "drizzle-orm"
import type { RlsClient } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import {
  callParticipants,
  callSummaries,
  calls,
  clientActions,
  threadParticipants,
  users,
} from "~/db/schema/kernel"
import { rootLogger } from "~/lib/logger"
import type { RestToolCall } from "~/modules/apps/rest-tool-call"
import { guestSpeakerName } from "~/modules/calls/guest-target"
import { type CallActor, CallError, readCallForMember } from "~/modules/calls/service"
import type { CallSummary, FollowupView, StoredFollowup } from "~/modules/calls/summary"
import { asStoredLines } from "~/modules/calls/transcript"
import { serverT } from "~/modules/i18n/server-i18n"

const log = rootLogger.child({ module: "calls-content" })

/** Runs a read under the caller's row security (the request's, in routes). */
export type RlsRunner = <T>(fn: (tx: RlsClient) => Promise<T>) => Promise<T>

export interface SummaryView {
  callId: string
  threadId: string
  summary: CallSummary
  followups: FollowupView[]
  /** The call document (the transcript); a call member without Knowledge read cannot open it. */
  documentId: string | null
}

function asSummary(value: unknown): CallSummary | null {
  const v = value as Partial<CallSummary> | null
  if (!v || typeof v.text !== "string") return null
  return {
    text: v.text,
    points: Array.isArray(v.points)
      ? v.points.filter((p): p is string => typeof p === "string")
      : [],
    capped: v.capped === true,
  }
}

function asFollowups(value: unknown): StoredFollowup[] {
  return Array.isArray(value) ? (value as StoredFollowup[]) : []
}

/** Why the caller reads no summary or transcript: never confirms a call outside its thread. */
async function explainNoContent(
  input: CallActor,
  what: "summary" | "transcript" = "summary",
): Promise<never> {
  await readCallForMember(input) // 404 outside the thread
  const member = await withPrivilegedDb(input.orgId, "calls:content-member", async (tx) => {
    const [row] = await tx
      .select({ id: callParticipants.id })
      .from(callParticipants)
      .innerJoin(calls, eq(calls.id, callParticipants.callId))
      .innerJoin(
        threadParticipants,
        and(
          eq(threadParticipants.threadId, calls.threadId),
          eq(threadParticipants.userId, callParticipants.userId),
        ),
      )
      .innerJoin(users, eq(users.id, callParticipants.userId))
      .where(
        and(
          eq(callParticipants.callId, input.callId),
          eq(callParticipants.orgId, input.orgId),
          eq(callParticipants.userId, input.userId),
          isNotNull(callParticipants.joinedAt),
          eq(users.status, "active"),
        ),
      )
      .limit(1)
    return !!row
  })
  if (!member) {
    throw new CallError(
      403,
      "not_call_member",
      `The ${what} is visible to the people who were in the call`,
    )
  }
  throw new CallError(404, `${what}_not_found`, `This call has no ${what}`)
}

export async function readCallSummary(input: CallActor, rls: RlsRunner): Promise<SummaryView> {
  const row = await rls(async (tx) => {
    const [r] = await tx
      .select({
        summary: callSummaries.summary,
        followups: callSummaries.followups,
        threadId: calls.threadId,
        documentId: calls.documentId,
      })
      .from(callSummaries)
      .innerJoin(calls, eq(calls.id, callSummaries.callId))
      .where(and(eq(callSummaries.callId, input.callId), eq(callSummaries.orgId, input.orgId)))
      .limit(1)
    return r ?? null
  })
  const summary = row ? asSummary(row.summary) : null
  if (!row || !summary) return explainNoContent(input)
  return {
    callId: input.callId,
    threadId: row.threadId,
    summary,
    followups: asFollowups(row.followups).map(
      ({ applyingToken: _token, applyingAt: _at, ...f }, n) => ({ ...f, n }),
    ),
    documentId: row.documentId,
  }
}

export interface TranscriptLineView {
  /** The speaker's user id; null for a guest. */
  userId: string | null
  speaker: string
  /** A guest's words: outside text (D22, R1-S7). */
  guest: boolean
  /** From the call's start. */
  offsetMs: number
  /** When it was said (the call's start plus the offset). */
  at: string
  text: string
}

export interface TranscriptView {
  callId: string
  threadId: string
  startedAt: string | null
  lines: TranscriptLineView[]
}

/** Who spoke, by identity: names as they are now (an erased person reads as erased). */
async function speakersOf(
  orgId: string,
  callId: string,
): Promise<Map<string, { userId: string | null; name: string }>> {
  const rows = await withPrivilegedDb(orgId, "calls:transcript-speakers", (tx) =>
    tx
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
      .where(and(eq(callParticipants.callId, callId), eq(callParticipants.orgId, orgId))),
  )
  return new Map(
    rows.map((r) => [
      r.identity,
      {
        userId: r.userId,
        name: r.userId ? r.name || "Member" : guestSpeakerName(r.guestName),
      },
    ]),
  )
}

/** The transcript's lines, for a call member only (D38: no Knowledge scope needed). */
export async function readCallTranscript(
  input: CallActor,
  rls: RlsRunner,
): Promise<TranscriptView> {
  const row = await rls(async (tx) => {
    const [r] = await tx
      .select({
        transcript: callSummaries.transcript,
        threadId: calls.threadId,
        startedAt: calls.startedAt,
        createdAt: calls.createdAt,
      })
      .from(callSummaries)
      .innerJoin(calls, eq(calls.id, callSummaries.callId))
      .where(and(eq(callSummaries.callId, input.callId), eq(callSummaries.orgId, input.orgId)))
      .limit(1)
    return r ?? null
  })
  if (!row || row.transcript === null) return explainNoContent(input, "transcript")
  const speakers = await speakersOf(input.orgId, input.callId)
  const startMs = (row.startedAt ?? row.createdAt).getTime()
  return {
    callId: input.callId,
    threadId: row.threadId,
    startedAt: row.startedAt?.toISOString() ?? null,
    lines: asStoredLines(row.transcript).map((l) => {
      const who = speakers.get(l.participantKey)
      return {
        userId: l.guest ? null : (who?.userId ?? null),
        speaker: l.guest
          ? (who?.name ?? serverT("en", "calls.guestSpeaker"))
          : (who?.name ?? "Unknown speaker"),
        guest: l.guest,
        offsetMs: l.offsetMs,
        at: new Date(startMs + l.offsetMs).toISOString(),
        text: l.text,
      }
    }),
  }
}

export type ApplyResult =
  | { kind: "task"; taskId: string; created: boolean }
  | { kind: "email"; draft: { to: string[]; subject: string; body: string } }

/** The projects create path, as the clicking member (a boundary tests may replace). */
export type CreateTask = (args: {
  orgId: string
  userId: string
  projectId: string
  title: string
  description: string
  /** The request's provenance, from restToolCall (a restricted session is not a click). */
  call: RestToolCall
}) => Promise<string>

export const defaultCreateTask: CreateTask = async (args) => {
  const { liveActor } = await import("~/modules/imports/authority")
  const actor = await liveActor(args.orgId, args.userId)
  if (!actor) throw new CallError(403, "inactive", "Your account is not active")
  const { executeToolCore } = await import("~/modules/apps/execute-tool")
  const out = await executeToolCore({
    toolName: "projects:create",
    orgId: args.orgId,
    actor,
    params: { projectId: args.projectId, title: args.title, description: args.description },
    origin: args.call.origin,
    threadId: args.call.threadId,
  })
  if ("error" in out) {
    log.warn(
      { orgId: args.orgId, code: out.error.code, message: out.error.message },
      "call follow-up task not created",
    )
    const status = out.error.status ?? (out.error.code === "forbidden" ? 403 : undefined)
    throw new CallError(
      status === 400 || status === 403 || status === 404 || status === 422 ? status : 502,
      out.error.code,
      out.error.message,
    )
  }
  if ("blocked" in out) {
    throw new CallError(409, "task_needs_approval", "Creating this task needs an approval")
  }
  const data = out.data as { id?: unknown; task?: { id?: unknown } } | null
  const id = typeof data?.id === "string" ? data.id : data?.task?.id
  if (typeof id !== "string") {
    throw new CallError(502, "task_not_created", "The task was not created")
  }
  return id
}

function taskDescription(f: Extract<StoredFollowup, { kind: "task" }>, documentId: string | null) {
  const body = f.description?.trim() ?? ""
  const link = documentId
    ? `@[${serverT("en", "calls.documentTranscript")}](knowledge:document:${documentId})`
    : ""
  return [body, link].filter(Boolean).join("\n\n")
}

export async function applyFollowup(
  input: CallActor & { n: number; projectId?: string; call: RestToolCall },
  rls: RlsRunner,
  createTask: CreateTask = defaultCreateTask,
): Promise<ApplyResult> {
  const view = await readCallSummary(input, rls)
  const suggested = view.followups[input.n]
  if (!suggested) throw new CallError(404, "followup_not_found", "No such follow-up")
  if (suggested.kind === "email") {
    return {
      kind: "email",
      draft: { to: suggested.to ?? [], subject: suggested.subject, body: suggested.body },
    }
  }
  const claimed = await claimFollowup(input)
  if (claimed.kind === "applied") return { kind: "task", taskId: claimed.taskId, created: false }
  let taskId: string
  try {
    taskId = await createTask({
      orgId: input.orgId,
      userId: input.userId,
      projectId: claimed.projectId,
      title: claimed.title,
      description: taskDescription(claimed.followup, view.documentId),
      call: input.call,
    })
  } catch (err) {
    await settleFollowup(input, claimed.token, null)
    throw err
  }
  await settleFollowup(input, claimed.token, taskId)
  return { kind: "task", taskId, created: true }
}

/** How long a click's claim on a follow-up holds while its task is being created. */
const APPLY_CLAIM_MS = 60_000

type Claim =
  | { kind: "applied"; taskId: string }
  | {
      kind: "claimed"
      token: string
      projectId: string
      title: string
      followup: Extract<StoredFollowup, { kind: "task" }>
    }

/**
 * The (call, n) apply happens once: under the summary row's lock, a follow-up
 * already applied answers its task; one being applied by another click
 * answers 409 (retry); otherwise this click claims it. The task itself is
 * created outside the lock (the projects path takes its own connections), and
 * `settleFollowup` records it.
 */
async function claimFollowup(input: CallActor & { n: number; projectId?: string }): Promise<Claim> {
  return withPrivilegedDb(input.orgId, "calls:followup-claim", async (tx) => {
    const [locked] = await tx
      .select({ followups: callSummaries.followups })
      .from(callSummaries)
      .where(and(eq(callSummaries.callId, input.callId), eq(callSummaries.orgId, input.orgId)))
      .for("update")
      .limit(1)
    const followups = asFollowups(locked?.followups)
    const current = followups[input.n]
    if (current?.kind !== "task") {
      throw new CallError(404, "followup_not_found", "No such follow-up")
    }
    const task = current
    if (task.appliedTaskId) return { kind: "applied", taskId: task.appliedTaskId }
    if (task.applyingToken && Date.now() - (task.applyingAt ?? 0) < APPLY_CLAIM_MS) {
      throw new CallError(409, "followup_applying", "This follow-up is being created; try again")
    }
    if (!input.projectId) {
      throw new CallError(422, "project_required", "Choose the project the task goes in")
    }
    const token = randomUUID()
    await tx
      .update(callSummaries)
      .set({
        followups: drizzleSql`jsonb_set(jsonb_set(${callSummaries.followups}, ${`{${input.n},applyingToken}`}::text[], to_jsonb(${token}::text)), ${`{${input.n},applyingAt}`}::text[], to_jsonb(${Date.now()}::bigint))`,
      })
      .where(eq(callSummaries.callId, input.callId))
    const { applyingToken: _t, applyingAt: _a, ...followup } = task
    return { kind: "claimed", token, projectId: input.projectId, title: task.title, followup }
  })
}

/** Record the claimed apply's task (or release the claim when it failed). */
async function settleFollowup(
  input: CallActor & { n: number },
  token: string,
  taskId: string | null,
): Promise<void> {
  await withPrivilegedDb(input.orgId, "calls:followup-settle", async (tx) => {
    const path = (key: string) => `{${input.n},${key}}`
    await tx
      .update(callSummaries)
      .set({
        followups: taskId
          ? drizzleSql`jsonb_set((${callSummaries.followups} #- ${path("applyingToken")}::text[]) #- ${path("applyingAt")}::text[], ${path("appliedTaskId")}::text[], to_jsonb(${taskId}::text))`
          : drizzleSql`(${callSummaries.followups} #- ${path("applyingToken")}::text[]) #- ${path("applyingAt")}::text[]`,
      })
      .where(
        and(
          eq(callSummaries.callId, input.callId),
          eq(callSummaries.orgId, input.orgId),
          drizzleSql`${callSummaries.followups} -> (${input.n}::int) ->> 'applyingToken' = ${token}`,
        ),
      )
  })
}

/** The summary as the caller's own message in the call's thread. */
export function sharedSummaryText(view: SummaryView): string {
  const parts = [serverT("en", "calls.sharedSummary"), view.summary.text]
  if (view.summary.points.length > 0)
    parts.push(view.summary.points.map((p) => `- ${p}`).join("\n"))
  return parts.join("\n\n")
}
