// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.dashboards

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.BinaryAnswer
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.CreateDashboardDataSpecBlocksItem
import sh.liaison.core.contract.CreateDashboardDataSpecCompare
import sh.liaison.core.contract.CreateDashboardDataSpecTimeRange
import sh.liaison.core.contract.CreateDashboardDataSpecTimeRangePreset
import sh.liaison.core.contract.CreateDashboardData
import sh.liaison.core.contract.CreateDashboardTableRequest
import sh.liaison.core.contract.DuplicateDashboardRequest
import sh.liaison.core.contract.GetDashboardBlockDataData
import sh.liaison.core.contract.GetDashboardData
import sh.liaison.core.contract.GetDashboardDataDefaultRangeTimeRange
import sh.liaison.core.contract.GetDashboardVersionData
import sh.liaison.core.contract.ListDashboardTableChangesData
import sh.liaison.core.contract.ListDashboardVersionsDataVersionsItem
import sh.liaison.core.contract.ListDashboardsDataItem
import sh.liaison.core.contract.SearchDashboardTableLinksDataItemsItem
import sh.liaison.core.contract.SetDashboardViewerStateRequest
import sh.liaison.core.contract.UndoDashboardTableChangeData
import sh.liaison.core.contract.UpdateDashboardTableRequest
import sh.liaison.core.contract.WriteDashboardTableRowsRequest
import sh.liaison.core.contract.WriteDashboardTableRowsRequestOpsItem
import sh.liaison.core.contract.WriteDashboardTableRowsRequestOpsItemAdd
import sh.liaison.core.contract.WriteDashboardTableRowsRequestOpsItemDelete
import sh.liaison.core.contract.WriteDashboardTableRowsRequestOpsItemUpdate

/** The dashboards index: the person's own and the team's, and the tables. */
@Serializable
data class DashboardsIndex(val yours: List<ListDashboardsDataItem>, val team: List<ListDashboardsDataItem>, val tables: List<TableInfo>) {
    /** Narrowed by a filter (title, owner, description), case-insensitively. */
    fun filtered(query: String): DashboardsIndex {
        val q = query.trim().lowercase()
        if (q.isEmpty()) return this
        fun hit(d: ListDashboardsDataItem) = listOfNotNull(d.title, d.ownerName, d.description).any { it.lowercase().contains(q) }
        return DashboardsIndex(yours.filter(::hit), team.filter(::hit), tables.filter { it.name.lowercase().contains(q) })
    }

    val isEmpty: Boolean get() = yours.isEmpty() && team.isEmpty() && tables.isEmpty()

    companion object {
        /** Split as the web's index: "Yours" (owned by the person), "Shared with the team" (the rest). */
        fun of(all: List<ListDashboardsDataItem>, tables: List<TableInfo>, selfId: String?): DashboardsIndex {
            val (mine, others) = all.sortedByDescending { it.updatedAt }.partition { it.ownerUserId != null && it.ownerUserId == selfId }
            return DashboardsIndex(mine, others, tables.sortedBy { it.name.lowercase() })
        }
    }
}

/** A dashboard as opened: its record and spec, and the range and filters it opens on. */
@Serializable
data class OpenDashboard(val view: GetDashboardData, val choice: RangeChoice, val filters: FilterState) {
    val blocks: List<CreateDashboardDataSpecBlocksItem> get() = view.spec.blocks

    /** The dashboard's own default range (Back to the dashboard's default). */
    val defaultChoice: RangeChoice get() = DashboardsClient.choiceOf(view.defaultRange.timeRange, view.defaultRange.compare) ?: RangeChoice.DEFAULT

    /** The range differs from the dashboard's default. */
    val rangeChanged: Boolean get() = choice != defaultChoice
}

/**
 * The dashboards and tables REST for the native screens (`/api/dashboards`, typed LiaisonApi
 * calls only). Reads follow a block's range and filters; the person's remembered range and
 * filters are kept on the server (viewer state, set-style PUT: sending it again is harmless).
 * Creates and row writes carry the screen's request key (RequestKeys), so a press repeated
 * after a lost answer runs once. The layout, the filters' definitions, the title and a
 * version restore are edited on the web (D22, D26): nothing here writes them.
 */
