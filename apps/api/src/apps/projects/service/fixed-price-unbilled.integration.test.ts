// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A fixed-price project nobody started billing reaches Home, on the real database: once its work
// started (or it was set up a month ago), each person who can bill sees one calm Invoicing row
// opening its billing plan; a quote, a billing plan step or an invoice linked to it takes the row
// down, an ended quote does not; a project billed by the day, an archived one, and a reader who
// cannot bill see nothing.

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import type { AttentionItem } from "@liaison/shared"
import { sql as drizzleSql } from "drizzle-orm"
import { computeAttentionItems } from "~/apps/projects/attention"
import { __privileged_db__ as db } from "~/db/connection"
import type { UserContext } from "~/db/rls"
import { withRlsContext } from "~/db/rls"
import { createRpcBridge } from "~/modules/apps/sandbox/rpc-bridge"
import { seedContext } from "~/seed/context"
import { seedTaskTime } from "~/seed/factories/projects/time"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import {
  type ClaimsWorld,
  forgetClaimsWorld,
  invoiceCarrying,
  registerInvoicing,
} from "~/tests/helpers/projects-claims"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"
import { FIXED_PRICE_UNBILLED_KIND } from "./fixed-price-unbilled"
import { awaitTimeFeatureSync } from "./time-feature"
import { awaitTimeRowWrites } from "./time-rows"

const BILLER_SCOPES = [
  "projects:projects:read",
  "projects:tasks:read",
  "projects:money:read",
  "invoicing:documents:read",
  "invoicing:documents:write",
]
const LEAD_SCOPES = ["projects:projects:read", "projects:tasks:read"]

let orgId = ""
let owner: minimal.Session
let biller = ""
let lead = ""
let world: ClaimsWorld

function actorOf(userId: string, scopes: string[] = ["*"]): UserContext {
  return { actorType: "user", userId, orgId, scopes, dimensionGrants: { "*": ["*"] } }
}

async function call<T = Record<string, any>>(method: string, input: unknown): Promise<T> {
  const a = actorOf(owner.userId)
  const out = await withRlsContext(a, async (tx) => {
    const bridge = createRpcBridge(
      "projects",
      a.userId,
      orgId,
      tx,
      { name: "projects" },
      a.scopes,
      "user",
      undefined,
      { origin: "human-ui" } as never,
    )
    return JSON.parse(await bridge[method](JSON.stringify(input))) as T
  })
  await awaitTimeRowWrites()
  return out
}

async function newProject(
  name: string,
  terms: { fixedPrice: number } | { rate: number },
): Promise<string> {
  const made = await call<{ id: string }>("projects_createProject", { name })
  await call("projects_updateProject", { projectId: made.id, timeBudgets: true })
  await awaitTimeFeatureSync(orgId)
  await call("projects_billingTermsSet", { projectId: made.id, ...terms, currency: "EUR" })
  return made.id
}

/** Time entered on a new task of the project, on `day`. */
async function workOn(projectId: string, day: string): Promise<void> {
  const task = await call<{ id: string }>("projects_createTask", { projectId, title: "Build" })
  await seedTaskTime(seedContext({ orgId, now: new Date() }), actorOf(owner.userId), [
    { taskId: task.id, projectId, workDate: day, minutes: 240 },
  ])
}

async function setUpOn(projectId: string, day: string): Promise<void> {
  await db.execute(drizzleSql`
    UPDATE app_projects.projects SET created_at = ${`${day}T09:00:00Z`}::timestamptz
     WHERE id = ${projectId}::uuid`)
}

const noon = (day: string) => new Date(`${day}T12:00:00Z`)

async function rowsOf(userId: string, scopes: string[], day: string): Promise<AttentionItem[]> {
  const items = await withRlsContext(actorOf(userId, scopes), (tx) =>
    computeAttentionItems(tx, orgId, userId, [], noon(day)),
  )
  return items.filter((i) => (i.kind as string) === FIXED_PRICE_UNBILLED_KIND)
}

const TODAY = "2027-03-15"

