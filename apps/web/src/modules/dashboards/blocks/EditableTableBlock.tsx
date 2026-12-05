// SPDX-License-Identifier: FSL-1.1-ALv2
//
// AN EDITABLE TABLE: a table's rows, changed in place by the people who may edit it. It is the
// body of a `table` block on a table source with `map.editable`, and the grid of the table's
// own page. It reads the table and its rows itself (`/dashboards/tables/:id`, 50 rows a page,
// sorted by any column) as the viewer, so a viewer gets the same rows read-only.
//
// An editor clicks a cell to change it (each column type has its editor, CellEditor.tsx), adds
// a row from the form at the top (required columns first), deletes one after a confirm, and
// opens a row's history (the "Last change" column) to undo a change. A cell saved over someone
// else's newer change is refused by the server: the grid reloads the row and says who changed it.
//
// A link cell opens its record (the app's own opener, BlockDrillPanel's openRecordLink); an
// editor changes it from the pencil beside it. A table backed by a project shows its rows as the
// project's tasks: a column read from the project carries a small link mark naming it, a change
// to it changes the task (a refusal says so in plain words), Add creates a task, and a row is
// never deleted here (archive the task in Projects).
import { History, Link2, Pencil, Plus, Radio, Trash2 } from "lucide-solid"
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js"
import { cn } from "~/lib/cn"
import { useI18n } from "~/modules/i18n/i18n-context"
import { useApi } from "~/modules/shell/ApiContext"
import { Avatar } from "~/ui/AvatarStack"
import { Button } from "~/ui/Button"
import { Skeleton } from "~/ui/Skeleton"
import { openRecordLink } from "../BlockDrillPanel"
import {
  getTable,
  getTableRows,
  isDeletedRow,
  listSyncTargets,
  syncCellsOf,
  type TableCells,
  type TableColumn,
  type TableInfo,
  type TableRow,
  type TablesApi,
  tableErrorFrom,
  writeTableRows,
} from "../dashboards-client"
import { backingName, isUnknownActor } from "../table-backing"
import { tableRevision } from "../tables-store"
import { CellEditor } from "./CellEditor"
import { formatValue } from "./format"
import { RowHistoryPanel } from "./RowHistoryPanel"
import { TableConfirmDialog } from "./TableConfirmDialog"
import {
  addFormColumns,
  cellText,
  choiceColor,
  columnBands,
  columnMonths,
  deadlineState,
  isComputed,
  isEmphasized,
  isEmptyCell,
  isLinkCell,
  isMonthly,
  isRowLinkColumn,
  isStale,
  monthColumn,
  monthLabel,
  monthValue,
  parseCellInput,
  relativeTime,
  rowLabel,
  shownColumns,
  withLookupCells,
} from "./table-cells"
import { CellNoteBadge, ColumnNoteBadge } from "./table-notes"
import { loadPeople, personName } from "./table-people"
import { SyncBadge, SyncBulkConfirm, syncAppName, syncRuleColumns } from "./table-sync"

/**
 * `next`, reusing each element of `prev` that reads the same (same id, same content). The grid
 * keys its rows and cells by reference, so a reload that changes nothing keeps their DOM: an
 * open cell editor survives a live reload instead of being torn down (its blur would close it).
 */
/**
 * `next`, with the element of `prev` whose id is `openId` in place of its new copy: the open
 * cell's row (or column) is not rendered again while it is being edited. Returns `next` itself
 * when nothing is kept.
 */
function keepOpen<T>(
  next: T[],
  prev: readonly T[],
  openId: string | undefined,
  id: (x: T) => string,
): T[] {
  if (openId === undefined) return next
  const old = prev.find((x) => id(x) === openId)
  const i = next.findIndex((x) => id(x) === openId)
  if (old === undefined || i < 0 || next[i] === old) return next
  const out = next.slice()
  out[i] = old
  return out
}

function keepUnchanged<T>(prev: readonly T[], next: T[], id: (x: T) => string): T[] {
  const byId = new Map(prev.map((x) => [id(x), x]))
  return next.map((x) => {
    const old = byId.get(id(x))
    return old !== undefined && JSON.stringify(old) === JSON.stringify(x) ? old : x
  })
}

export interface EditableTableBlockProps {
  tableId: string
  /** The column keys to show, in order (the block's `map.columns`); absent: every column. */
  columns?: string[]
  /** Bumped by a refresh (the block's own, or the page's Refresh all): reads the rows again. */
  reloadKey?: unknown
  /** The table as read: the table page names its tab and settings from it. */
  onTable?: (table: TableInfo) => void
  /** Rows not changed for this many days show a "to confirm" marker (the block's map). */
  staleAfterDays?: number
  /** The page's clock (ms): "4 min ago" follows it. */
  now?: number
  /** Test ids start with this (several blocks may show the same table). */
  testid?: string
  /** A row a link points at (`/tables/<id>?row=<rowId>`): its page is shown, the row marked. */
  focusRowId?: string
}

/** How many pages the grid reads looking for a linked row before it says the row is gone. */
const FOCUS_PAGES = 10

type Status = "loading" | "ready" | "error"

interface Editing {
  rowId: string
  key: string
  /** A months column: the month being edited. */
  month?: string
}

