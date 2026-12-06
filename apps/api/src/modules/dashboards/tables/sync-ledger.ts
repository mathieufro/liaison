// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Table sync rules, the moving half (spec D2, D3, D9, amendments A1-A9): a durable consumer that
// records what each row asks for, and a job that moves each target item by the difference with
// what was applied.
//
// THE LEDGER (kernel.dashboard_table_sync_ledger, one row per org, rule, table row and item):
//   - the ROW entry (item_ref '') holds what the row asks for now (quantity, defects, item link),
//     who made the change that asked for it, and the job's lease. Only the consumer writes what
//     the row asks for; it never calls the app and never throws on the app (A4).
//   - an ITEM entry (item_ref = the item the target's prepare tool resolved, e.g.
//     `<inventoryItem>@<location>`) holds what was applied to that item, what it should have now,
//     and its own state, attempts and version. A link changed after a receipt is two items: the
//     old one converges to 0, the new one to the quantity, each on its own (A5, A6).
//
// THE JOB (one per rule and row, leased on the row entry) reads the CURRENT state, so a replayed or
// late event changes nothing (A4). Per item:
//   - a person's own change, and they hold the target tool's scopes (read now: deactivated = none):
//     prepare the exact request, store it (`in_flight`), send it with the ledger correlation, then
//     record what it applied. A crash after the send resends the stored request byte for byte
//     (`replay`, no correlation: a resend must never be skipped as stale), so it never applies
//     twice (A1). A replay Shopify cannot vouch for is `unknown`: a person checks, nothing resends.
//   - a person without the scopes: nothing runs; the row waits for anyone holding them to Apply.
//   - an agent, a routine, an MCP client, the system, an import or an undo: one approval card per
//     item, carrying the ledger correlation; a newer change cancels the open card first (A2). The
//     item moves only when the approved call ran and said what it applied.
// Every app failure is the item's own: retried with backoff, then the table's owner is told.

