// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Table sync rules, what people do with them: the owner saves rules (checked against the table and
// the target, baseline on enable, re-baseline or apply-the-difference on an edit, with a preview of
// what would move), anyone holding the target's scopes applies a row waiting for them, the owner
// confirms or skips a change that moved many rows at once, and every reader of the table reads its
// rows' sync state (the `_sync` cell). The moving half is sync-ledger.ts.

import { randomUUID } from "node:crypto"
import { and, eq, inArray, ne, sql } from "drizzle-orm"
import type { PrivilegedDb, RlsClient } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import { type UserContext, withRlsContext } from "~/db/rls"
import {
  appDocuments,
  approvalRequests,
  dashboardTableSyncLedger,
  dashboardTables,
} from "~/db/schema/kernel"
import { cancelPendingApprovals } from "~/modules/approvals/withdraw-on-events"
import { toolRegistry } from "~/modules/apps/app-registries"
import { executeToolCore } from "~/modules/apps/execute-tool"
import { awaitOrgApps } from "~/modules/apps/init"
import { writeAuditLog } from "~/modules/audit/service"
import type { Column } from "~/modules/dashboards/tables/columns"
import {
  loadTable,
  READ_SCOPE,
  TableError,
  tableCollection,
  WRITE_SCOPE,
} from "~/modules/dashboards/tables/service"
import {
  holdsAll,
  isActiveMember,
  kickSyncJob,
  rowDesired,
  type SyncActor,
  syncTargetOf,
  targetsOf,
} from "~/modules/dashboards/tables/sync-ledger"
import {
  entityLinkProblems,
  isLive,
  MAX_SYNC_RULES,
  ruleColumnProblems,
  ruleMeaning,
  type SyncRule,
  type SyncRuleEditMode,
  splitTool,
  storedSyncRules,
  syncRuleInputSchema,
} from "~/modules/dashboards/tables/sync-rules"
import { hasScope } from "~/modules/permissions/permissions"

const ROW_ENTRY = ""

function ownerOnly(viewer: UserContext, ownerUserId: string | null): void {
  if (ownerUserId !== viewer.userId || !hasScope(WRITE_SCOPE, viewer.scopes)) {
    throw new TableError("forbidden", "only the table's owner changes its sync rules")
  }
}

// ---------------------------------------------------------------------------
// Checking a rule set
// ---------------------------------------------------------------------------

interface Checked {
  table: {
    id: string
    orgId: string
    ownerUserId: string | null
    version: number
    columns: Column[]
  }
  before: SyncRule[]
  rules: SyncRule[]
  /** Rules whose meaning changed (or that were suspended) and stay on: the owner chooses a mode. */
  edited: string[]
  /** Rules turned on (new, or off before): their rows in state now are the baseline. */
  enabled: string[]
  removed: string[]
}