beforeAll(async () => {
  await acquireTestLock()
  orgId = (await createTestOrg()).id
  await db.execute(
    drizzleSql`UPDATE kernel.organizations SET timezone = 'UTC' WHERE id = ${orgId}::uuid`,
  )
  owner = await minimal.adminSession(orgId)
  await registerInvoicing(orgId)
  biller = (await minimal.session(orgId, { role: "member" })).userId
  for (const s of BILLER_SCOPES) await minimal.grantScope(biller, s)
  lead = (await minimal.session(orgId, { role: "member" })).userId
  for (const s of LEAD_SCOPES) await minimal.grantScope(lead, s)
  world = {
    orgId,
    owner,
    projectId: "",
    tasks: {},
    threadId: await minimal.agentDm(orgId, owner.userId),
  }
}, 180_000)

afterAll(async () => {
  if (world) forgetClaimsWorld(world)
  await releaseTestLock()
})

describe("a fixed-price project with nothing billed or planned", () => {
  it("reaches the people who can bill once its work started, calm, opening its billing plan", async () => {
    const routes = await newProject("Fleet routes", { fixedPrice: 16200 })
    await setUpOn(routes, "2026-12-01")
    expect(await rowsOf(biller, BILLER_SCOPES, "2026-12-02")).toEqual([])
    await workOn(routes, "2026-12-10")
    const [row, ...rest] = (await rowsOf(biller, BILLER_SCOPES, TODAY)).filter(
      (r) => r.entityId === routes,
    )
    expect(rest).toEqual([])
    expect(row?.app).toBe("invoicing")
    expect(row?.action).toEqual({
      type: "open_entity",
      tabType: "invoicing:billing_plan",
      entityId: routes,
    })
    expect(row?.summary).toBe(
      "Fleet routes: a fixed price of €16,200.00, work started 10 Dec 2026, and nothing is billed or planned yet (no quote, billing plan or invoice). Start its billing when you are ready.",
    )
    // Calm: three months waiting raise it a little, never into what asks for action today.
    expect(row?.urgency).toBe(35)
    // A reader who cannot bill gets nothing.
    expect((await rowsOf(lead, LEAD_SCOPES, TODAY)).filter((r) => r.entityId === routes)).toEqual(
      [],
    )
  })

  it("comes up for a project set up a month ago with no work on record", async () => {
    const quiet = await newProject("Depot audit", { fixedPrice: 4000 })
    await setUpOn(quiet, "2027-02-20")
    expect((await rowsOf(biller, BILLER_SCOPES, TODAY)).map((r) => r.entityId)).not.toContain(quiet)
    await setUpOn(quiet, "2027-02-01")
    const row = (await rowsOf(biller, BILLER_SCOPES, TODAY)).find((r) => r.entityId === quiet)
    expect(row?.summary).toContain("set up 1 Feb")
  })

  it("leaves once a quote is linked to it, and an ended one does not count", async () => {
    const portal = await newProject("Member portal", { fixedPrice: 9000 })
    await workOn(portal, "2027-01-04")
    const has = async () =>
      (await rowsOf(biller, BILLER_SCOPES, TODAY)).some((r) => r.entityId === portal)
    expect(await has()).toBe(true)
    const doc = await invoiceCarrying(
      { ...world, projectId: portal },
      { externalRef: `quote-${portal}`, status: "draft" },
    )
    await db.execute(drizzleSql`
      UPDATE app_invoicing.documents SET type = 'quote', status = 'rejected'
       WHERE id = ${doc.id}::uuid`)
    expect(await has()).toBe(true)
    await db.execute(drizzleSql`
      UPDATE app_invoicing.documents SET status = 'sent' WHERE id = ${doc.id}::uuid`)
    expect(await has()).toBe(false)
  })

  it("asks nothing of a project billed by the day, nor of an archived one", async () => {
    const daily = await newProject("Stock data", { rate: 930 })
    await workOn(daily, "2027-01-04")
    const gone = await newProject("Old rebuild", { fixedPrice: 12000 })
    await workOn(gone, "2027-01-04")
    await db.execute(drizzleSql`
      UPDATE app_projects.projects SET archived_at = now() WHERE id = ${gone}::uuid`)
    const ids = (await rowsOf(biller, BILLER_SCOPES, TODAY)).map((r) => r.entityId)
    expect(ids).not.toContain(daily)
    expect(ids).not.toContain(gone)
  })
})