import { createHash, randomUUID } from "node:crypto"
import { and, desc, eq, gte, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm"
import { z } from "zod"
import type { PrivilegedDb } from "~/db"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import type { UserContext } from "~/db/rls"
import {
  appDocuments,
  approvalRequests,
  approvedHandlerExecutions,
  type DashboardTableSyncLedgerRow,
  dashboardTableChanges,
  dashboardTableSyncLedger,
  dashboardTables,
  type StoredSyncActor,
  type SyncLedgerState,
  users,
} from "~/db/schema/kernel"
import { registerDurableEventConsumer } from "~/infra/events/durable-consumers"
import type { AppEvent } from "~/infra/events/event-bus"
import { enqueueAppJob, registerJobWorker, registerScheduledJob } from "~/infra/jobs/jobs"
import { rootLogger } from "~/lib/logger"
import { orgAppBaseUrl } from "~/lib/org-public-url"
import { UUID_RE } from "~/lib/uuid"
import { wasRefusedBeforeRun } from "~/modules/agent/scopes/scope-taint"
import { loadRequesterContext } from "~/modules/approvals/event-data"
import { cancelPendingApprovals } from "~/modules/approvals/withdraw-on-events"
import { toolRegistry } from "~/modules/apps/app-registries"
import { executeToolCore, type OnBehalfOf } from "~/modules/apps/execute-tool"
import { awaitOrgApps } from "~/modules/apps/init"
import { isAppActiveForOrgAsync } from "~/modules/apps/org-apps"
import { SANDBOX_TENANT_BUSY_CODE } from "~/modules/apps/sandbox/worker-pool"
import { writeAuditLog } from "~/modules/audit/service"
import type { Column } from "~/modules/dashboards/tables/columns"
import {
  BULK_CONFIRM_ROWS,
  desiredOf,
  entityLinkProblems,
  isLive,
  type RowDesired,
  type SyncRule,
  type SyncTargetInfo,
  splitTool,
  storedSyncRules,
  throughSuspensions,
} from "~/modules/dashboards/tables/sync-rules"
import { sweepSkippingMoving } from "~/modules/org/transfer-state/skip-moving"
import { hasScope } from "~/modules/permissions/permissions"

const log = rootLogger.child({ module: "table-sync" })

export const SYNC_RUN_JOB = "table-sync-run"
export const SYNC_SWEEP_JOB = "table-sync-sweep"
export const SYNC_CONSUMER = "table-sync-desired"
export const SYNC_APPROVAL_CONSUMER = "table-sync-approvals"
/** Failed attempts of one item before its table's owner is told (S3, E9). */
export const MAX_SYNC_ATTEMPTS = 5
const LEASE_MS = 5 * 60_000
const ROW_STORE_APP = "dashboards"
const ROW_ENTRY = ""

// ---------------------------------------------------------------------------
// Who a change was made by
// ---------------------------------------------------------------------------

export type SyncActorKind = StoredSyncActor["kind"]

/** Who made the change a row entry's desired state comes from (stored on the entry). */
export type SyncActor = StoredSyncActor

const syncActorSchema = z.object({
  kind: z.enum(["person", "agent", "routine", "mcp", "system", "undo"]),
  userId: z.string().nullable(),
  agentId: z.string().nullable(),
  changeId: z.string().nullable(),
})

export function readActor(raw: unknown): SyncActor {
  const parsed = syncActorSchema.safeParse(raw)
  return parsed.success
    ? parsed.data
    : { kind: "system", userId: null, agentId: null, changeId: null }
}

/**
 * PURE. Who a recorded change counts as (A3). Only a person's own write (their REST call, their
 * own direct tool call) is a person; an agent's or routine's write (approved or not), an MCP
 * client's (a program, whichever person's token it holds), a job's, and an undo are not.
 */
export function classifyChange(
  change: {
    id: string
    op: string
    actorType: string
    actorId: string | null
    agentId: string | null
    routineId: string | null
    approvalId: string | null
    origin: string | null
  } | null,
): SyncActor {
  if (!change) return { kind: "system", userId: null, agentId: null, changeId: null }
  const base = { userId: change.actorId, agentId: change.agentId, changeId: change.id }
  if (change.op === "undo") return { kind: "undo", ...base }
  if (change.actorType === "system" || change.origin === "system")
    return { kind: "system", ...base }
  if (change.origin === "mcp") return { kind: "mcp", ...base }
  if (change.routineId) return { kind: "routine", ...base }
  if (change.actorType === "agent" || change.agentId || change.approvalId) {
    return { kind: "agent", ...base }
  }
  // Only a write the REST route vouched for as a person's own click (origin "human-ui") is a
  // person's: a write that says nothing of where it came from fails closed.
  if (change.origin === null) return { kind: "system", ...base }
  if (change.origin !== "human-ui") return { kind: "agent", ...base }
  return { kind: "person", ...base }
}

function onBehalfOf(actor: SyncActor, tableId: string, ruleId: string): OnBehalfOf {
  const actorType: OnBehalfOf["actorType"] =
    actor.kind === "person"
      ? "user"
      : actor.kind === "undo"
        ? "system"
        : actor.kind === "routine"
          ? "routine"
          : actor.kind
  return {
    actorType,
    actorId: actor.userId,
    changeId: actor.changeId,
    via: `table_sync:${tableId}:${ruleId}`,
  }
}

// ---------------------------------------------------------------------------
// The target tool
// ---------------------------------------------------------------------------

export interface SyncTarget extends SyncTargetInfo {
  tool: string
  name: string
  prepareTool: string
  checkTool: string | null
  requiredScopes: string[]
}

/** The rule's target as the org's registry has it now; null when it is gone or its app is off. */
export async function syncTargetOf(orgId: string, tool: string): Promise<SyncTarget | null> {
  const { app, name } = splitTool(tool)
  const registered = toolRegistry.get([orgId, app, name])
  const st = registered?.syncTarget
  if (!registered || !st || registered.gated !== true) return null
  if (!(await isAppActiveForOrgAsync(orgId, app))) return null
  return {
    tool,
    app,
    name,
    links: st.links ?? {},
    prepareTool: st.prepareTool ?? name,
    checkTool: st.checkTool ?? null,
    requiredScopes: registered.requiredScopes ?? [],
  }
}

/** Every rule's target, read BEFORE a transaction (the app check takes its own connection). */
export async function targetsOf(
  orgId: string,
  rules: SyncRule[],
): Promise<Map<string, SyncTarget | null>> {
  const out = new Map<string, SyncTarget | null>()
  for (const r of rules) out.set(r.id, await syncTargetOf(orgId, r.target.tool))
  return out
}

export function holdsAll(scopes: readonly string[], required: readonly string[]): boolean {
  return required.every((s) => hasScope(s, [...scopes]))
}

// ---------------------------------------------------------------------------
// Reading what the consumer and the job need
// ---------------------------------------------------------------------------

interface TableForSync {
  id: string
  orgId: string
  ownerUserId: string | null
  columns: Column[]
  rules: SyncRule[]
}

async function tableForSync(tx: PrivilegedDb, orgId: string, tableId: string) {
  const [t] = await tx
    .select({
      id: dashboardTables.id,
      orgId: dashboardTables.orgId,
      ownerUserId: dashboardTables.ownerUserId,
      columns: dashboardTables.columns,
      syncRules: dashboardTables.syncRules,
      backing: dashboardTables.backing,
    })
    .from(dashboardTables)
    .where(and(eq(dashboardTables.id, tableId), eq(dashboardTables.orgId, orgId)))
    .limit(1)
  if (!t || t.backing) return null
  const table: TableForSync = {
    id: t.id,
    orgId: t.orgId,
    ownerUserId: t.ownerUserId,
    columns: t.columns as unknown as Column[],
    rules: storedSyncRules(t.syncRules),
  }
  return table
}

/** A table row's cells as stored (privileged: the rule reads the row whoever may see it). */
export async function storedCells(
  tx: PrivilegedDb,
  orgId: string,
  tableId: string,
  rowId: string,
): Promise<Record<string, unknown> | null> {
  const [doc] = await tx
    .select({ data: appDocuments.data })
    .from(appDocuments)
    .where(
      and(
        eq(appDocuments.orgId, orgId),
        eq(appDocuments.app, ROW_STORE_APP),
        eq(appDocuments.collection, `t_${tableId.toLowerCase().replace(/-/g, "")}`),
        eq(appDocuments.docId, rowId),
      ),
    )
    .limit(1)
  return doc?.data ?? null
}

/** What a row asks for under a rule, its linked row read when the link goes through one. */
export async function rowDesired(
  tx: PrivilegedDb,
  table: TableForSync,
  rule: SyncRule,
  target: SyncTargetInfo,
  cells: Record<string, unknown> | null,
): Promise<RowDesired> {
  let through: { cells: Record<string, unknown> | null; label: string } | null = null
  let throughRow: string | null = null
  if (rule.target.through && cells) {
    const linkCol = table.columns.find((c) => c.key === rule.target.link)
    const other = linkCol?.linkTo?.table
    const v = cells[rule.target.link] as { id?: unknown } | null | undefined
    if (other && UUID_RE.test(other) && typeof v?.id === "string") {
      // The linked table's column is read as it is NOW: removed or no longer an item link, the
      // row asks for nothing new (its applied amounts stay), whatever was saved with the rule.
      const linked = await tableForSync(tx, table.orgId, other)
      const col = linked?.columns.find((c) => c.key === rule.target.through)
      if (!col || entityLinkProblems("target.through", col, target).length > 0) {
        return {
          inState: desiredOf(rule, table.columns, cells, target, null).inState,
          link: null,
          qty: 0,
          defects: 0,
          blocked: `not applied: the linked table's column '${rule.target.through}' was removed or changed; the table's owner saves the rule again`,
        }
      }
      throughRow = v.id
      through = {
        cells: await storedCells(tx, table.orgId, other, v.id),
        label: rule.target.through,
      }
    }
  }
  return { ...desiredOf(rule, table.columns, cells, target, through), throughRow }
}

/** The web-app link to a row of a table, on the org's own host when orgs have one. */
export async function rowUrl(orgId: string, tableId: string, rowId: string): Promise<string> {
  return `${await orgAppBaseUrl(orgId)}/tables/${tableId}?row=${encodeURIComponent(rowId)}`
}

/** The link key `<app>:<entityType>:<id>` read back (the id may hold colons: a gid). */
export function parseLinkKey(key: string): { app: string; entityType: string; id: string } | null {
  const a = key.indexOf(":")
  const b = a < 0 ? -1 : key.indexOf(":", a + 1)
  if (a <= 0 || b <= a + 1 || b === key.length - 1) return null
  return { app: key.slice(0, a), entityType: key.slice(a + 1, b), id: key.slice(b + 1) }
}

// ---------------------------------------------------------------------------
// The consumer: what each row asks for now
// ---------------------------------------------------------------------------

interface RowEventData {
  tableId?: unknown
  rowId?: unknown
  changeId?: unknown
}

/**
 * Records, for each live rule of the event's table, what the row asks for now. Pure database
 * work in one transaction; the job is kicked after it commits. A replayed or late event finds
 * the same current row and changes nothing.
 */
export async function recordRowDesired(event: AppEvent): Promise<void> {
  const orgId = event.orgId
  const data = (event.data ?? {}) as RowEventData
  if (!orgId || typeof data.tableId !== "string" || typeof data.rowId !== "string") return
  const tableId = data.tableId
  const rowId = data.rowId
  const changeId =
    typeof data.changeId === "string" && UUID_RE.test(data.changeId) ? data.changeId : null
  if (!UUID_RE.test(tableId)) return
  // Cheap first: most tables have no rule.
  const [has] = await withPrivilegedDb(orgId, "table-sync-has-rules", (tx) =>
    tx
      .select({ n: sql<number>`jsonb_array_length(${dashboardTables.syncRules})` })
      .from(dashboardTables)
      .where(and(eq(dashboardTables.id, tableId), eq(dashboardTables.orgId, orgId)))
      .limit(1),
  )
  if (!has || Number(has.n) === 0) return
  await awaitOrgApps(orgId)
  const ruleList = await withPrivilegedDb(
    orgId,
    "table-sync-rules",
    async (tx) => (await tableForSync(tx, orgId, tableId))?.rules ?? [],
  )
  const targets = await targetsOf(orgId, ruleList)
  const kick = await withPrivilegedDb(orgId, "table-sync-desired", async (tx) => {
    const table = await tableForSync(tx, orgId, tableId)
    if (!table) return [] as string[]
    const rules = table.rules.filter(isLive)
    if (rules.length === 0) return []
    const change = changeId
      ? (
          await tx
            .select()
            .from(dashboardTableChanges)
            .where(
              and(eq(dashboardTableChanges.id, changeId), eq(dashboardTableChanges.orgId, orgId)),
            )
            .limit(1)
        )[0]
      : undefined
    const cells = await storedCells(tx, orgId, tableId, rowId)
    const kicked: string[] = []
    for (const rule of rules) {
      const target = targets.get(rule.id) ?? null
      const desired: RowDesired = target
        ? await rowDesired(tx, table, rule, target, cells)
        : {
            inState: cells !== null,
            link: null,
            qty: 0,
            defects: 0,
            blocked: `not applied: ${rule.target.tool} is not available (its app is off or gone)`,
          }
      const who = await whoAsked(tx, { orgId, tableId, rowId, rule, event: change ?? null })
      const moved = await writeRowDesired(tx, {
        orgId,
        tableId,
        ruleId: rule.id,
        rowId,
        desired,
        actor: who.actor,
        mark: who.mark,
        changeSet: who.holdSet,
        holdForConfirmation: who.holdSet !== null,
        ownerUserId: table.ownerUserId,
      })
      if (moved) kicked.push(rule.id)
    }
    return kicked
  })
  for (const ruleId of kick) await kickSyncJob(orgId, ruleId, rowId)
}

type ChangeRow = typeof dashboardTableChanges.$inferSelect

/** The columns a rule reads on its own table: a change touching none of them asks for nothing. */
function ruleColumns(rule: SyncRule): Set<string> {
  return new Set(
    [rule.when.column, rule.qty.column, rule.qty.minus, rule.target.link].filter(
      (c): c is string => typeof c === "string",
    ),
  )
}

function touches(change: ChangeRow, columns: Set<string>): boolean {
  if (change.op !== "update") return true
  const keys = [...Object.keys(change.before ?? {}), ...Object.keys(change.after ?? {})]
  return keys.some((k) => columns.has(k))
}

/** Stricter first: one of these among the changes a row's state comes from decides for all. */
const STRICTNESS: SyncActorKind[] = ["undo", "system", "mcp", "routine", "agent", "person"]

/** A burst id shared by one writer's single-row writes within a 5 minute window (A7). */
function burstSet(tableId: string, change: ChangeRow): string {
  const bucket = Math.floor(new Date(change.at).getTime() / BURST_WINDOW_MS)
  const writer = [change.actorId, change.agentId, change.routineId, change.origin].join("/")
  return uuidOf(`${tableId}|${writer}|${bucket}`)
}

const BURST_WINDOW_MS = 5 * 60_000

/**
 * Who a row's state under a rule comes from, and whether it waits for the owner (A3, A7).
 *
 * The consumer reads the CURRENT row, which may already hold later changes than the event's own
 * (an agent's edit committed before the outbox reached a person's). So every change of the row
 * since the one the ledger last recorded, that touches the rule's columns, counts: when any of
 * them is not a person's own, the strictest decides (an agent's write never runs under a
 * person's scopes); otherwise the newest person's change does. The same changes decide the bulk
 * confirmation: one of them in a write call moving more than 20 rows, or its writer having moved
 * more than 20 rows of the table within 5 minutes in single calls, holds the row.
 */
async function whoAsked(
  tx: PrivilegedDb,
  a: {
    orgId: string
    tableId: string
    rowId: string
    rule: SyncRule
    event: ChangeRow | null
  },
): Promise<{ actor: SyncActor; holdSet: string | null; mark: string | null }> {
  const [entry] = await tx
    .select({
      changeId: dashboardTableSyncLedger.changeId,
      createdAt: dashboardTableSyncLedger.createdAt,
    })
    .from(dashboardTableSyncLedger)
    .where(entryKey(a.orgId, a.rule.id, a.rowId, ROW_ENTRY))
    .limit(1)
  let since: Date | null =
    entry?.createdAt ?? (a.rule.enabledAt ? new Date(a.rule.enabledAt) : null)
  if (entry?.changeId) {
    const [recorded] = await tx
      .select({ at: dashboardTableChanges.at })
      .from(dashboardTableChanges)
      .where(
        and(eq(dashboardTableChanges.id, entry.changeId), eq(dashboardTableChanges.orgId, a.orgId)),
      )
      .limit(1)
    if (recorded) since = recorded.at
  }
  const recent = await tx
    .select()
    .from(dashboardTableChanges)
    .where(
      and(
        eq(dashboardTableChanges.orgId, a.orgId),
        eq(dashboardTableChanges.tableId, a.tableId),
        eq(dashboardTableChanges.rowId, a.rowId),
        ...(since ? [gte(dashboardTableChanges.at, since)] : []),
      ),
    )
    .orderBy(desc(dashboardTableChanges.at), desc(dashboardTableChanges.id))
    .limit(200)
  const columns = ruleColumns(a.rule)
  const byId = new Map<string, ChangeRow>()
  for (const c of recent) if (c.id !== entry?.changeId && touches(c, columns)) byId.set(c.id, c)
  // The event's own change always counts (committed later than a newer-stamped one).
  if (a.event && a.event.id !== entry?.changeId) byId.set(a.event.id, a.event)
  const changes = [...byId.values()].sort(
    (x, y) => new Date(y.at).getTime() - new Date(x.at).getTime(),
  )
  if (changes.length === 0) {
    return { actor: classifyChange(a.event), holdSet: null, mark: a.event?.id ?? null }
  }
  const classified = changes.map((c) => ({ change: c, actor: classifyChange(c) }))
  // Newest first, so the first of the strictest kind is the newest of it.
  const decided = [...classified].sort(
    (x, y) => STRICTNESS.indexOf(x.actor.kind) - STRICTNESS.indexOf(y.actor.kind),
  )[0] as { change: ChangeRow; actor: SyncActor }
  return {
    actor: decided.actor,
    holdSet: await bulkSetOf(tx, a.orgId, a.tableId, changes),
    // The newest change counted: the next event counts only what came after it.
    mark: (changes[0] as ChangeRow).id,
  }
}

/** The change set (or burst) among these changes that moved more than BULK_CONFIRM_ROWS rows. */
async function bulkSetOf(
  tx: PrivilegedDb,
  orgId: string,
  tableId: string,
  changes: ChangeRow[],
): Promise<string | null> {
  for (const c of changes) {
    if (c.changeSet) {
      const [n] = await tx
        .select({ n: sql<number>`count(DISTINCT ${dashboardTableChanges.rowId})::int` })
        .from(dashboardTableChanges)
        .where(
          and(
            eq(dashboardTableChanges.orgId, orgId),
            eq(dashboardTableChanges.changeSet, c.changeSet),
          ),
        )
      if (Number(n?.n ?? 0) > BULK_CONFIRM_ROWS) return c.changeSet
    }
    // Many single-row calls by one writer (a script): the same count over a short window.
    const from = new Date(new Date(c.at).getTime() - BURST_WINDOW_MS)
    const [burst] = await tx
      .select({ n: sql<number>`count(DISTINCT ${dashboardTableChanges.rowId})::int` })
      .from(dashboardTableChanges)
      .where(
        and(
          eq(dashboardTableChanges.orgId, orgId),
          eq(dashboardTableChanges.tableId, tableId),
          gte(dashboardTableChanges.at, from),
          // `at` is microseconds in the database, milliseconds here: the change itself counts.
          or(lte(dashboardTableChanges.at, c.at), eq(dashboardTableChanges.id, c.id)),
          c.actorId === null
            ? isNull(dashboardTableChanges.actorId)
            : eq(dashboardTableChanges.actorId, c.actorId),
          c.agentId === null
            ? isNull(dashboardTableChanges.agentId)
            : eq(dashboardTableChanges.agentId, c.agentId),
          c.origin === null
            ? isNull(dashboardTableChanges.origin)
            : eq(dashboardTableChanges.origin, c.origin),
        ),
      )
    if (Number(burst?.n ?? 0) > BULK_CONFIRM_ROWS) return burstSet(tableId, c)
  }
  return null
}

/** Upserts the row entry; true when the job has something to do. */
async function writeRowDesired(
  tx: PrivilegedDb,
  a: {
    orgId: string
    tableId: string
    ruleId: string
    rowId: string
    desired: RowDesired
    actor: SyncActor
    /** The newest change counted for this state (the ledger's high-water mark of changes). */
    mark?: string | null
    changeSet: string | null
    holdForConfirmation: boolean
    /** The table's owner, told when a linked row now names another item. */
    ownerUserId?: string | null
  },
): Promise<boolean> {
  const [existing] = await tx
    .select()
    .from(dashboardTableSyncLedger)
    .where(entryKey(a.orgId, a.ruleId, a.rowId, ROW_ENTRY))
    .for("update")
    .limit(1)
  const d = a.desired
  if (!existing && !d.inState) {
    // Nothing was ever asked for this row; an item entry without a row entry cannot exist.
    return false
  }
  // A blocked row keeps what it asked for before (nothing reverses on an emptied cell).
  const qty = d.blocked ? (existing?.desiredQty ?? 0) : d.qty
  const defects = d.blocked ? (existing?.desiredDefects ?? 0) : d.defects
  const linkKey = d.blocked
    ? (existing?.linkKey ?? null)
    : (d.link?.key ?? existing?.linkKey ?? null)
  const changed =
    !existing ||
    existing.desiredQty !== qty ||
    existing.desiredDefects !== defects ||
    (existing.linkKey ?? null) !== linkKey
  const throughRow = d.blocked ? (existing?.throughKey ?? null) : (d.throughRow ?? null)
  // A10: the row still links the same row of the other table, but that row now names another
  // item (its own link was changed there). Never a silent move under this row's next editor: the
  // table's owner confirms moving the units (apply) or keeps them where they are (skip).
  const throughMoved =
    !d.blocked &&
    !!existing &&
    existing.throughKey !== null &&
    existing.throughKey === throughRow &&
    existing.linkKey !== null &&
    linkKey !== null &&
    existing.linkKey !== linkKey &&
    (existing.desiredQty !== 0 || existing.desiredDefects !== 0)
  const hold = changed && (a.holdForConfirmation || throughMoved)
  const state: SyncLedgerState = d.blocked
    ? "blocked"
    : hold
      ? "waiting_confirmation"
      : changed || existing?.state === "blocked"
        ? "pending"
        : (existing?.state ?? "pending")
  const holdSet =
    throughMoved && !a.holdForConfirmation
      ? uuidOf(`through|${a.tableId}|${a.ruleId}|${a.rowId}|${linkKey}`)
      : a.changeSet
  const values = {
    desiredQty: qty,
    desiredDefects: defects,
    linkKey,
    throughKey: throughRow,
    state,
    note:
      d.blocked ??
      (state === "waiting_confirmation"
        ? throughMoved && !a.holdForConfirmation
          ? THROUGH_NOTE
          : BULK_NOTE
        : null),
    ...(changed
      ? {
          actor: a.actor,
          changeId: a.mark !== undefined ? a.mark : a.actor.changeId,
          changeSet: holdSet,
        }
      : {}),
    ...(state === "pending" ? { nextAttemptAt: sql`now()` } : {}),
    updatedAt: sql`now()`,
  }
  if (!existing) {
    await tx.insert(dashboardTableSyncLedger).values({
      orgId: a.orgId,
      tableId: a.tableId,
      ruleId: a.ruleId,
      rowId: a.rowId,
      itemRef: ROW_ENTRY,
      version: 1,
      ...values,
    })
  } else {
    await tx
      .update(dashboardTableSyncLedger)
      .set({
        ...values,
        ...(changed ? { version: sql`${dashboardTableSyncLedger.version} + 1` } : {}),
      })
      .where(eq(dashboardTableSyncLedger.id, existing.id))
  }
  if (throughMoved && changed && existing?.state !== "waiting_confirmation" && a.ownerUserId) {
    await tx.queueEvent({
      app: "kernel",
      entity: "dashboard_table_sync",
      action: "attention",
      entityId: existing?.id ?? a.rowId,
      orgId: a.orgId,
      actorId: null,
      actorType: "system",
      timestamp: new Date().toISOString(),
      data: {
        summary: `A row of a synced table links a row of another table that now names another item (it named ${existing?.linkKey}). Nothing moved: confirm moving its units, or skip.`,
        ownerIds: [a.ownerUserId],
        tableId: a.tableId,
        ruleId: a.ruleId,
        rowId: a.rowId,
        rowUrl: await rowUrl(a.orgId, a.tableId, a.rowId),
      },
    })
  }
  return state === "pending"
}

const THROUGH_NOTE =
  "waiting: the linked row now names another item; the table's owner confirms moving the units or skips"

/** PURE. A stable uuid-shaped id derived from `seed`. */
function uuidOf(seed: string): string {
  const h = createHash("sha256").update(seed).digest("hex")
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

const BULK_NOTE = "waiting: this change moved many rows at once; the table's owner confirms it"

function entryKey(orgId: string, ruleId: string, rowId: string, itemRef: string) {
  return and(
    eq(dashboardTableSyncLedger.orgId, orgId),
    eq(dashboardTableSyncLedger.ruleId, ruleId),
    eq(dashboardTableSyncLedger.rowId, rowId),
    eq(dashboardTableSyncLedger.itemRef, itemRef),
  )
}

/**
 * Queues a run of one rule and row. Every kick is its own job (a unique id): a fixed id per row
 * would be ignored by the queue while a finished or failed job of that row is still kept, and the
 * row would wait for that job to age out. Two runs of one row never overlap: the lease decides,
 * and a kick that finds it held is picked up again by the minute sweep (its entry stays due).
 */
export async function kickSyncJob(orgId: string, ruleId: string, rowId: string): Promise<void> {
  try {
    await enqueueAppJob(
      "kernel",
      SYNC_RUN_JOB,
      { orgId, ruleId, rowId },
      syncJobOptions(orgId, ruleId, rowId),
    )
  } catch (err) {
    // The sweep picks the row up within a minute (its entry is due).
    log.warn({ err, orgId, ruleId, rowId }, "table sync job not enqueued; the sweep will run it")
  }
}

/** PURE. The options of one kick: a job id of its own, and nothing kept once it ran. */
export function syncJobOptions(orgId: string, ruleId: string, rowId: string) {
  const row = createHash("sha256").update(`${orgId}/${ruleId}/${rowId}`).digest("hex").slice(0, 24)
  return {
    jobId: `table-sync-${row}-${randomUUID()}`,
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: 100,
  }
}

// ---------------------------------------------------------------------------
// The job: converge each item
// ---------------------------------------------------------------------------

export interface SyncJob {
  orgId: string
  ruleId: string
  rowId: string
}

/**
 * Runs the sync of one rule and row under its lease; a held lease means another run has it. The
 * lease carries a token: the run renews it before every call to the app and stops when it lost it
 * (it ran past the lease and another run took the row), and it releases only its own.
 */
export async function runSyncRow(job: SyncJob): Promise<void> {
  const { orgId, ruleId, rowId } = job
  const token = randomUUID()
  const leased = await withPrivilegedDb(orgId, "table-sync-lease", (tx) =>
    tx
      .update(dashboardTableSyncLedger)
      .set({
        leaseUntil: sql`now() + ${`${LEASE_MS} milliseconds`}::interval`,
        leaseToken: token,
      })
      .where(
        and(
          entryKey(orgId, ruleId, rowId, ROW_ENTRY),
          or(
            isNull(dashboardTableSyncLedger.leaseUntil),
            lt(dashboardTableSyncLedger.leaseUntil, sql`now()`),
          ),
        ),
      )
      .returning({ id: dashboardTableSyncLedger.id }),
  )
  const lease = leased[0]
  if (!lease) return
  const held: Lease = { orgId, entryId: lease.id, token }
  try {
    await awaitOrgApps(orgId)
    for (let pass = 0; pass < 4; pass++) {
      if (!(await renewSyncLease(held))) break
      if (await syncPass(orgId, ruleId, rowId, held)) break
    }
  } finally {
    await withPrivilegedDb(orgId, "table-sync-release", (tx) =>
      tx
        .update(dashboardTableSyncLedger)
        .set({ leaseUntil: null, leaseToken: null })
        .where(
          and(
            eq(dashboardTableSyncLedger.id, lease.id),
            eq(dashboardTableSyncLedger.leaseToken, token),
          ),
        ),
    )
  }
}

interface Lease {
  orgId: string
  entryId: string
  token: string
}

/** Extends the run's lease; false when another run holds the row now (this one must stop). */
export async function renewSyncLease(lease: Lease): Promise<boolean> {
  const renewed = await withPrivilegedDb(lease.orgId, "table-sync-renew", (tx) =>
    tx
      .update(dashboardTableSyncLedger)
      .set({ leaseUntil: sql`now() + ${`${LEASE_MS} milliseconds`}::interval` })
      .where(
        and(
          eq(dashboardTableSyncLedger.id, lease.entryId),
          eq(dashboardTableSyncLedger.leaseToken, lease.token),
        ),
      )
      .returning({ id: dashboardTableSyncLedger.id }),
  )
  return renewed.length > 0
}

type Entry = DashboardTableSyncLedgerRow

async function entriesOf(orgId: string, ruleId: string, rowId: string): Promise<Entry[]> {
  return withPrivilegedDb(orgId, "table-sync-entries", (tx) =>
    tx
      .select()
      .from(dashboardTableSyncLedger)
      .where(
        and(
          eq(dashboardTableSyncLedger.orgId, orgId),
          eq(dashboardTableSyncLedger.ruleId, ruleId),
          eq(dashboardTableSyncLedger.rowId, rowId),
        ),
      ),
  )
}

async function patchSyncEntry(
  orgId: string,
  id: string,
  set: Partial<typeof dashboardTableSyncLedger.$inferInsert>,
) {
  await withPrivilegedDb(orgId, "table-sync-patch", (tx) =>
    tx
      .update(dashboardTableSyncLedger)
      .set({ ...set, updatedAt: sql`now()` })
      .where(eq(dashboardTableSyncLedger.id, id)),
  )
}

/** One pass over the row; true when the row entry did not move meanwhile (nothing left to do). */
async function syncPass(
  orgId: string,
  ruleId: string,
  rowId: string,
  lease?: Lease,
): Promise<boolean> {
  const all = await entriesOf(orgId, ruleId, rowId)
  const row = all.find((e) => e.itemRef === ROW_ENTRY)
  if (!row) return true
  const startVersion = row.version
  const table = await withPrivilegedDb(orgId, "table-sync-table", (tx) =>
    tableForSync(tx, orgId, row.tableId),
  )
  const rule = table?.rules.find((r) => r.id === ruleId)
  if (!table || !rule) return true
  if (!isLive(rule)) {
    // Frozen: off or suspended. A suspended rule says why on its rows.
    if (rule.suspended && row.state !== "suspended") {
      await patchSyncEntry(orgId, row.id, {
        state: "suspended",
        note: `rule suspended: ${rule.suspended.reason}`,
        nextAttemptAt: null,
      })
    }
    return true
  }
  if (row.state === "waiting_confirmation" || row.state === "blocked") {
    await patchSyncEntry(orgId, row.id, { nextAttemptAt: null })
    return true
  }
  const target = await syncTargetOf(orgId, rule.target.tool)
  if (!target) {
    await patchSyncEntry(orgId, row.id, {
      state: "error",
      note: `not applied: ${rule.target.tool} is not available (its app is off or gone)`,
      nextAttemptAt: null,
    })
    return true
  }
  const ctx: PassCtx = {
    orgId,
    table,
    rule,
    target,
    row,
    actor: readActor(row.actor),
    rowUrl: await rowUrl(orgId, row.tableId, row.rowId),
  }
  // A8, decided strictly: the rule acts within what its author may do NOW, not only when it was
  // saved. An author deactivated or no longer holding the target's scopes suspends the rule (told
  // to the owner once); nothing moves until the owner saves it again (which checks again).
  const author = await authorContext(ctx)
  if (!author || !holdsAll(author.scopes, target.requiredScopes)) {
    await suspendRule(
      ctx,
      author
        ? `its author no longer holds ${target.requiredScopes.join(", ")}`
        : "its author is no longer an active member",
    )
    return true
  }
  let items = all.filter((e) => e.itemRef !== ROW_ENTRY)

  // 1. Approvals decided since: settle them first (what they applied is applied).
  for (const item of items.filter((i) => i.approvalId)) await settleApproval(ctx, item)

  // 2. The items the row's link and a baseline's link resolve to.
  const resolved = await resolveItems(ctx, all)
  if (resolved === "failed") return true
  items = (await entriesOf(orgId, ruleId, rowId)).filter((e) => e.itemRef !== ROW_ENTRY)

  // 3. What each item should have now.
  const want = ctx.row.desiredQty !== 0 || ctx.row.desiredDefects !== 0 ? ctx.row.linkKey : null
  for (const item of items) {
    const isTarget = want !== null && item.linkKey === want && resolved.current === item.itemRef
    const qty = isTarget ? ctx.row.desiredQty : 0
    const defects = isTarget ? ctx.row.desiredDefects : 0
    if (item.desiredQty === qty && item.desiredDefects === defects) continue
    const keep: SyncLedgerState[] = ["in_flight", "unknown"]
    await patchSyncEntry(orgId, item.id, {
      desiredQty: qty,
      desiredDefects: defects,
      version: item.version + 1,
      attempts: 0,
      nextAttemptAt: null,
      ...(keep.includes(item.state) ? {} : { state: "pending" as const, note: null }),
    })
  }
  items = (await entriesOf(orgId, ruleId, rowId)).filter((e) => e.itemRef !== ROW_ENTRY)

  // 4. Converge each item on its own; a run that lost its lease stops before calling the app.
  for (const item of items) {
    if (lease && !(await renewSyncLease(lease))) return true
    await converge(ctx, item)
  }

  // 5. The row entry's due time: the earliest retry of its items.
  const after = await entriesOf(orgId, ruleId, rowId)
  const rowNow = after.find((e) => e.itemRef === ROW_ENTRY)
  const due = after
    .filter((e) => e.itemRef !== ROW_ENTRY && e.nextAttemptAt)
    .map((e) => (e.nextAttemptAt as Date).getTime())
  const allSettled = after
    .filter((e) => e.itemRef !== ROW_ENTRY)
    .every((e) => e.desiredQty === e.appliedQty && e.desiredDefects === e.appliedDefects)
  // An item left pending with no backoff (a stale or moved first send): another pass now.
  const again = after.some(
    (e) =>
      e.itemRef !== ROW_ENTRY &&
      e.state === "pending" &&
      !e.nextAttemptAt &&
      (e.desiredQty !== e.appliedQty || e.desiredDefects !== e.appliedDefects),
  )
  if (again) due.push(Date.now())
  if (rowNow && rowNow.version === startVersion) {
    const itemsNow = after.filter((e) => e.itemRef !== ROW_ENTRY)
    const keepBaseline = rowNow.state === "baseline" && itemsNow.length === 0
    await patchSyncEntry(orgId, rowNow.id, {
      nextAttemptAt: due.length ? new Date(Math.min(...due)) : null,
      ...(keepBaseline
        ? {}
        : { state: allSettled ? ("applied" as const) : rowStateOf(after), note: null }),
    })
  }
  return (rowNow?.version ?? startVersion) === startVersion && !again
}

/** The row's state as its items read: the most pressing one. */
function rowStateOf(entries: Entry[]): SyncLedgerState {
  const order: SyncLedgerState[] = [
    "unknown",
    "error",
    "refused",
    "waiting_scope",
    "waiting_approval",
    "in_flight",
    "pending",
  ]
  const states = new Set(entries.filter((e) => e.itemRef !== ROW_ENTRY).map((e) => e.state))
  return order.find((s) => states.has(s)) ?? "applied"
}

interface PassCtx {
  orgId: string
  table: TableForSync
  rule: SyncRule
  target: SyncTarget
  row: Entry
  actor: SyncActor
  /** The row's web-app link, the reference document of every movement it asks for. */
  rowUrl: string
}

// -- resolution ---------------------------------------------------------------

const preparedSchema = z.object({
  request: z
    .object({
      itemRef: z.string().min(1).max(500),
      delta: z.number().int(),
      defects: z.number().int(),
    })
    .passthrough(),
})

const sendResultSchema = z.union([
  z.object({ outcome: z.literal("applied"), request: preparedSchema.shape.request }).passthrough(),
  z.object({ outcome: z.literal("noop"), request: preparedSchema.shape.request }).passthrough(),
  z.object({ outcome: z.literal("stale") }).passthrough(),
])

type PreparedRequest = z.infer<typeof preparedSchema>["request"]

/** The person or system a read for the rule runs as: the rule's author, re-read now. */
async function authorContext(ctx: PassCtx): Promise<UserContext | null> {
  const id = ctx.rule.authorId ?? ctx.table.ownerUserId
  if (!id || !(await isActiveMember(ctx.orgId, id))) return null
  return loadRequesterContext(ctx.orgId, id, "table-sync-author")
}

/** An active member of the org (never an external user): the only people a sync acts for. */
export async function isActiveMember(orgId: string, userId: string): Promise<boolean> {
  if (!UUID_RE.test(userId)) return false
  const [u] = await withPrivilegedDb(orgId, "table-sync-member", (tx) =>
    tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.id, userId),
          eq(users.orgId, orgId),
          eq(users.status, "active"),
          eq(users.userType, "member"),
        ),
      )
      .limit(1),
  )
  return Boolean(u)
}