/** Parses, checks and compares a rule set with the table's; refuses with the first problem. */
async function checkRules(
  t: RlsClient,
  viewer: UserContext,
  tableId: string,
  input: unknown[],
): Promise<Checked> {
  const loaded = await loadTable(t, viewer, tableId)
  ownerOnly(viewer, loaded.row.ownerUserId)
  if (loaded.backing) {
    throw new TableError("invalid_request", "a table backed by an app's records takes no sync rule")
  }
  if (!Array.isArray(input) || input.length > MAX_SYNC_RULES) {
    throw new TableError("limit", `a table has at most ${MAX_SYNC_RULES} sync rules`)
  }
  await awaitOrgApps(viewer.orgId)
  const before = storedSyncRules(loaded.row.syncRules)
  const columns = loaded.columns
  const rules: SyncRule[] = []
  const seen = new Set<string>()
  for (const [i, raw] of input.entries()) {
    const parsed = syncRuleInputSchema.safeParse(raw)
    if (!parsed.success) {
      throw new TableError(
        "invalid_request",
        `rule ${i + 1}: ${parsed.error.issues[0]?.path.join(".") ?? ""} ${parsed.error.issues[0]?.message ?? "invalid"}`.trim(),
      )
    }
    const r = parsed.data
    const id = r.id ?? `r${randomUUID().replace(/-/g, "").slice(0, 10)}`
    if (seen.has(id)) throw new TableError("invalid_request", `two rules have the id '${id}'`)
    seen.add(id)
    const target = await syncTargetOf(viewer.orgId, r.target.tool)
    if (!target) {
      throw new TableError(
        "invalid_request",
        `rule '${id}': ${r.target.tool} cannot be a sync target (it must be a gated tool of an app that is on, declaring a sync contract)`,
      )
    }
    const problems = ruleColumnProblems(r, columns, target)
    if (r.target.through) {
      const link = columns.find((c) => c.key === r.target.link)
      const other = link?.linkTo?.table
      if (other) {
        const otherTable = await loadTable(t, viewer, other).catch(() => null)
        const through = otherTable?.columns.find((c) => c.key === r.target.through)
        if (!through)
          problems.push(`target.through: the linked table has no column '${r.target.through}'`)
        else problems.push(...entityLinkProblems("target.through", through, target))
      }
    }
    if (problems.length) throw new TableError("invalid_request", `rule '${id}': ${problems[0]}`)
    // A8: the rule acts within what its author may do.
    if (!holdsAll(viewer.scopes, target.requiredScopes)) {
      throw new TableError(
        "forbidden",
        `rule '${id}': saving it needs ${target.requiredScopes.join(", ")}, which you do not hold`,
      )
    }
    if (r.enabled && target.checkTool) {
      const check = await executeToolCore({
        toolName: `${target.app}:${target.checkTool}`,
        orgId: viewer.orgId,
        actor: viewer,
        params: r.target.location ? { locationId: r.target.location } : {},
        origin: "system",
        callChain: [],
      })
      if ("error" in check) {
        throw new TableError("invalid_request", `rule '${id}': ${check.error.message}`)
      }
    }
    const was = before.find((b) => b.id === id)
    const turnedOn = r.enabled && !was?.enabled
    rules.push({
      id,
      enabled: r.enabled,
      when: r.when,
      qty: r.qty,
      target: r.target,
      authorId: viewer.userId,
      ...(turnedOn
        ? { enabledAt: new Date().toISOString() }
        : was?.enabledAt
          ? { enabledAt: was.enabledAt }
          : {}),
    })
  }
  const edited: string[] = []
  const enabled: string[] = []
  for (const r of rules) {
    const was = before.find((b) => b.id === r.id)
    if (!r.enabled) continue
    if (!was?.enabled) enabled.push(r.id)
    else if (was.suspended || ruleMeaning(was) !== ruleMeaning(r)) edited.push(r.id)
  }
  const removed = before.filter((b) => !rules.some((r) => r.id === b.id)).map((b) => b.id)
  return {
    table: {
      id: loaded.row.id,
      orgId: loaded.row.orgId,
      ownerUserId: loaded.row.ownerUserId,
      version: loaded.row.version,
      columns,
    },
    before,
    rules,
    edited,
    enabled,
    removed,
  }
}

// ---------------------------------------------------------------------------
// The targets a rule may name
// ---------------------------------------------------------------------------

export interface SyncTargetOffer {
  /** `<app>:<tool>`, what a rule's `target.tool` names. */
  tool: string
  app: string
  description: string
  /** The kinds of record a link column may name for it (`product`, ...). */
  links: string[]
  /** It checks the location (or another setting) when a rule is saved. */
  checked: boolean
  /** The caller holds its scopes: saving a rule on it needs them (A8). */
  holdsScopes: boolean
}

/** The tools of the org's enabled apps that declare a sync contract, as a rule may name them. */
export async function listSyncTargets(viewer: UserContext): Promise<SyncTargetOffer[]> {
  if (!hasScope(READ_SCOPE, viewer.scopes)) {
    throw new TableError("forbidden", "reading tables needs the dashboards read scope")
  }
  await awaitOrgApps(viewer.orgId)
  const out: SyncTargetOffer[] = []
  for (const [key, def] of toolRegistry.entriesOf(viewer.orgId)) {
    if (key[0] !== viewer.orgId || !def.syncTarget) continue
    const target = await syncTargetOf(viewer.orgId, `${key[1]}:${key[2]}`)
    if (!target) continue
    out.push({
      tool: target.tool,
      app: target.app,
      description: def.description,
      links: Object.keys(target.links),
      checked: target.checkTool !== null,
      holdsScopes: holdsAll(viewer.scopes, target.requiredScopes),
    })
  }
  return out.sort((a, b) => a.tool.localeCompare(b.tool))
}

// ---------------------------------------------------------------------------
// Preview: what an edit would move
// ---------------------------------------------------------------------------

export interface SyncPreviewRow {
  rowId: string
  applied: { qty: number; defects: number; link: string | null }
  desired: { qty: number; defects: number; link: string | null }
  /** Why the row would apply nothing though in state (an empty quantity or link). */
  blocked?: string
}

export interface SyncPreview {
  ruleId: string
  change: "enable" | "edit" | "disable" | "remove" | "none"
  /** Rows whose applied amounts differ from what they would ask for under the rule as sent:
   *  what "apply the difference" moves; "re-baseline" moves none of them. */
  rows: SyncPreviewRow[]
}

async function allRows(
  tx: PrivilegedDb,
  orgId: string,
  tableId: string,
): Promise<Array<{ rowId: string; cells: Record<string, unknown> }>> {
  const docs = await tx
    .select({ docId: appDocuments.docId, data: appDocuments.data })
    .from(appDocuments)
    .where(
      and(
        eq(appDocuments.orgId, orgId),
        eq(appDocuments.app, "dashboards"),
        eq(appDocuments.collection, tableCollection(tableId)),
      ),
    )
  return docs.map((d) => ({ rowId: d.docId, cells: d.data }))
}

