// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The server-side `map` step: a source's rows (at most MAX_SOURCE_ROWS) become
// what one chart draws. Pure: no I/O, so every chart type's semantics are
// unit-tested here (transform.test.ts).
//
// - metric: `agg` (default sum, or count without `value`) over the rows' `value`;
//   when the source returned an object with no rows, `value` is a path into it.
// - table:  the rows, sorted by `sort` and cut to `limit`, projected to `columns`.
// - bar | line: the category is the `groupBy` key (a date bucket when `bucket`
//   is set) or the `x` field; each category's value is `agg` (default sum, or
//   count without `y`) of `y`; an optional `series` field splits it into series.
// - pie: the slice is the `groupBy` key or the `label` field; its value is `agg`
//   of `value`.
// - metric extras: `target` is echoed; `sparkline {field, bucket}` is the same
//   aggregation per date bucket (zero-filled over the dashboard window for sum/count).
// - compare: attachPrevious puts a second run's numbers (the comparison window) beside
//   the first, aligned: a metric's value, a chart's values per label and series.
// - area: a line chart filled; combo: bars and lines over the same categories (`lineSeries`
//   names the lines, default the last series); `stacked`, `horizontal`, `secondaryAxis` are
//   echoed in `display`. `measures` gives a chart several values per category (one series each,
//   its own field and agg) instead of `y` + `series`.
// - funnel: `stages` (each one aggregation over all rows, or a path into a one-object result),
//   or categories (`groupBy`/`x` with `y`/`agg`) ordered by `order`, else by value descending.
// - text: the markdown, no rows.
// - where: rows that fail `map.where` (resolved with the filter values, filters.ts) are left out
//   before anything is counted; `meta.filteredRows` says how many.
// - links: a table's rows carry their record link (`map.link`), drill-down rows too.
// Sorting: `sort.field` names the category field (or "label"/"key") to order by
// category, or the aggregated field (or "value") to order by value. Defaults:
// line and bucketed bar by category ascending, bar and pie by value descending.
// Date buckets are calendar days in the org's zone (`timeZone`), quarter `2026-Q4`, year `2026`.

import { unwrapExternalContent } from "~/lib/external-content"
import { evaluateExpr, exprNames } from "~/modules/dashboards/expr"
import { applyWhere, type ResolvedWhere, resolveWhere } from "~/modules/dashboards/filters"
import { dayIn, parseDay } from "~/modules/dashboards/relative-dates"
import {
  type Aggregation,
  type BlockMap,
  type BlockType,
  type DateBucket,
  type Layer,
  MAX_BLOCK_OUTPUT,
  MAX_BLOCK_SERIES,
  MAX_SOURCE_ROWS,
} from "~/modules/dashboards/spec"

export type ChartKind = "bar" | "line" | "pie" | "area" | "combo" | "funnel"

/** Where a row leads: an app path, or a record the web opens with its entity opener. */
export type RecordLink =
  | { kind: "path"; href: string }
  | { kind: "entity"; app: string; entityType: string; id: string }

/** How a chart is drawn, from its map (absent keys: the default). */
export interface ChartDisplay {
  stacked?: true
  horizontal?: true
  lineSeries?: string[]
  secondaryAxis?: true
  /** A smooth curve between points (absent: straight segments). */
  curve?: "smooth"
  /** A layered chart: the series drawn against the right-hand axis. */
  rightAxis?: string[]
  /** A bar of one segment per category (map.stackedSingle). */
  stackedSingle?: true
}

/**
 * A chart's colours and people from its rows (map.colorField, map.personField): index by index
 * with its labels (categories) and its series. null: no colour (the chart palette), no person.
 */
export interface ChartPaint {
  labels?: (string | null)[]
  series?: (string | null)[]
  people?: (string | null)[]
}

/** One headline figure: a period total (agg-consistent) and the comparison's. */
export interface HeadlineFigure {
  /** "total", a series name, a layer id (a layer's total), or a headlineCalc label. */
  key: string
  label: string
  value: number | null
  /** The same figure over the comparison window, when one ran. */
  previous?: number | null
  /** A layered chart: the layer the figure comes from. */
  layer?: string
  /** Computed by a headlineCalc expression. */
  calc?: true
}

/** A layered chart's layer as drawn: its series, its rows' notes, or why it failed. */
export interface LayerInfo {
  id: string
  label: string
  as: "bar" | "line"
  axis: "left" | "right"
  series: string[]
  meta: BlockMeta
  error?: { error: string; message: string }
  previousError?: { error: string; message: string }
}

type Row = Record<string, unknown>
type Scalar = string | number | boolean | null

export interface BlockMeta {
  /** Rows the source returned (before the cut to MAX_SOURCE_ROWS). */
  sourceRows: number
  /** True when rows past MAX_SOURCE_ROWS, or categories past the limit, were dropped. */
  truncated: boolean
  /** Rows left out because a needed field was missing or not usable (a date, a number). */
  skippedRows: number
  format?: BlockMap["format"]
  currency?: string
  /** Rows map.where left out (absent when no where clause applied). */
  filteredRows?: number
}

/** A chart's comparison values, index by index with its labels and series (null: none matches). */
export interface PreviousSeries {
  labels: (string | null)[]
  series: { name: string; values: (number | null)[] }[]
}

export type BlockData =
  | {
      kind: "metric"
      value: number | null
      meta: BlockMeta
      /** The same metric over the comparison window, when one ran. */
      previous?: number | null
      target?: number
      sparkline?: { labels: string[]; values: number[] }
    }
  | {
      kind: "table"
      columns: { field: string; label: string; format?: BlockMap["format"] }[]
      rows: Record<string, Scalar>[]
      meta: BlockMeta
      /** Each row's record link, index by index (when map.link). */
      links?: (RecordLink | null)[]
      /** Why a shown column is empty on this read, by its field (a dashboard table source). */
      notes?: Record<string, string>
      /** Why single cells are empty, index by index then by field; null: none on that row. */
      cellNotes?: (Record<string, string> | null)[]
      /** Each row's sync state (a dashboard table with sync rules). */
      sync?: TableBlockSync
    }
  | {
      kind: ChartKind
      labels: string[]
      /** null: a value that cannot be worked out (a computed measure dividing by 0): a gap. */
      series: { name: string; values: (number | null)[] }[]
      meta: BlockMeta
      previous?: PreviousSeries
      display?: ChartDisplay
      /** map.headline: the period's figures (and the comparison's). */
      headline?: HeadlineFigure[]
      /** The label of the bucket that holds today, when the window ends today: still filling. */
      inProgressLabel?: string
      /** A layered chart's layers, in spec order. */
      layers?: LayerInfo[]
      /** Colours and people the rows carry (map.colorField, map.personField). */
      paint?: ChartPaint
    }
  | { kind: "text"; markdown: string; meta: BlockMeta }