/**
 * Makes sure the items the row needs exist: the one its link names now (when it asks for any
 * quantity) and the one a baseline stands on (its amounts move into that item). `current` is the
 * item the row's link names now.
 */
async function resolveItems(
  ctx: PassCtx,
  all: Entry[],
): Promise<{ current: string | null } | "failed"> {
  const { orgId, row } = ctx
  const items = all.filter((e) => e.itemRef !== ROW_ENTRY)
  const needCurrent = (row.desiredQty !== 0 || row.desiredDefects !== 0) && row.linkKey !== null
  const baselineLink =
    (row.appliedQty !== 0 || row.appliedDefects !== 0) && row.appliedLink ? row.appliedLink : null
  let current: string | null = null
  const links = [
    ...(needCurrent && row.linkKey ? [row.linkKey] : []),
    ...(baselineLink && baselineLink !== row.linkKey ? [baselineLink] : []),
    ...(baselineLink && baselineLink === row.linkKey && !needCurrent ? [baselineLink] : []),
  ]
  for (const link of links) {
    let itemRef = items.find((i) => i.linkKey === link)?.itemRef ?? null
    if (!itemRef) {
      const r = await resolveLink(ctx, link)
      if (r.error !== undefined || r.itemRef === undefined) {
        await failRow(ctx, r.error ?? { code: "BAD_ANSWER", message: "no item", retryable: true })
        return "failed"
      }
      const resolvedRef: string = r.itemRef
      itemRef = resolvedRef
      await withPrivilegedDb(orgId, "table-sync-item", (tx) =>
        tx
          .insert(dashboardTableSyncLedger)
          .values({
            orgId,
            tableId: row.tableId,
            ruleId: row.ruleId,
            rowId: row.rowId,
            itemRef: resolvedRef,
            linkKey: link,
            state: "applied",
          })
          .onConflictDoUpdate({
            target: [
              dashboardTableSyncLedger.orgId,
              dashboardTableSyncLedger.ruleId,
              dashboardTableSyncLedger.rowId,
              dashboardTableSyncLedger.itemRef,
            ],
            set: { linkKey: link, updatedAt: sql`now()` },
          }),
      )
    }
    if (link === row.linkKey) current = itemRef
    if (link === baselineLink) {
      // The baseline's amounts are that item's applied amounts from now on.
      await withPrivilegedDb(orgId, "table-sync-baseline-move", async (tx) => {
        await tx
          .update(dashboardTableSyncLedger)
          .set({
            appliedQty: sql`${dashboardTableSyncLedger.appliedQty} + ${row.appliedQty}`,
            appliedDefects: sql`${dashboardTableSyncLedger.appliedDefects} + ${row.appliedDefects}`,
          })
          .where(entryKey(orgId, row.ruleId, row.rowId, itemRef as string))
        await tx
          .update(dashboardTableSyncLedger)
          .set({ appliedQty: 0, appliedDefects: 0, appliedLink: null })
          .where(eq(dashboardTableSyncLedger.id, row.id))
      })
    }
  }
  if (current === null && row.linkKey) {
    current = items.find((i) => i.linkKey === row.linkKey)?.itemRef ?? null
  }
  return { current }
}

