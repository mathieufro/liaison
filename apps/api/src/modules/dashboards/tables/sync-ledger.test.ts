// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Table sync rules against the real database, through the real consumer and job (spec S2-S4,
// D3, D9, amendments A1-A9). The target is a fake stock app honouring the `stock_receive` v1
// contract the way the Shopify app does: a prepare tool building an exact request (with the live
// quantity it compares against), a gated receive tool that re-checks the ledger correlation,
// dedupes on its idempotency key (same key + same request = the first answer, applied once), and
// refuses a resend whose compare-and-set no longer holds as OUTCOME_UNKNOWN.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { type AppContext, ToolError } from "@liaison/app-sdk"
import { and, desc, sql as dsql, eq } from "drizzle-orm"
import { Hono } from "hono"
import type { AppEnv } from "~/app"
import { sql } from "~/db"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import { type UserContext, withRlsContext } from "~/db/rls"
import {
  approvalPolicies,
  approvalRequests,
  auditLog,
  dashboardTableSyncLedger,
  pendingEvents,
} from "~/db/schema/kernel"
import type { AppEvent } from "~/infra/events/event-bus"
import { registerJobWorker } from "~/infra/jobs/jobs"
import { decideApproval } from "~/modules/approvals/decide"
import {
  recordFailedNoEffect,
  recordStarted,
  recordSucceeded,
} from "~/modules/approvals/handler-protocol"
import { approvalPayloadHash } from "~/modules/approvals/payload-hash"
import { toolRegistry } from "~/modules/apps/app-registries"
import { executeToolCore } from "~/modules/apps/execute-tool"
import { awaitOrgApps } from "~/modules/apps/init"
import { tablesRoutes } from "~/modules/dashboards/tables/routes"
import {
  createTable,
  getTable,
  listRows,
  setTableSharing,
  updateTable,
  writeRows,
} from "~/modules/dashboards/tables/service"
import {
  applyWaitingSync,
  confirmSyncChangeSet,
  previewSyncRules,
  resolveUnknownSync,
  type SyncCell,
  setSyncRules,
} from "~/modules/dashboards/tables/sync-api"
import {
  classifyChange,
  isLedgerCurrent,
  onApprovalUpdated,
  recordRowDesired,
  runSyncRow,
  SYNC_RUN_JOB,
  syncJobOptions,
  TableSyncTestAccess,
} from "~/modules/dashboards/tables/sync-ledger"
import { loadEffectivePermissions } from "~/modules/permissions/permissions"
import * as minimal from "~/seed/tiers/minimal"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"
import {
  ITEM,
  LOC_A,
  newShop,
  PRODUCT,
  type ShopFake,
  shopContextParts,
} from "../../../../../../bundled-apps/shopify/src/lib/receive-fake.testutil"
import {
  inventory_receive,
  inventory_receive_check,
  inventory_receive_preflight,
  inventory_receive_prepare,
} from "../../../../../../bundled-apps/shopify/src/mutations/inventory-receive"
import { withApprovalProtocol } from "../../../../../../bundled-apps/shopify/src/mutations/shared"

// ---------------------------------------------------------------------------
// The fake stock app
// ---------------------------------------------------------------------------

const LOC = "loc-1"
const SCOPE = "stockapp:inventory:write"

interface Request {
  v: 1
  itemRef: string
  delta: number
  defects: number
  idempotencyKey: string
  referenceDocumentUri: string
  parts: Array<{
    name: "available" | "damaged"
    delta: number
    changeFromQuantity: number
    key: string
  }>
}

interface Shop {
  /** product id -> its items (one = resolvable). */
  products: Record<string, string[]>
  levels: Record<string, { available: number; damaged: number }>
  keys: Map<string, string>
  sends: number
  effects: Array<{ itemRef: string; available: number; damaged: number; key: string }>
  /** Next send: apply, then lose the answer (a crash after the app ran it). */
  loseNextAnswer: boolean
  /** Sends that fail with a retryable upstream error. */
  failing: number
  locations: string[]
}

let shop: Shop
let orgId = ""

function freshShop(): Shop {
  return {
    products: { P1: ["item-1"], P2: ["item-2"], MULTI: ["item-3", "item-4"] },
    levels: {},
    keys: new Map(),
    sends: 0,
    effects: [],
    loseNextAnswer: false,
    failing: 0,
    locations: [LOC],
  }
}

const level = (ref: string) => {
  shop.levels[ref] ??= { available: 0, damaged: 0 }
  return shop.levels[ref]
}

function itemOf(params: Record<string, unknown>): string {
  if (typeof params.itemRef === "string") return params.itemRef
  const items = shop.products[String(params.productId)]
  if (!items) throw new ToolError("no such product", { code: "NOT_FOUND" })
  if (items.length !== 1) {
    throw new ToolError("the product has several variants: link the variant", {
      code: "PRODUCT_HAS_VARIANTS",
    })
  }
  return `${items[0]}@${LOC}`
}

function build(params: Record<string, unknown>): Request {
  const itemRef = itemOf(params)
  const l = level(itemRef)
  const delta = Number(params.delta)
  const defects = Number(params.defects ?? 0)
  const key = String(params.idempotencyKey)
  const parts: Request["parts"] = []
  if (delta - defects !== 0) {
    parts.push({
      name: "available",
      delta: delta - defects,
      changeFromQuantity: l.available,
      key: `${key}:available`,
    })
  }
  if (defects !== 0) {
    parts.push({
      name: "damaged",
      delta: defects,
      changeFromQuantity: l.damaged,
      key: `${key}:damaged`,
    })
  }
  return {
    v: 1,
    itemRef,
    delta,
    defects,
    idempotencyKey: key,
    referenceDocumentUri: String(params.referenceDocumentUri),
    parts,
  }
}

function send(request: Request, replay: boolean) {
  shop.sends += 1
  if (shop.failing > 0) {
    shop.failing -= 1
    // Sent, no answer to read: a plain error, as a target's transport failure reaches the kernel
    // (not a ToolError: the kernel reports it as not retryable). It must still never read as
    // "nothing sent".
    throw new Error("the stock app answered 503")
  }
  // Canonical: a stored request comes back from jsonb with its keys reordered.
  const fp = JSON.stringify(
    request.parts.map((p) => [p.name, p.delta, p.changeFromQuantity, p.key]),
  )
  const seen = shop.keys.get(request.idempotencyKey)
  if (seen !== undefined) {
    if (seen === fp) return { outcome: "applied" as const, request }
    throw new ToolError("key reused with other parameters", { code: "OUTCOME_UNKNOWN" })
  }
  const l = level(request.itemRef)
  const stale = request.parts.some((p) => l[p.name] !== p.changeFromQuantity)
  if (stale) {
    if (replay) throw new ToolError("replay stale", { code: "OUTCOME_UNKNOWN" })
    throw new ToolError("the stock moved", { code: "QUANTITY_MOVED", retryable: true })
  }
  for (const p of request.parts) l[p.name] += p.delta
  shop.keys.set(request.idempotencyKey, fp)
  shop.effects.push({
    itemRef: request.itemRef,
    available: request.delta - request.defects,
    damaged: request.defects,
    key: request.idempotencyKey,
  })
  if (shop.loseNextAnswer) {
    shop.loseNextAnswer = false
    throw new Error("socket hang up")
  }
  return { outcome: "applied" as const, request }
}

async function receive(params: Record<string, unknown>) {
  const c = params.syncCorrelation as
    | { entryId: string; ruleId: string; rowId: string; itemRef: string; ledgerVersion: number }
    | undefined
  // As the kernel tool answers the target app (kernel:table_sync_check).
  if (c && !(await isLedgerCurrent(orgId, c, "stockapp"))) {
    return { outcome: "stale", syncCorrelation: c }
  }
  if (params.request) return send(params.request as Request, params.replay === true)
  return send(build(params), false)
}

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
    handler: async (params: unknown) => receive(params as Record<string, unknown>),
  } satisfies ToolEntry)
  toolRegistry.set([orgId, "stockapp", "receive_prepare"], {
    ...base,
    name: "receive_prepare",
    description: "Prepare a receipt (fake)",
    requiredScopes: [SCOPE],
    readOnly: true,
    handler: async (params: unknown) => ({ request: build(params as Record<string, unknown>) }),
  } satisfies ToolEntry)
  toolRegistry.set([orgId, "stockapp", "receive_check"], {
    ...base,
    name: "receive_check",
    description: "Check a receipt's location (fake)",
    requiredScopes: [SCOPE],
    readOnly: true,
    handler: async (params: unknown) => {
      const p = params as { locationId?: string }
      if (p.locationId) return { ok: true, locationId: p.locationId }
      if (shop.locations.length > 1) {
        throw new ToolError("several locations: name one", { code: "LOCATION_REQUIRED" })
      }
      return { ok: true, locationId: shop.locations[0] }
    },
  } satisfies ToolEntry)
  // A write tool without the contract: never a rule's target.
  toolRegistry.set([orgId, "stockapp", "adjust"], {
    ...base,
    name: "adjust",
    description: "Adjust (fake)",
    requiredScopes: [SCOPE],
    gated: true,
    handler: async () => ({}),
  } satisfies ToolEntry)
}