async function appliedByRow(tx: PrivilegedDb, orgId: string, tableId: string, ruleId: string) {
  const entries = await tx
    .select()
    .from(dashboardTableSyncLedger)
    .where(
      and(
        eq(dashboardTableSyncLedger.orgId, orgId),
        eq(dashboardTableSyncLedger.tableId, tableId),
        eq(dashboardTableSyncLedger.ruleId, ruleId),
      ),
    )
  const out = new Map<string, { qty: number; defects: number; link: string | null }>()
  for (const e of entries) {
    const cur = out.get(e.rowId) ?? { qty: 0, defects: 0, link: null }
    cur.qty += e.appliedQty
    cur.defects += e.appliedDefects
    if (e.itemRef === ROW_ENTRY && e.appliedLink && (e.appliedQty || e.appliedDefects)) {
      cur.link = e.appliedLink
    }
    if (e.itemRef !== ROW_ENTRY && (e.appliedQty || e.appliedDefects)) cur.link = e.linkKey
    out.set(e.rowId, cur)
  }
  return out
}

/** For each rule sent: the rows whose applied amounts differ from what they would ask for. */
export async function previewSyncRules(
  viewer: UserContext,
  tableId: string,
  rules: unknown[],
): Promise<SyncPreview[]> {
  const checked = await withRlsContext(viewer, (t) => checkRules(t, viewer, tableId, rules))
  const targets = await targetsOf(viewer.orgId, checked.rules)
  return withPrivilegedDb(viewer.orgId, "table-sync-preview", async (tx) => {
    const rows = await allRows(tx, viewer.orgId, tableId)
    const out: SyncPreview[] = []
    for (const r of checked.rules) {
      const was = checked.before.find((b) => b.id === r.id)
      const change: SyncPreview["change"] = checked.enabled.includes(r.id)
        ? "enable"
        : checked.edited.includes(r.id)
          ? "edit"
          : was?.enabled && !r.enabled
            ? "disable"
            : "none"
      if (change !== "edit" && change !== "enable") {
        out.push({ ruleId: r.id, change, rows: [] })
        continue
      }
      const target = targets.get(r.id)
      if (!target) continue
      const applied = await appliedByRow(tx, viewer.orgId, tableId, r.id)
      const table = { ...checked.table, rules: checked.rules }
      const moving: SyncPreviewRow[] = []
      for (const row of rows) {
        const d = await rowDesired(tx, table, r, target, row.cells)
        const a = applied.get(row.rowId) ?? { qty: 0, defects: 0, link: null }
        const desired = d.blocked
          ? { qty: a.qty, defects: a.defects, link: a.link }
          : { qty: d.qty, defects: d.defects, link: d.link?.key ?? null }
        const same =
          desired.qty === a.qty &&
          desired.defects === a.defects &&
          (desired.qty === 0 || desired.link === a.link)
        if (!same || d.blocked) {
          moving.push({
            rowId: row.rowId,
            applied: a,
            desired,
            ...(d.blocked ? { blocked: d.blocked } : {}),
          })
        }
      }
      out.push({ ruleId: r.id, change, rows: moving })
    }
    for (const id of checked.removed) out.push({ ruleId: id, change: "remove", rows: [] })
    return out
  })
}

// ---------------------------------------------------------------------------
// Saving a rule set
// ---------------------------------------------------------------------------

export interface SetSyncRulesInput {
  ifVersion: number
  rules: unknown[]
  /** For each rule whose meaning changed (or that was suspended): how the ledger follows. */
  modes?: Record<string, SyncRuleEditMode>
}

/**
 * Every check a save makes before it writes (owner, rules, target, scopes, the target's own check,
 * the table's version, a mode for each edited rule): the REST route and the agent's tool both
 * refuse with the same words, and the tool refuses before any approval is staged.
 */
export async function checkSyncRuleSet(
  viewer: UserContext,
  tableId: string,
  input: SetSyncRulesInput,
): Promise<Checked> {
  const checked = await withRlsContext(viewer, (t) => checkRules(t, viewer, tableId, input.rules))
  if (checked.table.version !== input.ifVersion) {
    throw new TableError(
      "version_conflict",
      `the table is at version ${checked.table.version}, not ${input.ifVersion}`,
    )
  }
  const unchosen = checked.edited.filter((id) => !input.modes?.[id])
  if (unchosen.length) {
    throw new TableError(
      "invalid_request",
      `the meaning of rule ${unchosen.map((id) => `'${id}'`).join(", ")} changed: choose "rebaseline" (what was applied stands for the new rule) or "apply_difference" (rows move by the difference; see the preview)`,
    )
  }
  return checked
}

