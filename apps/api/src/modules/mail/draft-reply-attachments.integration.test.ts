// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A reply sent from a draft with a file on it (the phone apps' mail composer:
// draft, upload onto the draft, send the draft), through the draft send route
// under the person's own database context. The file must leave with the mail
// AND stay on the sent message: before the fix it stayed on the deleted draft
// and the conversation listed the reply with no attachment.

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { Hono } from "hono"
import type { AppEnv } from "~/app"
import { sql } from "~/db"
import { type UserContext, withRlsContext } from "~/db/rls"
import { putObject } from "~/infra/storage/object-storage"
import { ensureAppsForOrg } from "~/modules/apps/init"
import { SandboxBridgeTestAccess } from "~/modules/apps/sandbox/bridge/shared"
import { initSandboxPool, shutdownSandboxPool } from "~/modules/apps/sandbox/pool"
import { mailRoutes } from "~/modules/mail/routes"
import * as mailService from "~/modules/mail/service"
import { seedContext } from "~/seed/context"
import { bootstrapAdminCtx } from "~/tests/helpers/agent-ctx"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"
import { ensureMailAccount } from "../../../test-support/seed/mail"

let orgId = ""
let userId = ""
let admin: UserContext
let accountId = ""
const sent: Array<Record<string, unknown>> = []
const suffix = crypto.randomUUID().slice(0, 8)

beforeAll(async () => {
  await acquireTestLock()
  await initSandboxPool()
  const a = await bootstrapAdminCtx()
  orgId = a.orgId
  userId = a.userId
  admin = {
    ...a.actor,
    scopes: [...a.actor.scopes, "mail:conversations:write", "mail:conversations:read"],
  }
  await ensureAppsForOrg(orgId)
  SandboxBridgeTestAccess.setSmtpSend(async (_connection, _identifier, message) => {
    sent.push(message as Record<string, unknown>)
    return { messageId: `<reply-${suffix}-${sent.length}@org.test>`, deliveryState: "delivered" }
  })
  const ctx = seedContext({ orgId, now: new Date() })
  accountId = (
    await ensureMailAccount(ctx, {
      ownerType: "org",
      userId,
      email: "support@org.test",
      provider: "imap",
    })
  ).accountId
}, 120_000)

afterAll(async () => {
  SandboxBridgeTestAccess.setSmtpSend(null)
  await sql`DELETE FROM kernel.files WHERE org_id = ${orgId} AND filename = ${`quote-${suffix}.pdf`}`
  await shutdownSandboxPool()
  await releaseTestLock()
})

describe("a reply sent from a draft with a file", () => {
  it("keeps the file on the sent message, listed by the conversation", async () => {
    const app = new Hono<AppEnv>()
    app.use("*", async (c, next) => {
      c.set("userId", userId)
      c.set("orgId", orgId)
      c.set("scopes", admin.scopes as never)
      c.set("dimensionGrants", admin.dimensionGrants as never)
      c.set("roles", admin.roles as never)
      await next()
    })
    app.route("/api/mail", mailRoutes)
    const sendDraft = async (draftId: string, subject: string) => {
      const res = await app.request(`/api/mail/drafts/${draftId}/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          to: [{ email: `jane-${suffix}@acme.example` }],
          subject,
          textBody: "Quote attached.",
          htmlBody: "<p>Quote attached.</p>",
        }),
      })
      expect(res.status === 200 ? 200 : await res.text()).toBe(200)
    }

    // A conversation to reply in: the first mail of it.
    const subject = `Your volume quote ${suffix}`
    const first = await withRlsContext(admin, (tx) =>
      mailService.createDraft(tx as never, {
        orgId,
        userId,
        accountId,
        to: [{ email: `jane-${suffix}@acme.example` }],
        subject,
      }),
    )
    await sendDraft((first as { id: string }).id, subject)
    const [conversation] = await sql<Array<{ id: string }>>`
      SELECT conversation_id::text AS id FROM app_mail.messages WHERE org_id = ${orgId} AND subject = ${subject}`
    expect(conversation?.id).toBeDefined()
    // Jane answers: the reply goes back to her.
    await sql`
      INSERT INTO app_mail.messages (id, org_id, conversation_id, account_id, external_message_id, external_provider_id,
        from_address, to_addresses, cc_addresses, bcc_addresses, subject, text_body, snippet, is_read, is_starred, labels,
        direction, sent_at, owner_type, owner_id, message_references, raw_headers)
      SELECT gen_random_uuid(), ${orgId}, c.id, ${accountId}, ${`<jane-${suffix}@acme.example>`}, ${`jane-${suffix}`},
        ${JSON.stringify({ email: `jane-${suffix}@acme.example`, name: "Jane" })}::jsonb, '[{"email":"support@org.test"}]'::jsonb,
        '[]'::jsonb, '[]'::jsonb, ${subject}, 'Can you send the quote?', 'Can you send the quote?', false, false,
        '["INBOX"]'::jsonb, 'inbound', now(), c.owner_type, c.owner_id, '[]'::jsonb, '{}'::jsonb
      FROM app_mail.conversations c WHERE c.id = ${conversation.id}`

    // The reply's draft, with a file uploaded onto it (what the upload route leaves).
    const reply = (await withRlsContext(admin, (tx) =>
      mailService.createDraft(tx as never, {
        orgId,
        userId,
        accountId,
        conversationId: conversation.id,
      }),
    )) as { id: string }
    const filename = `quote-${suffix}.pdf`
    const bytes = Buffer.from("%PDF-1.4\nquote\n")
    const storageKey = `orgs/${orgId}/mail/draft/${reply.id}/${filename}`
    await putObject({ key: storageKey, body: bytes, contentType: "application/pdf" })
    const [file] = await sql<Array<{ id: string }>>`
      INSERT INTO kernel.files (id, org_id, app, entity_type, entity_id, filename, mime_type, size_bytes, storage_key, uploaded_by)
      VALUES (gen_random_uuid(), ${orgId}, 'mail', 'draft', ${reply.id}, ${filename}, 'application/pdf', ${bytes.byteLength}, ${storageKey}, ${userId})
      RETURNING id::text AS id`

    await sendDraft(reply.id, `Re: ${subject}`)

    // It left with the mail...
    const last = sent.at(-1) as { attachments?: Array<{ filename: string }> }
    expect(last.attachments?.map((a) => a.filename)).toEqual([filename])
    // ...and it is on the sent message, not on the deleted draft.
    const [row] = await sql<Array<{ entity_type: string; entity_id: string }>>`
      SELECT entity_type, entity_id FROM kernel.files WHERE id = ${file.id}`
    expect(row.entity_type).toBe("message")
    const [outbound] = await sql<Array<{ id: string }>>`
      SELECT id::text AS id FROM app_mail.messages
       WHERE org_id = ${orgId} AND conversation_id = ${conversation.id} AND direction = 'outbound'
       ORDER BY created_at DESC LIMIT 1`
    expect(row.entity_id).toBe(outbound.id)
    const read = await app.request(`/api/mail/conversations/${conversation.id}`)
    expect(read.status).toBe(200)
    const body = (await read.json()) as {
      data: { messages: Array<{ id: string; attachments: Array<{ filename: string }> }> }
    }
    const shown = body.data.messages.find((m) => m.id === outbound.id)
    expect(shown?.attachments.map((a) => a.filename)).toEqual([filename])
  }, 90_000)
})