// ---------------------------------------------------------------------------
// People, table, driving the consumer and the job
// ---------------------------------------------------------------------------

let adminId = ""
let ownerId = ""
let clerkId = ""
let otherOrgUser = ""
let otherOrgId = ""

async function asHeld(userId: string, org = orgId): Promise<UserContext> {
  const perms = await withSystemDb("sync-perms", (tx) => loadEffectivePermissions(tx, userId, org))
  return {
    actorType: "user",
    userId,
    orgId: org,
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

const product = (id: string) => ({ app: "stockapp", entityType: "product", id, label: id })

let n = 0
async function syncedTable(rules: unknown[] = [RULE]): Promise<{ id: string; version: number }> {
  n += 1
  const owner = await asHeld(ownerId)
  const t = await createTable(owner, { name: `Arrivals ${n}`, columns: COLUMNS })
  await setTableSharing(owner, t.id, {
    orgAccess: "none",
    users: [{ userId: clerkId, role: "editor" }],
    roles: [],
  })
  const current = await getTable(owner, t.id)
  const saved = await setSyncRules(owner, t.id, { ifVersion: current.version, rules })
  return { id: t.id, version: saved.version }
}

async function lastRowEvent(tableId: string, rowId: string): Promise<AppEvent> {
  const [row] = await withSystemDb("sync-test-events", (db) =>
    db
      .select({ payload: pendingEvents.payload })
      .from(pendingEvents)
      .where(
        and(
          eq(pendingEvents.orgId, orgId),
          dsql`${pendingEvents.payload}->>'entity' = 'dashboard_table_row'`,
          dsql`${pendingEvents.payload}->'data'->>'tableId' = ${tableId}`,
          dsql`${pendingEvents.payload}->'data'->>'rowId' = ${rowId}`,
        ),
      )
      .orderBy(desc(pendingEvents.seq))
      .limit(1),
  )
  return { ...(row?.payload as AppEvent), orgId }
}

/** The outbox delivers the row's last event to the consumer, then the job runs. */
async function sync(tableId: string, rowId: string, ruleId = "receive"): Promise<void> {
  await recordRowDesired(await lastRowEvent(tableId, rowId))
  await runSyncRow({ orgId, ruleId, rowId })
}

async function entries(rowId: string) {
  return withPrivilegedDb(orgId, "sync-test-ledger", (tx) =>
    tx
      .select()
      .from(dashboardTableSyncLedger)
      .where(
        and(eq(dashboardTableSyncLedger.orgId, orgId), eq(dashboardTableSyncLedger.rowId, rowId)),
      ),
  )
}

async function rowEntry(rowId: string) {
  return (await entries(rowId)).find((e) => e.itemRef === "")
}

async function item(rowId: string, ref: string) {
  return (await entries(rowId)).find((e) => e.itemRef === ref)
}

/** A person's own click, as the REST route records it. */
const PERSON = { via: { origin: "human-ui" as const } }
const AGENT = { via: { origin: "in-app-agent" as const } }

async function add(
  who: string,
  tableId: string,
  cells: Record<string, unknown>,
  via?: Parameters<typeof writeRows>[3],
): Promise<{ id: string; version: number }> {
  const [r] = await writeRows(await asHeld(who), tableId, [{ op: "add", cells }], via ?? PERSON)
  if (!r || "deleted" in r) throw new Error("no row")
  return { id: r.id, version: r.version }
}

async function edit(
  who: string,
  tableId: string,
  row: { id: string; version: number },
  cells: Record<string, unknown>,
  via?: Parameters<typeof writeRows>[3],
): Promise<{ id: string; version: number }> {
  const [r] = await writeRows(
    await asHeld(who),
    tableId,
    [{ op: "update", id: row.id, ifVersion: row.version, cells }],
    via ?? PERSON,
  )
  if (!r || "deleted" in r) throw new Error("no row")
  return { id: r.id, version: r.version }
}

async function decide(approvalId: string, decision: "approve" | "deny") {
  const [row] = await withPrivilegedDb(orgId, "sync-test-approval", (tx) =>
    tx
      .select({ toolName: approvalRequests.toolName, payload: approvalRequests.currentPayload })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, approvalId)),
  )
  return decideApproval({
    orgId,
    requestId: approvalId,
    actor: await asHeld(adminId),
    decision,
    payloadHash: approvalPayloadHash(row?.toolName as string, row?.payload),
  })
}

async function approvalStatus(id: string): Promise<string> {
  const [row] = await withPrivilegedDb(orgId, "sync-test-approval-status", (tx) =>
    tx
      .select({ status: approvalRequests.status })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, id)),
  )
  return row?.status ?? "none"
}

async function attentionEvents(): Promise<Array<Record<string, unknown>>> {
  const rows = await withSystemDb("sync-test-attention", (db) =>
    db
      .select({ payload: pendingEvents.payload })
      .from(pendingEvents)
      .where(
        and(
          eq(pendingEvents.orgId, orgId),
          dsql`${pendingEvents.payload}->>'entity' = 'dashboard_table_sync'`,
        ),
      ),
  )
  return rows.map((r) => (r.payload as { data: Record<string, unknown> }).data)
}

const I1 = `item-1@${LOC}`
const I2 = `item-2@${LOC}`
const arrived = (delivered: number, defects: number, p = "P1") => ({
  status: "arrived",
  delivered,
  defects,
  product: product(p),
})

beforeAll(async () => {
  await acquireTestLock()
  const org = await minimal.secondOrg({ name: "Table Sync Org" })
  orgId = org.orgId
  adminId = org.adminUserId
  ownerId = (await minimal.person(orgId, { name: "Sync Owner" })).id
  clerkId = (await minimal.person(orgId, { name: "Sync Clerk" })).id
  for (const scope of [SCOPE]) {
    await sql`INSERT INTO kernel.user_scope_grants (user_id, org_id, scope)
      VALUES (${ownerId}, ${orgId}, ${scope}) ON CONFLICT DO NOTHING`
  }
  const other = await minimal.secondOrg({ name: "Table Sync Other Org" })
  otherOrgId = other.orgId
  otherOrgUser = other.adminUserId
  await awaitOrgApps(orgId)
  // The job runs here, called by each test (the queue's kick is a no-op in this process).
  registerJobWorker("kernel", SYNC_RUN_JOB, async () => {})
  shop = freshShop()
  registerFakeApp()
})

beforeEach(() => {
  shop = freshShop()
})

afterAll(async () => {
  await releaseTestLock()
})

// ---------------------------------------------------------------------------

describe("a rule is checked when saved (S2, A8, E11)", () => {
  it("a target without the sync contract, an author without its scope, several locations: refused", async () => {
    const owner = await asHeld(ownerId)
    const t = await createTable(owner, { name: `Checked ${++n}`, columns: COLUMNS })
    const save = (rules: unknown[], who = owner) =>
      setSyncRules(who, t.id, { ifVersion: t.version, rules })
    await expect(
      save([{ ...RULE, target: { link: "product", tool: "stockapp:adjust" } }]),
    ).rejects.toThrow("cannot be a sync target")
    await expect(save([{ ...RULE, qty: { column: "batch" } }])).rejects.toThrow("number column")
    shop.locations = [LOC, "loc-2"]
    await expect(save([RULE])).rejects.toThrow("several locations")
    await expect(
      save([{ ...RULE, target: { ...RULE.target, location: "loc-2" } }]),
    ).resolves.toMatchObject({ syncRules: [{ id: "receive" }] })
  })

  it("only the owner, holding the target's scope, saves rules", async () => {
    const owner = await asHeld(ownerId)
    const t = await createTable(owner, { name: `Owned ${++n}`, columns: COLUMNS })
    await setTableSharing(owner, t.id, {
      orgAccess: "none",
      users: [{ userId: clerkId, role: "editor" }],
      roles: [],
    })
    const current = await getTable(owner, t.id)
    await expect(
      setSyncRules(await asHeld(clerkId), t.id, { ifVersion: current.version, rules: [RULE] }),
    ).rejects.toThrow("only the table's owner")
  })
})