class DashboardsClient(private val api: LiaisonApi) {
    // ---- index ---------------------------------------------------------------------------

    suspend fun index(selfId: String?): DashboardsIndex =
        DashboardsIndex.of(api.listDashboards(), api.listDashboardTables().tables, selfId)

    // ---- one dashboard -------------------------------------------------------------------

    /** The dashboard with the range a link asked for (each valid part), else the remembered one, else its default. */
    suspend fun open(id: String, link: LinkChoice = LinkChoice()): OpenDashboard {
        val view = api.getDashboard(id)
        val saved = choiceOf(view.range.timeRange, view.range.compare)
        val choice = DashboardTime.initialChoice(link, saved)
        val filters = FilterState.of(view.spec.filters, view.filters.values, view.defaultFilters)
        return OpenDashboard(view, choice, filters)
    }

    /** One block's figures for [choice] and [filters]; [refresh] reads its source again (rate-limited). */
    suspend fun blockData(dashboard: GetDashboardData, block: CreateDashboardDataSpecBlocksItem, choice: RangeChoice, filters: FilterState, refresh: Boolean = false): BlockView =
        DashboardBlocks.view(block, readBlock(dashboard.id, block.id, choice, filters, refresh))

    /** One block's answer as the server sent it (what the offline copy keeps). */
    suspend fun readBlock(dashboardId: String, blockId: String, choice: RangeChoice, filters: FilterState, refresh: Boolean = false): GetDashboardBlockDataData =
        api.getDashboardBlockData(
            dashboardId, blockId,
            range = choice.rangeWire, from = choice.fromWire, to = choice.toWire, compare = choice.compare.wire,
            refresh = if (refresh) "1" else null,
            filters = filters.request,
        )

    /** A page of the rows behind a block or a figure. */
    suspend fun drill(dashboardId: String, blockId: String, target: DrillTarget, choice: RangeChoice, filters: FilterState, offset: Long = 0): DrillPage {
        val d = api.getDashboardBlockRows(
            dashboardId, blockId,
            range = choice.rangeWire, from = choice.fromWire, to = choice.toWire,
            category = target.category, series = target.series, layer = target.layer, row = target.row?.toString(),
            offset = offset.toString(), limit = DRILL_PAGE.toString(),
            filters = filters.request,
        )
        val columns = d.columns?.map { TableColumnView(it.field, it.label, ValueFormat.of(it.format?.wire)) }
            ?: d.fields?.map { TableColumnView(it, it, null) }
            ?: d.rows?.firstOrNull()?.keys?.map { TableColumnView(it, it, null) }
            ?: emptyList()
        return DrillPage(
            columns = columns,
            rows = d.rows.orEmpty(),
            links = d.links?.map(DashboardBlocks::rowLinkOf).orEmpty(),
            total = d.total,
            offset = d.offset ?: offset,
            nextOffset = d.nextOffset,
            truncated = d.truncated == true,
            failure = d.error?.let { BlockFailure.of(it) },
        )
    }

    /** A filter's values, [query] narrowing them, read with the other filters applied. */
    suspend fun filterOptions(dashboardId: String, filterId: String, choice: RangeChoice, filters: FilterState, query: String?): FilterOptions {
        val d = api.getDashboardFilterOptions(
            dashboardId, filterId,
            range = choice.rangeWire, from = choice.fromWire, to = choice.toWire,
            q = query?.trim()?.takeIf { it.isNotEmpty() }?.take(100),
            filters = filters.request - filterId,
        )
        return FilterOptions(d.options.orEmpty(), d.truncated == true, d.error != null)
    }

    /** Remembers the person's range, comparison and filters (set-style: the whole value each time). */
    suspend fun remember(dashboardId: String, choice: RangeChoice, filters: FilterState) {
        api.setDashboardViewerState(
            dashboardId,
            SetDashboardViewerStateRequest(
                compare = compareWire(choice.compare),
                filters = filters.defs.associate { it.id to filters.of(it.id) },
                timeRange = CreateDashboardDataSpecTimeRange(from = choice.fromWire, preset = presetWire(choice.timeRange.preset), to = choice.toWire),
            ),
        )
    }

