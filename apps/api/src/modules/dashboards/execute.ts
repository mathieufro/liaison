// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Running one dashboard block for the person VIEWING it: their scopes, their
// dimension grants, their RLS. Never the author's: a viewer who may not call a
// block's tool sees `no_access` for that block, and the other blocks render.
//
// A tool source runs through the tool core with origin "dashboard" on a
// READ-ONLY run (execute-tool.ts): a call that would need an approval is
// refused (`not_allowed`), never parked, and the sandbox bridge refuses every
// write, so a manifest that marks a writing tool readOnly gets nothing out of a
// view. Its eligibility (sources.ts) is checked again here, before every run.
// ctx.fetch stays callable on a read-only run (the bridge's known bound): an
// app's outbound POST is not stopped by this layer.
//
// A store source reads a declared, agent-readable collection under the
// viewer's RLS, with the declared read scope.
//
// Date tokens in a source's params ({{today-30d}}, relative-dates.ts) are resolved first, in
// the org's timezone (kernel.organizations.timezone; UTC when unset or not a valid zone), so
// eligibility, the cache key (service.ts) and the tool call all see the dates of this run.
//
// A source is read on its own (runSource) and mapped apart (transform.ts), so a dataset
// shared by several blocks is read once and mapped per block (service.ts).
//
// Every run writes one audit row (`dashboard.block_run`) naming the dashboard
// and the block (or the dataset, or the filter whose options it lists).

import { APP_DISABLED_CODE } from "@liaison/shared"
import { and, eq, inArray } from "drizzle-orm"
import { withPrivilegedDb } from "~/db/privileged"
import { type UserContext, withRlsContext } from "~/db/rls"
import { users } from "~/db/schema/kernel"
import { rootLogger } from "~/lib/logger"
import { READ_ONLY_RUN_BLOCKED_CODE } from "~/modules/agent/runtime/read-only-run"
import {
  currentRunContext,
  type RunContext,
  runContextStore,
} from "~/modules/agent/runtime/run-context"
import { DASHBOARD_NOT_ALLOWED_CODE, executeToolCore } from "~/modules/apps/execute-tool"
import { writeAuditLog } from "~/modules/audit/service"
import type { ResolvedWhere } from "~/modules/dashboards/filters"
import { dashboardTimezone } from "~/modules/dashboards/org-timezone"
import {
  DateTokenError,
  type DayWindow,
  dayIn,
  hasDateTokens,
  resolveDateTokens,
} from "~/modules/dashboards/relative-dates"
import {
  checkStoreSource,
  checkTableSource,
  checkToolSource,
  type SourceRefusalCode,
} from "~/modules/dashboards/sources"
import {
  type BlockSource,
  blockSourceOf,
  calcDatasets,
  type DashboardBlock,
  type DashboardSpec,
  layerBlocks,
  MAX_SOURCE_ROWS,
  type StoreSource,
  sourceValue,
  type TableSource,
  type ToolSource,
  type WhereClause,
  withSourceValue,
} from "~/modules/dashboards/spec"
import {
  allColumns,
  loadTable,
  readAllRows,
  rowsOf,
  SYNC_CELL,
  TableError,
} from "~/modules/dashboards/tables/service"
import { storedSyncRules } from "~/modules/dashboards/tables/sync-rules"
import {
  type BlockData,
  extractRows,
  mergeLayers,
  TransformError,
  transformBlock,
  unfenceSourceResult,
} from "~/modules/dashboards/transform"
import { DataStoreError, queryDocuments, type Where } from "~/modules/data-store/service"

const log = rootLogger.child({ module: "dashboards-execute" })

/** Pages a tool source is read for, when it answers with a cursor. */
export const MAX_SOURCE_PAGES = 10

export type BlockErrorCode = SourceRefusalCode | "source_failed" | "invalid_map" | "rate_limited"

export type BlockOutcome =
  | { ok: true; data: BlockData }
  | { ok: false; error: BlockErrorCode; message: string }