describe("receiving (S3)", () => {
  it("a row entering the state receives delivered minus defects once; an edit moves the difference; leaving reverses (E7, E2, E3)", async () => {
    const t = await syncedTable()
    let row = await add(ownerId, t.id, arrived(120, 3))
    await sync(t.id, row.id)
    expect(level(I1)).toEqual({ available: 117, damaged: 3 })
    expect(await item(row.id, I1)).toMatchObject({
      appliedQty: 120,
      appliedDefects: 3,
      state: "applied",
    })
    expect((await rowEntry(row.id))?.state).toBe("applied")

    row = await edit(ownerId, t.id, row, { delivered: 125 })
    await sync(t.id, row.id)
    expect(level(I1)).toEqual({ available: 122, damaged: 3 })
    expect(shop.effects.at(-1)).toMatchObject({ available: 5, damaged: 0 })

    row = await edit(ownerId, t.id, row, { status: "ordered" })
    await sync(t.id, row.id)
    expect(level(I1)).toEqual({ available: 0, damaged: 0 })
    expect(await item(row.id, I1)).toMatchObject({
      appliedQty: 0,
      appliedDefects: 0,
      state: "applied",
    })

    // Audited as the person, through the rule.
    const audits = await withPrivilegedDb(orgId, "sync-test-audit", (tx) =>
      tx
        .select({ actorId: auditLog.actorId, action: auditLog.action })
        .from(auditLog)
        .where(and(eq(auditLog.orgId, orgId), eq(auditLog.entityId, row.id))),
    )
    expect(audits.filter((a) => a.action === "dashboard_table_sync:applied")).toHaveLength(3)
    expect(
      audits.every((a) => a.action !== "dashboard_table_sync:applied" || a.actorId === ownerId),
    ).toBe(true)
  })

  it("a deleted row reverses what it received (E4)", async () => {
    const t = await syncedTable()
    const row = await add(ownerId, t.id, arrived(10, 0))
    await sync(t.id, row.id)
    await writeRows(
      await asHeld(ownerId),
      t.id,
      [{ op: "delete", id: row.id, ifVersion: row.version }],
      PERSON,
    )
    await sync(t.id, row.id)
    expect(level(I1).available).toBe(0)
    expect(shop.effects.map((e) => e.available)).toEqual([10, -10])
  })

  it("a link changed after the receipt moves the units from the old item to the new one (E5, A6)", async () => {
    const t = await syncedTable()
    let row = await add(ownerId, t.id, arrived(8, 0))
    await sync(t.id, row.id)
    row = await edit(ownerId, t.id, row, { product: product("P2") })
    await sync(t.id, row.id)
    expect(level(I1).available).toBe(0)
    expect(level(I2).available).toBe(8)
    expect(await item(row.id, I1)).toMatchObject({ appliedQty: 0 })
    expect(await item(row.id, I2)).toMatchObject({ appliedQty: 8 })
  })

  it("an empty quantity, an empty link or a product with several variants applies nothing and says why (E1, E6)", async () => {
    const t = await syncedTable()
    const noQty = await add(ownerId, t.id, { status: "arrived", product: product("P1") })
    await sync(t.id, noQty.id)
    expect(await rowEntry(noQty.id)).toMatchObject({
      state: "blocked",
      note: "not applied: Delivered is empty",
    })
    const noLink = await add(ownerId, t.id, { status: "arrived", delivered: 3 })
    await sync(t.id, noLink.id)
    expect((await rowEntry(noLink.id))?.note).toBe("not applied: Product is empty")
    const multi = await add(ownerId, t.id, arrived(3, 0, "MULTI"))
    await sync(t.id, multi.id)
    expect((await rowEntry(multi.id))?.note).toContain("several variants")
    expect(shop.sends).toBe(0)
    // The row's sync state is read with the row (S4).
    const page = await listRows(await asHeld(ownerId), t.id)
    const cell = page.rows.find((r) => r.id === noQty.id)?.cells._sync as SyncCell[]
    expect(cell[0]).toMatchObject({ ruleId: "receive", state: "blocked", applied: 0 })
    // The app's own words reach the owner (and holders of the app's access), not every reader.
    const multiState = (await rowEntry(multi.id))?.state as string
    const noteSeenBy = async (userId: string): Promise<string | null | undefined> => {
      const row = (await listRows(await asHeld(userId), t.id)).rows.find((r) => r.id === multi.id)
      const cells = (row?.cells._sync ?? []) as SyncCell[]
      return cells[0]?.note
    }
    const ownerNote = await noteSeenBy(ownerId)
    const clerkNote = await noteSeenBy(clerkId)
    expect(ownerNote).toContain("several variants")
    expect(clerkNote).not.toContain("several variants")
    expect(["pending", "error"]).toContain(multiState)
  })

  it("the same event twice, or two edits before the job runs, end on the right total (E8)", async () => {
    const t = await syncedTable()
    let row = await add(ownerId, t.id, arrived(10, 0))
    const ev = await lastRowEvent(t.id, row.id)
    await recordRowDesired(ev)
    await recordRowDesired(ev)
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(level(I1).available).toBe(10)
    row = await edit(ownerId, t.id, row, { delivered: 12 })
    const first = await lastRowEvent(t.id, row.id)
    row = await edit(ownerId, t.id, row, { delivered: 15 })
    // Out of order: the later event first, then the earlier one; both read the current row.
    await recordRowDesired(await lastRowEvent(t.id, row.id))
    await recordRowDesired(first)
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(level(I1).available).toBe(15)
    expect(shop.effects).toHaveLength(2)
  })

  it("a crash after the app applied it resends the stored request: applied once (A1)", async () => {
    const t = await syncedTable()
    const row = await add(ownerId, t.id, arrived(20, 2))
    shop.loseNextAnswer = true
    await sync(t.id, row.id)
    const inFlight = await item(row.id, I1)
    expect(inFlight?.state).toBe("in_flight")
    expect(inFlight?.persistedRequest).toMatchObject({ delta: 20, defects: 2 })
    expect(inFlight?.appliedQty).toBe(0)
    // The retry: a later run resends the same request with the same key.
    await withPrivilegedDb(orgId, "sync-test-due", (tx) =>
      tx
        .update(dashboardTableSyncLedger)
        .set({ nextAttemptAt: null })
        .where(eq(dashboardTableSyncLedger.rowId, row.id)),
    )
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(shop.effects).toHaveLength(1)
    expect(level(I1)).toEqual({ available: 18, damaged: 2 })
    expect(await item(row.id, I1)).toMatchObject({
      appliedQty: 20,
      appliedDefects: 2,
      state: "applied",
    })
  })

  it("a lost answer stays in flight and a later edit never prepares it again with a fresh key (A1)", async () => {
    const t = await syncedTable()
    let row = await add(ownerId, t.id, arrived(30, 0))
    shop.loseNextAnswer = true
    await sync(t.id, row.id)
    expect((await item(row.id, I1))?.state).toBe("in_flight")
    // Any later edit of the row runs the job again: the stored request is resent, never re-read.
    row = await edit(ownerId, t.id, row, { batch: "B-7" })
    await withPrivilegedDb(orgId, "sync-test-due", (tx) =>
      tx
        .update(dashboardTableSyncLedger)
        .set({ nextAttemptAt: null })
        .where(eq(dashboardTableSyncLedger.rowId, row.id)),
    )
    await sync(t.id, row.id)
    expect(shop.effects).toHaveLength(1)
    expect(level(I1).available).toBe(30)
    expect(await item(row.id, I1)).toMatchObject({ appliedQty: 30, state: "applied" })
  })

  it("a ledger reset (rule off and on) never reuses a key the app remembers: the second receipt lands", async () => {
    const t = await syncedTable()
    let row = await add(ownerId, t.id, arrived(117, 0))
    await sync(t.id, row.id)
    row = await edit(ownerId, t.id, row, { status: "ordered" })
    await sync(t.id, row.id)
    expect(level(I1).available).toBe(0)
    const owner = await asHeld(ownerId)
    const off = await setSyncRules(owner, t.id, {
      ifVersion: t.version,
      rules: [{ ...RULE, enabled: false }],
    })
    await setSyncRules(owner, t.id, { ifVersion: off.version, rules: [RULE] })
    // The same arrival again, within the app's key lifetime: the same delta from the same quantity.
    row = await edit(ownerId, t.id, row, { status: "arrived" })
    await sync(t.id, row.id)
    expect(shop.effects).toHaveLength(3)
    expect(level(I1).available).toBe(117)
    expect(new Set(shop.effects.map((e) => e.key)).size).toBe(3)
  })

  it("two runs that both learn a resend landed record it once (applied is idempotent per send)", async () => {
    const t = await syncedTable()
    const row = await add(ownerId, t.id, arrived(8, 0))
    shop.loseNextAnswer = true
    await sync(t.id, row.id)
    await withPrivilegedDb(orgId, "sync-test-due", (tx) =>
      tx
        .update(dashboardTableSyncLedger)
        .set({ nextAttemptAt: null })
        .where(eq(dashboardTableSyncLedger.rowId, row.id)),
    )
    // A run past its lease and the run that took the row over replay the same request at once.
    await Promise.all([
      TableSyncTestAccess.syncPass(orgId, "receive", row.id),
      TableSyncTestAccess.syncPass(orgId, "receive", row.id),
    ])
    expect(shop.effects).toHaveLength(1)
    expect(await item(row.id, I1)).toMatchObject({ appliedQty: 8, state: "applied" })
  })

  it("a run that lost its lease stops before calling the app; it never releases another run's lease", async () => {
    const t = await syncedTable()
    const row = await add(ownerId, t.id, arrived(3, 0))
    await recordRowDesired(await lastRowEvent(t.id, row.id))
    const entry = await rowEntry(row.id)
    // Another run holds the row now (token "theirs"); this run's token is stale.
    const theirs = "00000000-0000-4000-8000-0000000000aa"
    await withPrivilegedDb(orgId, "sync-test-lease", (tx) =>
      tx
        .update(dashboardTableSyncLedger)
        .set({ leaseToken: theirs, leaseUntil: new Date(Date.now() + 60_000) })
        .where(eq(dashboardTableSyncLedger.id, entry?.id as string)),
    )
    const mine = {
      orgId,
      entryId: entry?.id as string,
      token: "00000000-0000-4000-8000-0000000000bb",
    }
    expect(await TableSyncTestAccess.renewLease(mine)).toBe(false)
    await TableSyncTestAccess.syncPass(orgId, "receive", row.id, mine)
    expect(shop.sends).toBe(0)
    // Its lease is still theirs; a new run waits for it.
    expect((await rowEntry(row.id))?.leaseToken).toBe(theirs)
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(shop.sends).toBe(0)
  })

  it("every kick is its own job: a kept finished job of the row never swallows the next kick", () => {
    const a = syncJobOptions(orgId, "receive", "row-1")
    const b = syncJobOptions(orgId, "receive", "row-1")
    expect(a.jobId).not.toBe(b.jobId)
    expect(a.jobId.startsWith(b.jobId.slice(0, 35))).toBe(true)
    expect(a.removeOnComplete).toBe(true)
  })

  it("a resend the app cannot vouch for is unknown, told to the owner, never sent again (A1)", async () => {
    const t = await syncedTable()
    const row = await add(ownerId, t.id, arrived(5, 0))
    shop.loseNextAnswer = true
    await sync(t.id, row.id)
    // Meanwhile the stock moved and the app forgot the key (past its lifetime).
    level(I1).available += 1
    shop.keys.clear()
    await withPrivilegedDb(orgId, "sync-test-due", (tx) =>
      tx
        .update(dashboardTableSyncLedger)
        .set({ nextAttemptAt: null })
        .where(eq(dashboardTableSyncLedger.rowId, row.id)),
    )
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(await item(row.id, I1)).toMatchObject({ state: "unknown", appliedQty: 0 })
    expect((await attentionEvents()).some((d) => d.rowId === row.id)).toBe(true)
    const sends = shop.sends
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(shop.sends).toBe(sends)
  })

  it("an app failing keeps the ledger, retries with backoff, and tells the owner after 5 attempts (E9)", async () => {
    const t = await syncedTable()
    const row = await add(ownerId, t.id, arrived(4, 0))
    shop.failing = 99
    await sync(t.id, row.id)
    const first = await item(row.id, I1)
    expect(first).toMatchObject({ appliedQty: 0, attempts: 1 })
    expect(first?.note).toContain("waiting for stockapp")
    expect(first?.nextAttemptAt?.getTime()).toBeGreaterThan(Date.now())
    for (let i = 0; i < 4; i++) {
      await withPrivilegedDb(orgId, "sync-test-due", (tx) =>
        tx
          .update(dashboardTableSyncLedger)
          .set({ nextAttemptAt: null })
          .where(eq(dashboardTableSyncLedger.rowId, row.id)),
      )
      await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    }
    const last = await item(row.id, I1)
    expect(last?.attempts).toBe(5)
    expect(last?.appliedQty).toBe(0)
    expect((await attentionEvents()).some((d) => d.rowId === row.id)).toBe(true)
  })
})