export async function setSyncRules(
  viewer: UserContext,
  tableId: string,
  input: SetSyncRulesInput,
): Promise<{ syncRules: SyncRule[]; version: number }> {
  const checked = await checkSyncRuleSet(viewer, tableId, input)
  const owner: SyncActor = { kind: "person", userId: viewer.userId, agentId: null, changeId: null }
  // The ledger follows FIRST, while the new rule is not live yet: a rule never acts on a row
  // without its baseline.
  const rebase = [
    ...checked.enabled,
    ...checked.edited.filter((id) => input.modes?.[id] === "rebaseline"),
  ]
  const kicks: Array<{ ruleId: string; rowId: string }> = []
  const toCancel: string[] = []
  const targets = await targetsOf(viewer.orgId, checked.rules)
  // ONE transaction: the table row is locked and its version checked again, the ledger follows,
  // and the rules are saved, or none of it happens. A save that fails (a column edited from
  // another tab meanwhile, a crash) never leaves a live rule on a ledger rebuilt for another one.
  const saved = await withPrivilegedDb(viewer.orgId, "table-sync-rules-save", async (tx) => {
    const [locked] = await tx
      .select({ version: dashboardTables.version })
      .from(dashboardTables)
      .where(and(eq(dashboardTables.id, tableId), eq(dashboardTables.orgId, viewer.orgId)))
      .for("update")
    if (!locked || locked.version !== input.ifVersion) {
      throw new TableError(
        "version_conflict",
        `the table changed since (version ${locked?.version ?? "gone"}, not ${input.ifVersion})`,
      )
    }
    const rows = await allRows(tx, viewer.orgId, tableId)
    const table = { ...checked.table, rules: checked.rules }
    for (const id of checked.removed) {
      // Locked first (openCards), so no send or card starts on these entries meanwhile.
      toCancel.push(...(await openCards(tx, viewer.orgId, tableId, id)))
      // A receipt sent and not yet confirmed, or one a person must check, keeps its rule: removing
      // it would forget what may have been applied (and the check has nowhere to land).
      const open = await tx
        .select({ rowId: dashboardTableSyncLedger.rowId })
        .from(dashboardTableSyncLedger)
        .where(
          and(
            eq(dashboardTableSyncLedger.orgId, viewer.orgId),
            eq(dashboardTableSyncLedger.tableId, tableId),
            eq(dashboardTableSyncLedger.ruleId, id),
            inArray(dashboardTableSyncLedger.state, ["in_flight", "unknown"]),
          ),
        )
        .limit(1)
      if (open.length > 0) {
        throw new TableError(
          "conflict",
          `rule '${id}' has a change sent and not yet confirmed, or one to check in the app's history: resolve it (or wait a minute), or turn the rule off instead`,
        )
      }
      await tx
        .delete(dashboardTableSyncLedger)
        .where(
          and(
            eq(dashboardTableSyncLedger.orgId, viewer.orgId),
            eq(dashboardTableSyncLedger.tableId, tableId),
            eq(dashboardTableSyncLedger.ruleId, id),
          ),
        )
    }
    for (const id of rebase) {
      const rule = checked.rules.find((r) => r.id === id) as SyncRule
      const target = targets.get(id)
      if (!target) continue
      toCancel.push(...(await openCards(tx, viewer.orgId, tableId, id)))
      for (const row of rows) {
        const d = await rowDesired(tx, table, rule, target, row.cells)
        await baselineRow(tx, viewer.orgId, tableId, id, row.rowId, d, owner)
      }
    }
    for (const id of checked.edited.filter((x) => input.modes?.[x] === "apply_difference")) {
      const rule = checked.rules.find((r) => r.id === id) as SyncRule
      const target = targets.get(id)
      if (!target) continue
      for (const row of rows) {
        const d = await rowDesired(tx, table, rule, target, row.cells)
        if (await desireRow(tx, viewer.orgId, tableId, id, row.rowId, d, owner)) {
          kicks.push({ ruleId: id, rowId: row.rowId })
        }
      }
    }
    const [row] = await tx
      .update(dashboardTables)
      .set({
        syncRules: checked.rules,
        version: sql`${dashboardTables.version} + 1`,
        updatedBy: viewer.userId,
        updatedAt: sql`now()`,
      })
      .where(and(eq(dashboardTables.id, tableId), eq(dashboardTables.version, input.ifVersion)))
      .returning({ version: dashboardTables.version })
    if (!row) throw new TableError("version_conflict", "the table changed since")
    return row
  })
  // After the commit (the cancel takes its own transaction): a card of a rule that changed.
  await cancelCards(
    viewer.orgId,
    toCancel,
    "Cancelled: the table's sync rule was changed or removed",
  )
  for (const k of kicks) await kickSyncJob(viewer.orgId, k.ruleId, k.rowId)
  return { syncRules: checked.rules, version: saved.version }
}