/** Two calendar days (YYYY-MM-DD), inclusive. */
export interface TransformWindow {
  from: string
  to: string
}

export class TransformError extends Error {
  code = "invalid_map" as const
}

export const NONE_LABEL = "(none)"
const DEFAULT_SERIES = "value"

/** The value at a dotted path (`billing.country`, `line_items.0.name`). */
export function readPath(source: unknown, path: string): unknown {
  let cur: unknown = source
  for (const part of path.split(".")) {
    if (cur === null || cur === undefined) return undefined
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(part)) return undefined
      cur = cur[Number(part)]
      continue
    }
    if (typeof cur !== "object") return undefined
    cur = (cur as Row)[part]
  }
  return cur
}

/** A number, from a number or a numeric string ("12.50", as many shop APIs send money). */
export function toNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.trim())
    return Number.isFinite(n) ? n : null
  }
  return null
}

/** A date from an ISO string or an epoch number (seconds below 1e12, else milliseconds). */
export function toDate(v: unknown): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v
  if (typeof v === "number" && Number.isFinite(v)) return new Date(v < 1e12 ? v * 1000 : v)
  if (typeof v === "string" && v.trim() !== "") {
    const d = new Date(v)
    return Number.isNaN(d.getTime()) ? null : d
  }
  return null
}

const pad = (n: number) => String(n).padStart(2, "0")

/**
 * A date-only value as some sources send it: midnight UTC exactly (a Postgres `date` read into
 * a Date and sent as JSON, "2026-11-01T00:00:00.000Z"), or a wall time with no offset
 * ("2026-11-07 23:30:00", a naive timestamp, already the org's own clock).
 */
const MIDNIGHT_UTC = /^(\d{4}-\d{2}-\d{2})T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)$/
const NO_OFFSET = /^(\d{4}-\d{2}-\d{2})[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/

/**
 * The calendar day a value falls on in `timeZone` (YYYY-MM-DD): a date-only value is that day
 * as written, whatever the zone (a date string, midnight UTC exactly, a Date at midnight UTC,
 * a timestamp with no offset); a timestamp with an offset or an epoch is converted to the zone
 * first. Null when the value is not a date.
 */
export function calendarDayOf(v: unknown, timeZone = "UTC"): string | null {
  if (typeof v === "string") {
    const t = v.trim()
    const day = /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : (MIDNIGHT_UTC.exec(t) ?? NO_OFFSET.exec(t))?.[1]
    if (day) return parseDay(day) ? day : null
  }
  if (v instanceof Date && !Number.isNaN(v.getTime()) && v.getTime() % 86_400_000 === 0) {
    return v.toISOString().slice(0, 10)
  }
  const d = toDate(v)
  if (!d) return null
  try {
    return dayIn(timeZone, d)
  } catch {
    return dayIn("UTC", d)
  }
}

/**
 * The bucket a calendar day (YYYY-MM-DD) falls in: the day itself, the Monday of its week,
 * `2026-11` (month), `2026-Q4` (quarter), `2026` (year).
 */
export function bucketOfDay(day: string, bucket: DateBucket): string {
  const y = day.slice(0, 4)
  const m = Number(day.slice(5, 7))
  switch (bucket) {
    case "day":
      return day
    case "month":
      return day.slice(0, 7)
    case "quarter":
      return `${y}-Q${Math.floor((m - 1) / 3) + 1}`
    case "year":
      return y
    case "week": {
      const monday = new Date(`${day}T00:00:00Z`)
      monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7))
      return `${monday.getUTCFullYear()}-${pad(monday.getUTCMonth() + 1)}-${pad(monday.getUTCDate())}`
    }
  }
}

/** The bucket a date falls in, in `timeZone` (default UTC): see bucketOfDay. */
export function bucketKey(d: Date, bucket: DateBucket, timeZone = "UTC"): string {
  return bucketOfDay(calendarDayOf(d, timeZone) ?? dayIn("UTC", d), bucket)
}

function keyOf(v: unknown): string {
  if (v === null || v === undefined || v === "") return NONE_LABEL
  if (typeof v === "string") return v
  if (typeof v === "number" || typeof v === "boolean") return String(v)
  return JSON.stringify(v)
}

/** Rounds away float noise (0.1 + 0.2), keeping 6 decimals. */
function round(n: number): number {
  return Math.round(n * 1e6) / 1e6
}

/** `agg` over the group's values; count counts rows, the others skip non-numbers. */
function aggregate(agg: Aggregation, rows: Row[], field: string | undefined): number | null {
  if (agg === "count") return rows.length
  const nums: number[] = []
  for (const r of rows) {
    const n = field ? toNumber(readPath(r, field)) : null
    if (n !== null) nums.push(n)
  }
  if (nums.length === 0) return agg === "sum" ? 0 : null
  switch (agg) {
    case "sum":
      return round(nums.reduce((a, b) => a + b, 0))
    case "avg":
      return round(nums.reduce((a, b) => a + b, 0) / nums.length)
    case "min":
      return Math.min(...nums)
    case "max":
      return Math.max(...nums)
  }
}

/**
 * A value field that no row carries (a misspelt or renamed field) would sum to a silent 0:
 * every row is counted as left out instead, so the block's note says a field is missing.
 */
function noteAbsentField(rows: Row[], field: string | undefined, meta: BlockMeta): void {
  if (!field || rows.length === 0) return
  if (rows.every((r) => readPath(r, field) === undefined)) meta.skippedRows += rows.length
}

function toScalar(v: unknown): Scalar {
  if (v === undefined) return null
  if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
    return v
  }
  return JSON.stringify(v)
}

function compare(a: unknown, b: unknown): number {
  const na = toNumber(a)
  const nb = toNumber(b)
  if (na !== null && nb !== null) return na - nb
  if (a === null || a === undefined) return b === null || b === undefined ? 0 : 1
  if (b === null || b === undefined) return -1
  return String(a).localeCompare(String(b))
}

/**
 * A source result whose fields arrive fenced as untrusted text (a connector read
 * answers `items: "<external-content ...>[...]</external-content>"`, so an agent
 * reads them as data): the fenced JSON parsed back, top-level fields only, so the
 * map reads its rows. A fenced field that is not JSON stays as it is. The fence is
 * for a model reader; a block's rows go to the chart, and a preview runs the tool
 * in the agent's thread, so the tool's own taint rule still applies there.
 */
export function unfenceSourceResult(result: unknown): unknown {
  if (!result || typeof result !== "object" || Array.isArray(result)) return result
  let out: Record<string, unknown> | null = null
  for (const [k, v] of Object.entries(result as Record<string, unknown>)) {
    if (typeof v !== "string") continue
    const inner = unwrapExternalContent(v)
    if (inner === v) continue
    try {
      const parsed: unknown = JSON.parse(inner)
      if (parsed && typeof parsed === "object") {
        out ??= { ...(result as Record<string, unknown>) }
        out[k] = parsed
      }
    } catch {
      // not JSON: the field stays text
    }
  }
  return out ?? result
}