describe("who the rule acts for (D3, A3)", () => {
  it("classifies a change: a person's own write, an agent, a routine, an MCP client, a job, an undo", () => {
    const base = {
      id: "c1",
      op: "update",
      actorType: "user",
      actorId: "u1",
      agentId: null,
      routineId: null,
      approvalId: null,
      origin: null,
    }
    // A write that says nothing of where it came from fails closed (never a person's own).
    expect(classifyChange(base).kind).toBe("system")
    expect(classifyChange({ ...base, origin: "human-ui" }).kind).toBe("person")
    expect(classifyChange({ ...base, origin: "in-app-agent" }).kind).toBe("agent")
    expect(classifyChange({ ...base, actorType: "agent", agentId: "a1" }).kind).toBe("agent")
    expect(classifyChange({ ...base, routineId: "r1" }).kind).toBe("routine")
    expect(classifyChange({ ...base, origin: "mcp" }).kind).toBe("mcp")
    expect(classifyChange({ ...base, origin: "system" }).kind).toBe("system")
    expect(classifyChange({ ...base, op: "undo" }).kind).toBe("undo")
    expect(classifyChange(null).kind).toBe("system")
  })

  it("an agent's edit committed before the outbox reached a person's: never sent under the person's scopes (A3)", async () => {
    const t = await syncedTable()
    let row = await add(ownerId, t.id, {
      status: "ordered",
      delivered: 1,
      defects: 0,
      product: product("P1"),
    })
    await sync(t.id, row.id)
    row = await edit(ownerId, t.id, row, { status: "arrived" })
    const personEvent = await lastRowEvent(t.id, row.id)
    row = await edit(ownerId, t.id, row, { delivered: 500 }, AGENT)
    const agentEvent = await lastRowEvent(t.id, row.id)
    // The person's event is delivered first, and reads the row that already holds the agent's 500.
    await recordRowDesired(personEvent)
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(shop.sends).toBe(0)
    const parked = await item(row.id, I1)
    expect(parked).toMatchObject({ state: "waiting_approval", appliedQty: 0 })
    await recordRowDesired(agentEvent)
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(shop.sends).toBe(0)
    expect((await item(row.id, I1))?.approvalId).toBe(parked?.approvalId)
  })

  it("a later person's change of the rule's columns, after the agent's was recorded, runs as that person", async () => {
    const t = await syncedTable()
    let row = await add(ownerId, t.id, arrived(4, 0), AGENT)
    await sync(t.id, row.id)
    expect((await item(row.id, I1))?.state).toBe("waiting_approval")
    row = await edit(ownerId, t.id, row, { delivered: 6 })
    await sync(t.id, row.id)
    expect(level(I1).available).toBe(6)
  })

  it("many single-row writes by one writer within minutes wait for the owner like one bulk write (A7)", async () => {
    const t = await syncedTable()
    const rows: Array<{ id: string; version: number }> = []
    for (let i = 0; i < 21; i++) {
      const row = await add(ownerId, t.id, arrived(1, 0))
      rows.push(row)
      await sync(t.id, row.id)
    }
    expect(level(I1).available).toBe(20)
    const last = await rowEntry((rows[20] as { id: string }).id)
    expect(last?.state).toBe("waiting_confirmation")
    expect(last?.changeSet).toBeString()
    await confirmSyncChangeSet(await asHeld(ownerId), t.id, last?.changeSet as string, "apply")
    await runSyncRow({ orgId, ruleId: "receive", rowId: (rows[20] as { id: string }).id })
    expect(level(I1).available).toBe(21)
  })

  it("over REST: a device-flow session's row write is a program's (a card); it cannot Apply, confirm or save rules", async () => {
    const t = await syncedTable()
    const owner = await asHeld(ownerId)
    const restricted = new Hono<AppEnv>()
    restricted.use("*", async (c, next) => {
      c.set("userId", owner.userId)
      c.set("orgId", orgId)
      c.set("scopes", owner.scopes as never)
      c.set("dimensionGrants", owner.dimensionGrants as never)
      c.set("roles", owner.roles as never)
      c.set("sessionRestricted", true as never)
      await next()
    })
    restricted.route("/t", tablesRoutes)
    const post = (path: string, body: unknown, method = "POST") =>
      restricted.request(path, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    const res = await post(`/t/${t.id}/rows`, { ops: [{ op: "add", cells: arrived(7, 0) }] })
    expect(res.status).toBe(200)
    const rowId = ((await res.json()) as { data: { rows: Array<{ id: string }> } }).data.rows[0]
      ?.id as string
    await sync(t.id, rowId)
    expect(shop.sends).toBe(0)
    expect((await item(rowId, I1))?.state).toBe("waiting_approval")
    expect((await post(`/t/${t.id}/sync/apply`, { ruleId: "receive", rowId })).status).toBe(403)
    expect(
      (
        await post(`/t/${t.id}/sync/confirm`, {
          changeSet: "00000000-0000-4000-8000-000000000001",
          decision: "apply",
        })
      ).status,
    ).toBe(403)
    expect(
      (await post(`/t/${t.id}/sync-rules`, { ifVersion: t.version, rules: [] }, "PUT")).status,
    ).toBe(403)
  })

  it("a person without the scope: nothing runs, the row waits; someone holding it applies it as themselves", async () => {
    const t = await syncedTable()
    const row = await add(clerkId, t.id, arrived(6, 0))
    await sync(t.id, row.id)
    expect(shop.sends).toBe(0)
    expect(await item(row.id, I1)).toMatchObject({ state: "waiting_scope" })
    await expect(applyWaitingSync(await asHeld(clerkId), t.id, "receive", row.id)).rejects.toThrow(
      SCOPE,
    )
    await applyWaitingSync(await asHeld(ownerId), t.id, "receive", row.id)
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(level(I1).available).toBe(6)
  })

  it("a deactivated person holds no scope: their change waits", async () => {
    const holder = (await minimal.person(orgId, { name: "Sync Leaver" })).id
    await sql`INSERT INTO kernel.user_scope_grants (user_id, org_id, scope) VALUES (${holder}, ${orgId}, ${SCOPE})`
    const t = await syncedTable()
    await setTableSharing(await asHeld(ownerId), t.id, {
      orgAccess: "none",
      users: [{ userId: holder, role: "editor" }],
      roles: [],
    })
    const row = await add(holder, t.id, arrived(2, 0))
    await sql`UPDATE kernel.users SET status = 'deactivated' WHERE id = ${holder}`
    await sync(t.id, row.id)
    expect(shop.sends).toBe(0)
    expect((await item(row.id, I1))?.state).toBe("waiting_scope")
  })

  for (const [label, via] of [
    ["an agent", { via: { origin: "in-app-agent" as const } }],
    ["an MCP client", { via: { origin: "mcp" as const } }],
    ["a routine", { via: { routineId: "00000000-0000-4000-8000-00000000a001" } }],
  ] as const) {
    it(`${label}'s change parks one card; approved, the ledger moves by what it applied`, async () => {
      const t = await syncedTable()
      const row = await add(ownerId, t.id, arrived(9, 1), via)
      await sync(t.id, row.id)
      expect(shop.sends).toBe(0)
      const parked = await item(row.id, I1)
      expect(parked?.state).toBe("waiting_approval")
      expect(parked?.approvalId).toBeString()
      await decide(parked?.approvalId as string, "approve")
      await onApprovalUpdated({
        app: "kernel",
        entity: "approval_request",
        action: "update",
        entityId: parked?.approvalId as string,
        orgId,
      } as AppEvent)
      await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
      expect(level(I1)).toEqual({ available: 8, damaged: 1 })
      expect(await item(row.id, I1)).toMatchObject({
        appliedQty: 9,
        appliedDefects: 1,
        state: "applied",
        approvalId: null,
      })
    })
  }

  it("an undo is not a person's own change: it parks a card", async () => {
    const t = await syncedTable()
    const row = await add(ownerId, t.id, arrived(3, 0))
    await sync(t.id, row.id)
    const { undoChange, listChanges } = await import("~/modules/dashboards/tables/service")
    const changes = await listChanges(await asHeld(ownerId), t.id, { rowId: row.id })
    await undoChange(await asHeld(ownerId), t.id, changes.changes[0]?.id as string)
    await sync(t.id, row.id)
    expect((await item(row.id, I1))?.state).toBe("waiting_approval")
    expect(level(I1).available).toBe(3)
  })

  it("denied: the ledger stays, the row says refused; a newer change proposes again (E10)", async () => {
    const t = await syncedTable()
    let row = await add(ownerId, t.id, arrived(4, 0), { via: { origin: "in-app-agent" } })
    await sync(t.id, row.id)
    const id = (await item(row.id, I1))?.approvalId as string
    await decide(id, "deny")
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(await item(row.id, I1)).toMatchObject({
      state: "refused",
      appliedQty: 0,
      note: "refused",
    })
    row = await edit(ownerId, t.id, row, { delivered: 5 }, { via: { origin: "in-app-agent" } })
    await sync(t.id, row.id)
    expect((await item(row.id, I1))?.state).toBe("waiting_approval")
  })

  it("a newer change cancels the open card first: one card per item, and the total stays right (A2)", async () => {
    const t = await syncedTable()
    let row = await add(ownerId, t.id, arrived(10, 0), { via: { origin: "in-app-agent" } })
    await sync(t.id, row.id)
    const first = (await item(row.id, I1))?.approvalId as string
    row = await edit(ownerId, t.id, row, { delivered: 14 }, { via: { origin: "in-app-agent" } })
    await sync(t.id, row.id)
    const second = (await item(row.id, I1))?.approvalId as string
    expect(second).not.toBe(first)
    expect(await approvalStatus(first)).toBe("cancelled")
    await decide(second, "approve")
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(level(I1).available).toBe(14)
  })

  it("a newer change cancels a card left deferred too, instead of waiting on it forever", async () => {
    const t = await syncedTable()
    let row = await add(ownerId, t.id, arrived(10, 0), AGENT)
    await sync(t.id, row.id)
    const first = (await item(row.id, I1))?.approvalId as string
    await sql`UPDATE kernel.approval_requests SET status = 'deferred' WHERE id = ${first}`
    row = await edit(ownerId, t.id, row, { delivered: 12 }, AGENT)
    await sync(t.id, row.id)
    expect(await approvalStatus(first)).toBe("cancelled")
    const second = (await item(row.id, I1))?.approvalId as string
    expect(second).toBeString()
    expect(second).not.toBe(first)
  })

  it("a card approved after its row changed again is a no-op; the job applies the new difference (A2)", async () => {
    const t = await syncedTable()
    let row = await add(ownerId, t.id, arrived(10, 0), { via: { origin: "in-app-agent" } })
    await sync(t.id, row.id)
    const card = (await item(row.id, I1))?.approvalId as string
    // The owner's own edit arrives; its consumer step bumps the item before the card is decided.
    row = await edit(ownerId, t.id, row, { delivered: 11 })
    await recordRowDesired(await lastRowEvent(t.id, row.id))
    // Mark the item's version as moved, as the job's target step does, while the card is open.
    await withPrivilegedDb(orgId, "sync-test-bump", (tx) =>
      tx
        .update(dashboardTableSyncLedger)
        .set({ version: dsql`${dashboardTableSyncLedger.version} + 1` })
        .where(
          and(eq(dashboardTableSyncLedger.rowId, row.id), eq(dashboardTableSyncLedger.itemRef, I1)),
        ),
    )
    await decide(card, "approve").catch(() => undefined)
    expect(shop.effects).toHaveLength(0)
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(level(I1).available).toBe(11)
  })
})

describe("execute-tool: a rule acting on behalf of a change (A3)", () => {
  const params = {
    productId: "P1",
    delta: 1,
    defects: 0,
    referenceDocumentUri: "https://example.test/row",
  }
  it("a person's own change runs on their scopes, never parked; lent to someone else, it parks", async () => {
    const owner = await asHeld(ownerId)
    const ran = await executeToolCore({
      toolName: "stockapp:receive",
      orgId,
      actor: owner,
      params: { ...params, idempotencyKey: `obo-1-${Date.now()}` },
      origin: "system",
      onBehalfOf: { actorType: "user", actorId: ownerId, changeId: null, via: "test" },
      callChain: [],
    })
    expect("data" in ran).toBe(true)
    const clerk = await asHeld(clerkId)
    const refused = await executeToolCore({
      toolName: "stockapp:receive",
      orgId,
      actor: clerk,
      params: { ...params, idempotencyKey: `obo-2-${Date.now()}` },
      origin: "system",
      onBehalfOf: { actorType: "user", actorId: clerkId, changeId: null, via: "test" },
      callChain: [],
    })
    expect("error" in refused).toBe(true)
    // The owner's change lent to the clerk's context, or an agent's change: the gate holds.
    const lent = await executeToolCore({
      toolName: "stockapp:receive",
      orgId,
      actor: owner,
      params: { ...params, idempotencyKey: `obo-3-${Date.now()}` },
      origin: "system",
      onBehalfOf: { actorType: "user", actorId: clerkId, changeId: null, via: "test" },
      callChain: [],
    })
    expect("blocked" in lent).toBe(true)
    const agent = await executeToolCore({
      toolName: "stockapp:receive",
      orgId,
      actor: owner,
      params: { ...params, idempotencyKey: `obo-4-${Date.now()}` },
      origin: "system",
      onBehalfOf: { actorType: "agent", actorId: ownerId, changeId: null, via: "test" },
      callChain: [],
    })
    expect("blocked" in agent).toBe(true)
    expect(shop.effects).toHaveLength(1)
  })
})

describe("rule lifecycle (D9, A7)", () => {
  it("a save that loses the table's version on commit changes nothing: the ledger stays with its rule", async () => {
    const t = await syncedTable()
    const row = await add(ownerId, t.id, arrived(12, 0))
    await sync(t.id, row.id)
    const before = await entries(row.id)
    expect(before.length).toBe(2)
    const owner = await asHeld(ownerId)
    // Another tab edits the table while the save runs: it holds the table row, then bumps its
    // version and commits.
    let saving: Promise<unknown> = Promise.resolve()
    await sql.begin(async (other) => {
      await other`SELECT 1 FROM kernel.dashboard_tables WHERE id = ${t.id} FOR UPDATE`
      saving = setSyncRules(owner, t.id, { ifVersion: t.version, rules: [] }).then(
        () => "saved",
        (err: Error) => err.message,
      )
      await new Promise((r) => setTimeout(r, 750))
      await other`UPDATE kernel.dashboard_tables SET version = version + 1 WHERE id = ${t.id}`
    })
    expect(String(await saving)).toContain("changed since")
    expect((await entries(row.id)).length).toBe(2)
    expect((await getTable(owner, t.id)).syncRules?.map((r) => r.id)).toEqual(["receive"])
  })

  it("a rule with a receipt sent and not confirmed cannot be removed (its ledger would be forgotten)", async () => {
    const t = await syncedTable()
    const row = await add(ownerId, t.id, arrived(5, 0))
    shop.loseNextAnswer = true
    await sync(t.id, row.id)
    expect((await item(row.id, I1))?.state).toBe("in_flight")
    await expect(
      setSyncRules(await asHeld(ownerId), t.id, { ifVersion: t.version, rules: [] }),
    ).rejects.toThrow("not yet confirmed")
    expect((await item(row.id, I1))?.persistedRequest).toMatchObject({ delta: 5 })
  })

  it("a card already being applied blocks removing or skipping its rule: the save waits for it (L12)", async () => {
    const t = await syncedTable()
    const row = await add(ownerId, t.id, arrived(6, 0), AGENT)
    await sync(t.id, row.id)
    const card = (await item(row.id, I1))?.approvalId as string
    expect(card).toBeString()
    // Approved, and its call is running (the approval claim committed before the tool runs).
    await sql`UPDATE kernel.approval_requests SET status = 'approving' WHERE id = ${card}`
    await expect(
      setSyncRules(await asHeld(ownerId), t.id, { ifVersion: t.version, rules: [] }),
    ).rejects.toThrow("being applied right now")
    expect((await item(row.id, I1))?.approvalId).toBe(card)
    expect((await getTable(await asHeld(ownerId), t.id)).syncRules?.map((r) => r.id)).toEqual([
      "receive",
    ])
  })

  it("a card made before its rule was removed and enabled again is a no-op, even at the same ledger version (L12)", async () => {
    const owner = await asHeld(ownerId)
    const t = await syncedTable()
    let row = await add(ownerId, t.id, arrived(9, 0), AGENT)
    await sync(t.id, row.id)
    const parked = await item(row.id, I1)
    const [card] = await withPrivilegedDb(orgId, "sync-test-card", (tx) =>
      tx
        .select({ payload: approvalRequests.currentPayload })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, parked?.approvalId as string)),
    )
    const params = card?.payload as Record<string, unknown>
    expect(params.syncCorrelation).toMatchObject({
      entryId: parked?.id,
      ledgerVersion: parked?.version,
    })
    // The rule is removed, then enabled again: the row is baselined, a person's edit moves 1.
    const off = await setSyncRules(owner, t.id, { ifVersion: t.version, rules: [] })
    expect(await approvalStatus(parked?.approvalId as string)).toBe("cancelled")
    await setSyncRules(owner, t.id, { ifVersion: off.version, rules: [RULE] })
    row = await edit(ownerId, t.id, row, { delivered: 10 })
    await sync(t.id, row.id)
    expect(shop.effects.map((e) => e.available)).toEqual([1])
    const reborn = await item(row.id, I1)
    expect(reborn?.id).not.toBe(parked?.id)
    // The new entry happens to reach the old card's version: the old card still finds it stale.
    await withPrivilegedDb(orgId, "sync-test-version", (tx) =>
      tx
        .update(dashboardTableSyncLedger)
        .set({ version: parked?.version as number })
        .where(eq(dashboardTableSyncLedger.id, reborn?.id as string)),
    )
    expect(await receive(params)).toMatchObject({ outcome: "stale" })
    expect(shop.effects.map((e) => e.available)).toEqual([1])
  })

  it("a card's check waits for a save removing its entry, then answers stale (L12)", async () => {
    const t = await syncedTable()
    const row = await add(ownerId, t.id, arrived(4, 0), AGENT)
    await sync(t.id, row.id)
    const entry = await item(row.id, I1)
    const c = {
      entryId: entry?.id as string,
      ruleId: "receive",
      rowId: row.id,
      itemRef: I1,
      ledgerVersion: entry?.version as number,
    }
    expect(await isLedgerCurrent(orgId, c)).toBe(true)
    let answer: Promise<boolean> = Promise.resolve(true)
    let settledEarly = false
    await sql.begin(async (save) => {
      // As a rule save does: the entry is locked, then removed, then the save commits.
      await save`SELECT 1 FROM kernel.dashboard_table_sync_ledger WHERE id = ${c.entryId} FOR UPDATE`
      answer = isLedgerCurrent(orgId, c)
      void answer.then(() => {
        settledEarly = true
      })
      await new Promise((r) => setTimeout(r, 500))
      expect(settledEarly).toBe(false)
      await save`DELETE FROM kernel.dashboard_table_sync_ledger WHERE id = ${c.entryId}`
    })
    expect(await answer).toBe(false)
  })

  it("an unknown receipt is settled by a person: applied records it; not applied sends it again", async () => {
    const t = await syncedTable()
    const unknownRow = async (qty: number) => {
      const row = await add(ownerId, t.id, arrived(qty, 0))
      shop.loseNextAnswer = true
      await sync(t.id, row.id)
      shop.keys.clear()
      level(I1).available += 1
      await withPrivilegedDb(orgId, "sync-test-due", (tx) =>
        tx
          .update(dashboardTableSyncLedger)
          .set({ nextAttemptAt: null })
          .where(eq(dashboardTableSyncLedger.rowId, row.id)),
      )
      await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
      expect((await item(row.id, I1))?.state).toBe("unknown")
      return row
    }
    // It landed (the owner saw it in the app's history): recorded, nothing sent.
    const landed = await unknownRow(7)
    const sends = shop.sends
    await expect(
      resolveUnknownSync(await asHeld(clerkId), t.id, {
        ruleId: "receive",
        rowId: landed.id,
        outcome: "applied",
      }),
    ).rejects.toThrow("only the table's owner")
    await resolveUnknownSync(await asHeld(ownerId), t.id, {
      ruleId: "receive",
      rowId: landed.id,
      outcome: "applied",
    })
    await runSyncRow({ orgId, ruleId: "receive", rowId: landed.id })
    expect(shop.sends).toBe(sends)
    expect(await item(landed.id, I1)).toMatchObject({ appliedQty: 7, state: "applied" })
    const audit = await withSystemDb("sync-test-audit", (db) =>
      db
        .select({ actorId: auditLog.actorId, metadata: auditLog.metadata })
        .from(auditLog)
        .where(
          and(eq(auditLog.orgId, orgId), eq(auditLog.action, "dashboard_table_sync:resolved")),
        ),
    )
    expect(audit.some((a) => a.actorId === ownerId)).toBe(true)
    // It did not land: forgotten, and the row is received again with a fresh request.
    const lost = await unknownRow(4)
    shop.effects = []
    // The first send of `lost` did land in this fake; say "not applied" after undoing it there.
    level(I1).available -= 4
    await resolveUnknownSync(await asHeld(ownerId), t.id, {
      ruleId: "receive",
      rowId: lost.id,
      outcome: "not_applied",
    })
    await runSyncRow({ orgId, ruleId: "receive", rowId: lost.id })
    expect(shop.effects).toHaveLength(1)
    expect(await item(lost.id, I1)).toMatchObject({ appliedQty: 4, state: "applied" })
  })

  it("enabling a rule on a table with a row already in state records a baseline, no call; later edits move the difference", async () => {
    const owner = await asHeld(ownerId)
    const t = await createTable(owner, { name: `Baseline ${++n}`, columns: COLUMNS })
    let row = await add(ownerId, t.id, arrived(50, 0))
    const current = await getTable(owner, t.id)
    const saved = await setSyncRules(owner, t.id, { ifVersion: current.version, rules: [RULE] })
    expect(saved.syncRules[0]?.enabledAt).toBeString()
    expect(await rowEntry(row.id)).toMatchObject({ state: "baseline", appliedQty: 50 })
    expect(shop.sends).toBe(0)
    row = await edit(ownerId, t.id, row, { delivered: 52 })
    await sync(t.id, row.id)
    expect(shop.effects.map((e) => e.available)).toEqual([2])
    expect(await item(row.id, I1)).toMatchObject({ appliedQty: 52 })
  })

  it("a linked row naming another item later never moves stock on an unrelated edit: the owner confirms (A10)", async () => {
    const owner = await asHeld(ownerId)
    const stock = await createTable(owner, {
      name: `Stock ${++n}`,
      columns: [
        { key: "name", label: "Name", type: "text" },
        {
          key: "item",
          label: "Item",
          type: "link",
          linkTo: { app: "stockapp", entityType: "product" },
        },
      ],
    })
    const [s1] = await writeRows(
      owner,
      stock.id,
      [{ op: "add", cells: { name: "Kit", item: product("P1") } }],
      PERSON,
    )
    const arrivals = await createTable(owner, {
      name: `Arrivals through ${n}`,
      columns: [
        { key: "batch", label: "Batch", type: "text" },
        { key: "status", label: "Status", type: "choice", choices: ["ordered", "arrived"] },
        { key: "delivered", label: "Delivered", type: "number" },
        {
          key: "stock_row",
          label: "Stock row",
          type: "link",
          linkTo: { app: "kernel", entityType: "table_row", table: stock.id },
        },
      ],
    })
    const rule = {
      id: "receive",
      when: { column: "status", in: ["arrived"] },
      qty: { column: "delivered" },
      target: { link: "stock_row", through: "item", tool: "stockapp:receive" },
    }
    const saved = await setSyncRules(owner, arrivals.id, {
      ifVersion: arrivals.version,
      rules: [rule],
    })
    const stockRow = { app: "kernel", entityType: "table_row", id: s1?.id as string, label: "Kit" }
    let row = await add(ownerId, arrivals.id, {
      status: "arrived",
      delivered: 10,
      stock_row: stockRow,
    })
    await sync(arrivals.id, row.id)
    expect(level(I1).available).toBe(10)
    // The stock row is re-pointed to another product in its own table: nothing is emitted here.
    await writeRows(
      owner,
      stock.id,
      [
        {
          op: "update",
          id: s1?.id as string,
          ifVersion: (s1 as { version: number }).version,
          cells: { item: product("P2") },
        },
      ],
      PERSON,
    )
    // Months later, a typo fix on the arrival row: no stock moves.
    row = await edit(ownerId, arrivals.id, row, { batch: "B-12" })
    await sync(arrivals.id, row.id)
    expect(shop.effects).toHaveLength(1)
    const held = await rowEntry(row.id)
    expect(held).toMatchObject({ state: "waiting_confirmation" })
    expect(held?.note).toContain("linked row now names another item")
    expect((await attentionEvents()).some((d) => d.rowId === row.id)).toBe(true)
    // The owner confirms: the units move from the old item to the new one.
    await confirmSyncChangeSet(owner, arrivals.id, held?.changeSet as string, "apply")
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(level(I1).available).toBe(0)
    expect(level(I2).available).toBe(10)
    // The linked table's `item` column dropped: the rule going through it is suspended.
    const stockNow = await getTable(owner, stock.id)
    await updateTable(owner, stock.id, { ifVersion: stockNow.version, columns: { drop: ["item"] } })
    const after = await getTable(owner, arrivals.id)
    expect(after.syncRules?.[0]?.suspended?.reason).toContain("linked table")
    expect(saved.version).toBeGreaterThan(0)
  })

  it("an author who lost the target's scopes suspends the rule: nothing moves, not even a card (A8)", async () => {
    const t = await syncedTable()
    await sql`DELETE FROM kernel.user_scope_grants
      WHERE user_id = ${ownerId} AND org_id = ${orgId} AND scope = ${SCOPE}`
    try {
      const row = await add(ownerId, t.id, arrived(4, 0), AGENT)
      await sync(t.id, row.id)
      expect(shop.sends).toBe(0)
      expect((await item(row.id, I1))?.approvalId ?? null).toBeNull()
      const info = await getTable(await asHeld(ownerId), t.id)
      expect(info.syncRules?.[0]?.suspended?.reason).toContain("no longer holds")
      expect((await attentionEvents()).some((d) => d.tableId === t.id)).toBe(true)
    } finally {
      await sql`INSERT INTO kernel.user_scope_grants (user_id, org_id, scope)
        VALUES (${ownerId}, ${orgId}, ${SCOPE}) ON CONFLICT DO NOTHING`
    }
  })

  it("renaming the state's choice suspends the rule: nothing reverses, the owner is told", async () => {
    const t = await syncedTable()
    const row = await add(ownerId, t.id, arrived(7, 0))
    await sync(t.id, row.id)
    const owner = await asHeld(ownerId)
    await updateTable(owner, t.id, {
      ifVersion: t.version,
      columns: { setChoices: [{ key: "status", choices: ["ordered", "received"] }] },
    })
    await sync(t.id, row.id)
    expect(level(I1).available).toBe(7)
    expect(shop.effects).toHaveLength(1)
    const page = await listRows(owner, t.id)
    const cell = page.rows.find((r) => r.id === row.id)?.cells._sync as SyncCell[]
    expect(cell[0]?.state).toBe("suspended")
    expect(
      (await attentionEvents()).some((d) => d.tableId === t.id && d.ruleId === "receive"),
    ).toBe(true)
  })

  it("an edit of a rule's meaning needs a mode; the preview lists what applying the difference moves", async () => {
    const t = await syncedTable()
    const row = await add(ownerId, t.id, arrived(10, 2))
    await sync(t.id, row.id)
    const owner = await asHeld(ownerId)
    const noDefects = { ...RULE, qty: { column: "delivered" } }
    await expect(
      setSyncRules(owner, t.id, { ifVersion: t.version, rules: [noDefects] }),
    ).rejects.toThrow("choose")
    const preview = await previewSyncRules(owner, t.id, [noDefects])
    expect(preview[0]).toMatchObject({ change: "edit" })
    expect(preview[0]?.rows).toEqual([
      expect.objectContaining({
        rowId: row.id,
        applied: expect.objectContaining({ qty: 10, defects: 2 }),
        desired: expect.objectContaining({ qty: 10, defects: 0 }),
      }),
    ])
    await setSyncRules(owner, t.id, {
      ifVersion: t.version,
      rules: [noDefects],
      modes: { receive: "apply_difference" },
    })
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(level(I1)).toEqual({ available: 10, damaged: 0 })
  })

  it("a change moving more than 20 rows waits for the owner; confirmed, each row moves", async () => {
    const t = await syncedTable()
    const ops = Array.from({ length: 21 }, () => ({ op: "add" as const, cells: arrived(1, 0) }))
    const rows = await writeRows(await asHeld(ownerId), t.id, ops, PERSON)
    for (const r of rows) await recordRowDesired(await lastRowEvent(t.id, r.id))
    const first = await rowEntry(rows[0]?.id as string)
    expect(first?.state).toBe("waiting_confirmation")
    await runSyncRow({ orgId, ruleId: "receive", rowId: rows[0]?.id as string })
    expect(shop.sends).toBe(0)
    const confirmed = await confirmSyncChangeSet(
      await asHeld(ownerId),
      t.id,
      first?.changeSet as string,
      "apply",
    )
    expect(confirmed.rows).toBe(21)
    for (const r of rows) await runSyncRow({ orgId, ruleId: "receive", rowId: r.id })
    expect(level(I1).available).toBe(21)
  })
})

