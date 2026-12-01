// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * The call tool (spec C3 "Agent tools"; D16, D38, D64; S14): an agent finds a
 * call its person was in.
 *
 *   calls_list({with?, since?, limit?})  the calls the acting user was IN,
 *                                        newest first, with who took part and
 *                                        the references of the call's
 *                                        transcript and summary documents
 *
 * What was said is read from those documents with the Knowledge tools
 * (knowledge get and search), under the documents' own grants: exactly the
 * call members read them (call-documents.ts). A guest's words there are
 * fenced outside text and the read marks the turn (outside-text.ts
 * `callDocumentsWithGuests`).
 *
 * It answers only calls the acting user is a CALL MEMBER of (joined, still in
 * the thread: `kernel.is_call_member`), never every call of a thread they
 * belong to (D16).
 */
import { and, desc, sql as drizzleSql, eq, inArray, isNotNull } from "drizzle-orm"
import { z } from "zod"
import type { RlsClient } from "~/db"
import { callParticipants, calls, users } from "~/db/schema/kernel"
import { schemaRef } from "~/db/schema-ref"
import { toolRegistry } from "~/modules/apps/app-registries"

interface CallToolContext {
  userId: string
  orgId: string
  db: RlsClient
}

const isCallMember = (userId: string) =>
  drizzleSql`${drizzleSql.raw(schemaRef("kernel"))}.is_call_member(${calls.id}, ${userId}::uuid)`

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface Person {
  userId: string | null
  name: string
  guest: boolean
}

async function participantsOf(
  db: RlsClient,
  orgId: string,
  callIds: string[],
): Promise<Map<string, Person[]>> {
  const out = new Map<string, Person[]>()
  if (callIds.length === 0) return out
  const rows = await db
    .select({
      callId: callParticipants.callId,
      userId: callParticipants.userId,
      name: users.name,
    })
    .from(callParticipants)
    .leftJoin(users, eq(users.id, callParticipants.userId))
    .where(
      and(
        eq(callParticipants.orgId, orgId),
        inArray(callParticipants.callId, callIds),
        isNotNull(callParticipants.joinedAt),
      ),
    )
  for (const r of rows) {
    const list = out.get(r.callId) ?? []
    const person: Person = r.userId
      ? { userId: r.userId, name: r.name || "Member", guest: false }
      : { userId: null, name: "Guest", guest: true }
    // One entry per person (several devices are one participant).
    if (!list.some((p) => p.userId !== null && p.userId === person.userId)) list.push(person)
    out.set(r.callId, list)
  }
  return out
}

function seconds(start: Date | null, end: Date | null): number | null {
  if (!start || !end) return null
  return Math.max(0, Math.round((end.getTime() - start.getTime()) / 1000))
}

export async function handleCallsList(
  params: { with?: string; since?: string; limit?: number },
  ctx: CallToolContext,
): Promise<unknown> {
  const limit = Math.min(Math.max(params.limit ?? 10, 1), 50)
  const since = params.since ? new Date(params.since) : null
  if (since && Number.isNaN(since.getTime())) {
    return { error: { code: "invalid_params", message: "since is not a date (use ISO 8601)." } }
  }
  const who = params.with?.trim()
  // "With X": another person who joined the call, by user id or by name.
  const withFilter = who
    ? drizzleSql`EXISTS (
        SELECT 1 FROM ${callParticipants} wp
          JOIN ${users} wu ON wu.id = wp.user_id
         WHERE wp.call_id = ${calls.id}
           AND wp.joined_at IS NOT NULL
           AND wp.user_id <> ${ctx.userId}::uuid
           AND ${
             UUID.test(who)
               ? drizzleSql`wp.user_id = ${who}::uuid`
               : drizzleSql`(wu.name ILIKE ${`%${who}%`} OR wu.email ILIKE ${`${who}%`})`
           })`
    : undefined
  const rows = await ctx.db
    .select({
      id: calls.id,
      threadId: calls.threadId,
      status: calls.status,
      startedAt: calls.startedAt,
      endedAt: calls.endedAt,
      createdAt: calls.createdAt,
      documentId: calls.documentId,
      summaryDocumentId: calls.summaryDocumentId,
    })
    .from(calls)
    .where(
      and(
        eq(calls.orgId, ctx.orgId),
        // The acting user was IN the call (D16): never a call of their thread they missed.
        isCallMember(ctx.userId),
        // The bound goes as ISO text with an explicit cast: a raw Date in a sql
        // template reaches postgres as Date#toString and fails the comparison.
        since
          ? drizzleSql`coalesce(${calls.startedAt}, ${calls.createdAt}) >= ${since.toISOString()}::timestamptz`
          : undefined,
        withFilter,
      ),
    )
    .orderBy(desc(drizzleSql`coalesce(${calls.startedAt}, ${calls.createdAt})`))
    .limit(limit)
  const people = await participantsOf(
    ctx.db,
    ctx.orgId,
    rows.map((r) => r.id),
  )
  return {
    calls: rows.map((r) => ({
      id: r.id,
      thread: `thread:${r.threadId}`,
      status: r.status,
      startedAt: (r.startedAt ?? r.createdAt).toISOString(),
      durationSec: seconds(r.startedAt, r.endedAt),
      participants: people.get(r.id) ?? [],
      transcript: r.documentId ? `knowledge:document:${r.documentId}` : null,
      summary: r.summaryDocumentId ? `knowledge:document:${r.summaryDocumentId}` : null,
    })),
    ...(rows.length === 0
      ? {
          note: who
            ? `No call you were in with someone matching "${who}". Check the name with kernel__users_search, or widen since.`
            : "No call you were in matches.",
        }
      : {}),
  }
}

type AnyHandler = (params: unknown, ctx: any) => Promise<unknown>

export function registerCallTools(orgId: string): void {
  toolRegistry.set([orgId, "kernel", "calls_list"], {
    appName: "kernel",
    name: "calls_list",
    deferLoading: true,
    readOnly: true,
    description:
      'List the calls the user was in (audio or video calls in conversations), newest first, with who took part, when, how long, and the references of its transcript and summary documents. "My call with Nico": pass with:"Nico" (a name, or a user id from kernel__users_search when several people share the name); since narrows by date (ISO 8601). Then read the summary or the transcript with knowledge__get (the id after knowledge:document:). Null when the call has none (transcription off, nothing said, no summary, or still being written).',
    searchKeywords: ["call", "calls", "appel", "appels", "visio", "réunion", "meeting"],
    requiredScopes: ["kernel:threads:read"],
    params: z.object({
      with: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe("Another person in the call: part of their name, their email, or their user id."),
      since: z.string().optional().describe("Only calls started on or after this date (ISO 8601)."),
      limit: z.number().int().min(1).max(50).optional(),
    }),
    handler: handleCallsList as AnyHandler,
  })
}
