// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Mail's rows for a company's or a contact's timeline (`mail:activity_read`):
 * one per message with one of the people, newest first, read under the
 * caller's row security, so a colleague's private mailbox gives no row. A
 * message whose content is sealed reads "Message": its date and direction only.
 *
 * Every message row read is checked by mail's row security (its conversation
 * must be visible), and the planner may run that check as a subquery per row.
 * The people's conversations are read first, with their message counts, and
 * the read is chosen from them:
 *
 * - `scan`, for most mailboxes: every message of the conversations, sorted. A
 *   few hundred rows, the cheapest read there is.
 * - `bounded`, when the conversations hold many more messages than a page can
 *   reach in them: per conversation, the messages run newest first on the
 *   (org, conversation, sent_at) index from the cursor. The newest `limit` of
 *   them give the oldest millisecond the page can reach in that conversation
 *   (`floor`: rows are ordered on their millisecond, then id, so one in the
 *   same millisecond as the last of those may still rank above it), and the
 *   rows from that millisecond up are the conversation's candidates. Messages
 *   never sent (synced only) get the same floor on their synced time. 20 000
 *   messages of one company read about 2 x 50 x 30 rows, not 20 000
 *   (activity-scale.integration.test.ts).
 *
 * Both reads answer the same rows.
 */
import { sql as drizzleSql } from "drizzle-orm"
import { extractRows, type RlsClient } from "~/db"
import { schemaRef } from "~/db/schema-ref"
import { quoteIdent } from "~/lib/sql-utils"
import {
  type ActivitySourceAnswer,
  type ActivitySourceInput,
  newestFirst,
  olderThanCursor,
  parseSourceInput,
  withReadOnlySource,
} from "~/modules/contacts/activity"

const tableRef = (schema: string, name: string) =>
  drizzleSql.raw(`${quoteIdent(schemaRef(schema))}.${quoteIdent(name)}`)
const mailTable = (name: string) => tableRef("app_mail", name)
const AT = drizzleSql.raw("s.at")
const NID = drizzleSql.raw("s.nid")
const N_SENT = drizzleSql.raw("n.sent_at")
const N_AT = drizzleSql.raw("date_trunc('milliseconds', n.sent_at)")
const N_NID = drizzleSql.raw("n.id::text")
const M_SENT = drizzleSql.raw("m.sent_at")
const M_AT = drizzleSql.raw("date_trunc('milliseconds', m.sent_at)")
const M_NID = drizzleSql.raw("m.id::text")
const U_SYNCED = drizzleSql.raw("n.synced_at")
const U_AT = drizzleSql.raw("date_trunc('milliseconds', n.synced_at)")
const V_SYNCED = drizzleSql.raw("m.synced_at")
const V_AT = drizzleSql.raw("date_trunc('milliseconds', m.synced_at)")

export type MailActivityStrategy = "scan" | "bounded"

/** Up to this many messages in the people's conversations, the scan reads them all. */
export const MAIL_SCAN_MAX_MESSAGES = 500

/**
 * The read for conversations of these sizes. The bounded read takes up to
 * `limit` rows twice per conversation (the floor, then the candidates), plus
 * its index probes: it pays only when the conversations hold several times
 * what it reads (one company's long threads), never for many short ones.
 */
export function chooseMailStrategy(
  messageCounts: readonly number[],
  limit: number,
): MailActivityStrategy {
  let total = 0
  let reach = 0
  for (const n of messageCounts) {
    total += n
    reach += Math.min(n, limit)
  }
  return total > MAIL_SCAN_MAX_MESSAGES && total > 4 * reach ? "bounded" : "scan"
}

/**
 * A message older than the page cursor: the exact comparison, plus the range
 * on the raw `sent_at` (or `synced_at`) it implies (a millisecond past the cursor's `at`),
 * which the (org, conversation, sent_at) index can start from.
 */