/** The open cards of a table's rule (of one row, when given): cancelled AFTER the caller's
 *  transaction (the cancel takes its own privileged one). The rule's entries are locked FOR UPDATE
 *  first, for the rest of the caller's transaction: a card that starts running from now on checks
 *  its entry (isLedgerCurrent, FOR SHARE), waits for this commit and finds it gone or re-created
 *  (stale, a no-op). A card already running (`approving`) cannot be stopped: the save is refused
 *  until it has landed and the ledger has recorded it. */
async function openCards(
  tx: PrivilegedDb,
  orgId: string,
  tableId: string,
  ruleId: string,
  rowId?: string,
): Promise<string[]> {
  const open = await tx
    .select({ approvalId: dashboardTableSyncLedger.approvalId })
    .from(dashboardTableSyncLedger)
    .where(
      and(
        eq(dashboardTableSyncLedger.orgId, orgId),
        eq(dashboardTableSyncLedger.tableId, tableId),
        eq(dashboardTableSyncLedger.ruleId, ruleId),
        ...(rowId !== undefined ? [eq(dashboardTableSyncLedger.rowId, rowId)] : []),
      ),
    )
    .for("update")
  const ids = open.map((o) => o.approvalId).filter((x): x is string => typeof x === "string")
  if (ids.length === 0) return ids
  const running = await tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, orgId),
        inArray(approvalRequests.id, ids),
        eq(approvalRequests.status, "approving"),
      ),
    )
    .limit(1)
  if (running.length > 0) {
    throw new TableError(
      "conflict",
      `an approved stock change of rule '${ruleId}' is being applied right now: try again in a minute`,
    )
  }
  return ids
}

async function cancelCards(orgId: string, ids: string[], reason: string): Promise<void> {
  if (ids.length === 0) return
  await cancelPendingApprovals(orgId, ids, {
    reason,
    actor: { actorId: null, actorType: "system" },
  })
}

/** What is applied for the row from now on is what it asks for (D9): no call. */
async function baselineRow(
  tx: PrivilegedDb,
  orgId: string,
  tableId: string,
  ruleId: string,
  rowId: string,
  d: Awaited<ReturnType<typeof rowDesired>>,
  actor: SyncActor,
): Promise<void> {
  const current = await tx
    .select({ state: dashboardTableSyncLedger.state })
    .from(dashboardTableSyncLedger)
    .where(
      and(
        eq(dashboardTableSyncLedger.orgId, orgId),
        eq(dashboardTableSyncLedger.ruleId, ruleId),
        eq(dashboardTableSyncLedger.rowId, rowId),
      ),
    )
    .for("update")
  // A receipt sent and not yet confirmed (or one a person must check) is never forgotten: the
  // row keeps its ledger and moves by the difference later.
  if (current.some((e) => e.state === "in_flight" || e.state === "unknown")) return
  await tx
    .delete(dashboardTableSyncLedger)
    .where(
      and(
        eq(dashboardTableSyncLedger.orgId, orgId),
        eq(dashboardTableSyncLedger.ruleId, ruleId),
        eq(dashboardTableSyncLedger.rowId, rowId),
      ),
    )
  if (!d.inState) return
  const qty = d.blocked ? 0 : d.qty
  const defects = d.blocked ? 0 : d.defects
  await tx.insert(dashboardTableSyncLedger).values({
    orgId,
    tableId,
    ruleId,
    rowId,
    itemRef: ROW_ENTRY,
    linkKey: d.link?.key ?? null,
    desiredQty: qty,
    desiredDefects: defects,
    appliedQty: qty,
    appliedDefects: defects,
    appliedLink: qty || defects ? (d.link?.key ?? null) : null,
    throughKey: d.throughRow ?? null,
    version: 1,
    state: d.blocked ? "blocked" : "baseline",
    note: d.blocked,
    actor,
  })
}

/** Records what the row asks for now (apply the difference): the job moves it. */
async function desireRow(
  tx: PrivilegedDb,
  orgId: string,
  tableId: string,
  ruleId: string,
  rowId: string,
  d: Awaited<ReturnType<typeof rowDesired>>,
  actor: SyncActor,
): Promise<boolean> {
  const [existing] = await tx
    .select()
    .from(dashboardTableSyncLedger)
    .where(
      and(
        eq(dashboardTableSyncLedger.orgId, orgId),
        eq(dashboardTableSyncLedger.ruleId, ruleId),
        eq(dashboardTableSyncLedger.rowId, rowId),
        eq(dashboardTableSyncLedger.itemRef, ROW_ENTRY),
      ),
    )
    .for("update")
  if (!existing && !d.inState) return false
  const values = {
    desiredQty: d.blocked ? (existing?.desiredQty ?? 0) : d.qty,
    desiredDefects: d.blocked ? (existing?.desiredDefects ?? 0) : d.defects,
    linkKey: d.blocked ? (existing?.linkKey ?? null) : (d.link?.key ?? existing?.linkKey ?? null),
    throughKey: d.blocked ? (existing?.throughKey ?? null) : (d.throughRow ?? null),
    state: d.blocked ? ("blocked" as const) : ("pending" as const),
    note: d.blocked,
    actor,
    nextAttemptAt: d.blocked ? null : sql`now()`,
    updatedAt: sql`now()`,
  }
  if (existing) {
    await tx
      .update(dashboardTableSyncLedger)
      .set({ ...values, version: existing.version + 1 })
      .where(eq(dashboardTableSyncLedger.id, existing.id))
  } else {
    await tx
      .insert(dashboardTableSyncLedger)
      .values({ orgId, tableId, ruleId, rowId, itemRef: ROW_ENTRY, version: 1, ...values })
  }
  return !d.blocked
}

