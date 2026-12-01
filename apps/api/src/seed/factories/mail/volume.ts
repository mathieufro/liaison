// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A mailbox of real size: months of inbound and outbound mail and the delivery reports a
// sending mailbox collects, written set-wise so tens of thousands of rows take seconds. For
// reads whose cost grows with the mailbox (the send check on Home's draft cards), where a
// handful of messages would hide the slow path.
//
// Same category as `insertUnarmedMail` (UNARMED PLAINTEXT MAIL, privileged raw SQL): `app_mail`
// has no host-callable write service, so the rows go in as the sync handlers write them.
import { sql } from "drizzle-orm"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import { schemaRef } from "~/db/schema-ref"
import type { SeedContext } from "~/seed/context"

export interface MailVolumeInput {
  /** An unarmed mailbox of the org (`insertUnarmedMail`, or a test's own). */
  accountId: string
  /** Its owner for a personal mailbox, null for the org's shared one. */
  ownerUserId: string | null
  /** The mailbox's own address: the sender of every outbound message. */
  ownAddress: string
  inbound: number
  outbound: number
  /**
   * How many of the inbound messages are delivery reports (from a mailer daemon,
   * multipart/report, answering one of the outbound messages by In-Reply-To and References).
   */
  reports: number
  /** Messages per conversation. Default 10. */
  perConversation?: number
}

/**
 * Write `inbound + outbound` messages over `(inbound + outbound) / perConversation`
 * conversations, one every 10 minutes going back from `ctx.now`, synced a day ago. Senders
 * and recipients are `person<n>@client<m>.test`, so no draft address is among them.
 */
export async function insertMailVolume(ctx: SeedContext, input: MailVolumeInput): Promise<void> {
  const { orgId } = ctx
  const conversationsRel = sql.raw(`${schemaRef("app_mail")}.conversations`)
  const messagesRel = sql.raw(`${schemaRef("app_mail")}.messages`)
  const ownerType = input.ownerUserId === null ? "org" : "user"
  const now = ctx.now.toISOString()
  const per = input.perConversation ?? 10
  const conversations = Math.max(1, Math.ceil((input.inbound + input.outbound) / per))
  const own = JSON.stringify({ email: input.ownAddress })

  await withPrivilegedDb(orgId, "seed-mail-volume", async (tx) => {
    // Numbered conversations of this batch, so the messages join them by number.
    const batch = ctx.id("mail-volume", input.accountId)
    await tx.execute(sql`
      INSERT INTO ${conversationsRel}
        (id, org_id, account_id, owner_type, owner_id, external_thread_id, subject, snippet,
         status, labels, is_read, is_starred, last_message_at, message_count)
      SELECT gen_random_uuid(), ${orgId}::uuid, ${input.accountId}::uuid, ${ownerType},
             ${input.ownerUserId}::uuid, ${batch} || '-' || (g - 1), 'Subject ' || g, 'Snippet',
             'open', '[]'::jsonb, true, false,
             ${now}::timestamptz - make_interval(mins => g * 10), ${per}
        FROM generate_series(1, ${conversations}) g`)
    const convs = sql`(SELECT id, split_part(external_thread_id, '-', -1)::int AS n
                         FROM ${conversationsRel}
                        WHERE org_id = ${orgId}::uuid AND account_id = ${input.accountId}::uuid
                          AND external_thread_id LIKE ${`${batch}-%`})`
    await tx.execute(sql`
      INSERT INTO ${messagesRel}
        (id, org_id, conversation_id, account_id, external_message_id, external_provider_id,
         from_address, to_addresses, cc_addresses, bcc_addresses, subject, text_body, html_body,
         snippet, is_read, is_starred, labels, direction, sent_at, synced_at, raw_headers,
         owner_type, owner_id, in_reply_to, message_references)
      SELECT gen_random_uuid(), ${orgId}::uuid, c.id, ${input.accountId}::uuid,
             '<out-' || g || '-' || ${batch} || '@org.test>', ${batch} || '-out-' || g,
             ${own}::jsonb,
             jsonb_build_array(jsonb_build_object('email',
               'person' || (g % 3000) || '@client' || (g % 200) || '.test')),
             '[]'::jsonb, '[]'::jsonb, 'Re: subject ' || g, repeat('Outbound text. ', 40),
             '<p>' || repeat('Outbound html. ', 80) || '</p>', 'Outbound', true, false,
             '[]'::jsonb, 'outbound', ${now}::timestamptz - make_interval(mins => g * 10),
             ${now}::timestamptz - interval '1 day', '{}'::jsonb,
             ${ownerType}, ${input.ownerUserId}::uuid, NULL, '[]'::jsonb
        FROM generate_series(1, ${input.outbound}) g
        JOIN ${convs} c ON c.n = g % ${conversations}`)
    await tx.execute(sql`
      INSERT INTO ${messagesRel}
        (id, org_id, conversation_id, account_id, external_message_id, external_provider_id,
         from_address, to_addresses, cc_addresses, bcc_addresses, subject, text_body, html_body,
         snippet, is_read, is_starred, labels, direction, sent_at, synced_at, raw_headers,
         owner_type, owner_id, in_reply_to, message_references)
      SELECT gen_random_uuid(), ${orgId}::uuid, c.id, ${input.accountId}::uuid,
             '<in-' || g || '-' || ${batch} || '@client.test>', ${batch} || '-in-' || g,
             CASE WHEN g <= ${input.reports}
                  THEN '{"email":"mailer-daemon@mx.client.test"}'::jsonb
                  ELSE jsonb_build_object('email',
                         'person' || (g % 3000) || '@client' || (g % 200) || '.test') END,
             jsonb_build_array(${own}::jsonb), '[]'::jsonb, '[]'::jsonb,
             CASE WHEN g <= ${input.reports} THEN 'Undelivered Mail Returned to Sender'
                  ELSE 'Subject ' || g END,
             CASE WHEN g <= ${input.reports}
                  THEN 'Delivery to the following recipient failed permanently: gone' || g
                       || '@client.test ' || repeat('Diagnostic. ', 60)
                  ELSE repeat('Inbound text. ', 40) END,
             '<p>' || repeat('Inbound html body. ', 200) || '</p>', 'Inbound', true, false,
             '[]'::jsonb, 'inbound', ${now}::timestamptz - make_interval(mins => g * 10),
             ${now}::timestamptz - interval '1 day',
             CASE WHEN g <= ${input.reports}
                  THEN '{"content-type":"multipart/report; report-type=delivery-status"}'::jsonb
                  ELSE '{}'::jsonb END,
             ${ownerType}, ${input.ownerUserId}::uuid,
             CASE WHEN g <= ${input.reports} THEN '<out-' || g || '-' || ${batch} || '@org.test>' END,
             CASE WHEN g <= ${input.reports}
                  THEN jsonb_build_array('<out-' || g || '-' || ${batch} || '@org.test>')
                  ELSE '[]'::jsonb END
        FROM generate_series(1, ${input.inbound}) g
        JOIN ${convs} c ON c.n = g % ${conversations}`)
  })
  // Fresh statistics, as a mailbox of this size has in production (the table owner's analyze).
  await withSystemDb("seed-mail-volume-analyze", async (tx) => {
    await tx.execute(sql`ANALYZE ${messagesRel}`)
    await tx.execute(sql`ANALYZE ${conversationsRel}`)
  })
}

