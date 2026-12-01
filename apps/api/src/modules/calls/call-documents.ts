// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A call's transcript and its summary as two ordinary Knowledge documents
// (D23, D64), in the organization's "Call transcripts" folder.
//
//   - The folder is one per organization, made on first use with a fixed id
//     (callFolderId), shared (no owner): every member sees its name, and row
//     security on the folder's memberships shows a document's place in it only
//     to who may read that document.
//   - Each document has `org_access none` and `author_reads false`, so exactly
//     its grants read it: one viewer grant per call member (a user who joined
//     and is still in the thread, D16), the search projection recomputed from
//     them. Its creator is the org's calls system identity, never a person, so
//     nobody may edit it or widen who reads it, and an admin's wildcard grant
//     does not open it (Knowledge's sharing rule, enforced by row security and
//     the read check every REST, agent and search read runs).
//   - Names say when and with whom, in the org's language and time zone:
//     "Call with Tobias Braun and Amina Cherif, 1 Dec 2026, 14:30 - Transcript",
//     or the meeting's title for a scheduled call.
//   - The two documents link to each other and to the call's conversation.
//   - Writing again (the finaliser, the backfill) updates the same two
//     documents (`calls.document_id`, `calls.summary_document_id`), never adds
//     another.
//
// Every write is on the privileged pool: the finaliser has no user.

import { createHash, randomUUID } from "node:crypto"
import type { ShippedLocale } from "@liaison/shared"
import { and, asc, sql as drizzleSql, eq, isNotNull } from "drizzle-orm"
import { refreshDocumentLinks } from "~/apps/knowledge/links"
import { knowledgeRel } from "~/apps/knowledge/schema-refs"
import type { PrivilegedDb } from "~/db"
import {
  type Call,
  callParticipants,
  clientActions,
  resourceGrants,
  threadReferences,
  threads,
  users,
} from "~/db/schema/kernel"
import { schemaRef } from "~/db/schema-ref"
import { guestSpeakerName } from "~/modules/calls/guest-target"
import type { CallFollowup, CallSummary } from "~/modules/calls/summary"
import { renderTranscript, type TranscriptLine } from "~/modules/calls/transcript"
import { serverT } from "~/modules/i18n/server-i18n"
import { SYSTEM_USER_TYPE } from "~/modules/users/system-user"

export const CALL_DOCUMENT_RESOURCE = "knowledge.document"

// ---------------------------------------------------------------------------
// The system identity and the folder.
// ---------------------------------------------------------------------------

function namespacedUuid(namespace: string, orgId: string): string {
  const h = createHash("sha1").update(`${namespace}:${orgId}`).digest("hex")
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    `5${h.slice(13, 16)}`,
    ((Number.parseInt(h.slice(16, 17), 16) & 0x3) | 0x8).toString(16) + h.slice(17, 20),
    h.slice(20, 32),
  ].join("-")
}

/**
 * The call documents' creator: the org's calls system identity, never a
 * person (SK5). No person owns or created a call document, so no person may
 * edit it or widen who reads it: Knowledge lets only the owner, the creator,
 * an editor share, an org-wide editor audience or an edit scope write or
 * reshare a document (apps/knowledge/service.ts `assertCanWriteDocumentRow`),
 * and a call document has none of those. Every call member, the starter
 * included, holds a viewer grant and nothing more.
 *
 * `documents.created_by` references a user row, so the identity is one: a
 * deactivated, deterministic per-org system user named "Liaison" that cannot
 * sign in, the same shape as the erasure's "deleted user" sentinel
 * (modules/erasure/erase-user.ts). As a system user (modules/users/system-user.ts)
 * no list, count or picker of people shows it, and it can never be reactivated.
 */
const CALL_DOCUMENT_CREATOR_NAMESPACE = "c4115000-0000-4000-8000-00000000ca11"
/** The org's "Call transcripts" folder has this id, so making it is idempotent. */
const CALL_FOLDER_NAMESPACE = "c4115000-0000-4000-8000-0000f01de211"

export function callDocumentCreatorId(orgId: string): string {
  return namespacedUuid(CALL_DOCUMENT_CREATOR_NAMESPACE, orgId)
}

export function callFolderId(orgId: string): string {
  return namespacedUuid(CALL_FOLDER_NAMESPACE, orgId)
}

export async function ensureCallDocumentCreator(tx: PrivilegedDb, orgId: string): Promise<string> {
  const id = callDocumentCreatorId(orgId)
  await tx.execute(drizzleSql`
    INSERT INTO ${drizzleSql.raw(schemaRef("kernel"))}.users (id, org_id, email, name, status, user_type)
    VALUES (${id}::uuid, ${orgId}::uuid, ${`calls-system-${id}`}, 'Liaison', 'deactivated', ${SYSTEM_USER_TYPE})
    ON CONFLICT (id) DO NOTHING`)
  return id
}

