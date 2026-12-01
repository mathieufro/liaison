// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A mail draft whose mailbox was disconnected can never be sent: its card is withdrawn with the
// reason, instead of offering Approve until it expires. A draft of a mailbox still connected (or
// only in error) keeps its card.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { randomUUID } from "node:crypto"
import { sql } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import {
  MAILBOX_GONE_REASON,
  withdrawDraftsOfGoneMailboxes,
} from "~/modules/approvals/withdraw-on-events"
import { upsertAppRow } from "~/seed/factories/app-tables"
import { seedApprovalRequests } from "~/seed/factories/approvals/requests"
import { seedConnectedAccountRow } from "~/seed/factories/org/platform-rows"
import { seedOrgRow, seedUserRow } from "~/seed/factories/org/rows"
import { seedThreadRow } from "~/seed/factories/threads/rows"

const ORG = randomUUID()
const USER = randomUUID()
const THREAD = randomUUID()
const ctx = {
  orgId: ORG,
  now: new Date(),
  id: () => randomUUID(),
  log: () => {},
}

async function mailbox(status: string): Promise<string> {
  const connectedAccountId = await seedConnectedAccountRow({
    orgId: ORG,
    appName: "mail",
    connectionName: "imap",
    ownerType: "org",
    ownerId: null,
    providerType: "credential",
    identifier: `box-${randomUUID().slice(0, 8)}@t.example`,
    status,
    createdBy: USER,
  } as never)
  const id = randomUUID()
  await withPrivilegedDb(ORG, "test-mailbox-gone", (tx) =>
    upsertAppRow(tx, "mail", "accounts", {
      id,
      org_id: ORG,
      connected_account_id: connectedAccountId,
      owner_type: "org",
      owner_id: null,
      provider: "imap",
      email_address: `box-${randomUUID().slice(0, 8)}@t.example`,
      sync_status: "idle",
    }),
  )
  return id
}

async function compose(accountId: string): Promise<string> {
  const id = randomUUID()
  await seedApprovalRequests(ctx, [
    {
      id,
      handle: `mg-${id.slice(0, 8)}`,
      threadId: THREAD,
      toolName: "mail:compose",
      payload: { accountId, to: ["a@b.example"], subject: "Hi", textBody: "Hello" },
      requestedBy: USER,
      agentId: null,
      notifyUserIds: [USER],
      status: "pending",
      createdAt: new Date(),
    },
  ])
  return id
}

const statusOf = async (id: string) =>
  (
    await sql<Array<{ status: string; reason: string | null }>>`
    SELECT status, reason FROM kernel.approval_requests WHERE id = ${id}`
  )[0]

describe("drafts of a disconnected mailbox", () => {
  beforeAll(async () => {
    await seedOrgRow({ id: ORG, name: "Mailbox Gone Org", slug: `mg-${ORG.slice(0, 8)}` })
    await seedUserRow({
      id: USER,
      orgId: ORG,
      email: `mg-${USER.slice(0, 8)}@test.com`,
      name: "Requester",
      status: "active",
    })
    await seedThreadRow({
      id: THREAD,
      orgId: ORG,
      handle: `mg-thread-${THREAD.slice(0, 8)}`,
      type: "agent_chat",
      createdBy: USER,
    } as never)
  })
  afterAll(async () => {
    await sql`DELETE FROM kernel.approval_requests WHERE org_id = ${ORG}`
    await sql`DELETE FROM app_mail.accounts WHERE org_id = ${ORG}`
    await sql`DELETE FROM kernel.connected_accounts WHERE org_id = ${ORG}`
    await sql`DELETE FROM kernel.threads WHERE id = ${THREAD}`
    await sql`DELETE FROM kernel.users WHERE id = ${USER}`
    await sql`DELETE FROM kernel.organizations WHERE id = ${ORG}`
  })

  it("are withdrawn with the reason; drafts of a connected or erroring mailbox stay", async () => {
    const gone = await compose(await mailbox("disconnected"))
    const missing = await compose(randomUUID())
    const live = await compose(await mailbox("active"))
    const erroring = await compose(await mailbox("error"))
    const cancelled = await withdrawDraftsOfGoneMailboxes(ORG, {
      actorId: null,
      actorType: "system",
    })
    expect(cancelled.sort()).toEqual([gone, missing].sort())
    expect(await statusOf(gone)).toEqual({ status: "cancelled", reason: MAILBOX_GONE_REASON })
    expect((await statusOf(live))?.status).toBe("pending")
    expect((await statusOf(erroring))?.status).toBe("pending")
  })
})