// ---------------------------------------------------------------------------
// Apply (a row waiting for someone holding the scopes) and bulk confirmation
// ---------------------------------------------------------------------------

/** Applies a row's sync that waits for someone holding the target's scopes: runs as the caller. */
export async function applyWaitingSync(
  viewer: UserContext,
  tableId: string,
  ruleId: string,
  rowId: string,
): Promise<{ queued: true }> {
  const rule = await withRlsContext(viewer, async (t) => {
    const loaded = await loadTable(t, viewer, tableId)
    return storedSyncRules(loaded.row.syncRules).find((r) => r.id === ruleId) ?? null
  })
  if (!rule || !isLive(rule)) throw new TableError("not_found", "no such live sync rule")
  await awaitOrgApps(viewer.orgId)
  const target = await syncTargetOf(viewer.orgId, rule.target.tool)
  if (!target) throw new TableError("invalid_request", `${rule.target.tool} is not available`)
  if (
    !holdsAll(viewer.scopes, target.requiredScopes) ||
    !(await isActiveMember(viewer.orgId, viewer.userId))
  ) {
    throw new TableError("forbidden", `applying it needs ${target.requiredScopes.join(", ")}`)
  }
  const actor: SyncActor = { kind: "person", userId: viewer.userId, agentId: null, changeId: null }
  const moved = await withPrivilegedDb(viewer.orgId, "table-sync-apply", async (tx) => {
    const entries = await tx
      .select()
      .from(dashboardTableSyncLedger)
      .where(
        and(
          eq(dashboardTableSyncLedger.orgId, viewer.orgId),
          eq(dashboardTableSyncLedger.tableId, tableId),
          eq(dashboardTableSyncLedger.ruleId, ruleId),
          eq(dashboardTableSyncLedger.rowId, rowId),
        ),
      )
      .for("update")
    const waiting = entries.filter((e) => e.state === "waiting_scope")
    if (waiting.length === 0) return false
    await tx
      .update(dashboardTableSyncLedger)
      .set({ state: "pending", note: null })
      .where(
        inArray(
          dashboardTableSyncLedger.id,
          waiting.map((e) => e.id),
        ),
      )
    await tx
      .update(dashboardTableSyncLedger)
      .set({ actor, nextAttemptAt: sql`now()` })
      .where(
        and(
          eq(dashboardTableSyncLedger.orgId, viewer.orgId),
          eq(dashboardTableSyncLedger.ruleId, ruleId),
          eq(dashboardTableSyncLedger.rowId, rowId),
          eq(dashboardTableSyncLedger.itemRef, ROW_ENTRY),
        ),
      )
    return true
  })
  if (!moved) throw new TableError("conflict", "nothing of this row waits for an Apply")
  await kickSyncJob(viewer.orgId, ruleId, rowId)
  return { queued: true }
}

/**
 * A person settles a receipt whose outcome is `unknown` (A1): after checking the app's own history,
 * the table's owner (or anyone holding the target's scopes) says whether it was applied. "applied"
 * records what the stored request carried; "not_applied" forgets the request, and the row moves by
 * the difference again with a fresh request. Audited with who said so.
 */