/**
 * The org's "Call transcripts" folder, made on first use. A shared top-level
 * folder (no owner). Renamed or moved by an admin, it stays where they put it;
 * archived, it comes back with the next call's documents.
 */
export async function ensureCallFolder(
  tx: PrivilegedDb,
  orgId: string,
  locale: ShippedLocale,
): Promise<string> {
  const id = callFolderId(orgId)
  await tx.execute(drizzleSql`
    INSERT INTO ${knowledgeRel("collections")} (id, org_id, name, owner_user_id)
    VALUES (${id}::uuid, ${orgId}::uuid, ${serverT(locale, "calls.folderName")}, NULL)
    ON CONFLICT (id) DO UPDATE SET archived_at = NULL, updated_at = now()
      WHERE ${knowledgeRel("collections")}.archived_at IS NOT NULL`)
  return id
}

// ---------------------------------------------------------------------------
// Names and bodies.
// ---------------------------------------------------------------------------

export interface CallDocumentNaming {
  locale: ShippedLocale
  timeZone: string
  /** The meeting's title, for a scheduled call; null otherwise. */
  title: string | null
  /** Everyone who joined, members and guests, in join order. */
  people: string[]
}

const INTL_LOCALE: Record<string, string> = { en: "en-GB", fr: "fr-FR" }

function intlLocale(locale: ShippedLocale): string {
  return INTL_LOCALE[locale] ?? locale
}

/** "1 Dec 2026, 14:30" in the org's zone and language. */
export function callWhen(at: Date, locale: ShippedLocale, timeZone: string): string {
  const loc = intlLocale(locale)
  const day = new Intl.DateTimeFormat(loc, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone,
  }).format(at)
  const time = new Intl.DateTimeFormat(loc, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).format(at)
  return `${day}, ${time}`
}

/** "Call with A", "Call with A and B", "Call with A, B and C", "Call with A, B and 3 others". */
export function callWith(people: string[], locale: ShippedLocale): string {
  // One entry per person (loadCallNaming): two people may share a name.
  const names = people.map((p) => p.trim()).filter(Boolean)
  if (names.length === 0) return serverT(locale, "calls.documentCall")
  const [a, b, c] = names as [string, string?, string?]
  const list =
    names.length === 1
      ? a
      : names.length === 2
        ? serverT(locale, "calls.documentNamesTwo", { a, b: b ?? "" })
        : names.length === 3
          ? serverT(locale, "calls.documentNamesThree", { a, b: b ?? "", c: c ?? "" })
          : serverT(locale, "calls.documentNamesMore", {
              a,
              b: b ?? "",
              count: String(names.length - 2),
            })
  return serverT(locale, "calls.documentWith", { names: list })
}

export function callDocumentTitle(
  call: Pick<Call, "startedAt" | "createdAt">,
  naming: CallDocumentNaming,
  kind: "transcript" | "summary",
): string {
  const at = call.startedAt ?? call.createdAt
  return serverT(naming.locale, "calls.documentName", {
    what: naming.title?.trim() || callWith(naming.people, naming.locale),
    when: callWhen(at, naming.locale, naming.timeZone),
    kind: serverT(
      naming.locale,
      kind === "transcript" ? "calls.documentTranscript" : "calls.documentSummary",
    ),
  })
}

function hhmm(at: Date, naming: CallDocumentNaming): string {
  return new Intl.DateTimeFormat(intlLocale(naming.locale), {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: naming.timeZone,
  }).format(at)
}

/** The lines both documents start with: who, the conversation, the other document. */
function header(
  call: Call,
  naming: CallDocumentNaming,
  other: { kind: "transcript" | "summary"; id: string } | null,
): string {
  const t = (key: string, params?: Record<string, string>) => serverT(naming.locale, key, params)
  const parts = [`${t("calls.documentPeople")}: ${naming.people.join(", ") || "-"}`]
  parts.push(
    `${t("calls.documentConversation")}: [${t("calls.documentOpenConversation")}](thread:${call.threadId})`,
  )
  if (other) {
    parts.push(
      `${t(other.kind === "transcript" ? "calls.documentTranscript" : "calls.documentSummary")}: [](knowledge:document:${other.id})`,
    )
  }
  return parts.join("  \n")
}