export interface BlockRunContext {
  viewer: UserContext
  /** The saved dashboard, or null for a preview. */
  dashboardId: string | null
  /**
   * The dashboard range this run reads (a block that follows it): its {{range.*}} tokens
   * become these days, and a metric's sparkline is filled over them.
   */
  range?: DayWindow | null
  /** The conversation a preview runs in: a source's outside text marks it, as a direct read would. */
  threadId?: string
  signal?: AbortSignal
}

const fail = (error: BlockErrorCode, message: string): BlockOutcome => ({
  ok: false,
  error,
  message,
})

/** The viewer's request ended mid-read: nothing to show, and nothing worth caching. */
const cancelled = (): BlockOutcome => fail("source_failed", "the read was cancelled")

/** The run frame a block's source runs in: read-only, and the calling turn's own when there is one. */
function readOnlyFrame(runId: string): RunContext {
  const parent = currentRunContext()
  if (parent) return { ...parent, readOnlyTools: true }
  return { runId, parentRunId: null, rootRunId: runId, nestingDepth: 0, readOnlyTools: true }
}

function errorCodeFor(code: string): BlockErrorCode {
  if (code === "forbidden") return "no_access"
  if (code === "tool_not_found") return "unknown_tool"
  if (
    code === DASHBOARD_NOT_ALLOWED_CODE ||
    code === READ_ONLY_RUN_BLOCKED_CODE ||
    code === APP_DISABLED_CODE
  ) {
    return "not_allowed"
  }
  return "source_failed"
}

function nextCursorOf(result: unknown): string | null {
  if (!result || typeof result !== "object" || Array.isArray(result)) return null
  const r = result as Record<string, unknown>
  const c = r.nextCursor ?? r.next_cursor
  return typeof c === "string" && c !== "" ? c : null
}

/**
 * Whether a tool's page says it holds only part of what matched, without a cursor to read the
 * rest: `truncated`, `hasMore` or `has_more` set to true (a capped list, a page with no way on).
 */
export function pageSaysPartial(result: unknown): boolean {
  if (!result || typeof result !== "object" || Array.isArray(result)) return false
  const r = result as Record<string, unknown>
  return r.truncated === true || r.hasMore === true || r.has_more === true
}

async function readToolSource(source: ToolSource, ctx: BlockRunContext, runId: string) {
  const viewer = ctx.viewer
  const check = await checkToolSource(viewer.orgId, source.tool, viewer)
  if (!check.ok) return { outcome: fail(check.code, check.message) }
  const frame = readOnlyFrame(runId)
  // The calling turn read what this source reads (a preview in a conversation).
  currentRunContext()?.turnScopeAccumulator?.record(check.tool)

  const rows: Record<string, unknown>[] = []
  let cursor: string | null = null
  const seen = new Set<string>()
  // Why the rows read are only part of what the tool holds (null: all of them): a cursor left
  // when the page or row bound ran out, a cursor answered twice, a page that says it was cut.
  let partial: string | null = null
  for (let page = 0; page < MAX_SOURCE_PAGES; page++) {
    // A viewer who left (tab closed, request timed out) stops the paging at the next page.
    if (ctx.signal?.aborted) return { outcome: cancelled() }
    const params = cursor ? { ...source.params, cursor } : source.params
    const envelope = await runContextStore.run(frame, () =>
      executeToolCore({
        toolName: source.tool,
        orgId: viewer.orgId,
        actor: viewer,
        params,
        origin: "dashboard",
        readOnlyRun: true,
        ...(ctx.threadId ? { threadId: ctx.threadId } : {}),
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      }),
    )
    if ("error" in envelope) {
      const code = errorCodeFor(envelope.error.code)
      if (code === "source_failed") {
        log.warn(
          {
            tool: source.tool,
            code: envelope.error.code,
            message: envelope.error.message,
            dashboardId: ctx.dashboardId,
          },
          "dashboard block source failed",
        )
      }
      return { outcome: fail(code, envelope.error.message) }
    }
    if ("blocked" in envelope) {
      return {
        outcome: fail(
          "not_allowed",
          `${source.tool} needs an approval and cannot run on a dashboard`,
        ),
      }
    }
    const result = unfenceSourceResult(envelope.data)
    const { rows: pageRows } = extractRows(result, source.rowsPath)
    // The first page decides the shape: one object (a metric's totals) is the result itself.
    // A later page without a row list ends the paging and keeps the rows already read.
    if (!pageRows) {
      if (page === 0) return { result }
      partial = `page ${page + 1} held no list of rows`
      break
    }
    rows.push(...pageRows)
    cursor = nextCursorOf(result)
    if (pageSaysPartial(result) && !cursor) {
      partial = "it says its list was cut"
      break
    }
    if (!cursor) break
    if (seen.has(cursor)) {
      partial = "it answered the same page twice"
      break
    }
    if (rows.length >= MAX_SOURCE_ROWS) {
      partial = `more than ${MAX_SOURCE_ROWS} rows`
      break
    }
    if (page === MAX_SOURCE_PAGES - 1) partial = `more than ${MAX_SOURCE_PAGES} pages`
    seen.add(cursor)
  }
  return { result: rows, paged: true, partial }
}