/**
 * The rows of a source result: the result itself when it is a list, `rowsPath`
 * when given, else the result's only list-valued field (`items`, `orders`, ...),
 * else none (the result is one object, which a metric reads with a path).
 */
export function extractRows(
  result: unknown,
  rowsPath?: string,
): { rows: Row[] | null; object: unknown } {
  const at = rowsPath ? readPath(result, rowsPath) : result
  if (rowsPath && !Array.isArray(at)) {
    throw new TransformError(`rowsPath '${rowsPath}' is not a list in the source's result`)
  }
  if (Array.isArray(at)) return { rows: at.map(asRow), object: result }
  if (at && typeof at === "object") {
    const lists = Object.entries(at as Row).filter(([, v]) => Array.isArray(v))
    const preferred = lists.find(([k]) => k === "items" || k === "rows" || k === "data")
    const only = preferred ?? (lists.length === 1 ? lists[0] : undefined)
    if (only) return { rows: (only[1] as unknown[]).map(asRow), object: result }
  }
  return { rows: null, object: result }
}

function asRow(v: unknown): Row {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Row) : { value: v }
}

interface Group {
  key: string
  rows: Row[]
}

/** Groups rows by category (and by series, inside), in first-seen order. */
function groupRows(
  rows: Row[],
  keyField: string,
  bucket: DateBucket | undefined,
  meta: BlockMeta,
  timeZone = "UTC",
): Group[] {
  const groups = new Map<string, Row[]>()
  for (const r of rows) {
    const raw = readPath(r, keyField)
    let key: string
    if (bucket) {
      const day = calendarDayOf(raw, timeZone)
      if (!day) {
        meta.skippedRows++
        continue
      }
      key = bucketOfDay(day, bucket)
    } else {
      key = keyOf(raw)
    }
    const list = groups.get(key)
    if (list) list.push(r)
    else groups.set(key, [r])
  }
  return [...groups].map(([key, rows]) => ({ key, rows }))
}

function sortDirection(
  map: BlockMap,
  keyField: string,
  aggField: string | undefined,
  defaults: { by: "key" | "value"; dir: "asc" | "desc" },
): { by: "key" | "value"; dir: "asc" | "desc" } {
  if (!map.sort) return defaults
  const f = map.sort.field
  if (f === keyField || f === "key" || f === "label") return { by: "key", dir: map.sort.dir }
  if (f === aggField || f === "value") return { by: "value", dir: map.sort.dir }
  throw new TransformError(
    `sort.field '${f}' is neither the category field '${keyField}' nor the value${aggField ? ` field '${aggField}'` : ""}`,
  )
}

export interface TransformOptions {
  rowsPath?: string
  window?: TransformWindow | null
  /** Rows the source returned when `result` is already cut to MAX_SOURCE_ROWS (a cached read). */
  totalRows?: number
  /** map.where with the filter values in (filters.ts resolveWhere). */
  where?: ResolvedWhere[]
  /** The source tool's app: an entity link names it when map.link does not. */
  linkApp?: string
  /** A text block's markdown. */
  text?: string
  /** The org's zone: date buckets are its calendar days (default UTC). */
  timeZone?: string
  /** Other shared datasets' rows, by id, for calculated values and measures that read them. */
  datasetRows?: Record<string, Row[] | null>
  /** Today in the org's zone (YYYY-MM-DD): a date chart's bucket holding it is in progress. */
  today?: string
  /** Field labels by key (a dashboard table's columns): a single series is named by its field's. */
  fieldLabels?: Record<string, string>
  /** A dashboard table source's notes by column key: why that column is empty on this read. */
  columnNotes?: Record<string, string>
  /** A dashboard table source's notes by row id then column key: why one cell is empty. */
  cellNotes?: Record<string, Record<string, string>>
  /** A dashboard table source with sync rules: its rows carry `_sync` cells (tables/sync-api.ts). */
  syncTable?: { tableId: string; isOwner: boolean; tools: Record<string, string> }
}

/** A row's sync state under one rule, as a table block shows it (the `_sync` cell). */
export interface TableSyncCellOut {
  ruleId: string
  state: string
  applied: number
  appliedDefects: number
  desired: number
  desiredDefects: number
  note: string | null
}

/** The sync side of a table block: which table, the viewer's standing, each row's cells. */
export interface TableBlockSync {
  tableId: string
  isOwner: boolean
  /** Each rule's target tool, by rule id (the badge names the app). */
  tools: Record<string, string>
  /** The `_sync` cells of each row, index by index; null: no rule follows that row. */
  rows: (TableSyncCellOut[] | null)[]
  /** Each row's id in the table, index by index (an Apply or an answer names the row). */
  rowIds: (string | null)[]
}

function syncCellOut(v: unknown): TableSyncCellOut | null {
  if (!v || typeof v !== "object") return null
  const c = v as Record<string, unknown>
  if (typeof c.ruleId !== "string" || typeof c.state !== "string") return null
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0)
  return {
    ruleId: c.ruleId,
    state: c.state,
    applied: num(c.applied),
    appliedDefects: num(c.appliedDefects),
    desired: num(c.desired),
    desiredDefects: num(c.desiredDefects),
    note: typeof c.note === "string" ? c.note : null,
  }
}

/** The kept rows' `_sync` cells, when the source is a table with sync rules. */
function tableSync(rows: Row[], opts: Pick<TransformOptions, "syncTable">): TableBlockSync | null {
  if (!opts.syncTable) return null
  const out = rows.map((r) => {
    const raw = r._sync
    if (!Array.isArray(raw)) return null
    const cells = raw.map(syncCellOut).filter((c): c is TableSyncCellOut => c !== null)
    return cells.length ? cells : null
  })
  return {
    ...opts.syncTable,
    rows: out,
    rowIds: rows.map((r) => (typeof r.id === "string" ? r.id : null)),
  }
}

/** The rows a block aggregates: the source's rows (cut to MAX_SOURCE_ROWS), where applied. */
export function blockRows(
  result: unknown,
  opts: Pick<TransformOptions, "rowsPath" | "totalRows" | "where">,
): { rows: Row[] | null; object: unknown; meta: BlockMeta } {
  const { rows: allRows, object } = extractRows(result, opts.rowsPath)
  const sourceRows = Math.max(opts.totalRows ?? 0, allRows?.length ?? 0)
  const meta: BlockMeta = {
    sourceRows,
    truncated: sourceRows > MAX_SOURCE_ROWS,
    skippedRows: 0,
  }
  let rows = allRows ? allRows.slice(0, MAX_SOURCE_ROWS) : null
  const where = opts.where ?? []
  if (where.length) {
    if (!rows) {
      throw new TransformError("map.where needs rows: the source returned one object")
    }
    const kept = applyWhere(rows, where)
    meta.filteredRows = rows.length - kept.length
    rows = kept
  }
  return { rows, object, meta }
}

