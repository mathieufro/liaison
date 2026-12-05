// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A table read's computed columns, in one step after the rows are read (outside the table's
// transaction): lookup columns (an app's tool, as the reader: tables/lookup.ts), then the formula
// columns, from the row's computed cell values (tables/formula.ts), rollups included (computed in
// the table's transaction before this step, tables/rollup.ts). Every read that returns rows goes
// through here: the grid and kernel__tables_query (listRows) and a dashboard table source
// (execute.ts).
import type { UserContext } from "~/db/rls"
import { dashboardTimezone } from "~/modules/dashboards/org-timezone"
import { dayIn } from "~/modules/dashboards/relative-dates"
import type { Column } from "~/modules/dashboards/tables/columns"
import { isMonthly, monthWindow } from "~/modules/dashboards/tables/columns"
import { applyFormulas, failedFormulas, isMonthsFormula } from "~/modules/dashboards/tables/formula"
import { applyLookups, type CellNotes } from "~/modules/dashboards/tables/lookup"

/** Does a read of these columns need the org's current month (a months column, a rollup by
 *  month, a months-shaped formula)? */
export function needsMonth(columns: readonly Column[]): boolean {
  return columns.some((c) => isMonthly(c) || isMonthsFormula(c, columns))
}

/** The org's current month, YYYY-MM in its timezone. */
export async function orgMonth(orgId: string): Promise<string> {
  return dayIn(await dashboardTimezone(orgId), new Date()).slice(0, 7)
}

/**
 * The rows with every computed column's cells in; a note per column whose cells are empty for a
 * reason (a lookup whose read failed, a formula reading a column whose read failed: `failed`
 * names those the caller read before, the rollups); and a note per lookup cell no tool row
 * matched, by row id then column key.
 */
export async function applyComputedColumns<
  R extends { id: string; cells: Record<string, unknown> },
>(
  viewer: UserContext,
  tableId: string,
  columns: readonly Column[],
  rows: readonly R[],
  opts: { signal?: AbortSignal; failed?: Readonly<Record<string, string>> } = {},
): Promise<{ rows: R[]; notes: Record<string, string>; cellNotes: CellNotes }> {
  const looked = await applyLookups(viewer, tableId, columns, rows, opts)
  if (!columns.some((c) => c.type === "formula")) return looked
  const month = columns.some((c) => isMonthsFormula(c, columns))
    ? await orgMonth(viewer.orgId)
    : null
  const failed = { ...opts.failed, ...looked.notes }
  return {
    rows: applyFormulas(columns, looked.rows, (c) => (month ? monthWindow(c, month) : []), failed),
    notes: { ...looked.notes, ...failedFormulas(columns, failed) },
    cellNotes: looked.cellNotes,
  }
}