function rowBefore(
  sent: ReturnType<typeof drizzleSql.raw>,
  at: ReturnType<typeof drizzleSql.raw>,
  nid: ReturnType<typeof drizzleSql.raw>,
  input: ActivitySourceInput,
) {
  if (!input.before) return drizzleSql`TRUE`
  return drizzleSql`${sent} < ${input.before.at}::timestamptz + interval '1 millisecond'
    AND ${olderThanCursor(at, nid, input)}`
}

interface MailRow {
  nid: string
  at: string | Date
  direction: string
  subject: string | null
  sealed: boolean
  contact_id: string | null
  conversation_id: string
  who: string | null
}

export async function mailActivityRows(
  db: RlsClient,
  orgId: string,
  raw: unknown,
  /** Tests only: force a read, or see which one was chosen. */
  options: { strategy?: MailActivityStrategy; chosen?: (s: MailActivityStrategy) => void } = {},
): Promise<ActivitySourceAnswer> {
  const input = parseSourceInput(raw)
  if (input.contactIds.length === 0) return { rows: [] }
  const ids = `{${input.contactIds.join(",")}}`
  const conversations = extractRows<{
    id: string
    contact_id: string | null
    who: string | null
    message_count: number
  }>(
    await db.execute(drizzleSql`
      SELECT c.id::text AS id, c.contact_id::text AS contact_id, ct.name AS who,
             c.message_count::int AS message_count
        FROM ${mailTable("conversations")} c
        LEFT JOIN ${tableRef("kernel", "contacts")} ct ON ct.id = c.contact_id AND ct.org_id = c.org_id
       WHERE c.org_id = ${orgId}::uuid AND c.contact_id = ANY(${ids}::uuid[])`),
  )
  if (conversations.length === 0) return { rows: [] }
  const strategy =
    options.strategy ??
    chooseMailStrategy(
      conversations.map((c) => Number(c.message_count) || 0),
      input.limit,
    )
  options.chosen?.(strategy)
  const rows =
    strategy === "scan"
      ? await scanRows(db, orgId, ids, input)
      : await boundedRows(db, orgId, conversations, input)
  return {
    rows: rows.map((r) => {
      const subject = r.sealed ? null : r.subject?.trim() || null
      const title = r.sealed
        ? "Message"
        : r.direction === "outbound"
          ? `${subject ?? "(no subject)"} sent to ${r.who ?? "them"}`
          : (subject ?? "(no subject)")
      return {
        id: r.nid,
        at: new Date(r.at).toISOString(),
        title,
        who: r.who,
        contactId: r.contact_id,
        href: { app: "mail", entityType: "conversation", entityId: r.conversation_id },
      }
    }),
  }
}

/** Every message of the people's conversations, sorted: the read for most mailboxes. */
async function scanRows(
  db: RlsClient,
  orgId: string,
  ids: string,
  input: ActivitySourceInput,
): Promise<MailRow[]> {
  return extractRows<MailRow>(
    await db.execute(drizzleSql`
      SELECT * FROM (
        SELECT m.id::text AS nid,
               date_trunc('milliseconds', COALESCE(m.sent_at, m.synced_at)) AS at,
               m.direction, m.subject,
               (m.subject IS NULL AND m.subject_ciphertext IS NOT NULL) AS sealed,
               cv.contact_id::text AS contact_id, m.conversation_id::text AS conversation_id,
               ct.name AS who
          FROM ${mailTable("messages")} m
          JOIN ${mailTable("conversations")} cv ON cv.id = m.conversation_id AND cv.org_id = m.org_id
          LEFT JOIN ${tableRef("kernel", "contacts")} ct ON ct.id = cv.contact_id AND ct.org_id = cv.org_id
         WHERE m.org_id = ${orgId}::uuid AND cv.contact_id = ANY(${ids}::uuid[])
           AND COALESCE(m.sent_at, m.synced_at) IS NOT NULL
      ) s
      WHERE ${olderThanCursor(AT, NID, input)}
      ${newestFirst(AT, NID, input)}`),
  )
}