export function transcriptBody(
  call: Call,
  naming: CallDocumentNaming,
  lines: TranscriptLine[],
  summaryDocumentId: string | null,
): string {
  const t = (key: string, params?: Record<string, string>) => serverT(naming.locale, key, params)
  const startMs = (call.startedAt ?? call.createdAt).getTime()
  const offAtMs = call.transcriptionOffAt ? call.transcriptionOffAt.getTime() - startMs : null
  const before = offAtMs === null ? lines : lines.filter((l) => l.offsetMs < offAtMs)
  const after = offAtMs === null ? [] : lines.filter((l) => l.offsetMs >= offAtMs)
  const parts = [
    header(call, naming, summaryDocumentId ? { kind: "summary", id: summaryDocumentId } : null),
    `## ${t("calls.documentTranscript")}`,
    renderTranscript(before),
  ]
  if (call.transcriptionOffAt) {
    parts.push(
      `_${t("calls.documentTranscriptionOff", { time: hhmm(call.transcriptionOffAt, naming) })}_`,
    )
    if (after.length > 0) parts.push(renderTranscript(after))
  }
  return parts.join("\n\n")
}

function followupLine(f: CallFollowup, locale: ShippedLocale): string {
  if (f.kind === "task") {
    return f.description ? `- ${f.title}: ${f.description}` : `- ${f.title}`
  }
  const to = f.to && f.to.length > 0 ? ` (${f.to.join(", ")})` : ""
  return `- ${serverT(locale, "calls.documentFollowupEmail", { subject: f.subject })}${to}`
}

export function summaryBody(
  call: Call,
  naming: CallDocumentNaming,
  summary: CallSummary,
  followups: CallFollowup[],
  transcriptDocumentId: string,
): string {
  const t = (key: string) => serverT(naming.locale, key)
  const parts = [
    header(call, naming, { kind: "transcript", id: transcriptDocumentId }),
    `## ${t("calls.documentSummary")}`,
    summary.text,
  ]
  if (summary.points.length > 0) parts.push(summary.points.map((p) => `- ${p}`).join("\n"))
  if (summary.capped) parts.push(`_${t("calls.documentSummaryCapped")}_`)
  if (followups.length > 0) {
    parts.push(
      `## ${t("calls.documentFollowups")}`,
      followups.map((f) => followupLine(f, naming.locale)).join("\n"),
    )
  }
  return parts.join("\n\n")
}

// ---------------------------------------------------------------------------
// Who and what.
// ---------------------------------------------------------------------------

/** Everyone who joined (members and guests, names as they are now) and the meeting's title. */
export async function loadCallNaming(
  tx: PrivilegedDb,
  call: Call,
  locale: ShippedLocale,
  timeZone: string,
): Promise<CallDocumentNaming> {
  const rows = await tx
    .select({
      userId: callParticipants.userId,
      name: users.name,
      guestName: drizzleSql<
        string | null
      >`coalesce(${clientActions.typedName}, ${clientActions.invitedName})`,
    })
    .from(callParticipants)
    .leftJoin(users, eq(users.id, callParticipants.userId))
    .leftJoin(clientActions, eq(clientActions.id, callParticipants.clientActionId))
    .where(and(eq(callParticipants.callId, call.id), isNotNull(callParticipants.joinedAt)))
    .orderBy(asc(callParticipants.joinedAt), asc(callParticipants.identity))
  const seen = new Set<string>()
  const people: string[] = []
  for (const r of rows) {
    const key = r.userId ?? `guest:${r.guestName ?? ""}:${people.length}`
    if (seen.has(key)) continue
    seen.add(key)
    people.push(r.userId ? r.name || "Member" : guestSpeakerName(r.guestName))
  }
  let title: string | null = null
  if (call.scheduledAt || call.calendarEventRef) {
    const [thread] = await tx
      .select({ title: threads.title })
      .from(threads)
      .where(eq(threads.id, call.threadId))
      .limit(1)
    title = thread?.title?.trim() || null
  }
  return { locale, timeZone, title, people }
}

// ---------------------------------------------------------------------------
// Writing.
// ---------------------------------------------------------------------------

async function recomputeDocumentAcl(
  tx: PrivilegedDb,
  orgId: string,
  documentId: string,
): Promise<void> {
  await tx.execute(
    drizzleSql`SELECT ${drizzleSql.raw(schemaRef("kernel"))}.recompute_search_acl(${CALL_DOCUMENT_RESOURCE}, ${documentId}::uuid, ${orgId}::uuid)`,
  )
}