export interface ContactMailVolumeInput {
  /** An unarmed org mailbox (`ensureMailAccount`, `insertUnarmedMail`). */
  accountId: string
  /** The contact every conversation is filed under. */
  contactId: string
  /** Prefix of the conversations' thread ids, unique within the mailbox. */
  label: string
  conversations: number
  /** Messages per conversation, alternating outbound and inbound, sent within the last year. */
  perConversation: number
}

/**
 * A contact's mail at scale: `conversations` open conversations filed under the contact,
 * each holding `perConversation` messages with sent and synced times spread over the last
 * year. For reads whose cost grows with one person's or company's mail (the contact
 * timeline), set-wise so thousands of conversations take a second. `message_count` is left
 * at its default: call `recountContactMail` once every conversation is written.
 */
export async function insertContactMailVolume(
  ctx: SeedContext,
  input: ContactMailVolumeInput,
): Promise<void> {
  const { orgId } = ctx
  const conversationsRel = sql.raw(`${schemaRef("app_mail")}.conversations`)
  const messagesRel = sql.raw(`${schemaRef("app_mail")}.messages`)
  await withPrivilegedDb(orgId, "seed-contact-mail-volume", async (tx) => {
    await tx.execute(sql`
      INSERT INTO ${conversationsRel}
        (org_id, account_id, owner_type, external_thread_id, subject, status, contact_id)
      SELECT ${orgId}::uuid, ${input.accountId}::uuid, 'org',
             ${input.label} || '-' || g, 'Orders', 'open', ${input.contactId}::uuid
        FROM generate_series(1, ${input.conversations}::int) g`)
    await tx.execute(sql`
      INSERT INTO ${messagesRel}
        (org_id, conversation_id, account_id, external_message_id, direction, subject,
         sent_at, synced_at, owner_type)
      SELECT ${orgId}::uuid, cv.id, ${input.accountId}::uuid, 'x-' || cv.id || '-' || g,
             CASE WHEN g % 2 = 0 THEN 'inbound' ELSE 'outbound' END, 'Order ' || g,
             now() - (random() * interval '365 days'), now() - (random() * interval '365 days'),
             'org'
        FROM ${conversationsRel} cv, generate_series(1, ${input.perConversation}::int) g
       WHERE cv.org_id = ${orgId}::uuid AND cv.contact_id = ${input.contactId}::uuid
         AND cv.external_thread_id LIKE ${`${input.label}-%`}`)
  })
}

/**
 * `n` outbound messages synced and never sent (no `sent_at`), in the contact's first
 * conversation by id: what a synced draft folder leaves in a thread.
 */
export async function insertNeverSentMail(
  ctx: SeedContext,
  input: { accountId: string; contactId: string; count: number },
): Promise<void> {
  const { orgId } = ctx
  const conversationsRel = sql.raw(`${schemaRef("app_mail")}.conversations`)
  const messagesRel = sql.raw(`${schemaRef("app_mail")}.messages`)
  await withPrivilegedDb(orgId, "seed-never-sent-mail", async (tx) => {
    await tx.execute(sql`
      INSERT INTO ${messagesRel}
        (org_id, conversation_id, account_id, external_message_id, direction, subject,
         sent_at, synced_at, owner_type)
      SELECT ${orgId}::uuid, cv.id, ${input.accountId}::uuid, 'unsent-' || cv.id || '-' || g,
             'outbound', 'Draft ' || g, NULL, now() - (random() * interval '365 days'), 'org'
        FROM (SELECT id FROM ${conversationsRel}
               WHERE org_id = ${orgId}::uuid AND contact_id = ${input.contactId}::uuid
               ORDER BY id LIMIT 1) cv,
             generate_series(1, ${input.count}::int) g`)
  })
}
