// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The rows a held sync change moves (A7), every one of them: a change that moved many rows at
// once waits for the table's owner, and the banner that asks must list the whole change, not only
// the rows on the page the grid happens to show. Read as the reader (RLS), like the `_sync` cell:
// a reader of the table reads it, nobody else.
import { and, eq, inArray } from "drizzle-orm"
import { type UserContext, withRlsContext } from "~/db/rls"
import { appDocuments, dashboardTableSyncLedger } from "~/db/schema/kernel"
import {
  assertRead,
  loadTable,
  TABLES_STORE_APP,
  tableCollection,
} from "~/modules/dashboards/tables/service"

/** The ledger's row entry (one per rule and row; its items hold the per-item lines). */
const ROW_ENTRY = ""
/** Rows listed per change set at most (the banner names the first ones and counts the rest). */
export const HELD_ROWS_MAX = 500

export interface HeldSyncRow {
  rowId: string
  ruleId: string
  applied: number
  appliedDefects: number
  desired: number
  desiredDefects: number
  /** The row's own cells, so the reader names it as the grid does. */
  cells: Record<string, unknown>
}

export interface HeldSyncSet {
  changeSet: string
  /** Rows the change holds in all (`rows` may stop at HELD_ROWS_MAX). */
  count: number
  rows: HeldSyncRow[]
}

/** Every change set of the table waiting for its owner, with all the rows each one holds. */
export async function listHeldSyncChanges(
  viewer: UserContext,
  tableId: string,
): Promise<{ sets: HeldSyncSet[] }> {
  assertRead(viewer)
  return withRlsContext(viewer, async (t) => {
    await loadTable(t, viewer, tableId)
    const held = await t
      .select()
      .from(dashboardTableSyncLedger)
      .where(
        and(
          eq(dashboardTableSyncLedger.orgId, viewer.orgId),
          eq(dashboardTableSyncLedger.tableId, tableId),
          eq(dashboardTableSyncLedger.itemRef, ROW_ENTRY),
          eq(dashboardTableSyncLedger.state, "waiting_confirmation"),
        ),
      )
    const bySet = new Map<string, typeof held>()
    for (const e of held) {
      if (!e.changeSet) continue
      const list = bySet.get(e.changeSet) ?? []
      list.push(e)
      bySet.set(e.changeSet, list)
    }
    if (bySet.size === 0) return { sets: [] }
    const listed = [...bySet.values()].flatMap((l) => l.slice(0, HELD_ROWS_MAX))
    const rowIds = [...new Set(listed.map((e) => e.rowId))]
    const [items, docs] = await Promise.all([
      t
        .select()
        .from(dashboardTableSyncLedger)
        .where(
          and(
            eq(dashboardTableSyncLedger.orgId, viewer.orgId),
            eq(dashboardTableSyncLedger.tableId, tableId),
            inArray(dashboardTableSyncLedger.rowId, rowIds),
          ),
        ),
      t
        .select({ docId: appDocuments.docId, data: appDocuments.data })
        .from(appDocuments)
        .where(
          and(
            eq(appDocuments.orgId, viewer.orgId),
            eq(appDocuments.app, TABLES_STORE_APP),
            eq(appDocuments.collection, tableCollection(tableId)),
            inArray(appDocuments.docId, rowIds),
          ),
        ),
    ])
    const cellsOf = new Map(docs.map((d) => [d.docId, d.data as Record<string, unknown>]))
    const sets: HeldSyncSet[] = []
    for (const [changeSet, entries] of bySet) {
      const ordered = [...entries].sort((a, b) => a.rowId.localeCompare(b.rowId))
      sets.push({
        changeSet,
        count: entries.length,
        rows: ordered.slice(0, HELD_ROWS_MAX).map((e) => {
          const mine = items.filter(
            (i) => i.ruleId === e.ruleId && i.rowId === e.rowId && i.itemRef !== ROW_ENTRY,
          )
          return {
            rowId: e.rowId,
            ruleId: e.ruleId,
            applied: e.appliedQty + mine.reduce((n, i) => n + i.appliedQty, 0),
            appliedDefects: e.appliedDefects + mine.reduce((n, i) => n + i.appliedDefects, 0),
            desired: e.desiredQty,
            desiredDefects: e.desiredDefects,
            cells: cellsOf.get(e.rowId) ?? {},
          }
        }),
      })
    }
    return { sets }
  })
}