export const EditableTableBlock: Component<EditableTableBlockProps> = (props) => {
  const i18n = useI18n()
  const client = useApi()
  const api = client as unknown as TablesApi & Parameters<typeof loadPeople>[0]
  const tid = () => props.testid ?? "table-block"
  const [table, setTable] = createSignal<TableInfo | null>(null)
  const [status, setStatus] = createSignal<Status>("loading")
  const [failure, setFailure] = createSignal<"not_found" | "error">("error")
  const [rows, setRows] = createSignal<TableRow[]>([])
  // The cursors of the pages before this one (the first is null), and the next page's.
  const [cursors, setCursors] = createSignal<Array<string | null>>([null])
  const [nextCursor, setNextCursor] = createSignal<string | null>(null)
  // Why a lookup column is empty on the last read (its app read failed), by column key.
  const [columnNotes, setColumnNotes] = createSignal<Record<string, string>>({})
  // Why single lookup cells are empty on the last read (no tool row for the value), by row id.
  const [cellNotes, setCellNotes] = createSignal<Record<string, Record<string, string>>>({})
  const [sort, setSort] = createSignal<{ key: string; dir: "asc" | "desc" } | null>(null)
  const [editing, setEditing] = createSignal<Editing | null>(null)
  const [saving, setSaving] = createSignal(false)
  // One line under a row: a conflict ("changed by Nico just now") or a refused cell.
  const [rowNotice, setRowNotice] = createSignal<{ rowId: string; text: string } | null>(null)
  const [adding, setAdding] = createSignal(false)
  const [draft, setDraft] = createSignal<Record<string, unknown>>({})
  const [addError, setAddError] = createSignal<string | null>(null)
  const [confirmDelete, setConfirmDelete] = createSignal<TableRow | null>(null)
  const [historyRow, setHistoryRow] = createSignal<TableRow | null>(null)
  const [historyKey, setHistoryKey] = createSignal(0)
  const [clock, setClock] = createSignal(Date.now())
  // A background change not shown yet because a cell was open or being saved.
  const [missed, setMissed] = createSignal(false)
  // The sync targets whose access the reader holds (a row waiting for it offers them Apply).
  const [heldTargets, setHeldTargets] = createSignal<ReadonlySet<string>>(new Set())
  // The linked row was looked for and is not in the table.
  const [focusMissing, setFocusMissing] = createSignal(false)
  let seq = 0
  let targetsFor: string | null = null
  let focusSought: string | null = null

  onMount(() => {
    void loadPeople(api)
    if (props.now !== undefined) return
    const timer = setInterval(() => setClock(Date.now()), 60_000)
    onCleanup(() => clearInterval(timer))
  })
  const now = () => props.now ?? clock()

  const canEdit = () => {
    const role = table()?.myRole
    return role === "editor" || role === "owner"
  }
  const syncRules = () => table()?.syncRules ?? []
  const ruleOf = (id: string) => syncRules().find((r) => r.id === id)
  /** Columns a live sync rule reads: their editor says a change moves stock. */
  const ruleColumns = createMemo(() => syncRuleColumns(table()?.syncRules))
  const EditorHint: Component<{ column: TableColumn; testid: string }> = (p) => (
    <Show when={ruleColumns().get(p.column.key)}>
      {(rule) => (
        <span data-testid={p.testid} role="note" class="block text-[11.5px] text-text-tertiary">
          {i18n.t("kernel.dashboards.tables.sync.editorHint", {
            app: syncAppName(rule(), i18n.t),
          })}
        </span>
      )}
    </Show>
  )
  const columns = createMemo<TableColumn[]>(
    (prev) =>
      keepOpen(
        keepUnchanged(prev, shownColumns(table()?.columns ?? [], props.columns), (c) => c.key),
        prev,
        editing()?.key,
        (c) => c.key,
      ),
    [],
  )
  const backing = () => table()?.backing
  const isReadThrough = (key: string) => backing()?.readThrough.includes(key) === true
  /** The backing project's name, else "the project". */
  const parentName = () =>
    backingName(api, backing()) ?? i18n.t("kernel.dashboards.tables.theProject")
  /** The add form: a backed table adds a task (its title) with the table's own columns. */
  // Kept by content like `columns`: a reload while someone types in the form keeps its inputs.
  const addColumns = createMemo<TableColumn[]>((prev) => {
    const all = table()?.columns ?? []
    const b = backing()
    const own = b ? all.filter((c) => !b.readThrough.includes(c.key) || c.key === "title") : all
    // A months column is typed month by month in the grid, once the row exists; a formula is
    // computed.
    return keepUnchanged(
      prev,
      own.filter((c) => c.type !== "months" && c.type !== "formula"),
      (c) => c.key,
    )
  }, [])
  const textOpts = () => ({ locale: i18n.locale(), personName, t: i18n.t })
  const cursor = () => cursors()[cursors().length - 1] ?? null

  async function readRows(at: string | null): Promise<TableRow[]> {
    const s = sort()
    const page = await getTableRows(api, props.tableId, {
      cursor: at,
      ...(s ? { sort: s.key, dir: s.dir } : {}),
    })
    setNextCursor(page.nextCursor)
    setColumnNotes(page.columnNotes)
    setCellNotes(page.cellNotes)
    return page.rows
  }

  /**
   * A page read, applied over the rows shown. The row whose cell is open keeps its object (the
   * grid renders rows by reference): a read that lands while someone types, even one that
   * started before the editor opened, never tears the editor down (its blur would save the
   * half-typed value and close it). The save then still sends the version the edit began on,
   * and the change is shown once the editor closes (`missed`).
   */
  function freshRows(prev: TableRow[], page: TableRow[]): TableRow[] {
    const next = keepUnchanged(prev, page, (r) => r.id)
    const open = editing()
    if (!open) return next
    const kept = keepOpen(next, prev, open.rowId, (r) => r.id)
    if (kept !== next) setMissed(true)
    return kept
  }

  /** Reads the table and the current page; a failed read says so, with a retry. */
  async function load(): Promise<void> {
    const mine = ++seq
    if (!table()) setStatus("loading")
    try {
      const info = await getTable(api, props.tableId)
      if (mine !== seq) return
      setTable(info)
      props.onTable?.(info)
      if ((info.syncRules?.length ?? 0) > 0 && targetsFor !== info.id) {
        targetsFor = info.id
        void listSyncTargets(api)
          .then((ts) => setHeldTargets(new Set(ts.filter((x) => x.holdsScopes).map((x) => x.tool))))
          .catch(() => {})
      }
      const page = await readRows(cursor())
      if (mine !== seq) return
      setRows(freshRows(rows(), page))
      setStatus("ready")
      void seekFocus()
    } catch (err) {
      if (mine !== seq) return
      setFailure(tableErrorFrom(err).code === "not_found" ? "not_found" : "error")
      setStatus("error")
    }
  }

  /** Reads the current page again (after a conflict or an undo). */
  async function reloadRows(): Promise<TableRow[]> {
    const mine = ++seq
    const page = await readRows(cursor())
    if (mine === seq) setRows(freshRows(rows(), page))
    return page
  }

  /**
   * A linked row (`?row=`) not on the page shown: the next pages are read (up to FOCUS_PAGES)
   * and the one holding it is shown; a row found nowhere says so once, quietly.
   */
  async function seekFocus(): Promise<void> {
    const id = props.focusRowId
    if (!id || focusSought === id) return
    focusSought = id
    setFocusMissing(false)
    if (rows().some((r) => r.id === id)) return
    const mine = seq
    const trail = [...cursors()]
    let next = nextCursor()
    const s = sort()
    for (let i = 0; i < FOCUS_PAGES && next; i++) {
      const at: string = next
      const page = await getTableRows(api, props.tableId, {
        cursor: at,
        ...(s ? { sort: s.key, dir: s.dir } : {}),
      }).catch(() => null)
      if (!page || mine !== seq) return
      trail.push(at)
      if (page.rows.some((r) => r.id === id)) {
        setCursors(trail)
        setNextCursor(page.nextCursor)
        setColumnNotes(page.columnNotes)
        setCellNotes(page.cellNotes)
        setRows(page.rows)
        return
      }
      next = page.nextCursor
    }
    setFocusMissing(true)
  }

  createEffect(
    on(
      () => [props.tableId, props.reloadKey] as const,
      () => void load(),
    ),
  )
  // The same tab opened again from another link: look for that row.
  createEffect(
    on(
      () => props.focusRowId,
      () => {
        if (status() === "ready") void seekFocus()
      },
      { defer: true },
    ),
  )
  // Live: another person's, an agent's or a routine's change reaches this grid (tables-store).
  // A changed table (its columns) reads everything again; changed rows read the table (its row
  // count) and the page again, unless a cell is being edited or saved (the save reads its row).
  createEffect(
    on(
      () => tableRevision(props.tableId, "table"),
      () => void load(),
      { defer: true },
    ),
  )
  createEffect(
    on(
      () => tableRevision(props.tableId, "rows"),
      () => {
        if (status() !== "ready") return
        if (editing() || saving()) {
          setMissed(true)
          return
        }
        void load()
      },
      { defer: true },
    ),
  )
  // The editor closed and its save is done: show what changed meanwhile.
  createEffect(() => {
    if (!missed() || editing() || saving()) return
    setMissed(false)
    void load()
  })

  function goTo(which: "next" | "previous"): void {
    if (which === "next") {
      const n = nextCursor()
      if (!n) return
      setCursors((c) => [...c, n])
    } else {
      if (cursors().length <= 1) return
      setCursors((c) => c.slice(0, -1))
    }
    setEditing(null)
    void load()
  }

  function sortBy(key: string): void {
    const s = sort()
    setSort(s?.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" })
    setCursors([null])
    void load()
  }

  function replaceRow(answered: TableRow): void {
    const before = rows().find((r) => r.id === answered.id)
    const row = withLookupCells(table()?.columns ?? [], before, answered)
    setRows((prev) => prev.map((r) => (r.id === row.id ? row : r)))
    // A write answers no formula and no sync state: read the page again for what it changed.
    if (table()?.columns.some((c) => c.type === "formula") || syncRules().length > 0) {
      void reloadRows().catch(() => {})
    }
    setHistoryKey((k) => k + 1)
    if (historyRow()?.id === row.id) setHistoryRow(row)
  }

  /** A refused write, said under its row; a conflict reloads the row and names who changed it. */
  async function refused(rowId: string, err: unknown, sent?: TableRow): Promise<void> {
    const e = tableErrorFrom(err)
    if (e.code === "version_conflict") {
      if (e.current) replaceRow(e.current)
      const page = await reloadRows().catch(() => rows())
      const latest = e.current ?? page.find((r) => r.id === rowId)
      // A backed row whose record moved (the task changed in its app): no table actor to name.
      const recordMoved =
        backing() !== undefined &&
        latest !== undefined &&
        (latest.recordVersion !== sent?.recordVersion || isUnknownActor(latest.updatedBy))
      setRowNotice({
        rowId,
        text: !latest
          ? i18n.t("kernel.dashboards.tables.rowGone")
          : recordMoved
            ? i18n.t("kernel.dashboards.tables.recordChanged")
            : i18n.t("kernel.dashboards.tables.changedBy", { name: latest.updatedBy.label }),
      })
      return
    }
    setRowNotice({ rowId, text: refusalText(e.code, e.column, e.message) })
  }

  function refusalText(code: string, column?: string, message?: string): string {
    const label = column ? (table()?.columns.find((c) => c.key === column)?.label ?? column) : null
    if (code === "invalid_cell")
      return label
        ? i18n.t("kernel.dashboards.tables.invalidCellIn", { column: label, reason: message ?? "" })
        : (message ?? i18n.t("kernel.dashboards.tables.saveFailed"))
    if (code === "forbidden") {
      // A refused read-through change: the table may be editable while the tasks are not.
      return backing() && (!column || isReadThrough(column))
        ? i18n.t("kernel.dashboards.tables.projectForbidden", { name: parentName() })
        : i18n.t("kernel.dashboards.tables.forbidden")
    }
    if (code === "limit") return message ?? i18n.t("kernel.dashboards.tables.limit")
    if (code === "not_found") return i18n.t("kernel.dashboards.tables.rowGone")
    return i18n.t("kernel.dashboards.tables.saveFailed")
  }

  async function saveCell(row: TableRow, column: TableColumn, raw: unknown): Promise<void> {
    setEditing(null)
    const parsed = parseCellInput(column, raw)
    if (!parsed.ok) {
      setRowNotice({
        rowId: row.id,
        text:
          parsed.reason === "required"
            ? i18n.t("kernel.dashboards.tables.required", { column: column.label })
            : i18n.t("kernel.dashboards.tables.notANumber", { column: column.label }),
      })
      return
    }
    const before = row.cells[column.key]
    if (JSON.stringify(before ?? null) === JSON.stringify(parsed.value ?? null)) return
    if (isEmptyCell(before) && isEmptyCell(parsed.value)) return
    setSaving(true)
    setRowNotice(null)
    try {
      const [out] = await writeTableRows(api, props.tableId, [
        {
          op: "update",
          id: row.id,
          ifVersion: row.version,
          cells: { [column.key]: parsed.value },
          ...(row.recordVersion !== undefined ? { ifRecordVersion: row.recordVersion } : {}),
        },
      ])
      if (out && !isDeletedRow(out)) replaceRow(out)
    } catch (err) {
      const e = tableErrorFrom(err)
      if (e.code === "forbidden" && !e.column) {
        setRowNotice({ rowId: row.id, text: refusalText(e.code, column.key, e.message) })
        return
      }
      await refused(row.id, err, row)
    } finally {
      setSaving(false)
    }
  }

  /** Saves one month of a months cell: only that month changes (an empty input clears it). */
  async function saveMonth(
    row: TableRow,
    column: TableColumn,
    month: string,
    raw: unknown,
  ): Promise<void> {
    setEditing(null)
    const parsed = parseCellInput(monthColumn(column, month, i18n.locale()), raw)
    if (!parsed.ok) {
      setRowNotice({
        rowId: row.id,
        text: i18n.t("kernel.dashboards.tables.notANumber", { column: column.label }),
      })
      return
    }
    const next = parsed.value as number | null
    if ((monthValue(row.cells[column.key], month) ?? null) === next) return
    setSaving(true)
    setRowNotice(null)
    try {
      const [out] = await writeTableRows(api, props.tableId, [
        {
          op: "update",
          id: row.id,
          ifVersion: row.version,
          cells: { [column.key]: { [month]: next } },
          ...(row.recordVersion !== undefined ? { ifRecordVersion: row.recordVersion } : {}),
        },
      ])
      if (out && !isDeletedRow(out)) replaceRow(out)
    } catch (err) {
      await refused(row.id, err, row)
    } finally {
      setSaving(false)
    }
  }

  function openAdd(): void {
    setDraft({})
    setAddError(null)
    setAdding(true)
  }

  async function saveAdd(): Promise<void> {
    const cells: TableCells = {}
    for (const c of addColumns()) {
      const raw = draft()[c.key]
      if (raw === undefined && !c.required) continue
      const parsed = parseCellInput(c, raw)
      if (!parsed.ok) {
        setAddError(
          parsed.reason === "required"
            ? i18n.t("kernel.dashboards.tables.required", { column: c.label })
            : i18n.t("kernel.dashboards.tables.notANumber", { column: c.label }),
        )
        return
      }
      if (!isEmptyCell(parsed.value) || c.type === "checkbox") cells[c.key] = parsed.value
    }
    setSaving(true)
    setAddError(null)
    try {
      const [out] = await writeTableRows(api, props.tableId, [{ op: "add", cells }])
      setAdding(false)
      if (out && !isDeletedRow(out)) setRows((prev) => [out, ...prev])
      setTable((t) => (t ? { ...t, rowCount: t.rowCount + 1 } : t))
    } catch (err) {
      const e = tableErrorFrom(err)
      setAddError(refusalText(e.code, e.column, e.message))
    } finally {
      setSaving(false)
    }
  }

  async function deleteRow(row: TableRow): Promise<void> {
    setConfirmDelete(null)
    setSaving(true)
    try {
      await writeTableRows(api, props.tableId, [
        { op: "delete", id: row.id, ifVersion: row.version },
      ])
      setRows((prev) => prev.filter((r) => r.id !== row.id))
      setTable((t) => (t ? { ...t, rowCount: Math.max(0, t.rowCount - 1) } : t))
      if (historyRow()?.id === row.id) setHistoryRow(null)
    } catch (err) {
      await refused(row.id, err)
    } finally {
      setSaving(false)
    }
  }

  const isEditing = (row: TableRow, c: TableColumn, month?: string) =>
    editing()?.rowId === row.id && editing()?.key === c.key && editing()?.month === month

  /** How many grid columns a column takes: a months column one per month it shows. */
  const width = (c: TableColumn) => (isMonthly(c) ? Math.max(1, columnMonths(c).length) : 1)
  const hasMonths = () => columns().some(isMonthly)
  const gridWidth = () => columns().reduce((n, c) => n + width(c), 0)

  /** One month of a months cell: its number (with the column's emphasis), else a quiet "to fill"
   *  (a rollup's month without rows reads empty: nothing is to fill there). */
  const MonthView: Component<{ row: TableRow; column: TableColumn; month: string }> = (p) => {
    const value = () => monthValue(p.row.cells[p.column.key], p.month)
    return (
      <Show
        when={value() !== undefined}
        fallback={
          <Show when={p.column.type === "months"}>
            <span
              data-testid={`${tid()}-tofill-${p.row.id}-${p.column.key}-${p.month}`}
              title={i18n.t("kernel.dashboards.tables.toFillHint", {
                month: monthLabel(p.month, i18n.locale(), true),
              })}
              class="text-[11.5px] text-text-tertiary"
            >
              {i18n.t("kernel.dashboards.tables.toFill")}
            </span>
          </Show>
        }
      >
        <span
          data-testid={`${tid()}-month-${p.row.id}-${p.column.key}-${p.month}`}
          data-emphasis={isEmphasized(p.column, value()) ? "on" : undefined}
          class={cn("truncate", isEmphasized(p.column, value()) && "font-semibold text-accent")}
        >
          {formatValue(value() ?? 0, { format: "number", locale: i18n.locale() })}
        </span>
      </Show>
    )
  }

  /** Where a backed table's own columns begin after its read-through ones: a divider. */
  const bandEdge = (c: TableColumn) => {
    if (!backing()) return false
    const cols = columns()
    const i = cols.findIndex((x) => x.key === c.key)
    const prev = cols[i - 1]
    return i > 0 && prev !== undefined && isReadThrough(prev.key) !== isReadThrough(c.key)
  }

  /** Today as a calendar day, on the page's clock (what a deadline cell compares against). */
  const today = () => {
    const d = new Date(now())
    const pad = (n: number) => String(n).padStart(2, "0")
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }

  const CellView: Component<{ row: TableRow; column: TableColumn }> = (p) => {
    const value = () => p.row.cells[p.column.key]
    const text = () => cellText(p.column, value(), textOpts())
    const color = () => choiceColor(p.column, value())
    // A finished record (its provider marks it terminal) has no deadline to miss.
    const deadline = () =>
      p.column.deadline && !p.row.terminal ? deadlineState(value(), today()) : null
    return (
      <Switch
        fallback={
          <span
            data-emphasis={isEmphasized(p.column, value()) ? "on" : undefined}
            class={cn("truncate", isEmphasized(p.column, value()) && "font-semibold text-accent")}
          >
            {text()}
          </span>
        }
      >
        <Match when={p.column.type === "choice" && !isEmptyCell(value()) && color()}>
          {(c) => (
            <span
              data-testid={`${tid()}-pill-${p.row.id}-${p.column.key}`}
              class="inline-flex max-w-full items-center gap-1.5 truncate rounded-full px-2.5 py-0.5 text-[12.5px] text-text-primary"
              style={{ background: `color-mix(in srgb, ${c()} 15%, transparent)` }}
            >
              <span
                aria-hidden="true"
                class="h-[7px] w-[7px] shrink-0 rounded-full"
                style={{ background: c() }}
              />
              {text()}
            </span>
          )}
        </Match>
        <Match when={p.column.type === "choice" && !isEmptyCell(value())}>
          <span class="inline-flex max-w-full truncate rounded-full border border-border-subtle bg-surface-hover px-2 py-0.5 text-[12px] text-text-secondary">
            {text()}
          </span>
        </Match>
        <Match when={p.column.type === "person" && typeof value() === "string" && value()}>
          {(id) => (
            <span class="inline-flex min-w-0 items-center gap-2">
              <Avatar user={{ id: id() as string, name: text(), avatarUrl: null }} pixelSize={22} />
              <span class="truncate">{text()}</span>
            </span>
          )}
        </Match>
        <Match when={deadline()?.tone}>
          <span
            data-testid={`${tid()}-deadline-${p.row.id}-${p.column.key}`}
            data-tone={deadline()?.tone}
            title={
              deadline()?.tone === "late"
                ? i18n.t("kernel.dashboards.tables.pastDue")
                : i18n.t("kernel.dashboards.tables.dueSoon")
            }
            class="flex min-w-[6rem] flex-col gap-1"
          >
            <span
              class={cn(
                "truncate text-[12.5px]",
                // The warning tone fails AA on small text: near reads in the text colour, toned by its track.
                deadline()?.tone === "late" ? "text-error" : "text-text-primary",
              )}
            >
              {text()}
            </span>
            <span aria-hidden="true" class="h-[3px] rounded-sm bg-surface-sunken">
              <span
                class={cn(
                  "block h-[3px] rounded-sm",
                  deadline()?.tone === "late" ? "bg-error" : "bg-warning",
                )}
                style={{ width: `${Math.round((deadline()?.fill ?? 0) * 100)}%` }}
              />
            </span>
          </span>
        </Match>
        <Match when={p.column.type === "choices" && Array.isArray(value())}>
          <span class="flex flex-wrap gap-1">
            <For each={value() as string[]}>
              {(v) => (
                <span class="rounded-full border border-border-subtle bg-surface-hover px-2 py-0.5 text-[12px] text-text-secondary">
                  {v}
                </span>
              )}
            </For>
          </span>
        </Match>
        <Match when={p.column.type === "link" && !isEmptyCell(value())}>
          <span class="truncate">{text()}</span>
        </Match>
      </Switch>
    )
  }

  /** A computed column's header hint: where its cells come from. */
  const computedTitle = (c: TableColumn) =>
    c.type === "formula"
      ? i18n.t("kernel.dashboards.tables.formulaColumn", { expr: c.formula?.expr ?? "" })
      : c.type === "rollup"
        ? i18n.t(
            c.rollup?.agg === "count"
              ? "kernel.dashboards.tables.rollupCountColumn"
              : "kernel.dashboards.tables.rollupSumColumn",
            { value: c.rollup?.value ?? "" },
          )
        : i18n.t("kernel.dashboards.tables.lookupColumn", { tool: c.lookup?.source.tool ?? "" })

  /** Why a computed column is empty on this read (hover for why), under its header. */
  const ColumnNote: Component<{ column: TableColumn }> = (p) => (
    <Show when={columnNotes()[p.column.key]}>
      {(note) => (
        <ColumnNoteBadge note={note()} testid={`${tid()}-note-${p.column.key}`} class="block" />
      )}
    </Show>
  )

  /** Why an empty lookup cell is empty though its row names a value (hover for which). */
  const CellNote: Component<{ row: TableRow; column: TableColumn }> = (p) => (
    <Show when={isEmptyCell(p.row.cells[p.column.key]) && cellNotes()[p.row.id]?.[p.column.key]}>
      {(note) => (
        <CellNoteBadge note={note()} testid={`${tid()}-cellnote-${p.row.id}-${p.column.key}`} />
      )}
    </Show>
  )

  const numeric = (c: TableColumn) =>
    c.type === "number" ||
    c.type === "amount" ||
    c.type === "rollup" ||
    c.type === "formula" ||
    c.lookup?.valueType === "number"

  /** A link cell's label, opening its record through the app's own opener (Enter works too). */
  const LinkOpen: Component<{ row: TableRow; column: TableColumn }> = (p) => {
    const cell = () => p.row.cells[p.column.key]
    const text = () => cellText(p.column, cell(), textOpts())
    const missing = () => {
      const v = cell()
      return isLinkCell(v) && v.missing === true
    }
    // A link to another table's row reads as that row's label (the grid shows the row there);
    // one whose row was deleted reads quietly, struck through, never as an error.
    if (isRowLinkColumn(p.column)) {
      return (
        <span
          data-testid={`${tid()}-rowlink-${p.row.id}-${p.column.key}`}
          data-missing={missing() ? "true" : undefined}
          title={missing() ? i18n.t("kernel.dashboards.tables.rowLinkMissing") : undefined}
          class={cn("min-w-0 truncate", missing() && "text-text-tertiary line-through")}
        >
          {text()}
        </span>
      )
    }
    return (
      <button
        type="button"
        data-testid={`${tid()}-open-${p.row.id}-${p.column.key}`}
        aria-label={i18n.t("kernel.dashboards.tables.openLink", { label: text() })}
        onClick={() => {
          const v = cell()
          if (isLinkCell(v)) {
            openRecordLink(client, {
              kind: "entity",
              app: v.app,
              entityType: v.entityType,
              id: v.id,
            })
          }
        }}
        class="min-w-0 truncate rounded text-left text-accent underline decoration-dotted underline-offset-2 hover:decoration-solid focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent"
      >
        {text()}
      </button>
    )
  }

  return (
    <div
      data-testid={tid()}
      data-state={status()}
      data-role={table()?.myRole}
      class="flex min-w-0 flex-col gap-2"
    >
      <Show when={status() === "ready" && table()}>
        {(t) => (
          <div class="flex items-center gap-2">
            <p
              data-testid={`${tid()}-count`}
              class="min-w-0 flex-1 truncate text-[12px] text-text-tertiary"
            >
              {t().rowCount === 1
                ? i18n.t("kernel.dashboards.tables.rowCountOne")
                : i18n.t("kernel.dashboards.tables.rowCount", { count: t().rowCount })}
              <Show when={!canEdit()}>{` · ${i18n.t("kernel.dashboards.tables.readOnly")}`}</Show>
            </p>
            <Show when={canEdit() && rows().length > 0}>
              <Button
                variant="outline"
                size="sm"
                data-testid={`${tid()}-add`}
                disabled={adding() || saving()}
                onClick={openAdd}
              >
                <Plus size={13} />
                {backing()
                  ? i18n.t("kernel.dashboards.tables.addTask")
                  : i18n.t("kernel.dashboards.tables.add")}
              </Button>
            </Show>
          </div>
        )}
      </Show>

      <Show when={adding()}>
        <form
          data-testid={`${tid()}-add-form`}
          class="flex flex-wrap items-end gap-2 rounded-md border border-border-subtle bg-surface-hover/40 p-2"
          onSubmit={(e) => {
            e.preventDefault()
            void saveAdd()
          }}
        >
          <For each={addFormColumns(addColumns())}>
            {(c) => (
              <div class="flex min-w-[7rem] flex-col gap-1 text-[11.5px] text-text-secondary">
                <span>
                  {c.label}
                  <Show when={c.required}>
                    <span aria-hidden="true"> *</span>
                  </Show>
                </span>
                <CellEditor
                  column={c}
                  value={draft()[c.key]}
                  inline
                  testid={`${tid()}-add-${c.key}`}
                  onCommit={(v) => setDraft((d) => ({ ...d, [c.key]: v }))}
                />
                <EditorHint column={c} testid={`${tid()}-add-sync-hint-${c.key}`} />
              </div>
            )}
          </For>
          <div class="flex items-center gap-2">
            <Button type="submit" size="sm" data-testid={`${tid()}-add-save`} disabled={saving()}>
              {i18n.t("kernel.dashboards.tables.save")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              data-testid={`${tid()}-add-cancel`}
              onClick={() => setAdding(false)}
            >
              {i18n.t("kernel.common.cancel")}
            </Button>
          </div>
          <Show when={addError()}>
            <p data-testid={`${tid()}-add-error`} class="w-full text-[12px] text-error">
              {addError()}
            </p>
          </Show>
        </form>
      </Show>

      <Switch>
        <Match when={status() === "loading"}>
          <div data-testid={`${tid()}-loading`} class="space-y-2 py-2">
            <Skeleton class="h-5 w-full" />
            <Skeleton class="h-5 w-full" />
            <Skeleton class="h-5 w-3/4" />
          </div>
        </Match>
        <Match when={status() === "error"}>
          <p
            data-testid={`${tid()}-error`}
            data-error={failure()}
            class="py-4 text-[13px] text-text-tertiary"
          >
            {failure() === "not_found"
              ? i18n.t("kernel.dashboards.tables.notFound")
              : i18n.t("kernel.dashboards.tables.loadFailed")}{" "}
            <Show when={failure() !== "not_found"}>
              <button
                type="button"
                data-testid={`${tid()}-retry`}
                onClick={() => void load()}
                class="underline underline-offset-2 hover:text-text-secondary"
              >
                {i18n.t("kernel.dashboards.tables.retry")}
              </button>
            </Show>
          </p>
        </Match>
        <Match when={status() === "ready" && rows().length === 0 && cursors().length === 1}>
          <div
            data-testid={`${tid()}-empty`}
            class="flex items-center gap-3 py-3 text-[13px] text-text-tertiary"
          >
            <span>{i18n.t("kernel.dashboards.tables.empty")}</span>
            <Show when={canEdit() && !adding()}>
              <Button variant="outline" size="sm" data-testid={`${tid()}-add`} onClick={openAdd}>
                <Plus size={13} />
                {backing()
                  ? i18n.t("kernel.dashboards.tables.addTask")
                  : i18n.t("kernel.dashboards.tables.add")}
              </Button>
            </Show>
          </div>
        </Match>
        <Match when={status() === "ready"}>
          <Show when={focusMissing()}>
            <p data-testid={`${tid()}-focus-missing`} class="text-[12px] text-text-tertiary">
              {i18n.t("kernel.dashboards.tables.sync.rowNotHere")}
            </p>
          </Show>
          <SyncBulkConfirm
            tableId={props.tableId}
            rows={rows()}
            isOwner={table()?.myRole === "owner"}
            rowName={(r) => rowLabel(columns(), r.cells, textOpts()) || r.id}
            testid={`${tid()}-sync`}
            api={api}
            onDone={() => void reloadRows().catch(() => {})}
          />
          <div class="min-w-0 overflow-x-auto">
            <table data-testid={`${tid()}-grid`} class="w-full border-collapse text-[13px]">
              <thead>
                <Show when={backing()}>
                  <tr data-testid={`${tid()}-bands`}>
                    <For each={columnBands(columns(), isReadThrough, width)}>
                      {(band, i) => (
                        <th
                          scope="colgroup"
                          colSpan={band.span}
                          data-testid={`${tid()}-band-${band.own ? "own" : "record"}`}
                          class={cn(
                            "px-1.5 pt-2 pb-0.5 text-left text-[11px] font-medium tracking-[0.1em] text-text-secondary uppercase",
                            i() > 0 && "border-l border-border",
                          )}
                        >
                          <span class="inline-flex items-center gap-1.5">
                            <Show when={!band.own}>
                              <Link2 size={11} aria-hidden="true" class="shrink-0" />
                            </Show>
                            {band.own
                              ? i18n.t("kernel.dashboards.tables.bandOwn")
                              : i18n.t("kernel.dashboards.tables.bandFrom", { name: parentName() })}
                          </span>
                        </th>
                      )}
                    </For>
                    <th colSpan={2} />
                  </tr>
                </Show>
                <tr class={cn(!hasMonths() && "border-b border-border-subtle")}>
                  <For each={columns()}>
                    {(c) => (
                      <Show
                        when={!isMonthly(c)}
                        fallback={
                          <th
                            scope="colgroup"
                            colSpan={width(c)}
                            data-testid={`${tid()}-months-head-${c.key}`}
                            title={
                              c.type === "rollup" || c.type === "formula"
                                ? computedTitle(c)
                                : undefined
                            }
                            class={cn(
                              "px-1.5 pt-1.5 text-center text-[11.5px] font-normal text-text-tertiary",
                              bandEdge(c) && "border-l border-border",
                            )}
                          >
                            {c.label}
                            <ColumnNote column={c} />
                          </th>
                        }
                      >
                        <th
                          scope="col"
                          rowSpan={hasMonths() ? 2 : undefined}
                          aria-sort={
                            sort()?.key === c.key
                              ? sort()?.dir === "asc"
                                ? "ascending"
                                : "descending"
                              : undefined
                          }
                          class={cn(
                            "px-1.5 py-1.5 font-normal",
                            numeric(c) ? "text-right" : "text-left",
                            bandEdge(c) && "border-l border-border",
                          )}
                        >
                          <Show when={isComputed(c)}>
                            <span
                              data-testid={`${tid()}-${c.type}-${c.key}`}
                              title={computedTitle(c)}
                              class="inline-flex items-center gap-1 text-[11.5px] text-text-tertiary"
                            >
                              <Radio size={11} aria-hidden="true" class="shrink-0 opacity-70" />
                              {c.label}
                            </span>
                            <ColumnNote column={c} />
                          </Show>
                          <Show when={!isComputed(c)}>
                            <button
                              type="button"
                              data-testid={`${tid()}-sort-${c.key}`}
                              data-source={
                                backing() ? (isReadThrough(c.key) ? "record" : "own") : undefined
                              }
                              title={
                                backing()
                                  ? isReadThrough(c.key)
                                    ? i18n.t("kernel.dashboards.tables.fromProjectColumn", {
                                        name: parentName(),
                                      })
                                    : i18n.t("kernel.dashboards.tables.ownColumn")
                                  : undefined
                              }
                              onClick={() => sortBy(c.key)}
                              class="inline-flex items-center gap-1 text-[11.5px] text-text-tertiary hover:text-text-secondary"
                            >
                              <Show when={isReadThrough(c.key)}>
                                <Link2
                                  size={11}
                                  data-testid={`${tid()}-from-record-${c.key}`}
                                  aria-label={i18n.t("kernel.dashboards.tables.fromProjectColumn", {
                                    name: parentName(),
                                  })}
                                  class="shrink-0 opacity-70"
                                />
                              </Show>
                              {c.label}
                              <Show when={sort()?.key === c.key}>
                                {sort()?.dir === "asc" ? " ↑" : " ↓"}
                              </Show>
                            </button>
                          </Show>
                        </th>
                      </Show>
                    )}
                  </For>
                  <th
                    scope="col"
                    rowSpan={hasMonths() ? 2 : undefined}
                    class="px-1.5 py-1.5 text-left text-[11.5px] font-normal text-text-tertiary"
                  >
                    {i18n.t("kernel.dashboards.tables.lastChange")}
                  </th>
                  <th scope="col" rowSpan={hasMonths() ? 2 : undefined} class="w-8">
                    <span class="sr-only">{i18n.t("kernel.dashboards.tables.rowActions")}</span>
                  </th>
                </tr>
                <Show when={hasMonths()}>
                  <tr class="border-b border-border-subtle">
                    <For each={columns().filter(isMonthly)}>
                      {(c) => (
                        <For each={columnMonths(c)}>
                          {(m, i) => (
                            <th
                              scope="col"
                              data-testid={`${tid()}-month-head-${c.key}-${m}`}
                              class={cn(
                                "px-1.5 pb-1.5 text-right text-[11.5px] font-normal text-text-tertiary",
                                i() === 0 && bandEdge(c) && "border-l border-border",
                              )}
                            >
                              {monthLabel(m, i18n.locale())}
                            </th>
                          )}
                        </For>
                      )}
                    </For>
                  </tr>
                </Show>
              </thead>
              <tbody>
                <For each={rows()}>
                  {(row) => (
                    <>
                      <tr
                        data-testid={`${tid()}-row-${row.id}`}
                        data-focused={row.id === props.focusRowId ? "true" : undefined}
                        aria-current={row.id === props.focusRowId ? "true" : undefined}
                        title={
                          row.id === props.focusRowId
                            ? i18n.t("kernel.dashboards.tables.sync.rowFocused")
                            : undefined
                        }
                        ref={(el) => {
                          if (row.id === props.focusRowId) {
                            queueMicrotask(() => el.scrollIntoView?.({ block: "center" }))
                          }
                        }}
                        class={cn(
                          "border-b border-border-subtle align-middle",
                          row.id === props.focusRowId && "bg-accent-wash",
                        )}
                      >
                        <For each={columns()}>
                          {(c) => (
                            <Show
                              when={!isMonthly(c)}
                              fallback={
                                <For each={columnMonths(c)}>
                                  {(m, i) => (
                                    <td
                                      data-testid={`${tid()}-cell-${row.id}-${c.key}-${m}`}
                                      class={cn(
                                        "px-1.5 py-1.5 text-right tabular-nums",
                                        i() === 0 && bandEdge(c) && "border-l border-border",
                                      )}
                                    >
                                      <Switch>
                                        <Match when={isEditing(row, c, m)}>
                                          <CellEditor
                                            column={monthColumn(c, m, i18n.locale())}
                                            value={monthValue(row.cells[c.key], m)}
                                            testid={`${tid()}-editor-${row.id}-${c.key}-${m}`}
                                            onCommit={(v) => void saveMonth(row, c, m, v)}
                                            onCancel={() => setEditing(null)}
                                          />
                                        </Match>
                                        <Match when={canEdit() && c.type === "months"}>
                                          <button
                                            type="button"
                                            data-testid={`${tid()}-edit-${row.id}-${c.key}-${m}`}
                                            aria-label={i18n.t(
                                              "kernel.dashboards.tables.editMonth",
                                              {
                                                column: c.label,
                                                month: monthLabel(m, i18n.locale(), true),
                                              },
                                            )}
                                            disabled={saving()}
                                            onClick={() => {
                                              setRowNotice(null)
                                              setEditing({ rowId: row.id, key: c.key, month: m })
                                            }}
                                            class="flex min-h-6 w-full min-w-[2.5rem] items-center justify-end rounded px-1 hover:bg-surface-hover"
                                          >
                                            <MonthView row={row} column={c} month={m} />
                                          </button>
                                        </Match>
                                        <Match when={true}>
                                          <span class="flex min-h-6 items-center justify-end px-1">
                                            <MonthView row={row} column={c} month={m} />
                                          </span>
                                        </Match>
                                      </Switch>
                                    </td>
                                  )}
                                </For>
                              }
                            >
                              <td
                                data-testid={`${tid()}-cell-${row.id}-${c.key}`}
                                class={cn(
                                  "max-w-[16rem] px-1.5 py-1.5",
                                  numeric(c) && "text-right tabular-nums",
                                  bandEdge(c) && "border-l border-border",
                                )}
                              >
                                <Switch>
                                  <Match when={c.type === "checkbox"}>
                                    <input
                                      type="checkbox"
                                      data-testid={`${tid()}-check-${row.id}-${c.key}`}
                                      aria-label={c.label}
                                      checked={row.cells[c.key] === true}
                                      disabled={!canEdit() || saving()}
                                      onChange={(e) =>
                                        void saveCell(row, c, e.currentTarget.checked)
                                      }
                                    />
                                  </Match>
                                  <Match when={isComputed(c)}>
                                    <span
                                      data-testid={`${tid()}-${c.type}-cell-${row.id}-${c.key}`}
                                      class={cn(
                                        "flex min-h-6 items-center px-1",
                                        numeric(c) ? "justify-end" : "justify-start",
                                      )}
                                    >
                                      <CellView row={row} column={c} />
                                      <CellNote row={row} column={c} />
                                    </span>
                                  </Match>
                                  <Match when={isEditing(row, c)}>
                                    <CellEditor
                                      column={c}
                                      value={row.cells[c.key]}
                                      testid={`${tid()}-editor-${row.id}-${c.key}`}
                                      onCommit={(v) => void saveCell(row, c, v)}
                                      onCancel={() => setEditing(null)}
                                    />
                                    <EditorHint
                                      column={c}
                                      testid={`${tid()}-sync-hint-${row.id}-${c.key}`}
                                    />
                                  </Match>
                                  <Match when={isLinkCell(row.cells[c.key])}>
                                    <span class="flex min-h-6 items-center gap-1 px-1">
                                      <LinkOpen row={row} column={c} />
                                      <Show when={canEdit()}>
                                        <button
                                          type="button"
                                          data-testid={`${tid()}-edit-${row.id}-${c.key}`}
                                          aria-label={i18n.t("kernel.dashboards.tables.editCell", {
                                            column: c.label,
                                          })}
                                          title={i18n.t("kernel.dashboards.tables.editCell", {
                                            column: c.label,
                                          })}
                                          disabled={saving()}
                                          onClick={() => {
                                            setRowNotice(null)
                                            setEditing({ rowId: row.id, key: c.key })
                                          }}
                                          class="flex h-5 w-5 shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-surface-hover hover:text-text-secondary"
                                        >
                                          <Pencil size={11} />
                                        </button>
                                      </Show>
                                    </span>
                                  </Match>
                                  <Match when={canEdit()}>
                                    <button
                                      type="button"
                                      data-testid={`${tid()}-edit-${row.id}-${c.key}`}
                                      aria-label={i18n.t("kernel.dashboards.tables.editCell", {
                                        column: c.label,
                                      })}
                                      disabled={saving()}
                                      onClick={() => {
                                        setRowNotice(null)
                                        setEditing({ rowId: row.id, key: c.key })
                                      }}
                                      class={cn(
                                        "flex min-h-6 w-full min-w-[2rem] items-center rounded px-1 hover:bg-surface-hover",
                                        numeric(c) ? "justify-end" : "justify-start",
                                      )}
                                    >
                                      <CellView row={row} column={c} />
                                    </button>
                                  </Match>
                                  <Match when={true}>
                                    <span class="flex min-h-6 items-center px-1">
                                      <CellView row={row} column={c} />
                                    </span>
                                  </Match>
                                </Switch>
                              </td>
                            </Show>
                          )}
                        </For>
                        <td class="px-1.5 py-1.5">
                          <For each={syncCellsOf(row.cells)}>
                            {(cell) => (
                              <span class="mb-1 block">
                                <SyncBadge
                                  tableId={props.tableId}
                                  rowId={row.id}
                                  cell={cell}
                                  rule={ruleOf(cell.ruleId)}
                                  canApply={(() => {
                                    const tool = ruleOf(cell.ruleId)?.target.tool
                                    return tool !== undefined && heldTargets().has(tool)
                                  })()}
                                  isOwner={table()?.myRole === "owner"}
                                  testid={`${tid()}-sync-${row.id}-${cell.ruleId}`}
                                  api={api}
                                  onApplied={() => void reloadRows().catch(() => {})}
                                />
                              </span>
                            )}
                          </For>
                          <Show when={isStale(row.updatedAt, now(), props.staleAfterDays)}>
                            <span
                              data-testid={`${tid()}-stale-${row.id}`}
                              title={i18n.t("kernel.dashboards.tables.toConfirmHint", {
                                days: props.staleAfterDays ?? 0,
                              })}
                              class="mb-0.5 inline-flex rounded-full border border-border-subtle px-1.5 text-[11px] text-text-secondary"
                            >
                              {i18n.t("kernel.dashboards.tables.toConfirm")}
                            </span>
                          </Show>
                          <button
                            type="button"
                            data-testid={`${tid()}-history-${row.id}`}
                            title={row.updatedAt}
                            aria-label={i18n.t("kernel.dashboards.tables.openHistory")}
                            onClick={() => setHistoryRow(historyRow()?.id === row.id ? null : row)}
                            class="flex items-center gap-1 whitespace-nowrap text-[12px] text-text-tertiary hover:text-text-secondary"
                          >
                            <History size={12} class="shrink-0" />
                            {backing() && isUnknownActor(row.updatedBy)
                              ? i18n.t("kernel.dashboards.tables.recordLastChange", {
                                  when: relativeTime(row.updatedAt, now(), i18n.locale(), i18n.t),
                                })
                              : i18n.t("kernel.dashboards.tables.lastChangeBy", {
                                  name: row.updatedBy.label,
                                  when: relativeTime(row.updatedAt, now(), i18n.locale(), i18n.t),
                                })}
                          </button>
                        </td>
                        <td class="px-1 py-1.5 text-right">
                          <Show when={canEdit() && backing()}>
                            <span
                              data-testid={`${tid()}-delete-off-${row.id}`}
                              title={i18n.t("kernel.dashboards.tables.deleteRowBacked", {
                                name: parentName(),
                              })}
                              class="flex h-6 w-6 items-center justify-center text-text-tertiary opacity-40"
                            >
                              <Trash2
                                size={13}
                                aria-label={i18n.t("kernel.dashboards.tables.deleteRowBacked", {
                                  name: parentName(),
                                })}
                              />
                            </span>
                          </Show>
                          <Show when={canEdit() && !backing()}>
                            <button
                              type="button"
                              data-testid={`${tid()}-delete-${row.id}`}
                              aria-label={i18n.t("kernel.dashboards.tables.deleteRow")}
                              title={i18n.t("kernel.dashboards.tables.deleteRow")}
                              disabled={saving()}
                              onClick={() => setConfirmDelete(row)}
                              class="flex h-6 w-6 items-center justify-center rounded text-text-tertiary hover:bg-surface-hover hover:text-text-secondary disabled:opacity-50"
                            >
                              <Trash2 size={13} />
                            </button>
                          </Show>
                        </td>
                      </tr>
                      <Show when={rowNotice()?.rowId === row.id}>
                        <tr data-testid={`${tid()}-notice-${row.id}`}>
                          <td
                            colSpan={gridWidth() + 2}
                            class="px-1.5 pb-1.5 text-[12px] text-text-tertiary"
                          >
                            {rowNotice()?.text}
                          </td>
                        </tr>
                      </Show>
                    </>
                  )}
                </For>
              </tbody>
            </table>
          </div>
          <Show when={cursors().length > 1 || nextCursor()}>
            <div
              data-testid={`${tid()}-pager`}
              class="flex items-center justify-end gap-2 text-[12px] text-text-tertiary"
            >
              <span data-testid={`${tid()}-page`}>
                {i18n.t("kernel.dashboards.tables.page", { page: cursors().length })}
              </span>
              <Button
                variant="ghost"
                size="sm"
                data-testid={`${tid()}-prev`}
                disabled={cursors().length <= 1}
                onClick={() => goTo("previous")}
              >
                {i18n.t("kernel.dashboards.tables.previous")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                data-testid={`${tid()}-next`}
                disabled={!nextCursor()}
                onClick={() => goTo("next")}
              >
                {i18n.t("kernel.dashboards.tables.next")}
              </Button>
            </div>
          </Show>
        </Match>
      </Switch>

      <Show when={historyRow()}>
        {(r) => (
          <div class="rounded-md border border-border-subtle p-3">
            <RowHistoryPanel
              tableId={props.tableId}
              columns={table()?.columns ?? []}
              rowId={r().id}
              title={(() => {
                const label = rowLabel(columns(), r().cells, textOpts())
                return label
                  ? i18n.t("kernel.dashboards.tables.historyOf", { row: label })
                  : i18n.t("kernel.dashboards.tables.history")
              })()}
              canUndo={canEdit()}
              reloadKey={historyKey()}
              now={now()}
              testid={`${tid()}-row-history`}
              onClose={() => setHistoryRow(null)}
              onUndone={() => void reloadRows().catch(() => {})}
            />
          </div>
        )}
      </Show>

      <TableConfirmDialog
        open={confirmDelete() !== null}
        title={i18n.t("kernel.dashboards.tables.deleteRowTitle")}
        body={i18n.t("kernel.dashboards.tables.deleteRowBody")}
        confirmLabel={i18n.t("kernel.common.delete")}
        testid={`${tid()}-delete-dialog`}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          const r = confirmDelete()
          if (r) void deleteRow(r)
        }}
      />
    </div>
  )
}