async function readStoreSource(source: StoreSource, ctx: BlockRunContext) {
  const viewer = ctx.viewer
  const check = await checkStoreSource(viewer.orgId, source.app, source.collection, viewer)
  if (!check.ok) return { outcome: fail(check.code, check.message) }
  currentRunContext()?.turnScopeAccumulator?.recordInjected([check.declared.readScope])
  const caller = { orgId: viewer.orgId, app: source.app, userId: viewer.userId }
  const rows: Record<string, unknown>[] = []
  try {
    let cursor: string | undefined = (source.query as { cursor?: string }).cursor
    for (let page = 0; page < MAX_SOURCE_PAGES; page++) {
      if (ctx.signal?.aborted) return { outcome: cancelled() }
      const query = { ...source.query, ...(cursor ? { cursor } : {}) }
      const res = await withRlsContext(viewer, (tx) =>
        queryDocuments(tx, caller, source.collection, query),
      )
      for (const doc of res.items) rows.push({ ...doc.data, id: doc.id, updated_at: doc.updatedAt })
      if (!res.nextCursor || rows.length >= MAX_SOURCE_ROWS) break
      cursor = res.nextCursor
    }
  } catch (err) {
    if (err instanceof DataStoreError)
      return { outcome: fail("source_failed", `${err.code}: ${err.message}`) }
    throw err
  }
  return { result: rows }
}

/**
 * A dashboard table's rows as a source (A11): at most MAX_SOURCE_ROWS, read under the viewer's
 * RLS, `totalRows` past the cut when more matched (the block says it is truncated). Each row is
 * its visible cells plus `id`, `updated_at` and `updated_by` (who changed it last); a link cell
 * reads as its label, a person as their name and a multi choice as its choices joined, so a chart
 * groups and shows them as people read them. A months cell stays its map {"YYYY-MM": number}:
 * a block maps one month as `<key>.<YYYY-MM>`; a rollup is its number, or that map by month. A
 * rollup and a link to another table's rows read that table as the viewer (tables/rollup.ts).
 */