/** Applies a block's map to its source's result. */
export function transformBlock(
  type: BlockType,
  map: BlockMap,
  result: unknown,
  opts: TransformOptions = {},
): BlockData {
  if (type === "text") {
    return {
      kind: "text",
      markdown: opts.text ?? "",
      meta: { sourceRows: 0, truncated: false, skippedRows: 0 },
    }
  }
  const { rows, object, meta } = blockRows(result, opts)
  if (map.format) meta.format = map.format
  if (map.currency) meta.currency = map.currency

  if (type === "metric") {
    const extras = map.target !== undefined ? { target: map.target } : {}
    if (!rows) {
      if (!map.value)
        throw new TransformError("the source returned one object: map.value names its field")
      return {
        kind: "metric",
        value: scaled(toNumber(readPath(object, map.value)), map.scale),
        meta,
        ...extras,
      }
    }
    if (map.expr && map.values) {
      const named: Record<string, number | null> = {}
      for (const [name, v] of Object.entries(map.values)) {
        let from: Row[] | null = rows
        if (v.dataset) {
          from = opts.datasetRows?.[v.dataset] ?? null
          if (!from) throw new TransformError(`the dataset '${v.dataset}' returned no rows`)
          from = from.slice(0, MAX_SOURCE_ROWS)
        }
        if (v.where?.length) from = applyWhere(from, resolveWhere(v.where, {}))
        named[name] = aggregate(v.agg ?? (v.field ? "sum" : "count"), from, v.field)
      }
      return {
        kind: "metric",
        value: scaled(evaluateExpr(map.expr, named), map.scale),
        meta,
        ...extras,
      }
    }
    const agg = map.agg ?? (map.value ? "sum" : "count")
    if (agg !== "count") noteAbsentField(rows, map.value, meta)
    if (map.scale !== undefined) {
      const sparkline = map.sparkline
        ? sparklineOf(rows, map.sparkline, agg, map.value, meta, opts.window, opts.timeZone)
        : null
      return {
        kind: "metric",
        value: scaled(aggregate(agg, rows, map.value), map.scale),
        meta,
        ...extras,
        ...(sparkline
          ? {
              sparkline: {
                ...sparkline,
                values: sparkline.values.map((n) => scaled(n, map.scale)!),
              },
            }
          : {}),
      }
    }
    return {
      kind: "metric",
      value: aggregate(agg, rows, map.value),
      meta,
      ...extras,
      ...(map.sparkline
        ? {
            sparkline: sparklineOf(
              rows,
              map.sparkline,
              agg,
              map.value,
              meta,
              opts.window,
              opts.timeZone,
            ),
          }
        : {}),
    }
  }

  if (type === "funnel" && map.stages) {
    const stages = map.stages
    const values = stages.map((st) => {
      const agg = st.agg ?? (st.field ? "sum" : "count")
      if (!rows) {
        if (!st.field)
          throw new TransformError("the source returned one object: each stage names its field")
        return toNumber(readPath(object, st.field)) ?? 0
      }
      return aggregate(agg, rows, st.field) ?? 0
    })
    return {
      kind: "funnel",
      labels: stages.map((st) => st.label),
      series: finishSeries([{ name: DEFAULT_SERIES, values }], map),
      meta,
    }
  }

  if (!rows) {
    throw new TransformError(
      "the source returned no list of rows: set source.rowsPath to the field that holds them",
    )
  }

  if (type === "table") {
    const columns = map.columns ?? []
    const out = sortedTableRows(rows, map)
    const limit = map.limit ?? MAX_BLOCK_OUTPUT
    if (out.length > limit) meta.truncated = true
    const kept = out.slice(0, limit)
    const notes = tableNotes(columns, kept, opts)
    const sync = tableSync(kept, opts)
    return {
      kind: "table",
      columns: columns.map((c) => ({
        field: c.field,
        label: c.label,
        ...(c.format ? { format: c.format } : {}),
      })),
      rows: kept.map((r) => projectRow(r, columns)),
      meta,
      ...(map.link ? { links: kept.map((r) => recordLink(r, map.link, opts.linkApp)) } : {}),
      ...notes,
      ...(sync ? { sync } : {}),
    }
  }

  // bar | line | area | combo | pie | funnel (from categories)
  const keyField = categoryField(type, map)
  const bucket = map.groupBy?.bucket
  const aggField = type === "pie" ? map.value : map.y
  const agg = map.agg ?? (aggField ? "sum" : "count")
  const groups = groupRows(rows, keyField, bucket, meta, opts.timeZone)
  /** The rows that fall in a category (before any fill or limit): what a headline totals. */
  const groupedRows = groups.flatMap((g) => g.rows)
  const fill =
    bucket &&
    opts.window &&
    (type === "bar" || type === "line" || type === "area" || type === "combo")
      ? bucketKeysBetween(
          opts.window.from,
          opts.today && opts.today < opts.window.to && opts.today >= opts.window.from
            ? opts.today
            : opts.window.to,
          bucket,
        )
      : null
  if (fill) {
    // Every bucket of the window, an empty one included: a quiet day is a 0, not a missing day.
    const have = new Set(groups.map((g) => g.key))
    for (const key of fill) if (!have.has(key)) groups.push({ key, rows: [] })
  }
  const measures = map.measures
  if (!measures?.length && agg !== "count") noteAbsentField(rows, aggField, meta)
  const firstMeasure = measures?.[0]
  const totalOf = (g: Group) =>
    firstMeasure
      ? cellValue(
          firstMeasure.agg ?? (firstMeasure.field ? "sum" : "count"),
          g.rows,
          firstMeasure.field,
        )
      : cellValue(agg, g.rows, aggField)

  const byCategory =
    type === "line" ||
    type === "area" ||
    ((type === "bar" || type === "combo") && bucket !== undefined)
  const sortValueField = firstMeasure ? firstMeasure.field : aggField
  const { by, dir } = sortDirection(map, keyField, sortValueField, {
    by: byCategory ? "key" : "value",
    dir: byCategory ? "asc" : "desc",
  })

  const totals = new Map<string, number | null>(groups.map((g) => [g.key, totalOf(g)]))
  // map.keepOrder: the categories as the source listed them (its own order, a status order).
  let sorted = map.keepOrder
    ? [...groups]
    : [...groups].sort((a, b) => {
        const c =
          by === "key" ? compare(a.key, b.key) : (totals.get(a.key) ?? 0) - (totals.get(b.key) ?? 0)
        return dir === "desc" ? -c : c
      })
  if (type === "funnel" && map.order) {
    const byKey = new Map(groups.map((g) => [g.key, g]))
    sorted = map.order.map((label) => byKey.get(label) ?? { key: label, rows: [] })
  }
  const limit = map.limit ?? (fill ? Math.max(MAX_BLOCK_OUTPUT, fill.length) : MAX_BLOCK_OUTPUT)
  if (sorted.length > limit) meta.truncated = true
  const kept = sorted.slice(0, limit)
  const labels = kept.map((g) => g.key)

  const seriesField = type === "pie" || type === "funnel" ? undefined : map.series
  const series = measures
    ? measureSeries(
        measures,
        kept,
        {
          keyField,
          bucket,
          ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
          ...(opts.datasetRows ? { datasetRows: opts.datasetRows } : {}),
        },
        meta,
      )
    : seriesField
      ? splitSeries(rows, kept, seriesField, agg, aggField, meta)
      : [
          {
            name: aggField ? (opts.fieldLabels?.[aggField] ?? aggField) : DEFAULT_SERIES,
            values: kept.map((g) => totals.get(g.key) ?? totalOf(g)),
          },
        ]

  const finished = finishSeries(series, map)
  const display = displayOf(type, map, finished)
  const headline = map.headline
    ? headlineOf(map, groupedRows, finished, {
        agg,
        aggField,
        seriesField,
        keyField,
        bucket,
        ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
        ...(opts.datasetRows ? { datasetRows: opts.datasetRows } : {}),
      })
    : null
  const today = opts.today
  const inProgress =
    bucket && today && opts.window && opts.window.from <= today && today <= opts.window.to
      ? bucketOfDay(today, bucket)
      : null
  const paint = paintOf(map, kept, finished, rows, seriesField)
  return {
    kind: type,
    labels,
    series: finished,
    meta,
    ...(display ? { display } : {}),
    ...(paint ? { paint } : {}),
    ...(headline ? { headline } : {}),
    ...(inProgress && labels.includes(inProgress) ? { inProgressLabel: inProgress } : {}),
  }
}

