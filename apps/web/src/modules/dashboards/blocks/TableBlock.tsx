// SPDX-License-Identifier: FSL-1.1-ALv2
import { CardTable, type CardTableColumn } from "@liaison/app-ui/card-table"
import { type Component, For, type JSX, Show, useContext } from "solid-js"
import { useI18n } from "~/modules/i18n/i18n-context"
import { ApiContext } from "~/modules/shell/ApiContext"
import type { DashboardColumn, TableData } from "../dashboards-client"
import { formatValue } from "./format"
import { CellNoteBadge, ColumnNoteBadge } from "./table-notes"
import { BlockSyncCell, createHeldTools } from "./table-sync"

export interface TableBlockProps {
  /** The org's time zone: timestamps read in it. */
  timeZone?: string
  data: TableData
  currency?: string
  locale?: string
  /** Shown instead of "No data for this block yet" (names the range the block follows). */
  emptyText?: string
  /** A row picked: the dashboard opens the rows behind it. Its first cell is then a button. */
  onPickRow?: (index: number) => void
}

interface KeyedRow {
  key: string
  row: Record<string, unknown>
}

const NUMERIC = new Set(["number", "currency", "percent"])
/** Columns past this many fold behind a row's chevron on a phone card. */
const VISIBLE_COLUMNS = 4

/** The table's columns as CardTable sees them: the first anchors the row, figures align right. */
export function tableColumns(
  columns: DashboardColumn[],
  fmt: (value: unknown, column: DashboardColumn) => string,
  pick?: { onPick: (index: number) => void; label: (text: string) => string },
  /** Why an empty cell is empty: its column's read failed, or no tool row matched its value. */
  note?: (row: KeyedRow, column: DashboardColumn) => JSX.Element | undefined,
): Array<CardTableColumn<KeyedRow>> {
  return columns.map((c, i) => {
    const numeric = c.format !== undefined && NUMERIC.has(c.format)
    return {
      key: c.field,
      header: c.label,
      cell: (r: KeyedRow) => {
        const empty =
          r.row[c.field] === null || r.row[c.field] === undefined || r.row[c.field] === ""
        const why = empty ? note?.(r, c) : undefined
        if (why) return why
        const text = fmt(r.row[c.field], c)
        if (i !== 0 || !pick) return text
        return (
          <button
            type="button"
            data-testid={`block-table-pick-${r.key}`}
            aria-label={pick.label(text)}
            onClick={(e) => {
              e.stopPropagation()
              pick.onPick(Number(r.key))
            }}
            class="max-w-full truncate text-left underline decoration-border underline-offset-2 hover:text-text hover:decoration-text-tertiary"
          >
            {text}
          </button>
        )
      },
      role:
        i === 0
          ? "anchor"
          : i >= VISIBLE_COLUMNS
            ? "fold"
            : numeric || c.format === "date"
              ? "meta"
              : "secondary",
      align: numeric ? "right" : undefined,
      numeric: numeric || undefined,
    }
  })
}

/** Rows and columns on the shared CardTable: a table on a desktop, cards on a phone. */
export const TableBlock: Component<TableBlockProps> = (props) => {
  const i18n = useI18n()
  const locale = () => props.locale ?? i18n.locale()
  const rows = (): KeyedRow[] => props.data.rows.map((row, i) => ({ key: String(i), row }))
  const client = useContext(ApiContext)
  // A dashboard table with sync rules: each row's stock state, as the grid shows it (T5d).
  const heldTools = createHeldTools(props.data.sync ? (client ?? null) : null)
  const syncColumn = (): Array<CardTableColumn<KeyedRow>> => {
    const sync = props.data.sync
    if (!sync) return []
    return [
      {
        key: "_sync",
        header: i18n.t("kernel.dashboards.tables.sync.column"),
        cell: (r: KeyedRow) => (
          <BlockSyncCell
            sync={sync}
            index={Number(r.key)}
            heldTools={heldTools()}
            testid={`block-table-sync-${r.key}`}
          />
        ),
        role: "meta",
      },
    ]
  }
  const columns = () => [
    ...tableColumns(
      props.data.columns,
      (value, c) =>
        formatValue(value, {
          format: c.format,
          currency: props.currency,
          locale: locale(),
          timeZone: props.timeZone,
        }),
      props.onPickRow
        ? {
            onPick: props.onPickRow,
            label: (label) => i18n.t("kernel.dashboards.drillShowFor", { label }),
          }
        : undefined,
      (r, c) => {
        const cell = props.data.cellNotes?.[Number(r.key)]?.[c.field]
        if (cell)
          return <CellNoteBadge note={cell} testid={`block-table-cellnote-${r.key}-${c.field}`} />
        const column = props.data.notes?.[c.field]
        if (column) {
          return (
            <ColumnNoteBadge note={column} testid={`block-table-cellnote-${r.key}-${c.field}`} />
          )
        }
        return undefined
      },
    ),
    ...syncColumn(),
  ]
  // The columns whose read failed, named once above the table (each empty cell says so too).
  const failed = () => props.data.columns.filter((c) => props.data.notes?.[c.field])
  return (
    <div data-testid="block-table" class="min-w-0 overflow-x-auto">
      <Show when={failed().length}>
        <ul class="mb-1 flex flex-wrap gap-x-3 gap-y-0.5">
          <For each={failed()}>
            {(c) => (
              <li class="text-[11px] text-text-tertiary">
                {c.label}:{" "}
                <ColumnNoteBadge
                  note={props.data.notes?.[c.field] ?? ""}
                  testid={`block-table-note-${c.field}`}
                />
              </li>
            )}
          </For>
        </ul>
      </Show>
      <CardTable
        rows={rows()}
        rowKey={(r) => r.key}
        columns={columns()}
        floor="flexible"
        rowTestid={(r) => `block-table-row-${r.key}`}
        onRowClick={props.onPickRow ? (r) => props.onPickRow?.(Number(r.key)) : undefined}
        emptyState={
          <p data-testid="block-empty" class="py-4 text-[13px] text-text-tertiary">
            {props.emptyText ?? i18n.t("kernel.dashboards.noData")}
          </p>
        }
      />
    </div>
  )
}
