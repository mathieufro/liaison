// SPDX-License-Identifier: FSL-1.1-ALv2
// What the next in line takes on while a colleague is away goes back to that colleague when the
// away ends: End early, the tool's `end`, or the last day passing (the daily sweep).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { sql } from "~/db"
import type { AwayHandover } from "~/db/schema/kernel/away-ranges"
import { endAwayRange, setAway } from "~/modules/users/away"
import { handBackEndedCover, recordCoverHandover } from "~/modules/users/away-handover"
import { insertSql } from "~/seed/factories/org/test-rows"
import * as minimal from "~/seed/tiers/minimal"
import { createTestCompany } from "~/tests/helpers/company"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

const insert = async (
  table: string,
  rows: Parameters<typeof insertSql>[1],
  returning?: string,
): Promise<Array<{ id: string }>> =>
  (await sql.unsafe(insertSql(table, rows, returning ? { returning } : {}))) as unknown as Array<{
    id: string
  }>

const todayUtc = () => new Date().toISOString().slice(0, 10)
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

describe("away: what the next in line takes on goes back", () => {
  let orgId = ""
  let away: minimal.Session
  let cover: minimal.Session
  let other: minimal.Session
  let company = ""

  async function awayRange(from: string, to: string): Promise<string> {
    const [row] = await insert(
      "kernel.away_ranges",
      {
        org_id: orgId,
        user_id: away.userId,
        starts_on: from,
        ends_on: to,
        next_in_line_id: cover.userId,
        source: "said",
        set_by: away.userId,
      },
      "id",
    )
    return row!.id
  }

  let n = 0
  async function ticket(assignedTo: string | null): Promise<string> {
    n += 1
    const handle = `ticket-${9000 + n}`
    const id = crypto.randomUUID()
    await insert("app_tickets.tickets", {
      id,
      org_id: orgId,
      handle,
      subject: "Move the demo",
      status: "open",
      priority: "normal",
      channel: "email",
      sensitivity: "internal",
      audience: "b2b",
      reply_token: `RT-${crypto.randomUUID()}`,
      sla_target_seconds: 86400,
      sla_deadline: new Date(Date.now() + 86_400_000).toISOString(),
      last_inbound_at: new Date().toISOString(),
      assigned_to: assignedTo,
      company_id: company,
    })
    const row = { id }
    return row!.id
  }

  const assignee = async (id: string) =>
    (
      await sql<Array<{ assigned_to: string | null }>>`
        SELECT assigned_to::text AS assigned_to FROM app_tickets.tickets WHERE id = ${id}`
    )[0]?.assigned_to ?? null

  const handovers = async (rangeId: string) =>
    (
      await sql<Array<{ handovers: AwayHandover[] | null }>>`
        SELECT handovers FROM kernel.away_ranges WHERE id = ${rangeId}`
    )[0]?.handovers ?? []

  /** The cover takes a ticket: the assignment, then the note the assign path writes. */
  async function take(ticketId: string, from: string | null, to: string): Promise<void> {
    await sql`UPDATE app_tickets.tickets SET assigned_to = ${to} WHERE id = ${ticketId}`
    await recordCoverHandover({
      orgId,
      item: { app: "tickets", entityType: "ticket", entityId: ticketId },
      toUserId: to,
      fromUserId: from,
    })
  }

  beforeAll(async () => {
    await acquireTestLock()
    orgId = (await createTestOrg()).id
    away = await minimal.session(orgId)
    cover = await minimal.session(orgId)
    other = await minimal.session(orgId)
    await sql`UPDATE kernel.users SET name = 'Sarah Away' WHERE id = ${away.userId}`
    company = await createTestCompany(orgId, "Groupe Client")
    await sql`UPDATE kernel.companies SET owner_user_id = ${away.userId} WHERE id = ${company}`
  })

  beforeEach(async () => {
    await sql`DELETE FROM kernel.away_ranges WHERE org_id = ${orgId}`
    await sql`DELETE FROM app_tickets.tickets WHERE org_id = ${orgId}`
  })

  afterAll(async () => {
    if (orgId) {
      await sql`DELETE FROM kernel.away_ranges WHERE org_id = ${orgId}`
      await sql`DELETE FROM app_tickets.tickets WHERE org_id = ${orgId}`
    }
    await releaseTestLock()
  })

  it("a client ticket the cover took goes back on End early, and the answer says so", async () => {
    const rangeId = await awayRange(todayUtc(), addDays(todayUtc(), 5))
    const t = await ticket(null)
    await take(t, null, cover.userId)
    const noted = await handovers(rangeId)
    expect(noted).toHaveLength(1)
    expect(noted[0]).toMatchObject({ app: "tickets", entityId: t, standInId: cover.userId })

    const res = await endAwayRange(orgId, away.userId, rangeId)
    expect(res.ended).toBe(true)
    expect(res.message).toContain("You are back as of today")
    expect(res.message).toMatch(/ticket-\d+ went back to you from the next in line/)
    expect(await assignee(t)).toBe(away.userId)
    expect((await handovers(rangeId))[0]?.returnedAt).toBeTruthy()
  })

  it("the tool's end hands back a ticket assigned from the person; one passed on stays", async () => {
    await awayRange(todayUtc(), addDays(todayUtc(), 5))
    const mine = await ticket(away.userId)
    const passedOn = await ticket(away.userId)
    await take(mine, away.userId, cover.userId)
    await take(passedOn, away.userId, cover.userId)
    // The cover handed that one to someone else: it is theirs now.
    await sql`UPDATE app_tickets.tickets SET assigned_to = ${other.userId} WHERE id = ${passedOn}`

    const res = await setAway({ orgId, actorId: away.userId, actorScopes: [], form: {}, end: true })
    expect(res).toMatchObject({ ok: true, action: "end" })
    expect(res.message).toContain("went back to you")
    expect(await assignee(mine)).toBe(away.userId)
    expect(await assignee(passedOn)).toBe(other.userId)
  })

  it("someone who is not the next in line taking a ticket notes nothing", async () => {
    const rangeId = await awayRange(todayUtc(), addDays(todayUtc(), 5))
    const t = await ticket(null)
    await take(t, null, other.userId)
    expect(await handovers(rangeId)).toHaveLength(0)
  })

  it("an ended range hands back even behind hundreds of covers still running", async () => {
    // 600 running covers (a busy SaaS server) read before the one that ended: none of them may
    // crowd it out of the sweep.
    const handover = [
      {
        app: "tickets",
        entityType: "ticket",
        entityId: crypto.randomUUID(),
        standInId: cover.userId,
        at: new Date().toISOString(),
      },
    ]
    await insert(
      "kernel.away_ranges",
      Array.from({ length: 600 }, () => ({
        org_id: orgId,
        user_id: other.userId,
        starts_on: addDays(todayUtc(), -2),
        ends_on: addDays(todayUtc(), 5),
        next_in_line_id: cover.userId,
        source: "said",
        set_by: other.userId,
        handovers: JSON.stringify(handover),
      })),
    )
    const rangeId = await awayRange(todayUtc(), addDays(todayUtc(), 5))
    const t = await ticket(null)
    await take(t, null, cover.userId)
    await sql`UPDATE kernel.away_ranges
              SET starts_on = ${addDays(todayUtc(), -4)}::date, ends_on = ${addDays(todayUtc(), -2)}::date
              WHERE id = ${rangeId}`
    await handBackEndedCover()
    expect(await assignee(t)).toBe(away.userId)
    expect((await handovers(rangeId))[0]?.returnedAt).toBeTruthy()
  })

  it("a range that reached its last day hands back on the daily sweep, once", async () => {
    const rangeId = await awayRange(todayUtc(), addDays(todayUtc(), 5))
    const t = await ticket(null)
    await take(t, null, cover.userId)
    // The range is now over: it ended yesterday.
    await sql`UPDATE kernel.away_ranges
              SET starts_on = ${addDays(todayUtc(), -4)}::date, ends_on = ${addDays(todayUtc(), -1)}::date
              WHERE id = ${rangeId}`
    await handBackEndedCover()
    expect(await assignee(t)).toBe(away.userId)
    // Taken again by the cover after the return: not handed back a second time.
    await sql`UPDATE app_tickets.tickets SET assigned_to = ${cover.userId} WHERE id = ${t}`
    await handBackEndedCover()
    expect(await assignee(t)).toBe(cover.userId)
  })
})
