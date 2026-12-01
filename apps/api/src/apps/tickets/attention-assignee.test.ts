// SPDX-License-Identifier: FSL-1.1-ALv2
// D21: Home files "tickets awaiting a reply" under Your queues (volume work, not
// in the Home badge) UNLESS the ticket is assigned to the viewer, which is a
// personal decision. The awaiting row says who the ticket is assigned to so the
// client can tell the two apart.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { sql as drizzleSql } from "drizzle-orm"
import { computeAttentionItems } from "~/apps/tickets/attention"
import { extractRows, type PrivilegedDb } from "~/db"
import { withSystemDb } from "~/db/privileged"
import { ensureAppsForOrg } from "~/modules/apps/init"
import { asOrgMember } from "~/tests/helpers/org-caller"

const sys = <T>(fn: (tx: PrivilegedDb) => Promise<T>) =>
  withSystemDb("tickets-attention-assignee", fn)

let orgId = ""
let userId = ""
/** A colleague away today who names the viewer next in line. */
let awayId = ""

async function seedUser(slug: string, name: string): Promise<string> {
  return sys(
    async (tx) =>
      extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
        INSERT INTO kernel.users (id, org_id, email, name, status, password_hash, auth_version, permission_version)
        VALUES (gen_random_uuid(), ${orgId}, ${`${name}-${slug}@test.com`}, ${name}, 'active', 'h', 1, 1) RETURNING id
      `),
      )[0]!.id,
  )
}

async function seedCompany(handle: string, ownerId: string): Promise<string> {
  return sys(
    async (tx) =>
      extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
        INSERT INTO kernel.companies (org_id, handle, name, owner_user_id, org_access, created_by)
        VALUES (${orgId}, ${handle}, ${handle}, ${ownerId}::uuid, 'editor', ${ownerId}::uuid) RETURNING id
      `),
      )[0]!.id,
  )
}

async function seedAwaiting(
  handle: string,
  assignedTo: string | null,
  companyId: string | null = null,
): Promise<string> {
  return sys(
    async (tx) =>
      extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
        INSERT INTO app_tickets.tickets (
          id, org_id, handle, subject, status, priority, channel, sensitivity, audience,
          reply_token, sla_target_seconds, sla_deadline, created_at, updated_at,
          last_inbound_at, assigned_to, company_id
        ) VALUES (
          gen_random_uuid(), ${orgId}, ${handle}, 'Question', 'open', 'normal',
          'email', 'internal', 'b2c', ${`RT${handle}`}, 86400, now() + interval '1 day',
          now(), now(), now(), ${assignedTo}::uuid, ${companyId}::uuid
        ) RETURNING id
      `),
      )[0]!.id,
  )
}

beforeAll(async () => {
  const slug = `att-assignee-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  orgId = await sys(
    async (tx) =>
      extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
        INSERT INTO kernel.organizations (id, name, slug) VALUES (gen_random_uuid(), 'AttAssignee', ${slug}) RETURNING id
      `),
      )[0]!.id,
  )
  await ensureAppsForOrg(orgId, {})
  userId = await sys(
    async (tx) =>
      extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
        INSERT INTO kernel.users (id, org_id, email, name, status, password_hash, auth_version, permission_version)
        VALUES (gen_random_uuid(), ${orgId}, ${`u-${slug}@test.com`}, 'U', 'active', 'h', 1, 1) RETURNING id
      `),
      )[0]!.id,
  )
  awayId = await seedUser(slug, "Away")
})

afterAll(async () => {
  await sys(async (tx) => {
    await tx.execute(drizzleSql`DELETE FROM app_tickets.tickets WHERE org_id = ${orgId}`)
    await tx.execute(drizzleSql`DELETE FROM kernel.companies WHERE org_id = ${orgId}`)
  })
})

describe("tickets attention: awaiting a reply carries the assignee (D21)", () => {
  it("names the assignee on an assigned ticket and null on an unassigned one", async () => {
    const mine = await seedAwaiting(`AA${Date.now()}`, userId)
    const nobody = await seedAwaiting(`AB${Date.now()}`, null)
    const items = await asOrgMember(orgId, userId, (tx) => computeAttentionItems(tx, orgId))
    const awaiting = (id: string) =>
      items.find((i) => i.kind === "awaiting_agent" && i.entityId === id)
    expect(awaiting(mine)?.metadata?.assignedTo).toBe(userId)
    expect(awaiting(nobody)?.metadata?.assignedTo).toBeNull()
  })
})

describe("tickets attention: awaiting a reply names the question", () => {
  it("the summary carries the ticket's subject beside its handle", async () => {
    const id = await seedAwaiting(`AC${Date.now()}`, null)
    const items = await asOrgMember(orgId, userId, (tx) => computeAttentionItems(tx, orgId))
    const row = items.find((i) => i.kind === "awaiting_agent" && i.entityId === id)
    // Waiting on a person or on nobody yet: never "agent", which reads as the AI.
    expect(row?.summary).toStartWith("Waiting for a reply on ")
    expect(row?.summary).toEndWith(": Question")
  })
})

describe("tickets attention: a client's ticket is its account manager's, and passes on while away", () => {
  it("an unassigned ticket of a company the viewer manages names them as its account manager", async () => {
    const company = await seedCompany(`mine-${Date.now()}`, userId)
    const id = await seedAwaiting(`AD${Date.now()}`, null, company)
    const items = await asOrgMember(orgId, userId, (tx) => computeAttentionItems(tx, orgId, userId))
    const row = items.find((i) => i.kind === "awaiting_agent" && i.entityId === id)
    expect(row?.metadata?.accountManagerId).toBe(userId)
    expect(row?.metadata?.forUserId).toBeUndefined()
  })

  it("the viewer standing in gets the absent manager's unassigned client ticket, marked for them", async () => {
    const company = await seedCompany(`theirs-${Date.now()}`, awayId)
    const id = await seedAwaiting(`AE${Date.now()}`, null, company)
    const items = await asOrgMember(orgId, userId, (tx) =>
      computeAttentionItems(tx, orgId, userId, [awayId]),
    )
    const row = items.find((i) => i.kind === "awaiting_agent" && i.entityId === id)
    expect(row?.metadata?.accountManagerId).toBe(awayId)
    expect(row?.metadata?.forUserId).toBe(awayId)
  })

  it("a ticket assigned to the absent person passes on; one assigned to someone else does not", async () => {
    const theirs = await seedAwaiting(`AF${Date.now()}`, awayId)
    const company = await seedCompany(`other-${Date.now()}`, awayId)
    const someoneElses = await seedAwaiting(`AG${Date.now()}`, userId, company)
    const items = await asOrgMember(orgId, userId, (tx) =>
      computeAttentionItems(tx, orgId, userId, [awayId]),
    )
    const row = (id: string) => items.find((i) => i.kind === "awaiting_agent" && i.entityId === id)
    expect(row(theirs)?.metadata?.forUserId).toBe(awayId)
    // Assigned: the assignee is who it waits on, whoever manages the company.
    expect(row(someoneElses)?.metadata?.forUserId).toBeUndefined()
  })

  it("nobody passed on: nothing is marked", async () => {
    const company = await seedCompany(`plain-${Date.now()}`, awayId)
    const id = await seedAwaiting(`AH${Date.now()}`, null, company)
    const items = await asOrgMember(orgId, userId, (tx) => computeAttentionItems(tx, orgId, userId))
    const row = items.find((i) => i.kind === "awaiting_agent" && i.entityId === id)
    expect(row?.metadata?.forUserId).toBeUndefined()
  })
})