async function readTableSource(source: TableSource, ctx: BlockRunContext) {
  const viewer = ctx.viewer
  const check = await checkTableSource(viewer.orgId, source.table, viewer)
  if (!check.ok) return { outcome: fail(check.code, check.message) }
  try {
    const read = await withRlsContext(viewer, async (tx) => {
      const loaded = await loadTable(tx, viewer, source.table)
      const where = Object.keys(source.where ?? {}).length ? (source.where as Where) : undefined
      const { docs, truncated } = await readAllRows(tx, viewer, loaded, {
        ...(where ? { where } : {}),
        max: MAX_SOURCE_ROWS,
      })
      const columns = allColumns(loaded)
      // Row links and rollup columns read their other table in this transaction, as the viewer.
      const { applyTableLinks } = await import("~/modules/dashboards/tables/rollup")
      const { rows, notes: linkNotes } = await applyTableLinks(
        tx,
        viewer,
        source.table,
        columns,
        await rowsOf(tx, viewer, loaded, docs),
      )
      const people = new Set<string>()
      for (const col of columns) {
        if (col.type !== "person") continue
        for (const r of rows)
          if (typeof r.cells[col.key] === "string") people.add(r.cells[col.key] as string)
      }
      const names = people.size
        ? new Map(
            (
              await tx
                .select({ id: users.id, name: users.name })
                .from(users)
                .where(and(eq(users.orgId, viewer.orgId), inArray(users.id, [...people])))
            ).map((u) => [u.id, u.name]),
          )
        : new Map<string, string>()
      // The read-only `_sync` cell (a sync rule's state for each row), read as the viewer like the
      // grid reads it: a table block shows each row's stock state and, to a viewer holding the
      // target's access, the Apply a waiting row offers.
      const rules = storedSyncRules(loaded.row.syncRules)
      // Loaded on use, as the grid's read does (service.ts listRows): sync-api reaches the tool
      // runner, which this module must not pull in at load.
      const readSyncCells =
        rules.length && rows.length
          ? (await import("~/modules/dashboards/tables/sync-api")).readSyncCells
          : null
      const syncByRow = readSyncCells
        ? await readSyncCells(
            tx,
            viewer.orgId,
            source.table,
            rows.map((r) => r.id),
            rules,
            { userId: viewer.userId, scopes: viewer.scopes, ownerUserId: loaded.row.ownerUserId },
          )
        : null
      const syncTable: SourceSyncTable | null = syncByRow
        ? {
            tableId: source.table,
            isOwner: loaded.row.ownerUserId === viewer.userId,
            tools: Object.fromEntries(rules.map((r) => [r.id, r.target.tool])),
          }
        : null
      return { rows, columns, names, truncated, linkNotes, syncByRow, syncTable }
    })
    // A lookup column runs its app's tool as the viewer, after the table's own transaction; the
    // formula columns are computed after it.
    const { applyComputedColumns } = await import("~/modules/dashboards/tables/computed")
    const { columns, names, truncated } = read
    // A formula reading a rollup the viewer cannot read stays empty, as in the grid.
    const computed = await applyComputedColumns(viewer, source.table, columns, read.rows, {
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      failed: read.linkNotes,
    })
    const { rows } = computed
    // Why a column or a single cell is empty on this read, as the grid says it: a table block
    // shows the same notes instead of an empty cell that reads as nothing.
    const columnNotes = { ...read.linkNotes, ...computed.notes }
    const flat = rows.map((r) => {
      const out: Record<string, unknown> = {}
      for (const col of columns) {
        const v = r.cells[col.key]
        if (v === undefined) continue
        if (col.type === "link" && v && typeof v === "object") {
          out[col.key] = (v as { label?: unknown }).label ?? null
        } else if (col.type === "person" && typeof v === "string") {
          out[col.key] = names.get(v) ?? v
        } else if (col.type === "choices" && Array.isArray(v)) {
          out[col.key] = v.join(", ")
        } else out[col.key] = v
      }
      const sync = read.syncByRow?.get(r.id)
      return {
        ...out,
        id: r.id,
        updated_at: r.updatedAt,
        updated_by: r.updatedBy.label,
        ...(sync ? { [SYNC_CELL]: sync } : {}),
      }
    })
    return {
      result: flat,
      totalRows: truncated ? MAX_SOURCE_ROWS + 1 : flat.length,
      fieldLabels: Object.fromEntries(columns.map((c) => [c.key, c.label])),
      ...(Object.keys(columnNotes).length ? { columnNotes } : {}),
      ...(Object.keys(computed.cellNotes).length ? { cellNotes: computed.cellNotes } : {}),
      ...(read.syncTable ? { syncTable: read.syncTable } : {}),
    }
  } catch (err) {
    if (err instanceof TableError) {
      return {
        outcome: fail(err.code === "not_found" ? "no_access" : "source_failed", err.message),
      }
    }
    throw err
  }
}

/** What a source run is for, as its audit row names it. */
export type RunTarget =
  | { blockId: string }
  | { datasetId: string }
  | { filterId: string }
  /** A dashboard table's lookup column (tables/lookup.ts): its read, as the reader. */
  | { tableId: string; lookupColumn: string }