/**
 * Per conversation, the rows a page can reach, newest first on the index. In a
 * savepoint of its own, rolled back, so the planner setting it needs ends with
 * it and never reaches the caller's transaction.
 */
async function boundedRows(
  db: RlsClient,
  orgId: string,
  conversations: ReadonlyArray<{ id: string; contact_id: string | null; who: string | null }>,
  input: ActivitySourceInput,
): Promise<MailRow[]> {
  const byId = new Map(conversations.map((c) => [c.id, c]))
  const cvIds = `{${conversations.map((c) => c.id).join(",")}}`
  const rows = await withReadOnlySource(db, async (tx) => {
    // Read in index order, a conversation's rows stop after the page. A bitmap
    // read instead takes every message of the conversation, each through the
    // row-security check, before sorting; the planner prefers it whenever it
    // guesses a conversation small.
    await tx.execute(drizzleSql`SET LOCAL enable_bitmapscan = off`)
    return extractRows<Omit<MailRow, "contact_id" | "who">>(
      await tx.execute(drizzleSql`
        SELECT * FROM (
          SELECT m.id::text AS nid,
                 date_trunc('milliseconds', COALESCE(m.sent_at, m.synced_at)) AS at,
                 m.direction, m.subject,
                 (m.subject IS NULL AND m.subject_ciphertext IS NOT NULL) AS sealed,
                 m.conversation_id::text AS conversation_id
            FROM unnest(${cvIds}::uuid[]) AS cv(id)
            CROSS JOIN LATERAL (
              SELECT date_trunc('milliseconds', min(newest.sent_at)) AS floor
                FROM (
                  SELECT n.sent_at FROM ${mailTable("messages")} n
                   WHERE n.org_id = ${orgId}::uuid AND n.conversation_id = cv.id
                     AND n.sent_at IS NOT NULL AND ${rowBefore(N_SENT, N_AT, N_NID, input)}
                   ORDER BY n.sent_at DESC
                   LIMIT ${input.limit}
                ) newest
            ) sent
            CROSS JOIN LATERAL (
              SELECT date_trunc('milliseconds', min(newest.synced_at)) AS floor
                FROM (
                  SELECT n.synced_at FROM ${mailTable("messages")} n
                   WHERE n.org_id = ${orgId}::uuid AND n.conversation_id = cv.id
                     AND n.sent_at IS NULL AND n.synced_at IS NOT NULL
                     AND ${rowBefore(U_SYNCED, U_AT, N_NID, input)}
                   ORDER BY n.synced_at DESC
                   LIMIT ${input.limit}
                ) newest
            ) unsent
            CROSS JOIN LATERAL (
              SELECT m.id, m.sent_at, m.synced_at, m.direction, m.subject, m.subject_ciphertext, m.conversation_id
                FROM ${mailTable("messages")} m
               WHERE m.org_id = ${orgId}::uuid AND m.conversation_id = cv.id
                 AND m.sent_at IS NOT NULL AND m.sent_at >= sent.floor
                 AND ${rowBefore(M_SENT, M_AT, M_NID, input)}
              UNION ALL
              SELECT m.id, m.sent_at, m.synced_at, m.direction, m.subject, m.subject_ciphertext, m.conversation_id
                FROM ${mailTable("messages")} m
               WHERE m.org_id = ${orgId}::uuid AND m.conversation_id = cv.id
                 AND m.sent_at IS NULL AND m.synced_at >= unsent.floor
                 AND ${rowBefore(V_SYNCED, V_AT, M_NID, input)}
            ) m
        ) s
        WHERE ${olderThanCursor(AT, NID, input)}
        ${newestFirst(AT, NID, input)}`),
    )
  })
  return rows.map((r) => {
    const cv = byId.get(r.conversation_id)
    return { ...r, contact_id: cv?.contact_id ?? null, who: cv?.who ?? null }
  })
}