    /** Back to the dashboard's default: forgets what the person kept (a 404 counts as done). */
    suspend fun forget(dashboardId: String) {
        try {
            api.clearDashboardViewerState(dashboardId)
        } catch (e: ApiError.Http) {
            if (e.status != 404) throw e
        }
    }

    /** Duplicate as my own (keyed: the copy is made once). */
    suspend fun duplicate(dashboardId: String, key: String): CreateDashboardData =
        api.duplicateDashboard(dashboardId, DuplicateDashboardRequest(), idempotencyKey = key)

    suspend fun versions(dashboardId: String): List<ListDashboardVersionsDataVersionsItem> = api.listDashboardVersions(dashboardId).versions

    suspend fun version(dashboardId: String, version: Long): GetDashboardVersionData = api.getDashboardVersion(dashboardId, version.toString())

    /** The blocks of a saved version (titles and kinds, read-only: D26). */
    fun versionBlocks(v: GetDashboardVersionData): List<Pair<String, String>> =
        (v.spec["blocks"] as? kotlinx.serialization.json.JsonArray)?.mapNotNull { b ->
            val o = b as? kotlinx.serialization.json.JsonObject ?: return@mapNotNull null
            val title = (o["title"] as? kotlinx.serialization.json.JsonPrimitive)?.content ?: return@mapNotNull null
            val type = (o["type"] as? kotlinx.serialization.json.JsonPrimitive)?.content.orEmpty()
            title to type
        }.orEmpty()

    /** Deletes a dashboard (owner); a 404 counts as done. */
    suspend fun delete(dashboardId: String) {
        try {
            api.deleteDashboard(dashboardId)
        } catch (e: ApiError.Http) {
            if (e.status != 404) throw e
        }
    }

    suspend fun pdf(dashboardId: String, choice: RangeChoice, filters: FilterState): BinaryAnswer =
        api.getDashboardPdf(dashboardId, range = choice.rangeWire, from = choice.fromWire, to = choice.toWire, compare = choice.compare.wire, filters = filters.request)

    suspend fun blockCsv(dashboardId: String, blockId: String, choice: RangeChoice, filters: FilterState): BinaryAnswer =
        api.getDashboardBlockCsv(dashboardId, blockId, range = choice.rangeWire, from = choice.fromWire, to = choice.toWire, compare = choice.compare.wire, filters = filters.request)

    suspend fun rowsCsv(dashboardId: String, blockId: String, choice: RangeChoice, filters: FilterState): BinaryAnswer =
        api.getDashboardBlockRowsCsv(dashboardId, blockId, range = choice.rangeWire, from = choice.fromWire, to = choice.toWire, compare = choice.compare.wire, filters = filters.request)

    // ---- tables --------------------------------------------------------------------------

    suspend fun table(id: String): TableInfo = api.getDashboardTable(id)

    /** One page of rows at [pages]' cursor, search and sort. */
    suspend fun rows(tableId: String, pages: TablePages): TablePages {
        val d = api.listDashboardTableRows(
            tableId,
            limit = TablePages.PAGE_SIZE.toString(),
            cursor = pages.cursor,
            sort = pages.sort,
            dir = pages.sort?.let { if (pages.descending) "desc" else "asc" },
            q = pages.query.trim().takeIf { it.isNotEmpty() },
        )
        return pages.loaded(d.rows, d.nextCursor)
    }

    /** New table (keyed): a name and no columns, as the web's New table. */
    suspend fun createTable(name: String, key: String): TableInfo =
        api.createDashboardTable(CreateDashboardTableRequest(columns = emptyList(), name = name.trim()), idempotencyKey = key)