function sourceLabel(source: BlockSource): string {
  if (source.kind === "tool") return source.tool
  return source.kind === "store"
    ? `store:${source.app}/${source.collection}`
    : `table:${source.table}`
}

async function auditRun(
  ctx: BlockRunContext,
  target: RunTarget,
  source: BlockSource,
  outcome: { ok: true } | { ok: false; error: BlockErrorCode },
) {
  const lookup = "lookupColumn" in target
  try {
    await withPrivilegedDb(ctx.viewer.orgId, "dashboard-block-audit", (tx) =>
      writeAuditLog(tx, {
        orgId: ctx.viewer.orgId,
        actorId: ctx.viewer.userId,
        actorType: "user",
        app: "kernel",
        ...(lookup
          ? { entityType: "dashboard_table", entityId: target.tableId }
          : {
              entityType: "dashboard",
              ...(ctx.dashboardId ? { entityId: ctx.dashboardId } : {}),
            }),
        action: lookup
          ? "dashboard_table.lookup_run"
          : ctx.dashboardId
            ? "dashboard.block_run"
            : "dashboard.block_preview",
        metadata: {
          dashboardId: ctx.dashboardId,
          ...target,
          source: sourceLabel(source),
          outcome: outcome.ok ? "ok" : outcome.error,
        },
      }),
    )
  } catch (err) {
    log.error({ err, dashboardId: ctx.dashboardId, ...target }, "dashboard block audit row failed")
  }
}

/** The zone a block's date tokens resolve in (org-timezone.ts): kept exported from here. */
export { dashboardTimezone }

/**
 * `source` with its date tokens replaced by the dates of `now` in the org's timezone, its range
 * tokens by `range`. A source without tokens is returned as it is (no lookup). Filter tokens
 * must be resolved first (filters.ts). Throws DateTokenError on an unknown token, or a range
 * token without a range.
 */
export async function resolveSourceDates<S extends BlockSource>(
  source: S,
  orgId: string,
  now: Date = new Date(),
  range: DayWindow | null = null,
): Promise<S> {
  const value = sourceValue(source)
  if (!hasDateTokens(value)) return source
  const resolved = resolveDateTokens(value, {
    timeZone: await dashboardTimezone(orgId),
    now,
    range,
  })
  return withSourceValue(source, resolved)
}

/** A source's rows as read: at most MAX_SOURCE_ROWS, or the one object it answered. */
export interface SourceRows {
  rows: Record<string, unknown>[] | null
  /** The result itself when it holds no rows (a metric reads a path into it); else null. */
  object: unknown
  /** Rows the source returned, before the cut. */
  totalRows: number
  /**
   * Why the rows are only part of what the source holds (more pages than read, a list the tool
   * says it cut, rows past MAX_SOURCE_ROWS); absent when they are all of it.
   */
  partial?: string
  /**
   * The fields the source's rows carried before the cache kept only what the dashboard reads
   * (names only): what a person can add a filter on.
   */
  fieldNames?: string[]
  /** A dashboard table's column labels by key: a series drawn from a column is named by it. */
  fieldLabels?: Record<string, string>
  /** A dashboard table's notes by column key: why the column is empty on this read. */
  columnNotes?: Record<string, string>
  /** A dashboard table's notes by row id, then column key: why one cell is empty ("no match"). */
  cellNotes?: Record<string, Record<string, string>>
  /** A dashboard table with sync rules: what its rows' `_sync` cells belong to. */
  syncTable?: SourceSyncTable
}

/** The table a source's `_sync` cells come from, the reader's standing, each rule's target tool. */
export interface SourceSyncTable {
  tableId: string
  isOwner: boolean
  tools: Record<string, string>
}

export type SourceOutcome =
  | { ok: true; read: SourceRows }
  | { ok: false; error: BlockErrorCode; message: string }