export async function resolveUnknownSync(
  viewer: UserContext,
  tableId: string,
  input: { ruleId: string; rowId: string; itemRef?: string; outcome: "applied" | "not_applied" },
): Promise<{ resolved: number }> {
  const loaded = await withRlsContext(viewer, (t) => loadTable(t, viewer, tableId))
  const rule = storedSyncRules(loaded.row.syncRules).find((r) => r.id === input.ruleId) ?? null
  if (!rule) throw new TableError("not_found", "no such sync rule")
  await awaitOrgApps(viewer.orgId)
  const target = await syncTargetOf(viewer.orgId, rule.target.tool)
  const isOwner = loaded.row.ownerUserId === viewer.userId
  const holds = target ? holdsAll(viewer.scopes, target.requiredScopes) : false
  if ((!isOwner && !holds) || !(await isActiveMember(viewer.orgId, viewer.userId))) {
    throw new TableError(
      "forbidden",
      "only the table's owner, or someone holding the target's access, settles an unknown receipt",
    )
  }
  const resolved = await withPrivilegedDb(viewer.orgId, "table-sync-resolve", async (tx) => {
    const unknown = await tx
      .select()
      .from(dashboardTableSyncLedger)
      .where(
        and(
          eq(dashboardTableSyncLedger.orgId, viewer.orgId),
          eq(dashboardTableSyncLedger.tableId, tableId),
          eq(dashboardTableSyncLedger.ruleId, input.ruleId),
          eq(dashboardTableSyncLedger.rowId, input.rowId),
          eq(dashboardTableSyncLedger.state, "unknown"),
          // Items only: the row entry's state merely mirrors its items'.
          ne(dashboardTableSyncLedger.itemRef, ROW_ENTRY),
          ...(input.itemRef !== undefined
            ? [eq(dashboardTableSyncLedger.itemRef, input.itemRef)]
            : []),
        ),
      )
      .for("update")
    for (const e of unknown) {
      const req = e.persistedRequest as { delta?: unknown; defects?: unknown } | null
      const delta = typeof req?.delta === "number" ? req.delta : null
      const defects = typeof req?.defects === "number" ? req.defects : 0
      if (input.outcome === "applied" && delta === null) {
        throw new TableError(
          "conflict",
          "what this receipt carried was not recorded: check the app's history and say it was not applied, then correct the stock in the app if it was",
        )
      }
      await tx
        .update(dashboardTableSyncLedger)
        .set({
          ...(input.outcome === "applied"
            ? {
                appliedQty: sql`${dashboardTableSyncLedger.appliedQty} + ${delta ?? 0}`,
                appliedDefects: sql`${dashboardTableSyncLedger.appliedDefects} + ${defects}`,
              }
            : {}),
          persistedRequest: null,
          approvalId: null,
          state: "pending",
          attempts: 0,
          note: null,
          nextAttemptAt: null,
          updatedAt: sql`now()`,
        })
        .where(eq(dashboardTableSyncLedger.id, e.id))
      await writeAuditLog(tx, {
        orgId: viewer.orgId,
        actorId: viewer.userId,
        actorType: "user",
        app: "kernel",
        entityType: "dashboard_table_row",
        entityId: input.rowId,
        action: "dashboard_table_sync:resolved",
        metadata: {
          tableId,
          ruleId: input.ruleId,
          itemRef: e.itemRef,
          outcome: input.outcome,
          delta: input.outcome === "applied" ? delta : 0,
          defects: input.outcome === "applied" ? defects : 0,
        },
      })
    }
    if (unknown.length) {
      await tx
        .update(dashboardTableSyncLedger)
        .set({ nextAttemptAt: sql`now()` })
        .where(
          and(
            eq(dashboardTableSyncLedger.orgId, viewer.orgId),
            eq(dashboardTableSyncLedger.ruleId, input.ruleId),
            eq(dashboardTableSyncLedger.rowId, input.rowId),
            eq(dashboardTableSyncLedger.itemRef, ROW_ENTRY),
          ),
        )
    }
    return unknown.length
  })
  if (resolved === 0) throw new TableError("conflict", "nothing of this row is unknown")
  await kickSyncJob(viewer.orgId, input.ruleId, input.rowId)
  return { resolved }
}

/**
 * The owner's answer to a change that moved many rows at once (A7): `apply` lets each row move,
 * `skip` takes what the rows ask for now as applied (nothing is sent).
 */
export async function confirmSyncChangeSet(
  viewer: UserContext,
  tableId: string,
  changeSet: string,
  decision: "apply" | "skip",
): Promise<{ rows: number }> {
  const table = await withRlsContext(viewer, async (t) => {
    const loaded = await loadTable(t, viewer, tableId)
    ownerOnly(viewer, loaded.row.ownerUserId)
    return loaded
  })
  const owner: SyncActor = { kind: "person", userId: viewer.userId, agentId: null, changeId: null }
  const toCancel: string[] = []
  const confirmTargets = await targetsOf(viewer.orgId, storedSyncRules(table.row.syncRules))
  const held = await withPrivilegedDb(viewer.orgId, "table-sync-confirm", async (tx) => {
    const rows = await tx
      .select()
      .from(dashboardTableSyncLedger)
      .where(
        and(
          eq(dashboardTableSyncLedger.orgId, viewer.orgId),
          eq(dashboardTableSyncLedger.tableId, tableId),
          eq(dashboardTableSyncLedger.itemRef, ROW_ENTRY),
          eq(dashboardTableSyncLedger.state, "waiting_confirmation"),
          eq(dashboardTableSyncLedger.changeSet, changeSet),
        ),
      )
      .for("update")
    if (decision === "apply") {
      if (rows.length) {
        await tx
          .update(dashboardTableSyncLedger)
          .set({ state: "pending", note: null, nextAttemptAt: sql`now()` })
          .where(
            inArray(
              dashboardTableSyncLedger.id,
              rows.map((r) => r.id),
            ),
          )
      }
      return rows
    }
    const cells = new Map((await allRows(tx, viewer.orgId, tableId)).map((r) => [r.rowId, r.cells]))
    const rules = storedSyncRules(table.row.syncRules)
    const forSync = {
      id: tableId,
      orgId: viewer.orgId,
      ownerUserId: table.row.ownerUserId,
      columns: table.columns,
      rules,
    }
    for (const r of rows) {
      const rule = rules.find((x) => x.id === r.ruleId)
      const target = rule ? (confirmTargets.get(rule.id) ?? null) : null
      if (!rule || !target) continue
      toCancel.push(...(await openCards(tx, viewer.orgId, tableId, r.ruleId, r.rowId)))
      const d = await rowDesired(tx, forSync, rule, target, cells.get(r.rowId) ?? null)
      await baselineRow(tx, viewer.orgId, tableId, r.ruleId, r.rowId, d, owner)
    }
    return []
  })
  await cancelCards(viewer.orgId, toCancel, "Cancelled: the table's owner skipped this change")
  for (const r of held) await kickSyncJob(viewer.orgId, r.ruleId, r.rowId)
  return { rows: decision === "apply" ? held.length : 0 }
}