async function resolveLink(
  ctx: PassCtx,
  linkKey: string,
): Promise<{ itemRef: string; error?: undefined } | { error: ToolFailure; itemRef?: undefined }> {
  const link = parseLinkKey(linkKey)
  const param = link && link.app === ctx.target.app ? ctx.target.links[link.entityType] : undefined
  if (!link || !param) {
    return {
      error: {
        code: "BAD_LINK",
        message: `not applied: the link ${linkKey} is not an item this rule moves`,
        retryable: false,
      },
    }
  }
  const author = await authorContext(ctx)
  if (!author) {
    return {
      error: {
        code: "AUTHOR_GONE",
        message:
          "not applied: the rule's author is no longer an active member; the table's owner saves the rule again",
        retryable: false,
      },
    }
  }
  const env = await executeToolCore({
    toolName: `${ctx.target.app}:${ctx.target.prepareTool}`,
    orgId: ctx.orgId,
    actor: author,
    params: {
      [param]: link.id,
      ...(ctx.rule.target.location ? { locationId: ctx.rule.target.location } : {}),
      delta: 0,
      defects: 0,
      referenceDocumentUri: ctx.rowUrl,
      // Nothing is sent with it; a fresh key, as the kernel dedupes a tool's calls by this param.
      idempotencyKey: `table-sync-resolve:${randomUUID()}`,
    },
    origin: "system",
    callChain: [],
    priority: "background",
  })
  if ("error" in env) return { error: env.error }
  if ("blocked" in env) {
    return {
      error: {
        code: "BLOCKED",
        message: "the item could not be read: the read was held",
        retryable: true,
      },
    }
  }
  const parsed = preparedSchema.safeParse(env.data)
  if (!parsed.success) {
    return {
      error: {
        code: "BAD_ANSWER",
        message: `${ctx.target.prepareTool} answered no request`,
        retryable: true,
      },
    }
  }
  return { itemRef: parsed.data.request.itemRef }
}