    /**
     * One cell changed, at the row's version (a change made meanwhile is refused: 409), keyed
     * so a resend after a lost answer applies once.
     */
    suspend fun setCell(tableId: String, row: TableRow, column: String, value: JsonElement, key: String): UndoDashboardTableChangeData =
        writeOne(tableId, WriteDashboardTableRowsRequestOpsItemUpdate(cells = mapOf(column to value), id = row.id, ifRecordVersion = row.recordVersion, ifVersion = row.version), key)

    suspend fun addRow(tableId: String, cells: Map<String, JsonElement>, key: String): UndoDashboardTableChangeData =
        writeOne(tableId, WriteDashboardTableRowsRequestOpsItemAdd(cells), key)

    suspend fun deleteRow(tableId: String, row: TableRow, key: String): UndoDashboardTableChangeData = try {
        writeOne(tableId, WriteDashboardTableRowsRequestOpsItemDelete(row.id, row.version), key)
    } catch (e: ApiError.Http) {
        // Already gone: the delete is done.
        if (e.status == 404) UndoDashboardTableChangeData(id = row.id, deleted = true) else throw e
    }

    private suspend fun writeOne(tableId: String, op: WriteDashboardTableRowsRequestOpsItem, key: String): UndoDashboardTableChangeData =
        api.writeDashboardTableRows(tableId, WriteDashboardTableRowsRequest(listOf(op)), idempotencyKey = key).rows.first()

    /** A table's (or one row's) history, newest first, followed by cursor. */
    suspend fun changes(tableId: String, rowId: String? = null, cursor: String? = null): ListDashboardTableChangesData =
        api.listDashboardTableChanges(tableId, rowId = rowId, limit = "50", cursor = cursor)

    /** Undo a change. Not keyed by the server: after a lost answer the screen re-reads the history first. */
    suspend fun undo(tableId: String, changeId: String): UndoDashboardTableChangeData = api.undoDashboardTableChange(tableId, changeId)

    /** Settings at the table's version (rename, agent approval); 409: settingsConflict copy. */
    suspend fun updateTable(table: TableInfo, name: String? = null, agentApproval: Boolean? = null): TableInfo =
        api.updateDashboardTable(table.id, UpdateDashboardTableRequest(agentWritesNeedApproval = agentApproval, ifVersion = table.version, name = name?.trim()))

    suspend fun deleteTable(tableId: String) {
        try {
            api.deleteDashboardTable(tableId)
        } catch (e: ApiError.Http) {
            if (e.status != 404) throw e
        }
    }

    /** Records a link cell may point at. */
    suspend fun linkTargets(column: TableColumn, query: String): List<SearchDashboardTableLinksDataItemsItem> {
        val to = column.linkTo ?: return emptyList()
        return api.searchDashboardTableLinks(app = to.app, entityType = to.entityType, table = to.table, q = query.trim().takeIf { it.isNotEmpty() }).items
    }

    companion object {
        const val DRILL_PAGE: Int = 50

        fun choiceOf(tr: GetDashboardDataDefaultRangeTimeRange, compare: CreateDashboardDataSpecCompare): RangeChoice? {
            val preset = TimePreset.of(tr.preset.wire) ?: return null
            val mode = CompareMode.of(compare.wire) ?: CompareMode.LAST_YEAR
            return RangeChoice(TimeRange(preset, tr.from.takeIf { preset == TimePreset.CUSTOM }, tr.to.takeIf { preset == TimePreset.CUSTOM }), mode)
        }

        fun presetWire(p: TimePreset): CreateDashboardDataSpecTimeRangePreset =
            CreateDashboardDataSpecTimeRangePreset.entries.first { it.wire == p.wire }

        fun compareWire(c: CompareMode): CreateDashboardDataSpecCompare =
            CreateDashboardDataSpecCompare.entries.first { it.wire == c.wire }

        /** Whether a read failed because the dashboard or table is gone or not shared (not a Retry). */
        fun isGone(e: Throwable): Boolean = e is ApiError.Http && (e.status == 403 || e.status == 404)

        /** Whether [e] is a cancellation that must be rethrown. */
        fun isCancel(e: Throwable): Boolean = e is CancellationException
    }
}
