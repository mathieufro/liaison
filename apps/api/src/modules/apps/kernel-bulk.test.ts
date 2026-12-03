// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { sql as drizzleSql } from "drizzle-orm"
import { app } from "~/app"
import { extractRows, sql } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import { withRlsContext } from "~/db/rls"
import { env } from "~/lib/env"
import { manifestRegistry, toolRegistry } from "~/modules/apps/app-registries"
import { awaitOrgApps } from "~/modules/apps/init"
import { registerKernelBulkApp } from "~/modules/apps/kernel-bulk"
import { signAccessToken } from "~/modules/auth/jwt"
import { COMPANY_RESOURCE } from "~/modules/contacts/companies"
import {
  HANDOVER_KIND,
  handleCompanyOwnershipEvent,
  UNOWNED_KIND,
} from "~/modules/contacts/company-unowned"
import { everyMemberScopeGrants } from "~/modules/permissions/permissions"
import { replaceGrants } from "~/modules/sharing/service"
import { acquireTestLock, clearRedisPatterns, releaseTestLock } from "~/tests/route-test-setup"

const ORG = "00000000-0000-4000-8000-00000000abc1"
const ADMIN = "00000000-0000-4000-8000-00000000abc2"
const TARGET_A = "00000000-0000-4000-8000-00000000abc3"
const TARGET_B = "00000000-0000-4000-8000-00000000abc4"

function uuid(seed: number): string {
  return `00000000-0000-4000-8000-${seed.toString(16).padStart(12, "0")}`
}

let token: string

beforeAll(async () => {
  await acquireTestLock()
  // Clean any stray bulk + idempotency cache from previous runs
  await clearRedisPatterns([`bulk:${ORG}:*`, `app_idem:${ORG}:*`])
  await sql`DELETE FROM kernel.users WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.organizations WHERE id = ${ORG}`
  await sql`INSERT INTO kernel.organizations (id, name, slug) VALUES (${ORG}, 'Kernel Bulk Org', 'kernel-bulk-org')`
  await sql`INSERT INTO kernel.users (id, org_id, email, name, status) VALUES (${ADMIN}, ${ORG}, 'kb-admin@test.com', 'KB Admin', 'active')`
  await sql`INSERT INTO kernel.users (id, org_id, email, name, status) VALUES (${TARGET_A}, ${ORG}, 'kb-a@test.com', 'Target A', 'active')`
  await sql`INSERT INTO kernel.users (id, org_id, email, name, status) VALUES (${TARGET_B}, ${ORG}, 'kb-b@test.com', 'Target B', 'active')`
  // Deactivating someone needs every scope they hold (assertActorOutranksTarget), and every
  // active member holds the installed apps' every-member scopes (once the org is set up): so
  // does a real admin's token.
  await awaitOrgApps(ORG)
  const everyMember = await withPrivilegedDb(ORG, "kernel-bulk-test-scopes", (tx) =>
    everyMemberScopeGrants(tx, ADMIN, ORG),
  )
  token = await signAccessToken(
    {
      userId: ADMIN,
      orgId: ORG,
      name: "KB Admin",
      authVersion: 1,
      permissionVersion: 1,
      scopes: ["kernel:users:admin", ...everyMember.map((g) => g.scope)],
      dimensionGrants: {},
    },
    env.JWT_SECRET,
  )
  registerKernelBulkApp(ORG)
})

afterAll(async () => {
  toolRegistry.deleteByPrefix([ORG, "kernel"])
  manifestRegistry.delete([ORG, "kernel"])
  await clearRedisPatterns([`bulk:${ORG}:*`])
  await releaseTestLock()
})