interface ToolFailure {
  code: string
  message: string
  retryable: boolean
}

async function failRow(ctx: PassCtx, err: ToolFailure): Promise<void> {
  const attempts = ctx.row.attempts + 1
  if (err.retryable && attempts < MAX_SYNC_ATTEMPTS) {
    await patchSyncEntry(ctx.orgId, ctx.row.id, {
      attempts,
      note: `waiting for ${ctx.target.app}: ${err.message}`,
      nextAttemptAt: backoff(attempts),
    })
    return
  }
  await patchSyncEntry(ctx.orgId, ctx.row.id, {
    state: "error",
    attempts,
    note: err.message,
    nextAttemptAt: null,
  })
  await tellOwners(ctx, ctx.row, `${err.message}`)
}

export function backoff(attempts: number): Date {
  const ms = Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 30 * 60_000)
  return new Date(Date.now() + ms)
}

// -- converging one item --------------------------------------------------------

/**
 * The idempotency key of one send of an item entry. The entry's own id is in it: an entry deleted
 * and created again (a baseline, a rule removed and added back) starts again at version 1, seq 1,
 * and a key built only from versions would repeat a key the target still remembers (24 h at
 * Shopify): the new receipt would be answered from the old one and never applied.
 */
export function itemKey(ruleId: string, entryId: string, version: number, seq: number): string {
  return `table-sync:${ruleId}:${entryId}:${version}.${seq}`
}

async function converge(ctx: PassCtx, item: Entry): Promise<void> {
  if (item.state === "unknown") return
  if (item.state === "in_flight" && item.persistedRequest) {
    await resendStored(ctx, item)
    return
  }
  const dq = item.desiredQty - item.appliedQty
  const dd = item.desiredDefects - item.appliedDefects
  if (dq === 0 && dd === 0) {
    if (item.approvalId) await supersede(ctx, item)
    if (item.state !== "applied" && item.state !== "baseline") {
      await patchSyncEntry(ctx.orgId, item.id, {
        state: "applied",
        note: null,
        nextAttemptAt: null,
        attempts: 0,
      })
    }
    return
  }
  if (item.state === "refused" && item.approvalVersion === item.version) return
  if (
    item.state === "waiting_approval" &&
    item.approvalId &&
    item.approvalVersion === item.version
  ) {
    return
  }
  if (item.state === "error" && item.attempts >= MAX_SYNC_ATTEMPTS) return
  if (item.nextAttemptAt && item.nextAttemptAt.getTime() > Date.now()) return
  const actor = ctx.actor
  if (actor.kind === "person" && actor.userId) {
    const person = (await isActiveMember(ctx.orgId, actor.userId))
      ? await loadRequesterContext(ctx.orgId, actor.userId, "table-sync-person")
      : null
    if (!person || !holdsAll(person.scopes, ctx.target.requiredScopes)) {
      if (item.approvalId) await supersede(ctx, item)
      await patchSyncEntry(ctx.orgId, item.id, {
        state: "waiting_scope",
        note: `not applied: needs ${ctx.target.requiredScopes.join(", ")}; someone who holds it can apply it`,
        nextAttemptAt: null,
      })
      return
    }
    if (item.approvalId && !(await supersede(ctx, item))) return
    await direct(ctx, item, person, dq, dd)
    return
  }
  await propose(ctx, item, dq, dd)
}

/** Cancels the item's open card; false when it is being decided right now (try again later). */
async function supersede(ctx: PassCtx, item: Entry): Promise<boolean> {
  const id = item.approvalId
  if (!id) return true
  const cancelled = await cancelPendingApprovals(ctx.orgId, [id], {
    reason: "Replaced: the table row changed since, so this stock change was recomputed",
    actor: { actorId: null, actorType: "system" },
  })
  if (cancelled.includes(id)) {
    await patchSyncEntry(ctx.orgId, item.id, { approvalId: null })
    return true
  }
  // Not pending any more: decided (settled on the next pass) or being approved now.
  const [status] = await withPrivilegedDb(ctx.orgId, "table-sync-approval-status", (tx) =>
    tx
      .select({ status: approvalRequests.status })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, id))
      .limit(1),
  )
  if (!status || ["cancelled", "withdrawn"].includes(status.status)) {
    await patchSyncEntry(ctx.orgId, item.id, { approvalId: null })
    return true
  }
  // Being approved right now: the decision lands within seconds and its event wakes the row.
  // A card that stays undecided past a few tries is told to the owner once, not re-armed forever.
  const tries = item.attempts + 1
  if (tries >= MAX_SYNC_ATTEMPTS) {
    await patchSyncEntry(ctx.orgId, item.id, { attempts: tries, nextAttemptAt: null })
    await tellOwners(
      ctx,
      item,
      "A stock change of a synced table is held by an approval that is neither decided nor cancellable; decide or withdraw it.",
    )
    return false
  }
  await patchSyncEntry(ctx.orgId, item.id, { attempts: tries, nextAttemptAt: backoff(tries) })
  return false
}

function targetParams(ctx: PassCtx, item: Entry, dq: number, dd: number, key: string) {
  return {
    itemRef: item.itemRef,
    delta: dq,
    defects: dd,
    referenceDocumentUri: ctx.rowUrl,
    idempotencyKey: key,
  }
}

function correlation(ctx: PassCtx, item: Entry) {
  return {
    entryId: item.id,
    ruleId: ctx.rule.id,
    rowId: ctx.row.rowId,
    itemRef: item.itemRef,
    ledgerVersion: item.version,
  }
}

