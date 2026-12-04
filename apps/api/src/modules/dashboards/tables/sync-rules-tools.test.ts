// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The agent's sync-rule tools (T5c): kernel:tables_sync_rules_get reads a table's rules and the
// targets a rule may name; kernel:tables_sync_rules_set saves them through the same service as
// the REST route (sync-api.ts): only the table's owner, always waiting for a person when an
// agent asks, refused before any card with the save's own words; a dry run previews and waits
// for nobody. The target is a fake stock app declaring the `stock_receive` contract.

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { eq } from "drizzle-orm"
import { sql } from "~/db"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import type { UserContext } from "~/db/rls"
import { approvalRequests } from "~/db/schema/kernel"
import { decideApproval } from "~/modules/approvals/decide"
import { approvalPayloadHash } from "~/modules/approvals/payload-hash"
import { toolRegistry } from "~/modules/apps/app-registries"
import { executeTool } from "~/modules/apps/execute-tool"
import { awaitOrgApps } from "~/modules/apps/init"
import { createTable, getTable, setTableSharing } from "~/modules/dashboards/tables/service"
import { setSyncRules } from "~/modules/dashboards/tables/sync-api"
import { registerDashboardTools } from "~/modules/dashboards/tools"
import { loadEffectivePermissions } from "~/modules/permissions/permissions"
import * as minimal from "~/seed/tiers/minimal"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

const SCOPE = "stockapp:inventory:write"
let orgId = ""
let adminId = ""
let ownerId = ""
let editorId = ""

type ToolEntry = Parameters<typeof toolRegistry.set>[1]

function registerFakeApp(): void {
  const base = { appName: "stockapp", deferLoading: true, searchKeywords: [] as string[] }
  toolRegistry.set([orgId, "stockapp", "receive"], {
    ...base,
    name: "receive",
    description: "Receive stock (fake)",
    requiredScopes: [SCOPE],
    gated: true,
    approvalImpact: "internal",
    payloadImmutable: true,
    syncTarget: {
      contract: "stock_receive",
      version: 1,
      prepareTool: "receive_prepare",
      checkTool: "receive_check",
      links: { product: "productId" },
    },
    handler: async () => ({ outcome: "applied" }),
  } satisfies ToolEntry)
  toolRegistry.set([orgId, "stockapp", "receive_prepare"], {
    ...base,
    name: "receive_prepare",
    description: "Prepare a receipt (fake)",
    requiredScopes: [SCOPE],
    readOnly: true,
    handler: async () => ({ request: {} }),
  } satisfies ToolEntry)
  toolRegistry.set([orgId, "stockapp", "receive_check"], {
    ...base,
    name: "receive_check",
    description: "Check a receipt's location (fake)",
    requiredScopes: [SCOPE],
    readOnly: true,
    handler: async () => ({ ok: true, locationId: "loc-1" }),
  } satisfies ToolEntry)
}

async function asHeld(userId: string): Promise<UserContext> {
  const perms = await withSystemDb("sync-tools-perms", (tx) =>
    loadEffectivePermissions(tx, userId, orgId),
  )
  return {
    actorType: "user",
    userId,
    orgId,
    scopes: perms.scopes,
    dimensionGrants: perms.dimensionGrants ?? {},
    roles: perms.roles,
  }
}

const COLUMNS = [
  { key: "batch", label: "Batch", type: "text" },
  { key: "status", label: "Status", type: "choice", choices: ["ordered", "arrived"] },
  { key: "delivered", label: "Delivered", type: "number" },
  { key: "defects", label: "Defects", type: "number" },
  { key: "note", label: "Note", type: "text" },
  {
    key: "product",
    label: "Product",
    type: "link",
    linkTo: { app: "stockapp", entityType: "product" },
  },
]

const RULE = {
  id: "receive",
  when: { column: "status", in: ["arrived"] },
  qty: { column: "delivered", minus: "defects" },
  target: { link: "product", tool: "stockapp:receive" },
}

let n = 0
/** A table the whole organisation reads (its cards go to the dashboards admins), one editor. */
async function table(): Promise<{ id: string; version: number }> {
  n += 1
  const owner = await asHeld(ownerId)
  const t = await createTable(owner, { name: `Arrivals ${n}`, columns: COLUMNS })
  await setTableSharing(owner, t.id, {
    orgAccess: "viewer",
    users: [{ userId: editorId, role: "editor" }],
    roles: [],
  })
  const current = await getTable(owner, t.id)
  return { id: t.id, version: current.version }
}

async function agentCall(userId: string, toolName: string, params: Record<string, unknown>) {
  return executeTool({
    toolName,
    orgId,
    actor: await asHeld(userId),
    params,
    threadId: await minimal.thread(orgId, userId, { title: `call ${toolName}` }),
    origin: "in-app-agent",
  })
}

/** A call refused before any card: thrown or answered as an error, its words either way. */
async function refusal(userId: string, toolName: string, params: Record<string, unknown>) {
  return agentCall(userId, toolName, params).then(
    (res) => ({ blocked: res.blocked, text: JSON.stringify(res) }),
    (err: Error) => ({ blocked: undefined, text: err.message }),
  )
}

async function approve(approvalId: string) {
  const [row] = await withPrivilegedDb(orgId, "sync-tools-approval", (tx) =>
    tx
      .select({ toolName: approvalRequests.toolName, payload: approvalRequests.currentPayload })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, approvalId)),
  )
  return decideApproval({
    orgId,
    requestId: approvalId,
    actor: await asHeld(adminId),
    decision: "approve",
    payloadHash: approvalPayloadHash(row?.toolName as string, row?.payload),
  })
}