/**
 * A category's value: `agg` over its rows. An empty category (a bucket the window holds with no
 * row) is 0 for sum and count, null (a gap) for avg, min and max; a category whose rows carry no
 * number stays 0 as before.
 */
function cellValue(agg: Aggregation, rows: Row[], field: string | undefined): number | null {
  if (rows.length === 0 && agg !== "sum" && agg !== "count") return null
  return aggregate(agg, rows, field) ?? 0
}

/**
 * A chart's headline: "total" is the block's aggregation over every row that falls in a category
 * (sum stays a sum, avg the average of every row, never an average of averages); "series" one
 * figure per series, each over its own rows, a computed measure from the other measures' totals.
 * map.scale applies; percentOfTotal never does (the spec refuses it beside a headline).
 */
function headlineOf(
  map: BlockMap,
  rows: Row[],
  series: { name: string }[],
  ctx: {
    agg: Aggregation
    aggField: string | undefined
    seriesField: string | undefined
    keyField: string
    bucket: DateBucket | undefined
    timeZone?: string
    datasetRows?: Record<string, Row[] | null>
  },
): HeadlineFigure[] {
  const fig = (key: string, label: string, value: number | null): HeadlineFigure => ({
    key,
    label,
    value: scaled(value, map.scale),
  })
  if (map.headline === "total" || (!map.measures && !ctx.seriesField)) {
    const value = aggregate(ctx.agg, rows, ctx.aggField)
    return map.headline === "total"
      ? [fig("total", ctx.aggField ?? "count", value)]
      : [fig(series[0]?.name ?? DEFAULT_SERIES, series[0]?.name ?? DEFAULT_SERIES, value)]
  }
  if (map.measures) {
    const all = measureSeries(
      map.measures,
      [{ key: "", rows }],
      {
        keyField: ctx.keyField,
        bucket: ctx.bucket,
        whole: true,
        ...(ctx.timeZone ? { timeZone: ctx.timeZone } : {}),
        ...(ctx.datasetRows ? { datasetRows: ctx.datasetRows } : {}),
      },
      { sourceRows: 0, truncated: false, skippedRows: 0 },
    )
    return all.map((s) => fig(s.name, s.name, s.values[0] ?? null))
  }
  const field = ctx.seriesField!
  return series.map((s) =>
    fig(
      s.name,
      s.name,
      aggregate(
        ctx.agg,
        rows.filter((r) => keyOf(readPath(r, field)) === s.name),
        ctx.aggField,
      ),
    ),
  )
}

/** `n` times `scale` (6 decimals), or `n` when there is no scale. */
function scaled(n: number | null, scale: number | undefined): number | null {
  if (n === null || scale === undefined) return n
  return round(n * scale)
}

/** A chart's values after map.scale, then map.percentOfTotal (each value / its series' total). */
function finishSeries(
  series: { name: string; values: (number | null)[] }[],
  map: BlockMap,
): { name: string; values: (number | null)[] }[] {
  let out = series
  if (map.scale !== undefined) {
    out = out.map((s) => ({ ...s, values: s.values.map((v) => scaled(v, map.scale)) }))
  }
  if (map.percentOfTotal) {
    out = out.map((s) => {
      const total = s.values.reduce<number>((a, b) => a + (b ?? 0), 0)
      return {
        ...s,
        values: s.values.map((v) =>
          v === null ? null : total === 0 ? 0 : round((v / total) * 100),
        ),
      }
    })
  }
  return out
}

/**
 * One series per measure over the kept categories: an aggregation of the block's rows, of
 * another dataset's rows grouped by the same category (measure.dataset), or a computation over
 * the other measures of the same category (measure.expr, by name), in dependency order whatever
 * the order they are listed in (the spec refuses a cycle). A value that cannot be worked out (a
 * division by 0, a missing value) stays null: the chart draws a gap, never a 0. A dataset cut
 * at MAX_SOURCE_ROWS marks the block truncated.
 */