describe("kernel-bulk runtime", () => {
  it("registers kernel.deactivateUsers manifest entry", () => {
    const manifest = manifestRegistry.get([ORG, "kernel"])
    expect(manifest?.bulk?.deactivateUsers).toBeTruthy()
    expect(manifest!.bulk!.deactivateUsers.underlyingTool).toBe("deactivateUser")
    expect(manifest!.bulk!.deactivateUsers.dispatchMode).toBe("perItem")
  })

  it("registers underlying kernel:deactivateUser tool", () => {
    const tool = toolRegistry.get([ORG, "kernel", "deactivateUser"])
    expect(tool).toBeTruthy()
    expect(tool!.requiredScopes).toEqual(["kernel:users:admin"])
  })

  it("registers bulkDeactivateUsers agent tool with bulkMeta", () => {
    const tool = toolRegistry.get([ORG, "kernel", "bulkDeactivateUsers"])
    expect(tool).toBeTruthy()
    expect((tool as any).bulkMeta).toEqual({ app: "kernel", action: "deactivateUsers" })
  })

  it("POST /api/apps/kernel/bulk/deactivateUsers deactivates each user", async () => {
    const res = await app.request("/api/apps/kernel/bulk/deactivateUsers", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        ids: [TARGET_A, TARGET_B],
        params: {},
        idempotencyKey: uuid(100),
      }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      data: { total: number; succeeded: number; failed: number }
    }
    expect(body.data.total).toBe(2)
    expect(body.data.succeeded).toBe(2)
    expect(body.data.failed).toBe(0)
    const [a] = await sql`SELECT status FROM kernel.users WHERE id = ${TARGET_A}`
    const [b] = await sql`SELECT status FROM kernel.users WHERE id = ${TARGET_B}`
    expect(a.status).toBe("deactivated")
    expect(b.status).toBe("deactivated")
  })

  it("self-deactivation surfaces as per-item failure (no crash)", async () => {
    const res = await app.request("/api/apps/kernel/bulk/deactivateUsers", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        ids: [ADMIN],
        params: {},
        idempotencyKey: uuid(200),
      }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      data: { total: number; succeeded: number; failed: number; errors: Array<{ code: string }> }
    }
    expect(body.data.failed).toBe(1)
    expect(body.data.succeeded).toBe(0)
  })
})