// ---------------------------------------------------------------------------
// The `_sync` cell: a row's sync state, read with the row (A9)
// ---------------------------------------------------------------------------

export interface SyncCell {
  ruleId: string
  state: string
  applied: number
  appliedDefects: number
  desired: number
  desiredDefects: number
  note: string | null
  /** The bulk change the row waits on (its owner confirms or skips it). */
  changeSet?: string
}

/** What a reader without the target's access reads for a state whose note is the app's own. */
const GENERIC_NOTE: Record<string, string> = {
  pending: "waiting to be applied",
  in_flight: "being applied",
  waiting_scope: "waiting for someone with access to the app to apply it",
  waiting_approval: "waiting for approval",
  refused: "refused",
  error: "not applied; the table's owner was told",
  unknown: "to check in the app's history; the table's owner was told",
}

/** The rows' sync state under the reader's RLS (a reader of the table reads it, nobody else). */
export async function readSyncCells(
  t: RlsClient,
  orgId: string,
  tableId: string,
  rowIds: string[],
  rules: SyncRule[],
  reader?: { userId: string; scopes: readonly string[]; ownerUserId: string | null },
): Promise<Map<string, SyncCell[]>> {
  const out = new Map<string, SyncCell[]>()
  if (rowIds.length === 0 || rules.length === 0) return out
  // The app's own words (its errors name items, locations and its messages) reach only the
  // table's owner and the readers holding the target's access; the other readers of the table
  // read what state the row is in.
  const detailed = new Map(
    rules.map((r) => {
      const { app, name } = splitTool(r.target.tool)
      const required = toolRegistry.get([orgId, app, name])?.requiredScopes ?? []
      return [
        r.id,
        !reader ||
          reader.userId === reader.ownerUserId ||
          (required.length > 0 && holdsAll(reader.scopes, required)),
      ] as const
    }),
  )
  const entries = await t
    .select()
    .from(dashboardTableSyncLedger)
    .where(
      and(
        eq(dashboardTableSyncLedger.orgId, orgId),
        eq(dashboardTableSyncLedger.tableId, tableId),
        inArray(dashboardTableSyncLedger.rowId, rowIds),
      ),
    )
  for (const rule of rules) {
    for (const rowId of rowIds) {
      const mine = entries.filter((e) => e.ruleId === rule.id && e.rowId === rowId)
      const row = mine.find((e) => e.itemRef === ROW_ENTRY)
      if (!row) continue
      const items = mine.filter((e) => e.itemRef !== ROW_ENTRY)
      const itemNote = items.find((i) => i.note)?.note ?? null
      const cell: SyncCell = {
        ruleId: rule.id,
        state: rule.suspended ? "suspended" : row.state,
        applied: row.appliedQty + items.reduce((n, i) => n + i.appliedQty, 0),
        appliedDefects: row.appliedDefects + items.reduce((n, i) => n + i.appliedDefects, 0),
        desired: row.desiredQty,
        desiredDefects: row.desiredDefects,
        note: rule.suspended
          ? `rule suspended: ${rule.suspended.reason}`
          : detailed.get(rule.id) || !(row.state in GENERIC_NOTE)
            ? (row.note ?? itemNote)
            : (GENERIC_NOTE[row.state] ?? null),
        ...(row.state === "waiting_confirmation" && row.changeSet
          ? { changeSet: row.changeSet }
          : {}),
      }
      const list = out.get(rowId) ?? []
      list.push(cell)
      out.set(rowId, list)
    }
  }
  return out
}
