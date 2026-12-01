// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Home's approval cards for a person whose agent staged several mail drafts, on an org whose
// mailboxes hold real volume. The send check each draft card carries must stay cheap enough for
// the attention pass's bound, and a slow check must never take the person's whole Home with it.

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { sql as drizzleSql } from "drizzle-orm"
import * as privileged from "~/db/privileged"
import { type UserContext, withRlsContext } from "~/db/rls"
import { computeApprovalAttentionItems } from "~/modules/approvals/attention"
import { PROVIDER_TIMEOUT_MS } from "~/modules/attention/state-materializer"
import { seedContext } from "~/seed/context"
import { seedApprovalRequests } from "~/seed/factories/approvals/requests"
import { insertMailVolume } from "~/seed/factories/mail/volume"
import * as minimal from "~/seed/tiers/minimal"
import { bootstrapAdminCtx } from "~/tests/helpers/agent-ctx"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"
import { ensureMailAccount } from "../../../test-support/seed/mail"

const DAY = 24 * 60 * 60 * 1000

/** A mailbox of a few months of real traffic: inbound, outbound and delivery reports. */
const INBOUND = 12_000
const OUTBOUND = 12_000
const REPORTS = 600
const DRAFTS = 15

let orgId = ""
let userId = ""
let viewer: UserContext
let accountId = ""
const draftIds: string[] = []

beforeAll(async () => {
  await acquireTestLock()
  const a = await bootstrapAdminCtx()
  orgId = a.orgId
  userId = a.userId
  viewer = { ...a.actor, scopes: [...a.actor.scopes, "mail:approve"] }
  const threadId = await minimal.thread(orgId, userId)
  const ctx = seedContext({ orgId, now: new Date() })
  accountId = (
    await ensureMailAccount(ctx, {
      ownerType: "user",
      userId,
      email: "owner@org.test",
      provider: "imap",
    })
  ).accountId

  await insertMailVolume(ctx, {
    accountId,
    ownerUserId: userId,
    ownAddress: "owner@org.test",
    inbound: INBOUND,
    outbound: OUTBOUND,
    reports: REPORTS,
  })

  // The drafts, as an agent stages them on a sealed mailbox: ciphertext, a pinned plain send
  // check over one recipient and one contact, and attachments.
  const since = new Date(Date.now() - 120 * DAY).toISOString()
  const rows = Array.from({ length: DRAFTS }, (_, i) => {
    const to = `draft${i}@prospect${i}.test`
    return {
      id: crypto.randomUUID(),
      handle: `apr_mail_${i}`,
      threadId,
      toolName: "mail:compose",
      payload: {
        accountId,
        to: [to],
        mailboxSealed: true,
        subjectCiphertext: "c".repeat(200),
        bodyCiphertext: "c".repeat(1800),
        contentKeyWrapped: "k".repeat(200),
        encKeyId: crypto.randomUUID(),
        attachments: Array.from({ length: 7 }, () => crypto.randomUUID()),
        sendGuard: {
          v: 1,
          applies: true,
          mode: "plain",
          since,
          stagedAt: since,
          addresses: [to],
          contactIds: [crypto.randomUUID()],
          refs: [],
          classification: "none",
        },
      },
      requestedBy: userId,
      agentId: null,
      notifyUserIds: [userId],
      status: "pending" as const,
      createdAt: new Date(),
      metadata: {},
    }
  })
  draftIds.push(
    ...(await seedApprovalRequests(seedContext({ orgId, now: new Date() }), rows, {
      seeded: false,
    })),
  )
  await privileged.withSystemDb("attention-mail-drafts-owner", (tx) =>
    tx.execute(drizzleSql`
      UPDATE kernel.approval_requests
         SET approve_scope = 'mail:approve', resource_owner_id = ${userId}::uuid
       WHERE org_id = ${orgId}::uuid AND tool_name = 'mail:compose'`),
  )
}, 300_000)

afterAll(async () => {
  await releaseTestLock()
})

describe("Home with several staged mail drafts", () => {
  it("every draft's card comes back with its send check, within the attention bound", async () => {
    let items: Awaited<ReturnType<typeof computeApprovalAttentionItems>> = []
    const t0 = performance.now()
    items = await withRlsContext(viewer, (tx) =>
      computeApprovalAttentionItems(tx as never, orgId, userId),
    )
    const ms = performance.now() - t0
    expect(ms).toBeLessThan(PROVIDER_TIMEOUT_MS)
    const byId = new Map(items.map((i) => [i.entityId, i]))
    for (const id of draftIds) {
      const card = byId.get(id)
      expect(card?.kind).toBe("approval_pending")
      // Read in time, not cut off by the statement limit: the check answered.
      expect((card?.metadata?.sendGuard as { state?: string } | undefined)?.state).toBe("clear")
    }
  }, 120_000)
})