/**
 * The document's user grants are exactly `members` (viewer), then the search
 * projection is recomputed from them (sharing/service.ts `recomputeSearchAcl`).
 * The same shape as `replaceGrants` for the user kind, on the privileged
 * transaction (it has no request actor whose sharing rights the grants
 * table's policy could check).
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

/** Write (or rewrite) one call document, file it in the folder, grant it, link it to the thread. */
async function upsertCallDocument(
  tx: PrivilegedDb,
  call: Call,
  input: {
    id: string
    existed: boolean
    title: string
    body: string
    folderId: string
    creator: string
    members: string[]
    addedBy: string
  },
): Promise<void> {
  await tx.execute(drizzleSql`
    INSERT INTO ${knowledgeRel("documents")}
      (id, org_id, title, summary, body, document_scope, owner_user_id, participant_ids,
       team, sensitivity, review_status, revision, created_by, org_access, edit_scope,
       required_scopes, author_reads, links_indexed_at)
    VALUES (
      ${input.id}::uuid, ${call.orgId}::uuid, ${input.title}, NULL, ${input.body},
      'organization', NULL, NULL, '[]'::jsonb, 'confidential', 'unverified',
      1, ${input.creator}::uuid, 'none', NULL, ARRAY[]::text[], false, now()
    )
    ON CONFLICT (id) DO UPDATE SET
      title = EXCLUDED.title,
      body = EXCLUDED.body,
      org_access = 'none',
      author_reads = false,
      revision = ${knowledgeRel("documents")}.revision + 1,
      updated_at = now()`)
  await refreshDocumentLinks(tx, call.orgId, input.id, input.body)
  await tx.execute(drizzleSql`
    INSERT INTO ${knowledgeRel("collection_memberships")} (org_id, collection_id, target_type, target_id)
    VALUES (${call.orgId}::uuid, ${input.folderId}::uuid, 'document', ${input.id}::uuid)
    ON CONFLICT (org_id, collection_id, target_type, target_id) DO NOTHING`)
  await grantCallDocument(tx, call.orgId, input.id, input.members, null)
  await tx
    .insert(threadReferences)
    .values({
      threadId: call.threadId,
      orgId: call.orgId,
      app: "knowledge",
      entityType: "document",
      entityId: input.id,
      addedBy: input.addedBy,
    })
    .onConflictDoNothing()
  await tx.queueEvent({
    app: "knowledge",
    entity: "document",
    action: input.existed ? "update" : "create",
    entityId: input.id,
    data: { id: input.id, documentScope: "organization", callId: call.id },
    actorType: "system",
    orgId: call.orgId,
  })
}

export interface CallDocumentsInput {
  members: string[]
  /** Who the thread references are added by (a call member). */
  addedBy: string
  lines: TranscriptLine[]
  summary: { summary: CallSummary; followups: CallFollowup[] } | null
  naming: CallDocumentNaming
}

/**
 * The call's transcript document and, when it has a summary, its summary
 * document: the same two rows every time (`calls.document_id`,
 * `calls.summary_document_id`). The caller stores the ids on the call.
 */
export async function writeCallDocuments(
  tx: PrivilegedDb,
  call: Call,
  input: CallDocumentsInput,
): Promise<{ transcriptDocumentId: string; summaryDocumentId: string | null }> {
  const creator = await ensureCallDocumentCreator(tx, call.orgId)
  const folderId = await ensureCallFolder(tx, call.orgId, input.naming.locale)
  const transcriptDocumentId = call.documentId ?? randomUUID()
  const summaryDocumentId = input.summary ? (call.summaryDocumentId ?? randomUUID()) : null
  const common = { folderId, creator, members: input.members, addedBy: input.addedBy }
  await upsertCallDocument(tx, call, {
    ...common,
    id: transcriptDocumentId,
    existed: call.documentId !== null,
    title: callDocumentTitle(call, input.naming, "transcript"),
    body: transcriptBody(call, input.naming, input.lines, summaryDocumentId),
  })
  if (input.summary && summaryDocumentId) {
    await upsertCallDocument(tx, call, {
      ...common,
      id: summaryDocumentId,
      existed: call.summaryDocumentId !== null,
      title: callDocumentTitle(call, input.naming, "summary"),
      body: summaryBody(
        call,
        input.naming,
        input.summary.summary,
        input.summary.followups,
        transcriptDocumentId,
      ),
    })
  }
  return { transcriptDocumentId, summaryDocumentId }
}

/** The call's documents (transcript, then summary when there is one). */
export function callDocumentIds(call: Pick<Call, "documentId" | "summaryDocumentId">): string[] {
  return [call.documentId, call.summaryDocumentId].filter((id): id is string => !!id)
}

/** Remove one user's grant on each of these documents (a member who left the thread). */
export async function revokeDocumentGrants(
  tx: PrivilegedDb,
  orgId: string,
  documentIds: string[],
  userId: string,
): Promise<number> {
  let revoked = 0
  for (const documentId of documentIds) {
    const gone = await tx
      .delete(resourceGrants)
      .where(
        and(
          eq(resourceGrants.orgId, orgId),
          eq(resourceGrants.resourceType, CALL_DOCUMENT_RESOURCE),
          eq(resourceGrants.resourceId, documentId),
          eq(resourceGrants.granteeKind, "user"),
          eq(resourceGrants.grantee, userId.toLowerCase()),
        ),
      )
      .returning({ id: resourceGrants.id })
    if (gone.length > 0) {
      revoked += gone.length
      await recomputeDocumentAcl(tx, orgId, documentId)
    }
  }
  return revoked
}