/** Why a read's rows are only part of the source's, as SourceRows says it; nothing when whole. */
function partialOf(read: object, returned: number): { partial?: string } {
  if ("partial" in read && typeof read.partial === "string") return { partial: read.partial }
  const total = "totalRows" in read && typeof read.totalRows === "number" ? read.totalRows : 0
  if (returned > MAX_SOURCE_ROWS || total > MAX_SOURCE_ROWS) {
    return { partial: `more than ${MAX_SOURCE_ROWS} rows` }
  }
  return {}
}

/**
 * Reads one source (its tokens resolved) as the viewer: one run, one audit row. The rows are
 * found as the map would find them (rowsPath, a list field), cut to MAX_SOURCE_ROWS.
 */
export async function runSource(
  source: BlockSource,
  ctx: BlockRunContext,
  target: RunTarget,
): Promise<SourceOutcome> {
  let outcome: SourceOutcome
  try {
    const name =
      "blockId" in target
        ? target.blockId
        : "datasetId" in target
          ? `ds-${target.datasetId}`
          : "filterId" in target
            ? `filter-${target.filterId}`
            : `lookup-${target.lookupColumn}`
    const runId =
      "lookupColumn" in target
        ? `table:${target.tableId}:${name}`
        : `dashboard:${ctx.dashboardId ?? "preview"}:${name}`
    const read =
      source.kind === "tool"
        ? await readToolSource(source, ctx, runId)
        : source.kind === "store"
          ? await readStoreSource(source, ctx)
          : await readTableSource(source, ctx)
    if ("outcome" in read && read.outcome) {
      outcome = read.outcome as SourceOutcome
    } else {
      const paged = "paged" in read && read.paged === true
      const rowsPath = source.kind === "tool" && !paged ? source.rowsPath : undefined
      const { rows, object } = extractRows(read.result, rowsPath)
      outcome = {
        ok: true,
        read: rows
          ? {
              rows: rows.slice(0, MAX_SOURCE_ROWS),
              object: null,
              totalRows:
                "totalRows" in read && typeof read.totalRows === "number"
                  ? read.totalRows
                  : rows.length,
              ...("fieldLabels" in read && read.fieldLabels
                ? { fieldLabels: read.fieldLabels }
                : {}),
              ...("columnNotes" in read && read.columnNotes
                ? { columnNotes: read.columnNotes }
                : {}),
              ...("cellNotes" in read && read.cellNotes ? { cellNotes: read.cellNotes } : {}),
              ...("syncTable" in read && read.syncTable ? { syncTable: read.syncTable } : {}),
              ...partialOf(read, rows.length),
            }
          : { rows: null, object, totalRows: 0 },
      }
    }
  } catch (err) {
    if (err instanceof TransformError || err instanceof DateTokenError) {
      outcome = { ok: false, error: "invalid_map", message: err.message }
    } else {
      log.error({ err, dashboardId: ctx.dashboardId, ...target }, "dashboard source failed")
      outcome = {
        ok: false,
        error: "source_failed",
        message: err instanceof Error ? err.message : String(err),
      }
    }
  }
  await auditRun(ctx, target, source, outcome)
  return outcome
}

/** The app a source's records belong to (an entity link's default). */
export function sourceApp(source: BlockSource | null): string | undefined {
  if (!source) return undefined
  if (source.kind === "tool") return source.tool.slice(0, source.tool.indexOf(":"))
  return source.kind === "store" ? source.app : "dashboards"
}

/** Maps a read source into what one block draws. */
export function mapBlock(
  block: DashboardBlock,
  read: SourceRows,
  opts: {
    window?: DayWindow | null
    where?: ResolvedWhere[]
    linkApp?: string
    timeZone?: string
    datasetRows?: Record<string, Record<string, unknown>[] | null>
    /** Today in the org's zone: a date chart's bucket holding it is in progress. */
    today?: string
  },
): BlockOutcome {
  try {
    return {
      ok: true,
      data: transformBlock(block.type, block.map, read.rows ?? read.object, {
        window: opts.window ?? null,
        totalRows: read.totalRows,
        ...(read.fieldLabels ? { fieldLabels: read.fieldLabels } : {}),
        ...(read.columnNotes ? { columnNotes: read.columnNotes } : {}),
        ...(read.cellNotes ? { cellNotes: read.cellNotes } : {}),
        ...(read.syncTable ? { syncTable: read.syncTable } : {}),
        ...(opts.where ? { where: opts.where } : {}),
        ...(opts.linkApp ? { linkApp: opts.linkApp } : {}),
        ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
        ...(opts.datasetRows ? { datasetRows: opts.datasetRows } : {}),
        ...(opts.today ? { today: opts.today } : {}),
        ...(block.text !== undefined ? { text: block.text } : {}),
      }),
    }
  } catch (err) {
    if (err instanceof TransformError) return fail("invalid_map", err.message)
    throw err
  }
}