function measureSeries(
  measures: NonNullable<BlockMap["measures"]>,
  kept: Group[],
  ctx: {
    keyField: string
    bucket: DateBucket | undefined
    timeZone?: string | undefined
    datasetRows?: Record<string, Row[] | null>
    /** One group holding every row: a dataset measure reads all of its rows (a headline). */
    whole?: boolean
  },
  meta: BlockMeta,
): { name: string; values: (number | null)[] }[] {
  const byName: Record<string, (number | null)[]> = {}
  const groupsOf = new Map<string, Map<string, Row[]>>()
  const otherGroups = (m: NonNullable<BlockMap["measures"]>[number]) => {
    const key = `${m.dataset}\u0000${m.categoryField ?? ctx.keyField}`
    let groups = groupsOf.get(key)
    if (!groups) {
      const rows = ctx.datasetRows?.[m.dataset!]
      if (!rows) throw new TransformError(`the dataset '${m.dataset}' returned no rows`)
      const scratch: BlockMeta = { sourceRows: 0, truncated: false, skippedRows: 0 }
      groups = new Map(
        groupRows(
          rows.slice(0, MAX_SOURCE_ROWS),
          m.categoryField ?? ctx.keyField,
          ctx.bucket,
          scratch,
          ctx.timeZone,
        ).map((g) => [g.key, g.rows]),
      )
      groupsOf.set(key, groups)
      if (rows.length > MAX_SOURCE_ROWS || scratch.truncated) meta.truncated = true
    }
    return groups
  }
  const out = measures.map((m) => {
    if (m.expr) return { m, values: [] as (number | null)[] }
    const agg = m.agg ?? (m.field ? "sum" : "count")
    const values = m.dataset
      ? ctx.whole
        ? [aggregate(agg, [...otherGroups(m).values()].flat(), m.field)]
        : kept.map((g) => aggregate(agg, otherGroups(m).get(g.key) ?? [], m.field))
      : kept.map((g) => aggregate(agg, g.rows, m.field))
    if (m.name) byName[m.name] = values
    return { m, values }
  })
  // Computed measures once every name they read is known: a pass computes those it can, until
  // none is left (a cycle, refused by the spec, would leave its measures null).
  let pending = out.filter((o) => o.m.expr)
  while (pending.length) {
    const ready = pending.filter((o) =>
      namesRead(o.m.expr!).every((n) => n in byName || !pending.some((p) => p.m.name === n)),
    )
    if (ready.length === 0) {
      for (const o of pending) o.values = kept.map(() => null)
      break
    }
    for (const o of ready) {
      const expr = o.m.expr!
      o.values = kept.map((_g, i) => {
        const named: Record<string, number | null> = {}
        for (const [name, vals] of Object.entries(byName)) named[name] = vals[i] ?? null
        return evaluateExpr(expr, named)
      })
      if (o.m.name) byName[o.m.name] = o.values
    }
    pending = pending.filter((o) => !ready.includes(o))
  }
  return out.map((o) => ({ name: o.m.label, values: o.values }))
}

/** The names an expression reads ([] when it does not parse: evaluating it gives null). */
function namesRead(expr: string): string[] {
  try {
    return exprNames(expr)
  } catch {
    return []
  }
}

/** The field a chart's categories come from (groupBy, else x, else a pie's label). */
export function categoryField(type: BlockType, map: BlockMap): string {
  return (map.groupBy?.field ?? (type === "pie" ? map.label : map.x)) as string
}

/** The category a row falls in, as the chart labels it (null: no usable date for a bucket). */
export function categoryOf(
  row: Row,
  field: string,
  bucket: DateBucket | undefined,
  timeZone = "UTC",
): string | null {
  const raw = readPath(row, field)
  if (bucket) {
    const day = calendarDayOf(raw, timeZone)
    return day ? bucketOfDay(day, bucket) : null
  }
  return keyOf(raw)
}

/** A row's split-series name, as the chart labels it. */
export function seriesNameOf(row: Row, field: string): string {
  return keyOf(readPath(row, field))
}

/** A table's rows in the order it shows them (map.sort), before the limit. */
export function sortedTableRows(rows: Row[], map: BlockMap): Row[] {
  if (!map.sort) return rows
  const { field, dir } = map.sort
  return [...rows].sort(
    (a, b) => compare(readPath(a, field), readPath(b, field)) * (dir === "desc" ? -1 : 1),
  )
}

/**
 * A dashboard table source's notes for the columns a table block shows: a column whose read
 * failed (its field's top-level key) and the cells with no match, row by row (by the row's id).
 */
function tableNotes(
  columns: { field: string }[],
  rows: Row[],
  opts: Pick<TransformOptions, "columnNotes" | "cellNotes">,
): { notes?: Record<string, string>; cellNotes?: (Record<string, string> | null)[] } {
  const keyOf = (field: string) => field.split(".")[0] ?? field
  const notes: Record<string, string> = {}
  for (const c of columns) {
    const note = opts.columnNotes?.[keyOf(c.field)]
    if (note) notes[c.field] = note
  }
  let anyCell = false
  const cellNotes = rows.map((r) => {
    const byKey = typeof r.id === "string" ? opts.cellNotes?.[r.id] : undefined
    if (!byKey) return null
    const out: Record<string, string> = {}
    for (const c of columns) {
      const note = byKey[keyOf(c.field)]
      if (note) out[c.field] = note
    }
    if (!Object.keys(out).length) return null
    anyCell = true
    return out
  })
  return {
    ...(Object.keys(notes).length ? { notes } : {}),
    ...(anyCell ? { cellNotes } : {}),
  }
}

/** A row reduced to its columns' values. */
export function projectRow(r: Row, columns: { field: string }[]): Record<string, Scalar> {
  const o: Record<string, Scalar> = {}
  for (const c of columns) o[c.field] = toScalar(readPath(r, c.field))
  return o
}

const LINK_TOKEN = /\{\{([A-Za-z_$][A-Za-z0-9_$-]*(?:\.[A-Za-z0-9_$-]+)*)\}\}/g

/** The fields a link reads. */
export function linkFields(link: BlockMap["link"]): string[] {
  if (!link) return []
  if (typeof link !== "string") return [link.idField]
  return [...link.matchAll(LINK_TOKEN)].map((m) => m[1]!)
}

/**
 * A row's record link: the path template with each {{field}} URL-encoded (null when one is
 * empty), or the entity named with the row's id. Never anything but an app path.
 */
export function recordLink(row: Row, link: BlockMap["link"], linkApp?: string): RecordLink | null {
  if (!link) return null
  if (typeof link !== "string") {
    const id = readPath(row, link.idField)
    const app = link.app ?? linkApp
    if (!app || id === null || id === undefined || id === "" || typeof id === "object") return null
    return { kind: "entity", app, entityType: link.entity, id: String(id) }
  }
  let missing = false
  const href = link.replace(LINK_TOKEN, (_raw, field: string) => {
    const v = readPath(row, field)
    if (v === null || v === undefined || v === "" || typeof v === "object") {
      missing = true
      return ""
    }
    return encodeURIComponent(String(v))
  })
  if (missing || !href.startsWith("/") || href.startsWith("//")) return null
  return { kind: "path", href }
}

function displayOf(
  type: ChartKind,
  map: BlockMap,
  series: { name: string }[],
): ChartDisplay | null {
  const d: ChartDisplay = {}
  if (map.stacked && (type === "bar" || type === "area" || type === "combo")) d.stacked = true
  if (map.curve === "smooth" && (type === "line" || type === "area" || type === "combo")) {
    d.curve = "smooth"
  }
  if (map.horizontal && type === "bar") d.horizontal = true
  if (map.stackedSingle && type === "bar") d.stackedSingle = true
  if (type === "combo") {
    const names = new Set(series.map((s) => s.name))
    const asked = (map.lineSeries ?? []).filter((n) => names.has(n))
    d.lineSeries = asked.length ? asked : series.length ? [series[series.length - 1]!.name] : []
    if (map.secondaryAxis) d.secondaryAxis = true
  }
  return Object.keys(d).length ? d : null
}

