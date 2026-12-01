// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A call's content for the people who were in it (D16, D25; S12, S13):
//   GET  /api/calls/:id/summary              the summary
//   GET  /api/calls/:id/transcript           the transcript's lines (D38)
//   POST /api/calls/:id/summary/share        post the summary as the caller's message
//
// The summary and the transcript are read through the CALLER'S row security:
// `call_summaries` answers a call member only (kernel.is_call_member: joined,
// still in the thread), so the policy alone decides who reads them. The
// transcript needs no Knowledge scope (D38). The web reads neither: its call
// card opens the call's transcript and summary documents (call-documents.ts,
// D64), which the agent and search read too. When a read answers nothing, a
// privileged look says why: 404 to someone outside the thread (the call is
// never confirmed), 403 `not_call_member` to a thread member who was not in
// the call, 404 `summary_not_found` to a call member while there is none.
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
import { guestSpeakerName } from "~/modules/calls/guest-target"
import { type CallActor, CallError, readCallForMember } from "~/modules/calls/service"
import { asCallSummary, type CallSummary } from "~/modules/calls/summary"
import { asStoredLines } from "~/modules/calls/transcript"
import { serverT } from "~/modules/i18n/server-i18n"

/** Runs a read under the caller's row security (the request's, in routes). */
export type RlsRunner = <T>(fn: (tx: RlsClient) => Promise<T>) => Promise<T>

export interface SummaryView {
  callId: string
  threadId: string
  summary: CallSummary
  /** The transcript document; a call member without Knowledge read cannot open it. */
  documentId: string | null
  /** The summary document (D64). */
  summaryDocumentId: string | null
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
        threadId: calls.threadId,
        documentId: calls.documentId,
        summaryDocumentId: calls.summaryDocumentId,
      })
      .from(callSummaries)
      .innerJoin(calls, eq(calls.id, callSummaries.callId))
      .where(and(eq(callSummaries.callId, input.callId), eq(callSummaries.orgId, input.orgId)))
      .limit(1)
    return r ?? null
  })
  const summary = row ? asCallSummary(row.summary) : null
  if (!row || !summary) return explainNoContent(input)
  return {
    callId: input.callId,
    threadId: row.threadId,
    summary,
    documentId: row.documentId,
    summaryDocumentId: row.summaryDocumentId,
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

/** The summary as the caller's own message in the call's thread. */
export function sharedSummaryText(view: SummaryView): string {
  const parts = [serverT("en", "calls.sharedSummary"), view.summary.text]
  if (view.summary.points.length > 0)
    parts.push(view.summary.points.map((p) => `- ${p}`).join("\n"))
  return parts.join("\n\n")
}
