// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A link mail that bounces after it left: the delivery report comes back
// through a synced mailbox, quoting the mail's X-Liaison-Action-Mail id. The
// page writer drops it (it quotes a live link) AND the link is marked failed
// as a send that failed at once: its token rotated out, `send_failed` on its
// trail, and the sender's Home told (`client_action:send_failed`). The
// sender's own Sent copy of a link mail is dropped and changes nothing.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { sql } from "~/db"
import { withoutActionMail } from "~/modules/client-actions/synced-mail"
import { insertSql, type RowValue } from "~/seed/factories/org/test-rows"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

const ORG_ID = crypto.randomUUID()
const ANNA = crypto.randomUUID()
const tag = ORG_ID.slice(0, 8)
const insert = (table: string, rows: Record<string, RowValue> | Record<string, RowValue>[]) =>
  sql.unsafe(insertSql(table, rows))

/** A mailed link and the `sent` event of its mail. Returns the link id and the mail id. */
async function sentLink(): Promise<{ id: string; mailId: string; tokenHash: string }> {
  const id = crypto.randomUUID()
  const mailId = crypto.randomUUID().replaceAll("-", "")
  const tokenHash = crypto.randomUUID().replaceAll("-", "").repeat(2)
  await insert("kernel.client_actions", {
    id,
    org_id: ORG_ID,
    group_id: crypto.randomUUID(),
    kind: "sign",
    target_app: "agreements",
    target_type: "agreement",
    target_id: crypto.randomUUID(),
    target_sha256: "a".repeat(64),
    invited_email: `signer-${id.slice(0, 6)}@client.example`,
    invited_name: "Jeanne Signer",
    token_hash: tokenHash,
    expires_at: new Date(Date.now() + 14 * 86_400_000).toISOString(),
    sent_at: new Date(Date.now() - 60_000).toISOString(),
    created_by_user_id: ANNA,
  })
  await insert("kernel.client_action_events", {
    org_id: ORG_ID,
    action_id: id,
    event: "sent",
    actor_kind: "system",
    mail_id: mailId,
    at: new Date(Date.now() - 60_000).toISOString(),
  })
  return { id, mailId, tokenHash }
}

async function link(id: string) {
  const [row] = await sql`
    SELECT token_hash, sent_at FROM kernel.client_actions WHERE id = ${id}`
  const rotated = await sql`
    SELECT meta FROM kernel.client_action_events WHERE action_id = ${id} AND event = 'rotated'`
  const told = await sql`
    SELECT 1 FROM kernel.pending_events
     WHERE org_id = ${ORG_ID} AND payload->>'entity' = 'client_action'
       AND payload->>'action' = 'send_failed' AND payload->>'entityId' = ${id}`
  return { row, rotated, told: told.length }
}

beforeAll(async () => {
  await acquireTestLock()
  await insert("kernel.organizations", { id: ORG_ID, name: "Bounces", slug: `bounce-${tag}` })
  await insert("kernel.users", {
    id: ANNA,
    org_id: ORG_ID,
    email: `${ANNA.slice(0, 8)}@team.example`,
    name: "Anna Sender",
    status: "active",
    password_hash: "x",
    user_type: "member",
    company_id: null,
  })
}, 60_000)

afterAll(async () => {
  await sql`DELETE FROM kernel.organizations WHERE id = ${ORG_ID}`.catch(() => undefined)
  await releaseTestLock()
})

describe("a link mail that bounces later", () => {
  it("marks the link failed and tells its sender on Home", async () => {
    const sent = await sentLink()
    const bounce = {
      externalMessageId: "bounce-1",
      headers: { from: "Mail Delivery System <MAILER-DAEMON@mx.client.example>" },
      from: { email: "MAILER-DAEMON@mx.client.example" },
      subject: "Undelivered Mail Returned to Sender",
      textBody: [
        "This is the mail system at host mx.client.example.",
        "I'm sorry to have to inform you that your message could not be delivered.",
        "Action: failed",
        "Status: 5.1.1",
        "",
        `X-Liaison-Action-Mail: ${sent.mailId}`,
      ].join("\n"),
    }

    const { kept, dropped } = await withoutActionMail(ORG_ID, [bounce])

    expect(kept).toEqual([])
    expect(dropped).toBe(1)
    const after = await link(sent.id)
    expect(after.row.token_hash).not.toBe(sent.tokenHash)
    expect(after.row.sent_at).toBeNull()
    expect(after.rotated.length).toBe(1)
    const meta =
      typeof after.rotated[0].meta === "string"
        ? JSON.parse(after.rotated[0].meta)
        : after.rotated[0].meta
    expect(meta.reason).toBe("send_failed")
    expect(after.told).toBe(1)
  })

  it("the sender's own copy of a link mail is dropped and leaves the link as it is", async () => {
    const sent = await sentLink()
    const copy = {
      externalMessageId: "sent-copy-1",
      headers: { "X-Liaison-Action-Mail": sent.mailId, from: "anna@team.example" },
      from: { email: "anna@team.example" },
      subject: "Please sign: Services agreement",
      textBody: "Hello Jeanne, here is the agreement to sign.",
    }

    const { dropped } = await withoutActionMail(ORG_ID, [copy])

    expect(dropped).toBe(1)
    const after = await link(sent.id)
    expect(after.row.token_hash).toBe(sent.tokenHash)
    expect(after.rotated.length).toBe(0)
    expect(after.told).toBe(0)
  })
})