/** A colour a row may carry: a hex colour only (#rgb, #rrggbb, with alpha), never other CSS. */
const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i

export function colorOf(v: unknown): string | null {
  return typeof v === "string" && HEX_COLOR.test(v.trim()) ? v.trim() : null
}

function firstOf<T>(rows: Row[], field: string, read: (v: unknown) => T | null): T | null {
  for (const r of rows) {
    const v = read(readPath(r, field))
    if (v !== null) return v
  }
  return null
}

/**
 * The colours and people a chart's rows carry: map.colorField colours each series (with a series
 * split) or else each category, from the first of its rows that holds a hex colour; map.personField
 * names each category's person (a user id). null when the block asks for neither or no row says.
 */
function paintOf(
  map: BlockMap,
  kept: Group[],
  series: { name: string }[],
  rows: Row[],
  seriesField: string | undefined,
): ChartPaint | null {
  const out: ChartPaint = {}
  const colorField = map.colorField
  if (colorField) {
    if (seriesField) {
      const bySeries = new Map<string, string>()
      for (const r of rows) {
        const name = keyOf(readPath(r, seriesField))
        if (bySeries.has(name)) continue
        const c = colorOf(readPath(r, colorField))
        if (c) bySeries.set(name, c)
      }
      const colors = series.map((s) => bySeries.get(s.name) ?? null)
      if (colors.some((c) => c !== null)) out.series = colors
    } else {
      const colors = kept.map((g) => firstOf(g.rows, colorField, colorOf))
      if (colors.some((c) => c !== null)) out.labels = colors
    }
  }
  const personField = map.personField
  if (personField) {
    const people = kept.map((g) =>
      firstOf(g.rows, personField, (v) => (typeof v === "string" && v.length > 0 ? v : null)),
    )
    if (people.some((p) => p !== null)) out.people = people
  }
  return Object.keys(out).length ? out : null
}

/**
 * One series per value of `field` over the kept categories, each aggregated per category. At
 * most MAX_BLOCK_SERIES: the largest by their absolute total, in first-seen order; the rest are
 * left out and the block says it is truncated.
 */
function splitSeries(
  rows: Row[],
  kept: Group[],
  field: string,
  agg: Aggregation,
  aggField: string | undefined,
  meta: BlockMeta,
): { name: string; values: (number | null)[] }[] {
  const order = [...new Set(rows.map((r) => keyOf(readPath(r, field))))]
  const perGroup = kept.map((g) => {
    const byName = new Map<string, Row[]>()
    for (const r of g.rows) {
      const name = keyOf(readPath(r, field))
      const list = byName.get(name)
      if (list) list.push(r)
      else byName.set(name, [r])
    }
    return byName
  })
  const all = order.map((name) => ({
    name,
    values: perGroup.map((byName) => cellValue(agg, byName.get(name) ?? [], aggField)),
  }))
  if (all.length <= MAX_BLOCK_SERIES) return all
  meta.truncated = true
  const weight = (s: { values: (number | null)[] }) =>
    s.values.reduce<number>((t, v) => t + Math.abs(v ?? 0), 0)
  const keep = new Set(
    [...all]
      .sort((a, b) => weight(b) - weight(a))
      .slice(0, MAX_BLOCK_SERIES)
      .map((s) => s.name),
  )
  return all.filter((s) => keep.has(s.name))
}

/** The most points a zero-filled sparkline gets; a longer window keeps only its buckets with data. */
const MAX_SPARKLINE_POINTS = 400

/** Every bucket key from `from` to `to` (YYYY-MM-DD), or null past MAX_SPARKLINE_POINTS. */
function bucketKeysBetween(from: string, to: string, bucket: DateBucket): string[] | null {
  const start = toDate(`${from}T00:00:00Z`)
  const end = toDate(`${to}T00:00:00Z`)
  if (!start || !end || start > end) return null
  const keys: string[] = []
  const cur = new Date(start)
  while (cur <= end) {
    const key = bucketKey(cur, bucket)
    if (keys[keys.length - 1] !== key) keys.push(key)
    if (keys.length > MAX_SPARKLINE_POINTS) return null
    cur.setUTCDate(cur.getUTCDate() + 1)
  }
  return keys
}

function sparklineOf(
  rows: Row[],
  spec: { field: string; bucket: DateBucket },
  agg: Aggregation,
  valueField: string | undefined,
  meta: BlockMeta,
  window: TransformWindow | null | undefined,
  timeZone = "UTC",
): { labels: string[]; values: number[] } {
  // Rows without a usable date are already counted by the metric: not skipped twice.
  const scratch: BlockMeta = { ...meta, skippedRows: 0 }
  const groups = groupRows(rows, spec.field, spec.bucket, scratch, timeZone)
  const byKey = new Map(groups.map((g) => [g.key, aggregate(agg, g.rows, valueField) ?? 0]))
  const fill =
    window && (agg === "sum" || agg === "count")
      ? bucketKeysBetween(window.from, window.to, spec.bucket)
      : null
  const labels = fill ?? [...byKey.keys()].sort()
  return { labels, values: labels.map((k) => byKey.get(k) ?? 0) }
}

/** A bucket key's position on its own scale: days, weeks, months, quarters or years. */
function bucketOrdinal(key: string, bucket: DateBucket): number | null {
  if (bucket === "month") {
    const m = /^(\d{4})-(\d{2})$/.exec(key)
    return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : null
  }
  if (bucket === "quarter") {
    const m = /^(\d{4})-Q([1-4])$/.exec(key)
    return m ? Number(m[1]) * 4 + Number(m[2]) - 1 : null
  }
  if (bucket === "year") return /^\d{4}$/.test(key) ? Number(key) : null
  const d = toDate(`${key}T00:00:00Z`)
  if (!d) return null
  const days = Math.round(d.getTime() / 86_400_000)
  return bucket === "week" ? Math.floor((days + 3) / 7) : days
}

/**
 * `current` with `previous` (the same block over the comparison window) beside it. A metric
 * takes the previous value. A chart takes, for each of its labels, the previous label at the
 * same place: a date bucket at the same distance from its window's start (`bucket` with both
 * windows), any other category the same label; series match by name. A table, or two shapes
 * that differ, is returned as it is.
 */