/** A person's own change, within their scopes: prepare, store, send, record. */
async function direct(
  ctx: PassCtx,
  item: Entry,
  person: UserContext,
  dq: number,
  dd: number,
): Promise<void> {
  const seq = item.sendSeq + 1
  const key = itemKey(ctx.rule.id, item.id, item.version, seq)
  const behalf = onBehalfOf(ctx.actor, ctx.table.id, ctx.rule.id)
  const prep = await executeToolCore({
    toolName: `${ctx.target.app}:${ctx.target.prepareTool}`,
    orgId: ctx.orgId,
    actor: person,
    params: targetParams(ctx, item, dq, dd, key),
    origin: "system",
    onBehalfOf: behalf,
    callChain: [],
    priority: "background",
  })
  if ("error" in prep || "blocked" in prep) {
    await itemFailed(ctx, item, "error" in prep ? prep.error : heldFailure(), { sent: false })
    return
  }
  const parsed = preparedSchema.safeParse(prep.data)
  if (!parsed.success) {
    await itemFailed(
      ctx,
      item,
      {
        code: "BAD_ANSWER",
        message: `${ctx.target.prepareTool} answered no request`,
        retryable: true,
      },
      { sent: false },
    )
    return
  }
  const request = parsed.data.request
  // Stored BEFORE it is sent: a crash from here on resends this exact request (A1).
  const stored = await withPrivilegedDb(ctx.orgId, "table-sync-in-flight", (tx) =>
    tx
      .update(dashboardTableSyncLedger)
      .set({
        state: "in_flight",
        persistedRequest: request,
        sendSeq: seq,
        actor: ctx.actor,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(dashboardTableSyncLedger.id, item.id),
          eq(dashboardTableSyncLedger.version, item.version),
          // One send per seq: a run that lost the race to another never sends its own.
          eq(dashboardTableSyncLedger.sendSeq, item.sendSeq),
          isNull(dashboardTableSyncLedger.persistedRequest),
        ),
      )
      .returning({ id: dashboardTableSyncLedger.id }),
  )
  if (stored.length === 0) return
  const sent = await executeToolCore({
    toolName: ctx.target.tool,
    orgId: ctx.orgId,
    actor: person,
    params: { request, syncCorrelation: correlation(ctx, item) },
    origin: "system",
    onBehalfOf: behalf,
    callChain: [],
    priority: "background",
  })
  await recordSend(ctx, { ...item, sendSeq: seq, persistedRequest: request }, sent, {
    replay: false,
    person,
  })
}

/** Resends a stored request (its answer was lost): never with a correlation, never re-prepared. */
async function resendStored(ctx: PassCtx, item: Entry): Promise<void> {
  if (item.nextAttemptAt && item.nextAttemptAt.getTime() > Date.now()) return
  const stored = readActor(item.actor)
  const person =
    stored.userId && (await isActiveMember(ctx.orgId, stored.userId))
      ? await loadRequesterContext(ctx.orgId, stored.userId, "table-sync-replay")
      : null
  if (!person) {
    await markUnknown(
      ctx,
      item,
      "the person whose change sent this receipt is no longer a member, so it cannot be confirmed",
    )
    return
  }
  const sent = await executeToolCore({
    toolName: ctx.target.tool,
    orgId: ctx.orgId,
    actor: person,
    params: { request: item.persistedRequest, replay: true },
    origin: "system",
    onBehalfOf: onBehalfOf(stored, ctx.table.id, ctx.rule.id),
    callChain: [],
    priority: "background",
  })
  await recordSend(ctx, item, sent, { replay: true, person })
}

type Envelope = Awaited<ReturnType<typeof executeToolCore>>

function heldFailure(): ToolFailure {
  return { code: "BLOCKED", message: "the call was held for an approval", retryable: false }
}

async function recordSend(
  ctx: PassCtx,
  item: Entry,
  env: Envelope,
  how: { replay: boolean; person: UserContext },
): Promise<void> {
  if ("blocked" in env) {
    const id = env.blocked.approvalRequestId ?? null
    if (!how.replay && id) {
      // An org two-approver policy parked a person's own first send. That card holds the request
      // prepared now, its compare-and-set read now: approved later, it would only ever answer
      // QUANTITY_MOVED. Nothing was sent, so it is withdrawn and the change proposed as raw
      // params instead, read when the approved call runs (as an agent's change is).
      const cancelled = await cancelPendingApprovals(ctx.orgId, [id], {
        reason: "Replaced by a card that reads the stock when it runs",
        actor: { actorId: null, actorType: "system" },
      })
      if (cancelled.includes(id)) {
        await patchSyncEntry(ctx.orgId, item.id, { persistedRequest: null, approvalId: null })
        await propose(
          ctx,
          { ...item, persistedRequest: null, approvalId: null },
          item.desiredQty - item.appliedQty,
          item.desiredDefects - item.appliedDefects,
        )
        return
      }
    }
    // A replay parked (its request may have landed: the same request, same key, is what must be
    // approved), or a card already being decided: the card carries it now.
    await patchSyncEntry(ctx.orgId, item.id, {
      state: "waiting_approval",
      approvalId: id,
      approvalVersion: item.version,
      persistedRequest: null,
      note: "waiting for approval",
    })
    return
  }
  if ("error" in env) {
    await itemFailed(ctx, item, env.error, { sent: true, replay: how.replay })
    return
  }
  const parsed = sendResultSchema.safeParse(env.data)
  if (!parsed.success) {
    await markUnknown(ctx, item, `${ctx.target.tool} answered something unexpected`)
    return
  }
  if (parsed.data.outcome === "stale") {
    // Checked before sending: nothing was sent. The next pass computes the new difference.
    await patchSyncEntry(ctx.orgId, item.id, { state: "pending", persistedRequest: null })
    return
  }
  await recordSyncApplied(ctx, item, parsed.data.request, how.person.userId, {
    send: storedKey(item.persistedRequest),
  })
}

/**
 * What makes one recorded result the result of THIS send: the stored request's key (a send or a
 * replay), the card (an approval), or the send seq claimed (an auto-approved proposal). Two runs
 * that both learn a send landed (a replay answered from the key twice) record it once.
 */
type AppliedBy =
  | { send: string; approval?: undefined; seq?: undefined }
  | { approval: string; send?: undefined; seq?: undefined }
  | { seq: number; send?: undefined; approval?: undefined }

function storedKey(request: unknown): string {
  const key = (request as { idempotencyKey?: unknown } | null)?.idempotencyKey
  return typeof key === "string" ? key : ""
}

function appliedGuard(by: AppliedBy) {
  if (by.send !== undefined) {
    return sql`${dashboardTableSyncLedger.persistedRequest}->>'idempotencyKey' = ${by.send}`
  }
  if (by.approval !== undefined) return eq(dashboardTableSyncLedger.approvalId, by.approval)
  return and(
    eq(dashboardTableSyncLedger.sendSeq, by.seq as number),
    isNull(dashboardTableSyncLedger.persistedRequest),
  )
}

async function recordSyncApplied(
  ctx: PassCtx,
  item: Entry,
  request: PreparedRequest,
  by: string | null,
  once: AppliedBy,
): Promise<boolean> {
  return withPrivilegedDb(ctx.orgId, "table-sync-applied", async (tx) => {
    const [after] = await tx
      .update(dashboardTableSyncLedger)
      .set({
        appliedQty: sql`${dashboardTableSyncLedger.appliedQty} + ${request.delta}`,
        appliedDefects: sql`${dashboardTableSyncLedger.appliedDefects} + ${request.defects}`,
        persistedRequest: null,
        approvalId: null,
        attempts: 0,
        nextAttemptAt: null,
        note: null,
        updatedAt: sql`now()`,
      })
      .where(and(eq(dashboardTableSyncLedger.id, item.id), appliedGuard(once)))
      .returning()
    if (!after) {
      // Another run recorded this very send already: nothing to add.
      log.info({ orgId: ctx.orgId, entry: item.id }, "table sync result already recorded")
      return false
    }
    const done =
      after.appliedQty === after.desiredQty && after.appliedDefects === after.desiredDefects
    await tx
      .update(dashboardTableSyncLedger)
      .set({ state: done ? "applied" : "pending" })
      .where(eq(dashboardTableSyncLedger.id, item.id))
    // Audited as the person, through the rule (A3).
    await writeAuditLog(tx, {
      orgId: ctx.orgId,
      actorId: by,
      actorType: by ? "user" : "system",
      app: "kernel",
      entityType: "dashboard_table_row",
      entityId: ctx.row.rowId,
      action: "dashboard_table_sync:applied",
      metadata: {
        tableId: ctx.table.id,
        ruleId: ctx.rule.id,
        tool: ctx.target.tool,
        itemRef: item.itemRef,
        delta: request.delta,
        defects: request.defects,
        changeId: ctx.actor.changeId,
        actorKind: ctx.actor.kind,
      },
    })
    return true
  })
}

/**
 * The item's last send may or may not have landed: nothing is sent for it again until a person
 * who checked the app's history settles it (resolveUnknownSync). `sent` is what that send carried,
 * kept so "it was applied" can be recorded (an approval's card holds no stored request).
 */
async function markUnknown(
  ctx: PassCtx,
  item: Entry,
  why: string,
  sent?: { delta: number; defects: number },
): Promise<void> {
  await patchSyncEntry(ctx.orgId, item.id, {
    ...(sent && !item.persistedRequest ? { persistedRequest: sent } : {}),
    state: "unknown",
    note: `check ${ctx.target.app}'s history for this row: ${why}`,
    nextAttemptAt: null,
  })
  await tellOwners(
    ctx,
    item,
    `Check ${ctx.target.app}'s inventory history for a row of a synced table: ${why}. Nothing will be sent again for it.`,
  )
}

/**
 * The answers that say a send applied nothing (stock_receive v1 contract, and the kernel's own
 * refusals before the tool ran). Every other failure after a stored request was sent (a lost
 * answer, a transport or execution error, an unknown code) may have landed: the request stays
 * `in_flight` and is resent byte for byte, never prepared again with a fresh key (A1).
 */
const NOTHING_APPLIED = new Set([
  "QUANTITY_MOVED",
  "SYNC_CHECK_FAILED",
  "BAD_PARAM",
  "UNTRACKED_ITEM",
  "NOT_STOCKED_AT_LOCATION",
  "LOCATION_REQUIRED",
  "NO_LOCATION",
  "NOT_FOUND",
  "PRODUCT_HAS_VARIANTS",
  "SHOPIFY_USER_ERROR",
  SANDBOX_TENANT_BUSY_CODE,
])

