// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A reply sent from a draft with a file on it (the phone apps' mail composer:
// draft, upload onto the draft, send the draft), through the draft send route
// under the person's own database context. The file must leave with the mail
// AND stay on the sent message: before the fix it stayed on the deleted draft
// and the conversation listed the reply with no attachment.

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { Hono } from "hono"
import type { AppEnv } from "~/app-env"
import { sql } from "~/db"
import { type UserContext, withRlsContext } from "~/db/rls"
import { putObject } from "~/infra/storage/object-storage"
import { ensureAppsForOrg } from "~/modules/apps/init"
import { SandboxBridgeTestAccess } from "~/modules/apps/sandbox/bridge/shared"
import { initSandboxPool, shutdownSandboxPool } from "~/modules/apps/sandbox/pool"
import { mailRoutes } from "~/modules/mail/routes"
import * as mailService from "~/modules/mail/service"
import { seedContext } from "~/seed/context"
import { seedFileRow } from "~/seed/factories/files/file-row"
import { insertUnarmedMail } from "~/seed/factories/mail/conversations"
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

    // A conversation to reply in: Jane's mail in the shared mailbox.
    const subject = `Your volume quote ${suffix}`
    const { conversationIds } = await insertUnarmedMail(seedContext({ orgId, now: new Date() }), {
      domain: "acme.example",
      mailboxes: [
        { box: "org", ownerUserId: null, email: "support@org.test", displayName: "Support" },
      ],
      conversations: [
        {
          key: `reply-${suffix}`,
          box: "org",
          subject,
          status: "open",
          labels: ["INBOX"],
          isRead: true,
          isStarred: false,
          messages: [
            {
              direction: "inbound",
              fromName: "Jane",
              fromEmail: `jane-${suffix}@acme.example`,
              toName: "Support",
              toEmail: "support@org.test",
              hoursAgo: 1,
              body: "Can you send the quote?",
            },
          ],
        },
      ],
    })
    const conversation = { id: conversationIds[0] as string }
    expect(conversation.id).toBeDefined()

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
    const file = {
      id: await seedFileRow({
        orgId,
        app: "mail",
        entityType: "draft",
        entityId: reply.id,
        filename,
        mimeType: "application/pdf",
        sizeBytes: bytes.byteLength,
        storageKey,
        uploadedBy: userId,
      }),
    }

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