/**
 * Runs one block's source as the viewer and maps it (a preview: no cache). A dataset block
 * reads `datasets`; its filter tokens must be resolved already.
 */
export async function computeBlock(
  block: DashboardBlock,
  ctx: BlockRunContext & {
    datasets?: DashboardSpec["datasets"]
    where?: ResolvedWhere[]
    /** A dataset with this request's filter values in (a preview resolves its filter tokens). */
    resolveDataset?: (source: BlockSource) => BlockSource
    /** A layer's map.where with this request's filter values in. */
    resolveWhere?: (where: WhereClause[] | undefined) => ResolvedWhere[]
  },
): Promise<BlockOutcome> {
  if (block.type === "text") {
    return mapBlock(block, { rows: [], object: null, totalRows: 0 }, {})
  }
  if (block.layers) {
    // Each layer runs as a block of its own, then they join on their date buckets.
    const layers = block.layers
    const outs = await Promise.all(
      layerBlocks(block).map((lb) =>
        computeBlock(
          lb.source && ctx.resolveDataset ? { ...lb, source: ctx.resolveDataset(lb.source) } : lb,
          { ...ctx, where: ctx.resolveWhere ? ctx.resolveWhere(lb.map.where) : [] },
        ),
      ),
    )
    if (!outs.some((o) => o.ok)) {
      const first = outs[0] as Extract<BlockOutcome, { ok: false }>
      return fail(first.error, `layer '${layers[0]!.id}': ${first.message}`)
    }
    return {
      ok: true,
      data: mergeLayers(
        layers.map((layer, i) => {
          const o = outs[i]!
          return o.ok
            ? { layer, data: o.data }
            : { layer, error: { error: o.error, message: o.message } }
        }),
        block.map,
      ),
    }
  }
  const saved = blockSourceOf(block, ctx.datasets)
  if (!saved) return fail("invalid_map", `no dataset '${block.dataset ?? ""}' for this block`)
  let source: BlockSource
  try {
    source = await resolveSourceDates(saved, ctx.viewer.orgId, new Date(), ctx.range ?? null)
  } catch (err) {
    if (err instanceof DateTokenError) return fail("invalid_map", err.message)
    throw err
  }
  const outcome = await runSource(source, ctx, { blockId: block.id })
  if (!outcome.ok) return outcome
  const datasetRows: Record<string, Record<string, unknown>[] | null> = {}
  for (const id of calcDatasets(block)) {
    const ds = ctx.datasets?.[id]
    if (!ds) return fail("invalid_map", `no dataset '${id}' for this block`)
    let resolved: BlockSource
    try {
      resolved = await resolveSourceDates(
        ctx.resolveDataset ? ctx.resolveDataset(ds) : ds,
        ctx.viewer.orgId,
        new Date(),
        ctx.range ?? null,
      )
    } catch (err) {
      if (err instanceof DateTokenError) return fail("invalid_map", err.message)
      throw err
    }
    const read = await runSource(resolved, ctx, { datasetId: id })
    if (!read.ok) return read
    datasetRows[id] = read.read.rows
  }
  const timeZone = await dashboardTimezone(ctx.viewer.orgId)
  return mapBlock(block, outcome.read, {
    ...(Object.keys(datasetRows).length ? { datasetRows } : {}),
    window: ctx.range ?? null,
    timeZone,
    today: dayIn(timeZone, new Date()),
    ...(ctx.where ? { where: ctx.where } : {}),
    ...(sourceApp(source) ? { linkApp: sourceApp(source)! } : {}),
  })
}
