// SPDX-License-Identifier: FSL-1.1-ALv2
//
// T5d: a held sync change is listed whole (every row it holds, not the grid's page), and a
// dashboard's table block on a table with sync rules carries each row's `_sync` state, read as
// the viewer. The ledger rows are written straight through Drizzle: what is tested is the reads.

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import type { UserContext } from "~/db/rls"
import { dashboardTableSyncLedger } from "~/db/schema/kernel"
import { toolRegistry } from "~/modules/apps/app-registries"
import { awaitOrgApps } from "~/modules/apps/init"
import { createDashboard, getBlockData } from "~/modules/dashboards/service"
import {
  createTable,
  getTable,
  listRows,
  setTableSharing,
  writeRows,
} from "~/modules/dashboards/tables/service"
import { setSyncRules } from "~/modules/dashboards/tables/sync-api"
import { listHeldSyncChanges } from "~/modules/dashboards/tables/sync-held"
import { loadEffectivePermissions } from "~/modules/permissions/permissions"
import * as minimal from "~/seed/tiers/minimal"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

const SCOPE = "stockapp:inventory:write"
const BULK = "6f1c2a4e-0b7d-4e55-9a31-2c8d5e7f9a10"
let orgId = ""
let ownerId = ""
let viewerId = ""
let strangerId = ""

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
  for (const name of ["receive_prepare", "receive_check"]) {
    toolRegistry.set([orgId, "stockapp", name], {
      ...base,
      name,
      description: `${name} (fake)`,
      requiredScopes: [SCOPE],
      readOnly: true,
      handler: async () => ({ ok: true, locationId: "loc-1", request: {} }),
    } satisfies ToolEntry)
  }
}

async function asHeld(userId: string): Promise<UserContext> {
  const perms = await withSystemDb("sync-held-perms", (tx) =>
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

/** A table with the receive rule, read by the whole org, holding `count` rows of one held change. */
async function heldTable(count: number): Promise<{ id: string; rowIds: string[] }> {
  const owner = await asHeld(ownerId)
  const t = await createTable(owner, { name: `Arrivals ${count}`, columns: COLUMNS })
  await setTableSharing(owner, t.id, {
    orgAccess: "none",
    users: [{ userId: viewerId, role: "viewer" }],
    roles: [],
  })
  const current = await getTable(owner, t.id)
  await setSyncRules(owner, t.id, { ifVersion: current.version, rules: [RULE] })
  const rowIds: string[] = []
  for (let i = 0; i < count; i += 25) {
    const ops = Array.from({ length: Math.min(25, count - i) }, (_, k) => ({
      op: "add" as const,
      cells: { batch: `B-${String(i + k).padStart(3, "0")}`, status: "ordered", delivered: 2 },
    }))
    const rows = await writeRows(owner, t.id, ops, { via: { origin: "human-ui" } })
    rowIds.push(...rows.map((r) => r.id))
  }
  await withPrivilegedDb(orgId, "sync-held-test", (tx) =>
    tx.insert(dashboardTableSyncLedger).values(
      rowIds.map((rowId) => ({
        orgId,
        tableId: t.id,
        ruleId: "receive",
        rowId,
        itemRef: "",
        desiredQty: 2,
        state: "waiting_confirmation" as const,
        changeSet: BULK,
      })),
    ),
  )
  return { id: t.id, rowIds }
}

beforeAll(async () => {
  await acquireTestLock()
  const org = await minimal.secondOrg({ name: "Table Sync Held Org" })
  orgId = org.orgId
  ownerId = (await minimal.person(orgId, { name: "Held Owner" })).id
  viewerId = (await minimal.person(orgId, { name: "Held Viewer" })).id
  strangerId = (await minimal.person(orgId, { name: "Held Stranger" })).id
  await minimal.grantScope(ownerId, SCOPE)
  await awaitOrgApps(orgId)
  registerFakeApp()
})

afterAll(releaseTestLock)

describe("a held change is listed whole (T5d)", () => {
  it("every row of the change, past the grid's page, with its cells for its name", async () => {
    const t = await heldTable(60)
    const page = await listRows(await asHeld(viewerId), t.id, { limit: 10 })
    expect(page.rows).toHaveLength(10)
    const { sets } = await listHeldSyncChanges(await asHeld(viewerId), t.id)
    expect(sets).toHaveLength(1)
    expect(sets[0]).toMatchObject({ changeSet: BULK, count: 60 })
    expect(sets[0]?.rows).toHaveLength(60)
    expect(new Set(sets[0]?.rows.map((r) => r.rowId))).toEqual(new Set(t.rowIds))
    expect(sets[0]?.rows[0]).toMatchObject({ ruleId: "receive", applied: 0, desired: 2 })
    expect(String(sets[0]?.rows[0]?.cells.batch)).toMatch(/^B-\d{3}$/)
  })

  it("someone who cannot read the table reads nothing of it", async () => {
    const t = await heldTable(3)
    await expect(listHeldSyncChanges(await asHeld(strangerId), t.id)).rejects.toThrow()
  })
})

describe("a dashboard's table block shows each row's sync state (T5d)", () => {
  it("carries the rows' `_sync` cells, the rule's tool and the viewer's standing", async () => {
    const t = await heldTable(2)
    const spec = {
      v: 1 as const,
      blocks: [
        {
          id: "t",
          type: "table" as const,
          title: "Arrivals",
          source: { kind: "table" as const, table: t.id, where: {} },
          map: { columns: [{ field: "batch", label: "Batch" }] },
        },
      ],
    }
    const d = await createDashboard(await asHeld(ownerId), {
      title: "Logistics",
      visibility: "personal",
      spec,
    })
    const out = (await getBlockData(await asHeld(ownerId), d.id, "t")) as {
      ok: boolean
      data?: {
        rows: unknown[]
        sync?: {
          tableId: string
          isOwner: boolean
          tools: Record<string, string>
          rows: Array<Array<{ ruleId: string; state: string; desired: number }> | null>
        }
      }
    }
    expect(out.ok).toBe(true)
    expect(out.data?.sync).toMatchObject({
      tableId: t.id,
      isOwner: true,
      tools: { receive: "stockapp:receive" },
    })
    expect(out.data?.sync?.rows).toHaveLength(2)
    expect(out.data?.sync?.rows[0]?.[0]).toMatchObject({
      ruleId: "receive",
      state: "waiting_confirmation",
      desired: 2,
    })
  })
})