/** PURE. Whether this failed call of `toolName` provably applied nothing. */
export function appliedNothing(err: ToolFailure, toolName: string): boolean {
  return NOTHING_APPLIED.has(err.code) || wasRefusedBeforeRun(err, toolName)
}

async function itemFailed(
  ctx: PassCtx,
  item: Entry,
  err: ToolFailure,
  how: { sent: boolean; replay?: boolean },
): Promise<void> {
  if (err.code === "OUTCOME_UNKNOWN") {
    await markUnknown(ctx, item, err.message)
    return
  }
  const refusedOutright = appliedNothing(err, ctx.target.tool)
  // Nothing of THIS request can have landed: it was never sent, or this first send was refused
  // before it ran. A replay refused outright says nothing about the first send: it stays stored.
  const nothingSent = !how.sent || (!how.replay && refusedOutright)
  const attempts = item.attempts + 1
  const base = nothingSent ? { persistedRequest: null } : {}
  if (err.code === "QUANTITY_MOVED" && nothingSent && attempts < MAX_SYNC_ATTEMPTS) {
    // The stock moved between the read and the send: prepare again at once (a new key).
    await patchSyncEntry(ctx.orgId, item.id, { ...base, state: "pending", attempts })
    return
  }
  // A request that may have landed is always resent (the resend is how its outcome is learned),
  // whatever the failure said about retrying.
  const retry = err.retryable || !nothingSent
  if (retry && attempts < MAX_SYNC_ATTEMPTS) {
    await patchSyncEntry(ctx.orgId, item.id, {
      ...base,
      state: nothingSent ? "pending" : "in_flight",
      attempts,
      note: `waiting for ${ctx.target.app}: ${err.message}`,
      nextAttemptAt: backoff(attempts),
    })
    return
  }
  if (!nothingSent) {
    // Resent MAX times and still no answer to read: only the app's history can tell now.
    await patchSyncEntry(ctx.orgId, item.id, { attempts })
    await markUnknown(
      ctx,
      item,
      `no answer after ${attempts} attempts (${err.message}); it may or may not have been applied`,
    )
    return
  }
  await patchSyncEntry(ctx.orgId, item.id, {
    ...base,
    state: "error",
    attempts,
    note: retry
      ? `${ctx.target.app} failed ${attempts} times: ${err.message}`
      : `not applied: ${err.message}`,
    nextAttemptAt: null,
  })
  await tellOwners(
    ctx,
    item,
    retry
      ? `A row of a synced table could not reach ${ctx.target.app} after ${attempts} attempts: ${err.message}`
      : `A row of a synced table was not applied: ${err.message}`,
  )
}

/** An agent's, routine's, program's or system change: one card per item, superseding the last. */
async function propose(ctx: PassCtx, item: Entry, dq: number, dd: number): Promise<void> {
  if (item.approvalId && !(await supersede(ctx, item))) return
  const requesterId =
    ctx.actor.userId && (await isActiveMember(ctx.orgId, ctx.actor.userId))
      ? ctx.actor.userId
      : ctx.table.ownerUserId && (await isActiveMember(ctx.orgId, ctx.table.ownerUserId))
        ? ctx.table.ownerUserId
        : null
  if (!requesterId) {
    await patchSyncEntry(ctx.orgId, item.id, {
      state: "error",
      note: "not applied: nobody to ask for the approval (the change's author and the table's owner are gone)",
      nextAttemptAt: null,
    })
    return
  }
  const requester = await loadRequesterContext(ctx.orgId, requesterId, "table-sync-requester")
  const seq = item.sendSeq + 1
  const key = itemKey(ctx.rule.id, item.id, item.version, seq)
  // Claim the seq first: two runs never propose (or auto-run) the same change twice.
  const claimed = await withPrivilegedDb(ctx.orgId, "table-sync-claim", (tx) =>
    tx
      .update(dashboardTableSyncLedger)
      .set({ sendSeq: seq, updatedAt: sql`now()` })
      .where(
        and(
          eq(dashboardTableSyncLedger.id, item.id),
          eq(dashboardTableSyncLedger.sendSeq, item.sendSeq),
          eq(dashboardTableSyncLedger.version, item.version),
        ),
      )
      .returning({ id: dashboardTableSyncLedger.id }),
  )
  if (claimed.length === 0) return
  const env = await executeToolCore({
    toolName: ctx.target.tool,
    orgId: ctx.orgId,
    actor: requester,
    params: {
      ...targetParams(ctx, item, dq, dd, key),
      syncCorrelation: correlation(ctx, item),
    },
    origin: "system",
    onBehalfOf: onBehalfOf(ctx.actor, ctx.table.id, ctx.rule.id),
    ...(ctx.actor.agentId && UUID_RE.test(ctx.actor.agentId)
      ? { actingAgentId: ctx.actor.agentId }
      : {}),
    callChain: [],
    priority: "background",
  })
  if ("blocked" in env) {
    await patchSyncEntry(ctx.orgId, item.id, {
      state: "waiting_approval",
      approvalId: env.blocked.approvalRequestId ?? null,
      approvalVersion: item.version,
      sendSeq: seq,
      note: "waiting for approval",
      nextAttemptAt: null,
    })
    return
  }
  if ("error" in env) {
    await itemFailed(ctx, { ...item, sendSeq: seq }, env.error, { sent: false })
    return
  }
  // An org auto-approve policy ran it at once.
  const parsed = sendResultSchema.safeParse(env.data)
  if (!parsed.success) {
    await markUnknown(ctx, item, `${ctx.target.tool} answered something unexpected`, {
      delta: dq,
      defects: dd,
    })
    return
  }
  if (parsed.data.outcome === "stale") return
  await recordSyncApplied(ctx, { ...item, sendSeq: seq }, parsed.data.request, requesterId, { seq })
}

/** PURE. The change a sync card carries: its raw params, or its stored request's. */
export function cardChange(payload: unknown): { delta: number; defects: number } | null {
  const p = payload as { delta?: unknown; defects?: unknown; request?: unknown } | null
  const src = (p?.request ?? p) as { delta?: unknown; defects?: unknown } | null
  if (typeof src?.delta !== "number") return null
  return { delta: src.delta, defects: typeof src.defects === "number" ? src.defects : 0 }
}

async function executionOf(orgId: string, approvalId: string) {
  const [row] = await withPrivilegedDb(orgId, "table-sync-approval-execution", (tx) =>
    tx
      .select({
        status: approvedHandlerExecutions.status,
        result: approvedHandlerExecutions.result,
      })
      .from(approvedHandlerExecutions)
      .where(
        and(
          eq(approvedHandlerExecutions.orgId, orgId),
          eq(approvedHandlerExecutions.approvalRequestId, approvalId),
        ),
      )
      .orderBy(desc(approvedHandlerExecutions.startedAt))
      .limit(1),
  )
  return row ?? null
}

/** What a decided card did: applied (the ledger moves by what it says it applied), refused, or
 *  unknown. A card still pending is left alone. */
async function settleApproval(ctx: PassCtx, item: Entry): Promise<void> {
  const id = item.approvalId
  if (!id) return
  const [a] = await withPrivilegedDb(ctx.orgId, "table-sync-approval", (tx) =>
    tx
      .select({ status: approvalRequests.status, payload: approvalRequests.currentPayload })
      .from(approvalRequests)
      .where(and(eq(approvalRequests.id, id), eq(approvalRequests.orgId, ctx.orgId)))
      .limit(1),
  )
  const status = a?.status ?? "cancelled"
  if (status === "pending" || status === "approving" || status === "deferred") return
  // What the card asked for (raw params, or a stored request): kept on an unknown outcome so a
  // person can record "it was applied".
  const asked = cardChange(a?.payload)
  if (status === "approved") {
    const row = await executionOf(ctx.orgId, id)
    const parsed = sendResultSchema.safeParse(row?.result)
    if (row?.status === "succeeded" && parsed.success) {
      if (parsed.data.outcome === "stale") {
        await patchSyncEntry(ctx.orgId, item.id, { approvalId: null, state: "pending", note: null })
        return
      }
      await recordSyncApplied(ctx, item, parsed.data.request, null, { approval: id })
      return
    }
    // A succeeded run whose answer says "applied" without echoing its request: what the card
    // asked for is what it applied.
    const outcome = (row?.result as { outcome?: unknown } | null)?.outcome
    if (row?.status === "succeeded" && outcome === "applied" && asked) {
      await recordSyncApplied(ctx, item, { itemRef: item.itemRef, ...asked }, null, {
        approval: id,
      })
      return
    }
    await patchSyncEntry(ctx.orgId, item.id, { approvalId: null })
    await markUnknown(ctx, item, "the approved call's result could not be read", asked ?? undefined)
    return
  }
  if (status === "failed") {
    const row = await executionOf(ctx.orgId, id)
    await patchSyncEntry(ctx.orgId, item.id, { approvalId: null })
    if (row?.status === "started" || row?.status === "ambiguous") {
      await markUnknown(ctx, item, "the approved call may or may not have run", asked ?? undefined)
      return
    }
    await patchSyncEntry(ctx.orgId, item.id, {
      state: "error",
      note: "not applied: the approved call failed",
    })
    await tellOwners(
      ctx,
      item,
      "An approved stock change of a synced table failed; nothing was applied.",
    )
    return
  }
  if (status === "denied" || status === "expired") {
    await patchSyncEntry(ctx.orgId, item.id, {
      approvalId: null,
      state: "refused",
      note: status === "denied" ? "refused" : "refused: the approval expired",
      nextAttemptAt: null,
    })
    return
  }
  // Cancelled or withdrawn by someone else: propose again on this pass.
  await patchSyncEntry(ctx.orgId, item.id, { approvalId: null, state: "pending" })
}

// ---------------------------------------------------------------------------
// Attention: the table's owner hears about what needs a person
// ---------------------------------------------------------------------------