async function cardsFor(tableId: string): Promise<number> {
  const [row] = await sql`
    SELECT count(*)::int AS n FROM kernel.approval_requests
     WHERE org_id = ${orgId}::uuid AND tool_name LIKE '%tables_sync_rules_set%'
       AND tool_params->>'tableId' = ${tableId}`
  return Number(row?.n ?? 0)
}

beforeAll(async () => {
  await acquireTestLock()
  const org = await minimal.secondOrg({ name: "Table Sync Tools Org" })
  orgId = org.orgId
  adminId = org.adminUserId
  ownerId = (await minimal.person(orgId, { name: "Rules Owner" })).id
  editorId = (await minimal.person(orgId, { name: "Rules Editor" })).id
  for (const user of [ownerId, editorId]) {
    await sql`INSERT INTO kernel.user_scope_grants (user_id, org_id, scope)
      VALUES (${user}, ${orgId}, ${SCOPE}) ON CONFLICT DO NOTHING`
  }
  await awaitOrgApps(orgId)
  registerDashboardTools(orgId)
  registerFakeApp()
})

afterAll(releaseTestLock)

describe("tables_sync_rules_get", () => {
  it("reads the rules, the version and the targets a rule may name, for any reader", async () => {
    const t = await table()
    await setSyncRules(await asHeld(ownerId), t.id, { ifVersion: t.version, rules: [RULE] })
    const res = await agentCall(editorId, "kernel:tables_sync_rules_get", { tableId: t.id })
    const out = res.data as {
      version: number
      rules: Array<{ id: string; enabled: boolean; when: { column: string } }>
      targets: Array<{ tool: string; links: string[]; holdsScopes: boolean; checked: boolean }>
    }
    expect(out.version).toBe(t.version + 1)
    expect(out.rules.map((r) => [r.id, r.enabled, r.when.column])).toEqual([
      ["receive", true, "status"],
    ])
    expect(out.targets).toContainEqual(
      expect.objectContaining({
        tool: "stockapp:receive",
        links: ["product"],
        checked: true,
        holdsScopes: true,
      }),
    )
    // A write tool without the contract is never offered.
    expect(out.targets.every((x) => x.tool !== "stockapp:receive_prepare")).toBe(true)
  })
})

describe("tables_sync_rules_set", () => {
  it("waits for a person when the owner's agent asks; approved, the rules are saved", async () => {
    const t = await table()
    const res = await agentCall(ownerId, "kernel:tables_sync_rules_set", {
      tableId: t.id,
      ifVersion: t.version,
      rules: [RULE],
    })
    expect(res.blocked?.summary?.title).toBe(`Change the sync rules of the table "Arrivals ${n}"`)
    expect(res.blocked?.summary?.lines[0]).toBe(
      `1. Rule 'receive': when "Status" is arrived, stockapp:receive receives "Delivered" minus "Defects" for the item in "Product"`,
    )
    expect((await getTable(await asHeld(ownerId), t.id)).syncRules).toEqual([])
    await approve(String(res.blocked?.approvalRequestId))
    const saved = await getTable(await asHeld(ownerId), t.id)
    expect(saved.syncRules.map((r) => [r.id, r.authorId])).toEqual([["receive", ownerId]])
  })

  it("refuses a non-owner's agent before any card, with the save's own words", async () => {
    const t = await table()
    const res = await refusal(editorId, "kernel:tables_sync_rules_set", {
      tableId: t.id,
      ifVersion: t.version,
      rules: [RULE],
    })
    expect(res.blocked).toBeUndefined()
    expect(res.text).toContain("only the table's owner changes its sync rules")
    expect(await cardsFor(t.id)).toBe(0)
  })

  it("refuses a rule the save would refuse (a text column as the quantity) before any card", async () => {
    const t = await table()
    const res = await refusal(ownerId, "kernel:tables_sync_rules_set", {
      tableId: t.id,
      ifVersion: t.version,
      rules: [{ ...RULE, qty: { column: "note" } }],
    })
    expect(res.blocked).toBeUndefined()
    expect(res.text).toContain("rule 'receive'")
    expect(res.text).toContain("must be a number column")
    expect(await cardsFor(t.id)).toBe(0)
  })

  it("an edit of a live rule needs its mode; a dry run previews it and waits for nobody", async () => {
    const t = await table()
    const owner = await asHeld(ownerId)
    const saved = await setSyncRules(owner, t.id, { ifVersion: t.version, rules: [RULE] })
    const edited = { ...RULE, qty: { column: "delivered" } }
    const missing = await refusal(ownerId, "kernel:tables_sync_rules_set", {
      tableId: t.id,
      ifVersion: saved.version,
      rules: [edited],
    })
    expect(missing.blocked).toBeUndefined()
    expect(missing.text).toContain("choose")
    const dry = await agentCall(ownerId, "kernel:tables_sync_rules_set", {
      tableId: t.id,
      ifVersion: saved.version,
      rules: [edited],
      dryRun: true,
    })
    expect(dry.blocked).toBeUndefined()
    expect(dry.data).toEqual({
      dryRun: true,
      preview: [{ ruleId: "receive", change: "edit", rows: [] }],
    })
    expect(await cardsFor(t.id)).toBe(0)
    const withMode = await agentCall(ownerId, "kernel:tables_sync_rules_set", {
      tableId: t.id,
      ifVersion: saved.version,
      rules: [edited],
      modes: { receive: "rebaseline" },
    })
    expect(withMode.blocked?.summary?.lines.join("\n")).toContain(
      "Rule 'receive' changed: what was applied stands for the new rule",
    )
  })
})