describe("isolation (A9)", () => {
  it("another org reads none of the ledger, and its check never answers current", async () => {
    const t = await syncedTable()
    const row = await add(ownerId, t.id, arrived(3, 0))
    await sync(t.id, row.id)
    const outsider = await asHeld(otherOrgUser, otherOrgId)
    const seen = await withRlsContext(outsider, (tx) =>
      tx.select().from(dashboardTableSyncLedger).where(eq(dashboardTableSyncLedger.rowId, row.id)),
    )
    expect(seen).toHaveLength(0)
    const entry = await item(row.id, I1)
    expect(
      await isLedgerCurrent(otherOrgId, {
        entryId: entry?.id as string,
        ruleId: "receive",
        rowId: row.id,
        itemRef: I1,
        ledgerVersion: entry?.version as number,
      }),
    ).toBe(false)
    expect(
      await isLedgerCurrent(orgId, {
        entryId: entry?.id as string,
        ruleId: "receive",
        rowId: row.id,
        itemRef: I1,
        ledgerVersion: entry?.version as number,
      }),
    ).toBe(true)
    // The kernel tool answers only the app the rule targets: a person or another app gets
    // nothing (it would be a yes/no oracle on tables they may not read).
    const check = toolRegistry.get([orgId, "kernel", "table_sync_check"])
    const args = {
      entryId: entry?.id,
      ruleId: "receive",
      rowId: row.id,
      itemRef: I1,
      ledgerVersion: entry?.version,
    }
    const checkHandler = check?.handler as
      | ((p: unknown, c: unknown) => Promise<unknown>)
      | undefined
    if (!checkHandler) throw new Error("table_sync_check is not registered")
    const asked = (callerApp?: string) =>
      checkHandler(args, {
        orgId,
        userId: ownerId,
        ...(callerApp ? { callerApp } : {}),
      })
    expect(await asked()).toMatchObject({ error: { code: "forbidden" } })
    expect(await asked("otherapp")).toEqual({ current: false })
    expect(await asked("stockapp")).toEqual({ current: true })
    // A member the table is not shared with reads no sync state either.
    const stranger = (await minimal.person(orgId, { name: "Sync Stranger" })).id
    const strangerSees = await withRlsContext(await asHeld(stranger), (tx) =>
      tx.select().from(dashboardTableSyncLedger).where(eq(dashboardTableSyncLedger.rowId, row.id)),
    )
    expect(strangerSees).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// The real Shopify tool behind a rule (A1, A2, #12): the app's own handlers, through the real
// executeToolCore and approval path, with only the GraphQL boundary faked. Its results reach the
// ledger in the exact shape the app returns them (JSON round-tripped, as the sandbox does).
// ---------------------------------------------------------------------------

const REAL = "shopreal"
let realShop: ShopFake = newShop()

function realCtx(kctx: Record<string, unknown> | undefined): AppContext {
  const approvalRequestId =
    typeof kctx?.approvalRequestId === "string" ? kctx.approvalRequestId : undefined
  const protocol = approvalRequestId
    ? {
        orgId,
        approvalRequestId,
        approvalDeciderId: String(kctx?.approverUserId ?? adminId),
        toolName: `${REAL}:inventory_receive`,
      }
    : null
  const record =
    (fn: typeof recordStarted) =>
    async (name: string): Promise<void> => {
      if (protocol)
        await withPrivilegedDb(orgId, "sync-test-protocol", (tx) => fn(tx, protocol, name))
    }
  const ctx = {
    userId: String(kctx?.userId ?? ownerId),
    orgId,
    ...shopContextParts(realShop),
    emit: async () => undefined,
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    // The kernel's own check (kernel:table_sync_check answers with isLedgerCurrent).
    executeTool: async (_target: string, args: Record<string, unknown>) => ({
      status: "completed",
      result: {
        current: await isLedgerCurrent(
          orgId,
          {
            entryId: String(args.entryId),
            ruleId: String(args.ruleId),
            rowId: String(args.rowId),
            itemRef: String(args.itemRef),
            ledgerVersion: Number(args.ledgerVersion),
          },
          REAL,
        ),
      },
    }),
    ...(protocol
      ? {
          approval: protocol,
          approval_recordStarted: record(recordStarted),
          approval_recordSucceeded: record(recordSucceeded),
          approval_recordFailedNoEffect: async (name: string, errJson: string) => {
            await withPrivilegedDb(orgId, "sync-test-protocol", (tx) =>
              recordFailedNoEffect(tx, protocol, name, JSON.parse(errJson)),
            )
          },
        }
      : {}),
  }
  return ctx as unknown as AppContext
}

type RealHandler = (params: Record<string, unknown>, ctx: AppContext) => Promise<unknown>

/** The app's handlers as its handler bundle exports them: a gated mutation keeps the approval
 *  protocol (bundled-apps/shopify/src/handlers.ts gatedMutation). */
const shopifyHandlers = {
  inventory_receive: withApprovalProtocol(inventory_receive as RealHandler),
  inventory_receive_preflight,
  inventory_receive_prepare,
  inventory_receive_check,
}

/** The app's handler as the sandbox runs it: its result crosses as JSON. */
function real(handler: RealHandler) {
  return async (params: unknown, kctx?: unknown) =>
    JSON.parse(
      JSON.stringify(
        await handler(params as Record<string, unknown>, realCtx(kctx as Record<string, unknown>)),
      ),
    )
}

function registerRealShopify(): void {
  const base = { appName: REAL, deferLoading: true, searchKeywords: [] as string[] }
  toolRegistry.set([orgId, REAL, "inventory_receive"], {
    ...base,
    name: "inventory_receive",
    description: "Receive stock (the Shopify app's handler)",
    requiredScopes: [SCOPE],
    gated: true,
    approvalImpact: "internal",
    payloadImmutable: true,
    syncTarget: {
      contract: "stock_receive",
      version: 1,
      prepareTool: "inventory_receive_prepare",
      checkTool: "inventory_receive_check",
      links: { product: "productId" },
    },
    preflight: real(shopifyHandlers.inventory_receive_preflight as RealHandler),
    handler: real(shopifyHandlers.inventory_receive as RealHandler),
  } satisfies ToolEntry)
  toolRegistry.set([orgId, REAL, "inventory_receive_prepare"], {
    ...base,
    name: "inventory_receive_prepare",
    description: "Prepare a receipt (the Shopify app's handler)",
    requiredScopes: [SCOPE],
    readOnly: true,
    handler: real(shopifyHandlers.inventory_receive_prepare as RealHandler),
  } satisfies ToolEntry)
  toolRegistry.set([orgId, REAL, "inventory_receive_check"], {
    ...base,
    name: "inventory_receive_check",
    description: "Check a receipt's location (the Shopify app's handler)",
    requiredScopes: [SCOPE],
    readOnly: true,
    handler: real(shopifyHandlers.inventory_receive_check as RealHandler),
  } satisfies ToolEntry)
}

describe("a kernel refusal before the tool ran is never a possible effect (#9)", () => {
  it("a two-approver policy nobody can meet refuses the first send: nothing in flight, nothing unknown", async () => {
    const t = await syncedTable()
    const [policy] = await withPrivilegedDb(orgId, "sync-test-policy", (tx) =>
      tx
        .insert(approvalPolicies)
        .values({ orgId, toolName: "stockapp:receive", minApprovers: 5, requireApproval: true })
        .returning({ id: approvalPolicies.id }),
    )
    try {
      const row = await add(ownerId, t.id, arrived(3, 0))
      await sync(t.id, row.id)
      const it = await item(row.id, I1)
      expect(it?.persistedRequest).toBeNull()
      expect(it?.state).not.toBe("in_flight")
      expect(it?.state).not.toBe("unknown")
      expect(shop.sends).toBe(0)
    } finally {
      await withPrivilegedDb(orgId, "sync-test-policy-off", (tx) =>
        tx.delete(approvalPolicies).where(eq(approvalPolicies.id, policy?.id as string)),
      )
    }
  })
})

describe("the real Shopify tool behind a rule (faked GraphQL boundary only)", () => {
  const REAL_RULE = {
    id: "receive",
    when: { column: "status", in: ["arrived"] },
    qty: { column: "delivered", minus: "defects" },
    target: { link: "product", tool: `${REAL}:inventory_receive` },
  }
  const realProduct = { app: REAL, entityType: "product", id: PRODUCT, label: "Kit" }
  const REAL_ITEM = `${ITEM}@${LOC_A}`
  const realLevel = () => realShop.levels[REAL_ITEM] as { available: number; damaged: number }

  async function realTable() {
    const owner = await asHeld(ownerId)
    const t = await createTable(owner, {
      name: `Real arrivals ${++n}`,
      columns: COLUMNS.map((c) =>
        c.key === "product" ? { ...c, linkTo: { app: REAL, entityType: "product" } } : c,
      ),
    })
    const saved = await setSyncRules(owner, t.id, { ifVersion: t.version, rules: [REAL_RULE] })
    return { id: t.id, version: saved.version }
  }

  beforeEach(() => {
    realShop = newShop()
    registerRealShopify()
  })

  it("an agent's change: the approved card's real result settles the ledger by what it applied", async () => {
    const t = await realTable()
    const row = await add(
      ownerId,
      t.id,
      { status: "arrived", delivered: 9, defects: 1, product: realProduct },
      AGENT,
    )
    await sync(t.id, row.id)
    const parked = await item(row.id, REAL_ITEM)
    expect(parked?.state).toBe("waiting_approval")
    expect(realShop.mutations).toHaveLength(0)
    await decide(parked?.approvalId as string, "approve")
    await onApprovalUpdated({
      app: "kernel",
      entity: "approval_request",
      action: "update",
      entityId: parked?.approvalId as string,
      orgId,
    } as AppEvent)
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(realLevel()).toMatchObject({ available: 18, damaged: 1 })
    expect(await item(row.id, REAL_ITEM)).toMatchObject({
      appliedQty: 9,
      appliedDefects: 1,
      state: "applied",
      approvalId: null,
    })
  })

  it("a person's own change goes straight through; a lost answer is resent, applied once", async () => {
    const t = await realTable()
    const row = await add(ownerId, t.id, {
      status: "arrived",
      delivered: 5,
      defects: 0,
      product: realProduct,
    })
    realShop.loseNextAnswer = true
    await sync(t.id, row.id)
    expect((await item(row.id, REAL_ITEM))?.state).toBe("in_flight")
    await withPrivilegedDb(orgId, "sync-test-due", (tx) =>
      tx
        .update(dashboardTableSyncLedger)
        .set({ nextAttemptAt: null })
        .where(eq(dashboardTableSyncLedger.rowId, row.id)),
    )
    await runSyncRow({ orgId, ruleId: "receive", rowId: row.id })
    expect(realShop.effects).toBe(1)
    expect(realLevel().available).toBe(15)
    expect(await item(row.id, REAL_ITEM)).toMatchObject({ appliedQty: 5, state: "applied" })
  })

  it("under a two-approver policy, a person's own receipt is parked as a card that reads the stock when it runs", async () => {
    const t = await realTable()
    // Two people besides the requester may approve it: the org's admin and the clerk.
    await sql`INSERT INTO kernel.user_scope_grants (user_id, org_id, scope)
      VALUES (${clerkId}, ${orgId}, ${`${REAL}:approve`}) ON CONFLICT DO NOTHING`
    const [policy] = await withPrivilegedDb(orgId, "sync-test-policy", (tx) =>
      tx
        .insert(approvalPolicies)
        .values({
          orgId,
          toolName: `${REAL}:inventory_receive`,
          minApprovers: 2,
          requireApproval: true,
        })
        .returning({ id: approvalPolicies.id }),
    )
    try {
      const row = await add(ownerId, t.id, {
        status: "arrived",
        delivered: 6,
        defects: 0,
        product: realProduct,
      })
      await sync(t.id, row.id)
      const parked = await item(row.id, REAL_ITEM)
      expect(parked).toMatchObject({ state: "waiting_approval", persistedRequest: null })
      const [card] = await withPrivilegedDb(orgId, "sync-test-card", (tx) =>
        tx
          .select({ payload: approvalRequests.currentPayload })
          .from(approvalRequests)
          .where(eq(approvalRequests.id, parked?.approvalId as string)),
      )
      // Raw params, no stored request with a compare-and-set read at park time.
      expect(card?.payload).toMatchObject({ delta: 6, defects: 0 })
      expect((card?.payload as { request?: unknown } | undefined)?.request).toBeUndefined()
      expect(realShop.mutations).toHaveLength(0)
    } finally {
      await withPrivilegedDb(orgId, "sync-test-policy-off", (tx) =>
        tx.delete(approvalPolicies).where(eq(approvalPolicies.id, policy?.id as string)),
      )
      await sql`DELETE FROM kernel.user_scope_grants
        WHERE user_id = ${clerkId} AND org_id = ${orgId} AND scope = ${`${REAL}:approve`}`
    }
  })
})