async function tellOwners(ctx: PassCtx, entry: Entry, summary: string): Promise<void> {
  const owners = ctx.table.ownerUserId ? [ctx.table.ownerUserId] : []
  if (owners.length === 0) return
  try {
    await withPrivilegedDb(ctx.orgId, "table-sync-attention", (tx) =>
      tx.queueEvent({
        app: "kernel",
        entity: "dashboard_table_sync",
        action: "attention",
        entityId: entry.id,
        orgId: ctx.orgId,
        actorId: null,
        actorType: "system",
        timestamp: new Date().toISOString(),
        data: {
          summary: summary.slice(0, 500),
          ownerIds: owners,
          tableId: ctx.table.id,
          ruleId: ctx.rule.id,
          rowId: ctx.row.rowId,
          rowUrl: ctx.rowUrl,
        },
      }),
    )
  } catch (err) {
    log.error({ err, orgId: ctx.orgId, entry: entry.id }, "table sync attention not queued")
  }
}

/** Suspends one rule of the pass's table (once) and tells the owner; its rows show why. */
async function suspendRule(ctx: PassCtx, reason: string): Promise<void> {
  const at = new Date().toISOString()
  const done = await withPrivilegedDb(ctx.orgId, "table-sync-suspend", async (tx) => {
    const [t] = await tx
      .select({ syncRules: dashboardTables.syncRules })
      .from(dashboardTables)
      .where(eq(dashboardTables.id, ctx.table.id))
      .for("update")
    const rules = storedSyncRules(t?.syncRules)
    const rule = rules.find((r) => r.id === ctx.rule.id)
    if (!rule || rule.suspended) return false
    await tx
      .update(dashboardTables)
      .set({
        syncRules: rules.map((r) => (r.id === rule.id ? { ...r, suspended: { reason, at } } : r)),
        version: sql`${dashboardTables.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(eq(dashboardTables.id, ctx.table.id))
    return true
  })
  await patchSyncEntry(ctx.orgId, ctx.row.id, {
    state: "suspended",
    note: `rule suspended: ${reason}`,
    nextAttemptAt: null,
  })
  if (done) {
    await tellOwners(
      ctx,
      ctx.row,
      `A sync rule of a table is suspended: ${reason}. Nothing is applied until its owner saves it again.`,
    )
  }
}

// ---------------------------------------------------------------------------
// A linked table's column change suspends the rules that go through it (A7, A10)
// ---------------------------------------------------------------------------

/**
 * After `tableId`'s columns changed: the live rules of other tables whose link goes through it
 * and whose `through` column was removed, retyped or re-pointed are suspended, and their owners
 * told. (The job also re-reads the column on every row, so a missed suspension still moves
 * nothing.) Returns how many rules were suspended.
 */
export async function suspendRulesThrough(
  orgId: string,
  tableId: string,
  before: Column[],
  after: Column[],
): Promise<number> {
  return withPrivilegedDb(orgId, "table-sync-through-suspend", async (tx) => {
    const ids = await tx
      .select({ id: dashboardTables.id })
      .from(dashboardTables)
      .where(
        and(
          eq(dashboardTables.orgId, orgId),
          sql`jsonb_array_length(${dashboardTables.syncRules}) > 0`,
          sql`${dashboardTables.id} <> ${tableId}`,
        ),
      )
      .for("update")
    const others: TableForSync[] = []
    for (const { id } of ids) {
      const t = await tableForSync(tx, orgId, id)
      if (t) others.push(t)
    }
    const hits = throughSuspensions(tableId, others, before, after)
    const at = new Date().toISOString()
    for (const other of others) {
      const mine = hits.filter((h) => h.tableId === other.id)
      if (mine.length === 0) continue
      await tx
        .update(dashboardTables)
        .set({
          syncRules: other.rules.map((r) => {
            const hit = mine.find((h) => h.ruleId === r.id)
            return hit ? { ...r, suspended: { reason: hit.reason, at } } : r
          }),
          version: sql`${dashboardTables.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(eq(dashboardTables.id, other.id))
      for (const hit of mine) {
        await tx.queueEvent({
          app: "kernel",
          entity: "dashboard_table_sync",
          action: "attention",
          entityId: other.id,
          orgId,
          actorId: null,
          actorType: "system",
          timestamp: at,
          data: {
            summary: `A sync rule of a table is suspended: ${hit.reason}. Nothing is applied until its owner saves it again.`,
            ownerIds: other.ownerUserId ? [other.ownerUserId] : [],
            tableId: other.id,
            ruleId: hit.ruleId,
          },
        })
      }
    }
    return hits.length
  })
}

// ---------------------------------------------------------------------------
// kernel:table_sync_check (the contract's read: is a ledger entry still current?)
// ---------------------------------------------------------------------------

/**
 * Whether a ledger entry is still the one a card was made for: the same entry (its id, a new one
 * after the rule is removed, rebaselined or skipped, since those delete and re-create it) at
 * `ledgerVersion`. With `callerApp` (the kernel tool's answer to an app), only about an entry of a
 * rule targeting that app's own tool: anything else is "not current" (a stale check makes the
 * target do nothing, so a refusal is the safe answer).
 *
 * The entry is read FOR SHARE: a rule save or skip that is removing or rebaselining it holds it
 * FOR UPDATE (sync-api.ts `openCards`), so the check waits for that commit and then answers
 * stale. A save that comes after a card started running refuses instead (the card is
 * `approving`), so an approved card never lands on a forgotten or rebaselined entry.
 */
export async function isLedgerCurrent(
  orgId: string,
  c: { entryId: string; ruleId: string; rowId: string; itemRef: string; ledgerVersion: number },
  callerApp?: string,
): Promise<boolean> {
  const e = await withPrivilegedDb(orgId, "table-sync-check", async (tx) => {
    // The entry alone is locked (a FOR SHARE over the join would lock the table row too).
    const [entry] = await tx
      .select({
        id: dashboardTableSyncLedger.id,
        version: dashboardTableSyncLedger.version,
        tableId: dashboardTableSyncLedger.tableId,
      })
      .from(dashboardTableSyncLedger)
      .where(entryKey(orgId, c.ruleId, c.rowId, c.itemRef))
      .limit(1)
      .for("share")
    if (!entry) return null
    const [table] = await tx
      .select({ rules: dashboardTables.syncRules })
      .from(dashboardTables)
      .where(and(eq(dashboardTables.id, entry.tableId), eq(dashboardTables.orgId, orgId)))
      .limit(1)
    return table ? { ...entry, rules: table.rules } : null
  })
  if (!e || e.id !== c.entryId || e.version !== c.ledgerVersion) return false
  if (callerApp === undefined) return true
  const rule = storedSyncRules(e.rules).find((r) => r.id === c.ruleId)
  return rule !== undefined && splitTool(rule.target.tool).app === callerApp
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

/** Rows whose sync is due (a retry, a lost kick): the minute sweep's work. An org being moved
 *  is left alone (its rows are picked up where it lives next); each kick's job carries its org,
 *  so the transfer hold keys on it. */
export async function sweepDueSyncRows(): Promise<number> {
  const due = await sweepSkippingMoving((notMoving) =>
    withSystemDb("table-sync-sweep", (db) =>
      db
        .select({
          orgId: dashboardTableSyncLedger.orgId,
          ruleId: dashboardTableSyncLedger.ruleId,
          rowId: dashboardTableSyncLedger.rowId,
        })
        .from(dashboardTableSyncLedger)
        .where(
          and(
            eq(dashboardTableSyncLedger.itemRef, ROW_ENTRY),
            isNotNull(dashboardTableSyncLedger.nextAttemptAt),
            lte(dashboardTableSyncLedger.nextAttemptAt, sql`now()`),
            or(
              isNull(dashboardTableSyncLedger.leaseUntil),
              lt(dashboardTableSyncLedger.leaseUntil, sql`now()`),
            ),
            notMoving(dashboardTableSyncLedger.orgId),
          ),
        )
        .limit(500),
    ),
  )
  for (const d of due) await kickSyncJob(d.orgId, d.ruleId, d.rowId)
  return due.length
}

/** A decided card of a sync item: its row is due now (the job settles it). Event-driven, keyed by
 *  the approval id the ledger holds; never a poll. */
export async function onApprovalUpdated(event: AppEvent): Promise<void> {
  const id = event.entityId
  const orgId = event.orgId
  if (!orgId || typeof id !== "string" || !UUID_RE.test(id)) return
  const rows = await withPrivilegedDb(orgId, "table-sync-approval-kick", async (tx) => {
    const hit = await tx
      .select({ ruleId: dashboardTableSyncLedger.ruleId, rowId: dashboardTableSyncLedger.rowId })
      .from(dashboardTableSyncLedger)
      .where(
        and(eq(dashboardTableSyncLedger.orgId, orgId), eq(dashboardTableSyncLedger.approvalId, id)),
      )
    for (const h of hit) {
      await tx
        .update(dashboardTableSyncLedger)
        .set({ nextAttemptAt: sql`now()` })
        .where(entryKey(orgId, h.ruleId, h.rowId, ROW_ENTRY))
    }
    return hit
  })
  for (const r of rows) await kickSyncJob(orgId, r.ruleId, r.rowId)
}

export async function registerTableSyncJobs(): Promise<void> {
  registerJobWorker<SyncJob>("kernel", SYNC_RUN_JOB, (payload) => runSyncRow(payload), {
    txMode: "session",
  })
  await registerScheduledJob("kernel", SYNC_SWEEP_JOB, "* * * * *", async () => {
    await sweepDueSyncRows()
  })
}

export function registerTableSyncConsumers(): void {
  registerDurableEventConsumer(SYNC_CONSUMER, async ({ event }) => {
    if (event.app !== "kernel" || event.entity !== "dashboard_table_row") return
    try {
      await recordRowDesired(event)
    } catch (err) {
      // A database failure retries the event (the outbox); nothing here talks to an app.
      log.error({ err, orgId: event.orgId, entityId: event.entityId }, "table sync desired failed")
      throw err
    }
  })
  registerDurableEventConsumer(SYNC_APPROVAL_CONSUMER, async ({ event }) => {
    if (
      event.app !== "kernel" ||
      event.entity !== "approval_request" ||
      event.action !== "update"
    ) {
      return
    }
    await onApprovalUpdated(event)
  })
}

export const TableSyncTestAccess = { syncPass, ROW_ENTRY, renewSyncLease }