export function attachPrevious(
  current: BlockData,
  previous: BlockData,
  align: { bucket?: DateBucket; window?: TransformWindow; compareWindow?: TransformWindow } = {},
): BlockData {
  if (current.kind === "metric") {
    return previous.kind === "metric" ? { ...current, previous: previous.value } : current
  }
  if (current.kind === "table" || current.kind === "text" || previous.kind !== current.kind) {
    return current
  }
  const prevIndex = new Map<string, number>()
  previous.labels.forEach((l, i) => {
    prevIndex.set(l, i)
  })
  let match: (label: string) => number | undefined = (label) => prevIndex.get(label)
  const { bucket, window, compareWindow } = align
  if (bucket && window && compareWindow) {
    const curStart = bucketOrdinal(bucketKey(new Date(`${window.from}T00:00:00Z`), bucket), bucket)
    const prevStart = bucketOrdinal(
      bucketKey(new Date(`${compareWindow.from}T00:00:00Z`), bucket),
      bucket,
    )
    const byOffset = new Map<number, number>()
    previous.labels.forEach((l, i) => {
      const o = bucketOrdinal(l, bucket)
      if (o !== null && prevStart !== null) byOffset.set(o - prevStart, i)
    })
    match = (label) => {
      const o = bucketOrdinal(label, bucket)
      return o === null || curStart === null ? undefined : byOffset.get(o - curStart)
    }
  }
  const at = current.labels.map(match)
  const prevSeries = new Map(previous.series.map((s) => [s.name, s.values]))
  const prevFigures = new Map((previous.headline ?? []).map((f) => [f.key, f.value]))
  return {
    ...current,
    ...(current.headline
      ? {
          headline: current.headline.map((f) => ({
            ...f,
            previous: prevFigures.get(f.key) ?? null,
          })),
        }
      : {}),
    previous: {
      labels: at.map((i) => (i === undefined ? null : (previous.labels[i] ?? null))),
      series: current.series.map((s) => {
        const values = prevSeries.get(s.name)
        return {
          name: s.name,
          values: at.map((i) => (i === undefined || !values ? null : (values[i] ?? null))),
        }
      }),
    },
  }
}

/** One layer of a layered chart as its run came out: its chart data, or its failure. */
export interface LayerRun {
  layer: Pick<Layer, "id" | "label" | "as" | "axis" | "map">
  data?: BlockData
  error?: { error: string; message: string }
  previousError?: { error: string; message: string }
}

type ChartData = Extract<BlockData, { labels: string[] }>

/**
 * A layered (blended) chart from its layers' own charts: one combo over the union of their date
 * buckets, every layer's series in layer order (an unsplit layer's one series named by its
 * label; a name already taken gets " (<label>)"), lines from the `as: "line"` layers, the right
 * axis from `axis: "right"`, headline figures layer by layer then the headlineCalc ones (an
 * expression over the layers' totals, its previous over their previous totals). A failed layer
 * draws nothing and says why in `layers`; every layer failed is the caller's refusal.
 */
export function mergeLayers(runs: LayerRun[], map: BlockMap): BlockData {
  const ok = runs.filter((r): r is LayerRun & { data: ChartData } =>
    Boolean(r.data && "labels" in r.data),
  )
  const labels = [...new Set(ok.flatMap((r) => r.data.labels))].sort()
  const meta: BlockMeta = { sourceRows: 0, truncated: false, skippedRows: 0 }
  if (map.format) meta.format = map.format
  if (map.currency) meta.currency = map.currency
  const series: ChartData["series"] = []
  const prevSeries: PreviousSeries["series"] = []
  const prevLabels: (string | null)[] = labels.map(() => null)
  let compared = false
  const lineSeries: string[] = []
  const rightAxis: string[] = []
  const headline: HeadlineFigure[] = []
  const totals: Record<string, number | null> = {}
  const prevTotals: Record<string, number | null> = {}
  let stacked = false
  let inProgress: string | undefined
  const layers: LayerInfo[] = runs.map((r) => {
    const label = r.layer.label ?? r.layer.id
    const info: LayerInfo = {
      id: r.layer.id,
      label,
      as: r.layer.as,
      axis: r.layer.axis ?? "left",
      series: [],
      meta: { sourceRows: 0, truncated: false, skippedRows: 0 },
      ...(r.error ? { error: r.error } : {}),
      ...(r.previousError ? { previousError: r.previousError } : {}),
    }
    const data = r.data
    if (!data || !("labels" in data)) return info
    info.meta = data.meta
    meta.sourceRows += data.meta.sourceRows
    meta.skippedRows += data.meta.skippedRows
    if (data.meta.truncated) meta.truncated = true
    if (data.meta.filteredRows !== undefined) {
      meta.filteredRows = (meta.filteredRows ?? 0) + data.meta.filteredRows
    }
    const unsplit = !r.layer.map.series && !r.layer.map.measures
    const taken = new Set(series.map((s) => s.name))
    const rename = (name: string) => {
      const base = unsplit ? label : name
      return taken.has(base) ? `${base} (${label})` : base
    }
    const index = new Map(data.labels.map((l, i) => [l, i]))
    const names = new Map<string, string>()
    for (const s of data.series) {
      const name = rename(s.name)
      names.set(s.name, name)
      info.series.push(name)
      series.push({
        name,
        values: labels.map((l) => {
          const i = index.get(l)
          return i === undefined ? null : (s.values[i] ?? null)
        }),
      })
      if (r.layer.as === "line") lineSeries.push(name)
      if (r.layer.axis === "right") rightAxis.push(name)
      const prev = data.previous?.series.find((p) => p.name === s.name)
      prevSeries.push({
        name,
        values: labels.map((l) => {
          const i = index.get(l)
          return i === undefined || !prev ? null : (prev.values[i] ?? null)
        }),
      })
    }
    if (data.previous) {
      compared = true
      labels.forEach((l, j) => {
        const i = index.get(l)
        if (prevLabels[j] === null && i !== undefined)
          prevLabels[j] = data.previous!.labels[i] ?? null
      })
    }
    if (r.layer.as === "bar" && data.display?.stacked) stacked = true
    if (data.inProgressLabel) inProgress = data.inProgressLabel
    for (const f of data.headline ?? []) {
      const total = f.key === "total"
      if (total) {
        totals[r.layer.id] = f.value
        if (f.previous !== undefined) prevTotals[r.layer.id] = f.previous
      }
      headline.push({
        ...f,
        key: total ? r.layer.id : (names.get(f.key) ?? f.key),
        label: total || unsplit ? label : (names.get(f.label) ?? f.label),
        layer: r.layer.id,
      })
    }
    return info
  })
  for (const c of map.headlineCalc ?? []) {
    const reads = namesRead(c.expr)
    const hasPrev = reads.length > 0 && reads.every((n) => n in prevTotals)
    headline.push({
      key: c.label,
      label: c.label,
      value: evaluateExpr(c.expr, totals),
      ...(hasPrev ? { previous: evaluateExpr(c.expr, prevTotals) } : {}),
      calc: true,
    })
  }
  const display: ChartDisplay = { lineSeries }
  if (stacked) display.stacked = true
  if (rightAxis.length) display.rightAxis = rightAxis
  if (map.curve === "smooth") display.curve = "smooth"
  return {
    kind: "combo",
    labels,
    series,
    meta,
    display,
    ...(compared ? { previous: { labels: prevLabels, series: prevSeries } } : {}),
    ...(headline.length ? { headline } : {}),
    ...(inProgress && labels.includes(inProgress) ? { inProgressLabel: inProgress } : {}),
    layers,
  }
}
