// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The inbox row's sender when no contact is linked: `tickets:search` selects the
// ticket's requester address (else its first inbound sender) and that first
// message's display name, so the list shows who wrote in instead of "No
// contact". A ticket nobody wrote in (no inbound message) has no sender.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { toCamelTicket } from "~/apps/tickets/projection"
import { searchTickets } from "~/apps/tickets/search"
import { withSystemDb } from "~/db/privileged"
import { ensureAppsForOrg } from "~/modules/apps/init"
import { seedContext } from "~/seed/context"
import { appendTicketMessages, createOneTicket } from "~/seed/factories/support/ticket"
import { bootstrapAdminCtx } from "~/tests/helpers/agent-ctx"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

let orgId: string
let userId: string

beforeAll(async () => {
  await acquireTestLock()
  const a = await bootstrapAdminCtx()
  orgId = a.orgId
  userId = a.userId
  await ensureAppsForOrg(orgId)
})

afterAll(async () => {
  await releaseTestLock()
})

async function rowFor(ticketId: string) {
  return withSystemDb("search-requester-fallback", async (tx) => {
    const res = await searchTickets(tx as never, orgId, { limit: 100 } as never)
    const row = res.items.find((r) => String(r.id) === ticketId)
    if (!row) throw new Error("ticket missing from search")
    return toCamelTicket(row)
  })
}

describe("tickets:search — requester fallback for rows without a contact", () => {
  it("a ticket with no linked contact carries its first sender's name and address", async () => {
    const ctx = seedContext({ orgId, now: new Date() })
    const ticket = await createOneTicket(ctx, {
      key: `rf-${Date.now()}-a`,
      adminUserId: userId,
      subject: "Pad sensitivity",
    })
    // A later inbound from someone else never replaces who opened it.
    await appendTicketMessages(ctx, {
      key: `rf-${Date.now()}-a-later`,
      ticketId: ticket.id,
      adminUserId: userId,
      messages: [
        {
          kind: "inbound",
          textBody: "cc here",
          fromEmail: "other@example.test",
          fromName: "Other",
        },
      ],
    })
    const t = await rowFor(ticket.id)
    expect(t.contact).toBeUndefined()
    expect(t.requester?.name).toBe("E2E Customer")
    expect(t.requester?.email).toMatch(/^customer-.*@e2e\.test$/)
  })

  it("a ticket nobody wrote in has no sender", async () => {
    const ticket = await createOneTicket(seedContext({ orgId, now: new Date() }), {
      key: `rf-${Date.now()}-b`,
      adminUserId: userId,
      subject: "Internal follow-up",
      withInboundMessage: false,
    })
    const t = await rowFor(ticket.id)
    expect(t.contact).toBeUndefined()
    expect(t.requester).toBeUndefined()
  })
})