describe("deactivating someone who manages companies", () => {
  const people = {
    leaver: uuid(0xa01),
    taker: uuid(0xa02),
    gone: uuid(0xa03),
    bulkA: uuid(0xa04),
    bulkB: uuid(0xa05),
    nullLeaver: uuid(0xa06),
    previous: uuid(0xa07),
    creator: uuid(0xa08),
  }

  beforeAll(async () => {
    for (const [key, id] of Object.entries(people)) {
      await sql`INSERT INTO kernel.users (id, org_id, email, name, status)
                VALUES (${id}, ${ORG}, ${`kb-${key}@test.com`}, ${`Person ${key}`}, 'active')`
    }
    await sql`UPDATE kernel.users SET status = 'deactivated' WHERE id = ${people.gone}`
    // The admin sees the unowned rows: they can see who left and give companies to someone.
    for (const scope of ["kernel:users:admin", "kernel:companies:write"]) {
      await sql`INSERT INTO kernel.user_scope_grants (user_id, org_id, scope) VALUES (${ADMIN}, ${ORG}, ${scope})`
    }
  })

  async function company(
    name: string,
    owner: string | null,
    extra: { orgAccess?: "none" | "editor"; createdBy?: string } = {},
  ): Promise<string> {
    const [row] = await sql`
      INSERT INTO kernel.companies (org_id, handle, name, owner_user_id, org_access, created_by)
      VALUES (${ORG}, ${`co-${crypto.randomUUID().slice(0, 8)}`}, ${name}, ${owner},
              ${extra.orgAccess ?? "editor"}, ${extra.createdBy ?? ADMIN})
      RETURNING id`
    return row.id as string
  }

  async function deactivate(params: Record<string, unknown>) {
    const res = await app.request("/api/apps/kernel/tools/deactivateUser", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(params),
    })
    return { status: res.status, body: (await res.json()) as any }
  }

  const statusOf = async (id: string) =>
    ((await sql`SELECT status FROM kernel.users WHERE id = ${id}`)[0] as { status: string }).status
  const ownerOf = async (id: string) =>
    (
      (await sql`SELECT owner_user_id FROM kernel.companies WHERE id = ${id}`)[0] as {
        owner_user_id: string | null
      }
    ).owner_user_id

  async function unownedRows(leftUserId: string) {
    return sql`
      SELECT user_id, summary, metadata FROM kernel.attention_events
      WHERE org_id = ${ORG} AND kind = ${UNOWNED_KIND} AND entity_id = ${leftUserId}
        AND read_at IS NULL`
  }

  it("deactivating someone who manages companies without saying to whom is refused with the count", async () => {
    const a = await company("Maison Arlon", people.leaver)
    const b = await company("Studio Brume", people.leaver)
    const res = await deactivate({ userId: people.leaver })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(res.body.error.code).toBe("accounts_to_required")
    expect(res.body.error.message).toContain("manages 2 companies")
    expect(res.body.error.message).toContain("Nothing was changed")
    expect(await statusOf(people.leaver)).toBe("active")
    expect(await ownerOf(a)).toBe(people.leaver)
    expect(await ownerOf(b)).toBe(people.leaver)
  })

  it("someone with more authority than the actor is refused before any of their companies is named", async () => {
    const senior = uuid(0xa09)
    await sql`INSERT INTO kernel.users (id, org_id, email, name, status)
              VALUES (${senior}, ${ORG}, 'kb-senior@test.com', 'Person senior', 'active')`
    await sql`INSERT INTO kernel.user_scope_grants (user_id, org_id, scope) VALUES (${senior}, ${ORG}, '*')`
    const held = await company("Holding Secrète", senior, { orgAccess: "none" })
    try {
      const res = await deactivate({ userId: senior })
      expect(res.body.error.code).toBe("forbidden")
      expect(JSON.stringify(res.body)).not.toContain("Holding Secrète")
      expect(await statusOf(senior)).toBe("active")
    } finally {
      // A second administrator would join every later test's audience.
      await sql`DELETE FROM kernel.companies WHERE id = ${held}`
      await sql`DELETE FROM kernel.user_scope_grants WHERE user_id = ${senior}`
      await sql`DELETE FROM kernel.users WHERE id = ${senior}`
    }
  })

  it("a person id moves them under the same checks", async () => {
    // Someone who is not an active member cannot take them: refused, nothing changes.
    const refused = await deactivate({ userId: people.leaver, accountsTo: people.gone })
    expect(refused.body.error.code).toBe("manager_inactive")
    expect(await statusOf(people.leaver)).toBe("active")

    // A company the new manager cannot read stays without one, named with why.
    const hidden = await company("Cabinet Privé", people.leaver, { orgAccess: "none" })
    const res = await deactivate({ userId: people.leaver, accountsTo: people.taker })
    expect(res.status).toBe(200)
    expect(await statusOf(people.leaver)).toBe("deactivated")
    const moved = res.body.data.companies.moved.map((c: { name: string }) => c.name).sort()
    expect(moved).toEqual(["Maison Arlon", "Studio Brume"])
    expect(res.body.data.companies.skipped.map((c: { id: string }) => c.id)).toEqual([hidden])
    expect(await ownerOf(hidden)).toBeNull()
    expect(res.body.data.message).toContain("moved to Person taker")
    expect(res.body.data.message).toContain("Share the company with them")
  })

  it("null leaves them unowned", async () => {
    const a = await company("Studio Cèdre", people.nullLeaver)
    const res = await deactivate({ userId: people.nullLeaver, accountsTo: null })
    expect(res.status).toBe(200)
    expect(await statusOf(people.nullLeaver)).toBe("deactivated")
    expect(await ownerOf(a)).toBeNull()
    expect(res.body.data.companies.withoutManager.map((c: { id: string }) => c.id)).toEqual([a])
  })

  async function openDeal(owner: string, title: string): Promise<string> {
    const project = crypto.randomUUID()
    const status = crypto.randomUUID()
    const thread = crypto.randomUUID()
    const task = crypto.randomUUID()
    await sql`INSERT INTO kernel.threads (id, org_id, handle, created_by)
              VALUES (${thread}, ${ORG}, ${`deal-${thread.slice(0, 8)}`}, ${ADMIN})`
    await sql`INSERT INTO app_projects.projects (id, org_id, name, key, owner_id, kind)
              VALUES (${project}, ${ORG}, 'Sales', ${`D${project.slice(0, 6).toUpperCase()}`}, ${ADMIN}, 'pipeline')`
    await sql`INSERT INTO app_projects.project_statuses (id, org_id, project_id, label, "order", terminal)
              VALUES (${status}, ${ORG}, ${project}, 'Proposal', 1, false)`
    await sql`INSERT INTO app_projects.tasks (id, org_id, project_id, status_id, title, number, thread_id, created_by, assignee_id)
              VALUES (${task}, ${ORG}, ${project}, ${status}, ${title}, 1, ${thread}, ${ADMIN}, ${owner})`
    await sql`INSERT INTO app_projects.deals (task_id, org_id) VALUES (${task}, ${ORG})`
    return task
  }
  const assigneeOf = async (task: string) =>
    (
      (await sql`SELECT assignee_id FROM app_projects.tasks WHERE id = ${task}`)[0] as {
        assignee_id: string | null
      }
    ).assignee_id

  // B2c-8: their open deals go with their accounts, and nobody keeps them as next in line.
  it("a deal owner is asked too, their open deals move with accountsTo, and next in line naming them is cleared", async () => {
    const owner = uuid(0xa10)
    const colleague = uuid(0xa11)
    for (const [id, key] of [
      [owner, "dealer"],
      [colleague, "colleague"],
    ]) {
      await sql`INSERT INTO kernel.users (id, org_id, email, name, status)
                VALUES (${id}, ${ORG}, ${`kb-${key}@test.com`}, ${`Person ${key}`}, 'active')`
    }
    const deal = await openDeal(owner, "Studio fit-out")
    await sql`INSERT INTO kernel.away_ranges (org_id, user_id, starts_on, ends_on, next_in_line_id, source)
              VALUES (${ORG}, ${colleague}, CURRENT_DATE, CURRENT_DATE + 10, ${owner}, 'said')`
    const asked = await deactivate({ userId: owner })
    expect(asked.body.error.code).toBe("accounts_to_required")
    expect(asked.body.error.message).toContain("owns 1 open deal")
    expect(await assigneeOf(deal)).toBe(owner)

    const res = await deactivate({ userId: owner, accountsTo: people.taker })
    expect(res.status).toBe(200)
    expect(await assigneeOf(deal)).toBe(people.taker)
    expect(res.body.data.deals.moved.map((d: { title: string }) => d.title)).toEqual([
      "Studio fit-out",
    ])
    expect(res.body.data.nextInLineCleared).toEqual(["Person colleague"])
    const [range] =
      await sql`SELECT next_in_line_id FROM kernel.away_ranges WHERE user_id = ${colleague}`
    expect(range?.next_in_line_id).toBeNull()
    // The colleague whose cover was cleared is told on Home, not only the person deactivating.
    const told = await sql`
      SELECT payload FROM kernel.pending_events
      WHERE org_id = ${ORG}
        AND payload->>'entity' = 'agent_notification'
        AND payload->'data'->'targetUserIds' ? ${colleague}`
    expect(told.length).toBe(1)
    const told0 =
      typeof told[0].payload === "string" ? JSON.parse(told[0].payload) : told[0].payload
    expect(told0.data.summary).toContain("Person dealer left")
    expect(told0.data.link).toEqual({ tabType: "settings", entityId: "profile" })
    expect(res.body.data.message).toContain("1 open deal moved to Person taker")
  })

  /** A task on a delivery project (not a deal), in an open or a finished status. */
  async function projectTask(
    assignee: string,
    title: string,
    opts: { finished?: boolean } = {},
  ): Promise<string> {
    const project = crypto.randomUUID()
    const status = crypto.randomUUID()
    const thread = crypto.randomUUID()
    const task = crypto.randomUUID()
    await sql`INSERT INTO kernel.threads (id, org_id, handle, created_by)
              VALUES (${thread}, ${ORG}, ${`task-${thread.slice(0, 8)}`}, ${ADMIN})`
    await sql`INSERT INTO app_projects.projects (id, org_id, name, key, owner_id)
              VALUES (${project}, ${ORG}, 'Delivery', ${`T${project.slice(0, 6).toUpperCase()}`}, ${ADMIN})`
    await sql`INSERT INTO app_projects.project_statuses (id, org_id, project_id, label, "order", terminal)
              VALUES (${status}, ${ORG}, ${project}, ${opts.finished ? "Done" : "Doing"}, 1, ${opts.finished === true})`
    await sql`INSERT INTO app_projects.tasks (id, org_id, project_id, status_id, title, number, thread_id, created_by, assignee_id)
              VALUES (${task}, ${ORG}, ${project}, ${status}, ${title}, 1, ${thread}, ${ADMIN}, ${assignee})`
    return task
  }

  // A leaver's open tasks follow the same answer as their companies and deals.
  it("someone with open tasks is asked too, and their open tasks move with accountsTo; finished ones keep them", async () => {
    const doer = uuid(0xa30)
    await sql`INSERT INTO kernel.users (id, org_id, email, name, status)
              VALUES (${doer}, ${ORG}, 'kb-doer@test.com', 'Person doer', 'active')`
    const open1 = await projectTask(doer, "Install the panels")
    const open2 = await projectTask(doer, "Check the wiring")
    const done = await projectTask(doer, "Site survey", { finished: true })

    const asked = await deactivate({ userId: doer })
    expect(asked.body.error.code).toBe("accounts_to_required")
    expect(asked.body.error.message).toContain("has 2 open tasks")
    expect(await statusOf(doer)).toBe("active")
    expect(await assigneeOf(open1)).toBe(doer)

    const res = await deactivate({ userId: doer, accountsTo: people.taker })
    expect(res.status).toBe(200)
    expect(await assigneeOf(open1)).toBe(people.taker)
    expect(await assigneeOf(open2)).toBe(people.taker)
    expect(await assigneeOf(done)).toBe(doer)
    expect(res.body.data.tasks.movedTo).toBe(people.taker)
    expect(res.body.data.tasks.moved.map((t: { title: string }) => t.title).sort()).toEqual([
      "Check the wiring",
      "Install the panels",
    ])
    expect(res.body.data.message).toContain("2 open tasks moved to Person taker")
  })

  it("null leaves a leaver's open tasks unassigned", async () => {
    const doer = uuid(0xa31)
    await sql`INSERT INTO kernel.users (id, org_id, email, name, status)
              VALUES (${doer}, ${ORG}, 'kb-doer2@test.com', 'Person doer2', 'active')`
    const open = await projectTask(doer, "Order the cables")
    const res = await deactivate({ userId: doer, accountsTo: null })
    expect(res.status).toBe(200)
    expect(await assigneeOf(open)).toBeNull()
    expect(res.body.data.message).toContain("1 open task now has no assignee")
  })

  it("bulk deactivation hands each person's open tasks to the named person", async () => {
    const a = uuid(0xa32)
    const b = uuid(0xa33)
    for (const [id, key] of [
      [a, "bulkTaskA"],
      [b, "bulkTaskB"],
    ]) {
      await sql`INSERT INTO kernel.users (id, org_id, email, name, status)
                VALUES (${id}, ${ORG}, ${`kb-${key}@test.com`}, ${`Person ${key}`}, 'active')`
    }
    const ta = await projectTask(a, "Bulk task A")
    const tb = await projectTask(b, "Bulk task B")
    const res = await app.request("/api/apps/kernel/bulk/deactivateUsers", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        ids: [a, b],
        params: { accountsTo: people.taker },
        idempotencyKey: uuid(0xa101),
      }),
    })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { succeeded: number } }).data.succeeded).toBe(2)
    expect(await assigneeOf(ta)).toBe(people.taker)
    expect(await assigneeOf(tb)).toBe(people.taker)
  })

  it("bulk deactivation carries the answer to each person", async () => {
    const a = await company("Bulk Alpha", people.bulkA)
    const b = await company("Bulk Beta", people.bulkB)
    const res = await app.request("/api/apps/kernel/bulk/deactivateUsers", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        ids: [people.bulkA, people.bulkB],
        params: { accountsTo: people.taker },
        idempotencyKey: uuid(0xa100),
      }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { succeeded: number } }
    expect(body.data.succeeded).toBe(2)
    expect(await ownerOf(a)).toBe(people.taker)
    expect(await ownerOf(b)).toBe(people.taker)
  })

  it("one unowned row per person left, gone at zero and on reactivation, never for a company that never had one", async () => {
    const leaver = uuid(0xa20)
    await sql`INSERT INTO kernel.users (id, org_id, email, name, status)
              VALUES (${leaver}, ${ORG}, 'kb-lea@test.com', 'Léa Fontaine', 'active')`
    const first = await company("Unowned One", leaver)
    const second = await company("Unowned Two", leaver)
    const neverManaged = await company("Never Managed", null)
    const res = await deactivate({ userId: leaver, accountsTo: null })
    expect(res.status).toBe(200)

    let rows = await unownedRows(leaver)
    expect(rows.map((r) => r.user_id)).toEqual([ADMIN])
    expect(rows[0]!.summary).toBe("2 companies have no account manager since Léa Fontaine left")
    expect((rows[0]!.metadata as { companyIds: string[] }).companyIds.sort()).toEqual(
      [first, second].sort(),
    )
    expect(JSON.stringify(rows)).not.toContain(neverManaged)

    // One company gets a manager: the row counts one; the other: the row is gone.
    const handOver = async (companyId: string) => {
      await sql`UPDATE kernel.companies SET owner_user_id = ${people.taker} WHERE id = ${companyId}`
      await handleCompanyOwnershipEvent({
        app: "kernel",
        entity: "company",
        action: "update",
        orgId: ORG,
        actorId: ADMIN,
        actorType: "user",
        entityId: companyId,
        data: { id: companyId, name: "x", ownerUserId: people.taker, previousOwnerUserId: null },
        timestamp: new Date().toISOString(),
      } as never)
    }
    await handOver(first)
    rows = await unownedRows(leaver)
    expect(rows[0]!.summary).toBe("1 company has no account manager since Léa Fontaine left")
    await handOver(second)
    expect(await unownedRows(leaver)).toHaveLength(0)

    // Another departure, then the person comes back: the row goes.
    const back = uuid(0xa21)
    await sql`INSERT INTO kernel.users (id, org_id, email, name, status)
              VALUES (${back}, ${ORG}, 'kb-back@test.com', 'Back Again', 'active')`
    await company("Comes Back Co", back)
    await deactivate({ userId: back, accountsTo: null })
    expect(await unownedRows(back)).toHaveLength(1)
    const re = await app.request(`/api/admin/users/${back}/reactivate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: "{}",
    })
    expect(re.status).toBe(200)
    await handleCompanyOwnershipEvent({
      app: "kernel",
      entity: "user",
      action: "reactivate",
      orgId: ORG,
      actorId: ADMIN,
      actorType: "user",
      entityId: back,
      timestamp: new Date().toISOString(),
    } as never)
    expect(await unownedRows(back)).toHaveLength(0)
  })

  it("the previous manager is told who changed it", async () => {
    const a = await company("Handed Alpha", people.taker)
    const b = await company("Handed Beta", people.taker)
    const event = (companyId: string, name: string, actorId: string) =>
      ({
        app: "kernel",
        entity: "company",
        action: "update",
        orgId: ORG,
        actorId,
        actorType: "user",
        entityId: companyId,
        data: {
          id: companyId,
          name,
          ownerUserId: people.previous,
          previousOwnerUserId: people.taker,
        },
        timestamp: new Date().toISOString(),
      }) as never
    // Handled in the other order than the names read: the line still names them by name.
    await handleCompanyOwnershipEvent(event(b, "Handed Beta", ADMIN))
    await handleCompanyOwnershipEvent(event(a, "Handed Alpha", ADMIN))
    const told = await sql`
      SELECT summary, metadata FROM kernel.attention_events
      WHERE org_id = ${ORG} AND user_id = ${people.taker} AND kind = ${HANDOVER_KIND}
        AND read_at IS NULL`
    expect(told).toHaveLength(1)
    expect(told[0]!.summary).toBe("KB Admin gave Handed Alpha and Handed Beta to Person previous")
    expect((told[0]!.metadata as { changedBy: { id: string } }).changedBy.id).toBe(ADMIN)

    // Giving away your own companies tells nobody.
    const own = await company("Own Gift", people.previous)
    await handleCompanyOwnershipEvent({
      ...(event(own, "Own Gift", people.previous) as object),
      data: {
        id: own,
        name: "Own Gift",
        ownerUserId: people.taker,
        previousOwnerUserId: people.previous,
      },
    } as never)
    const self = await sql`
      SELECT 1 FROM kernel.attention_events
      WHERE org_id = ${ORG} AND user_id = ${people.previous} AND kind = ${HANDOVER_KIND}`
    expect(self).toHaveLength(0)
  })

  it("a departed creator's private company can be re-shared by an admin", async () => {
    const privateCo = await company("Creator's Private", null, {
      orgAccess: "none",
      createdBy: people.creator,
    })
    await deactivate({ userId: people.creator })
    expect(await statusOf(people.creator)).toBe("deactivated")
    const contactsAdmin = {
      actorType: "user" as const,
      userId: ADMIN,
      orgId: ORG,
      scopes: ["kernel:contacts:admin", "kernel:companies:write", "kernel:companies:read"],
      dimensionGrants: {},
    }
    const can = await withRlsContext(contactsAdmin, async (tx) => {
      const [row] = extractRows<{ ok: boolean }>(
        await tx.execute(
          drizzleSql`SELECT kernel.can_manage_company_sharing(${privateCo}::uuid) AS ok`,
        ),
      )
      // Re-share it with someone, through the sharing service the company's page uses.
      await replaceGrants(tx, { orgId: ORG, userId: ADMIN }, COMPANY_RESOURCE, privateCo, {
        users: [{ userId: people.taker, role: "editor" }],
      })
      return row?.ok
    })
    expect(can).toBe(true)
    const grants = await sql`
      SELECT grantee, role FROM kernel.resource_grants
      WHERE resource_type = ${COMPANY_RESOURCE} AND resource_id = ${privateCo}`
    expect(grants.map((g) => [g.grantee, g.role])).toEqual([[people.taker, "editor"]])
  })
})
