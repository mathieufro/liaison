// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.dashboards

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.BinaryAnswer
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.contract.GetDashboardBlockDataData
import sh.liaison.core.contract.GetDashboardVersionData
import sh.liaison.core.contract.ListDashboardTableChangesDataChangesItem
import sh.liaison.core.contract.ListDashboardVersionsDataVersionsItem
import sh.liaison.core.dashboards.BlockFailure
import sh.liaison.core.dashboards.BlockView
import sh.liaison.core.dashboards.DashboardBlocks
import sh.liaison.core.dashboards.DashboardChange
import sh.liaison.core.dashboards.DashboardSnapshot
import sh.liaison.core.dashboards.DashboardsCache
import sh.liaison.core.dashboards.DashboardsClient
import sh.liaison.core.dashboards.DashboardsIndex
import sh.liaison.core.dashboards.DrillPage
import sh.liaison.core.dashboards.DrillTarget
import sh.liaison.core.dashboards.FilterOptions
import sh.liaison.core.dashboards.FilterState
import sh.liaison.core.dashboards.LinkChoice
import sh.liaison.core.dashboards.OpenDashboard
import sh.liaison.core.dashboards.RangeChoice
import sh.liaison.core.dashboards.TableInfo
import sh.liaison.core.dashboards.TablePages
import sh.liaison.core.dashboards.TableRefusal
import sh.liaison.core.dashboards.TableRow
import sh.liaison.core.dashboards.TableSnapshot
import sh.liaison.mobile.app.WorkspaceModel

/** Why a screen has nothing to show: never drawn as an empty state (checklist item 10). */
enum class DashProblem { FAILED, GONE }

/** A one-line message under a screen. */
sealed interface DashNotice {
    data object Offline : DashNotice
    data object Failed : DashNotice
    data object DuplicateFailed : DashNotice
    data object ExportFailed : DashNotice
    data object OpenFailed : DashNotice
    data object DeleteFailed : DashNotice
    data object RateLimited : DashNotice
    data object Undone : DashNotice
    data class UndoRefused(val name: String?) : DashNotice
    data object UndoFailed : DashNotice
    data object SettingsConflict : DashNotice
    data object SaveFailed : DashNotice
    data object Pending : DashNotice
}

/** What every dashboards model shares: the client, the offline copies, the person. */
class DashboardsDeps(
    val client: DashboardsClient,
    private val cacheOf: () -> DashboardsCache?,
    val selfId: () -> String?,
    private val onError: (ApiError) -> Unit = {},
) {
    suspend fun <T> cached(read: (DashboardsCache) -> T?): T? = withContext(Dispatchers.IO) { cacheOf()?.let { runCatching { read(it) }.getOrNull() } }

    suspend fun store(write: (DashboardsCache) -> Unit) {
        withContext(Dispatchers.IO) { cacheOf()?.let { runCatching { write(it) } } }
    }

    fun handle(e: Throwable) {
        (e as? ApiError)?.let(onError)
    }

    companion object {
        fun of(workspace: WorkspaceModel): DashboardsDeps = DashboardsDeps(
            DashboardsClient(workspace.connection.api),
            cacheOf = {
                val cache = workspace.connection.cache
                val scope = workspace.connection.sessionScope.value
                if (cache != null && scope != null) DashboardsCache(cache, scope) else null
            },
            selfId = { workspace.connection.sessionScope.value?.userId },
            onError = workspace::handle,
        )
    }
}

internal fun Throwable.dashProblem(): DashProblem = if (DashboardsClient.isGone(this)) DashProblem.GONE else DashProblem.FAILED

/** A screen's read: what it shows, whether that is a stale copy, and why it may be missing. */
data class DashLoaded<T>(val value: T? = null, val loading: Boolean = true, val stale: Boolean = false, val problem: DashProblem? = null)

/** One refetch at a time, debounced; an answer older than a newer request is dropped. */
internal class Debounced(private val scope: CoroutineScope, private val run: suspend () -> Unit) {
    private var job: Job? = null

    fun schedule(delayMillis: Long = 400) {
        job?.cancel()
        job = scope.launch {
            delay(delayMillis)
            run()
        }
    }

    fun now() {
        job?.cancel()
        job = scope.launch { run() }
    }
}

// ---- index ---------------------------------------------------------------------------------

data class IndexState(val index: DashLoaded<DashboardsIndex> = DashLoaded(), val query: String = "", val creating: Boolean = false, val nameTaken: Boolean = false, val createForbidden: Boolean = false)

class IndexModel(private val deps: DashboardsDeps, private val scope: CoroutineScope, private val offline: () -> Boolean) {
    private val _state = MutableStateFlow(IndexState())
    val state: StateFlow<IndexState> = _state.asStateFlow()
    private val keys = RequestKeys()
    private var seq = 0
    private val refetch = Debounced(scope) { load() }

    fun start() {
        scope.launch {
            deps.cached { it.index() }?.let { c -> _state.update { s -> if (s.index.value == null) s.copy(index = DashLoaded(c.value, loading = true, stale = c.stale)) else s } }
            load()
        }
    }

    fun onChange(change: DashboardChange) {
        if (change.concernsIndex) refetch.schedule()
    }

    fun retry() = refetch.now()

    fun setQuery(q: String) = _state.update { it.copy(query = q) }

    suspend fun load() {
        val mine = ++seq
        try {
            val idx = deps.client.index(deps.selfId())
            if (mine != seq) return
            _state.update { it.copy(index = DashLoaded(idx, loading = false)) }
            deps.store { it.putIndex(idx) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (mine != seq) return
            deps.handle(e)
            _state.update { s -> s.copy(index = s.index.copy(loading = false, stale = s.index.value != null, problem = if (s.index.value == null) e.dashProblem() else null)) }
        }
    }

    /** New table: one create per press, its key kept until an answer (TKT-1). */
    fun createTable(name: String, onDone: (TableInfo) -> Unit, notify: (DashNotice) -> Unit) {
        val clean = name.trim()
        if (_state.value.creating || clean.isEmpty()) return
        if (offline()) return notify(DashNotice.Offline)
        val action = "create-table"
        val key = keys.key(action, clean)
        _state.update { it.copy(creating = true, nameTaken = false, createForbidden = false) }
        scope.launch {
            try {
                val t = deps.client.createTable(clean, key)
                keys.answered(action)
                onDone(t)
                load()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                keys.failed(action, e)
                val http = e as? ApiError.Http
                when {
                    http?.status == 409 -> _state.update { it.copy(nameTaken = true) }
                    http?.status == 403 -> _state.update { it.copy(createForbidden = true) }
                    else -> notify(DashNotice.Failed)
                }
            } finally {
                _state.update { it.copy(creating = false) }
            }
        }
    }
}

// ---- one dashboard ----------------------------------------------------------------------

/** A block's state: its last view (kept while it re-reads), whether it is reading. */
data class BlockSlot(val view: BlockView? = null, val loading: Boolean = true)

data class DashboardState(
    val open: DashLoaded<OpenDashboard> = DashLoaded(),
    val blocks: Map<String, BlockSlot> = emptyMap(),
    val busy: Boolean = false,
)

/**
 * One dashboard: the dashboard read with the range a link asked for (else the remembered one),
 * then every block in spec order, four at a time (the server's per-viewer cap), each failing on
 * its own. A range or filter change re-reads every block (latest wins) and is remembered on the
 * server (viewer state, set-style); offline, the last copy shows and changes refuse.
 */
class DashboardModel(
    private val deps: DashboardsDeps,
    private val dashboardId: String,
    private val link: LinkChoice,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val notify: (DashNotice) -> Unit,
) {
    private val _state = MutableStateFlow(DashboardState())
    val state: StateFlow<DashboardState> = _state.asStateFlow()
    private val keys = RequestKeys()
    private var seq = 0
    private var rememberJob: Job? = null
    private val refetch = Debounced(scope) { load(keepChoice = true) }
    private val raw = HashMap<String, GetDashboardBlockDataData>()
    private val gate = Semaphore(4)

    fun start() {
        scope.launch {
            deps.cached { it.dashboard(dashboardId) }?.let { c ->
                val snap = c.value
                val views = snap.dashboard.blocks.mapNotNull { b -> snap.blocks[b.id]?.let { b.id to BlockSlot(DashboardBlocks.view(b, it), loading = false) } }.toMap()
                raw.putAll(snap.blocks)
                _state.update { s -> if (s.open.value == null) s.copy(open = DashLoaded(snap.dashboard, loading = true, stale = c.stale), blocks = views) else s }
            }
            load(keepChoice = false)
        }
    }

    fun onChange(change: DashboardChange) {
        if (change.concernsDashboard(dashboardId)) {
            if (change is DashboardChange.Dashboard && change.action == "deleted") {
                _state.update { it.copy(open = DashLoaded(null, loading = false, problem = DashProblem.GONE)) }
                scope.launch { deps.store { it.forgetDashboard(dashboardId) } }
            } else {
                refetch.schedule()
            }
        }
    }

    fun retry() = refetch.now()

    /** Reads the dashboard; [keepChoice] keeps the range and filters on screen (a realtime re-read). */
    suspend fun load(keepChoice: Boolean) {
        val mine = ++seq
        try {
            val read = deps.client.open(dashboardId, if (keepChoice) LinkChoice() else link)
            if (mine != seq) return
            val shown = _state.value.open.value
            val open = if (keepChoice && shown != null) read.copy(choice = shown.choice, filters = FilterState.of(read.view.spec.filters, shown.filters.values, read.view.defaultFilters)) else read
            _state.update { it.copy(open = DashLoaded(open, loading = false)) }
            readBlocks(open, refresh = false, mine)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (mine != seq) return
            deps.handle(e)
            val problem = e.dashProblem()
            if (problem == DashProblem.GONE) deps.store { it.forgetDashboard(dashboardId) }
            _state.update { s ->
                s.copy(open = s.open.copy(loading = false, stale = s.open.value != null && problem != DashProblem.GONE, problem = if (s.open.value == null || problem == DashProblem.GONE) problem else null))
            }
        }
    }

    private suspend fun readBlocks(open: OpenDashboard, refresh: Boolean, mine: Int) {
        _state.update { s -> s.copy(blocks = open.blocks.associate { b -> b.id to (s.blocks[b.id] ?: BlockSlot()).copy(loading = true) }) }
        val jobs = open.blocks.filter { DashboardBlocks.editableTableOf(it) == null }.map { b ->
            scope.launch { gate.withPermit { readBlock(open, b.id, refresh, mine) } }
        }
        // Editable tables draw their own grid.
        open.blocks.filter { DashboardBlocks.editableTableOf(it) != null }.forEach { b ->
            _state.update { s -> s.copy(blocks = s.blocks + (b.id to BlockSlot(null, loading = false))) }
        }
        jobs.forEach { it.join() }
        if (mine == seq) deps.store { it.putDashboard(DashboardSnapshot(open, raw.toMap())) }
    }

    private suspend fun readBlock(open: OpenDashboard, blockId: String, refresh: Boolean, mine: Int) {
        val block = open.blocks.firstOrNull { it.id == blockId } ?: return
        try {
            val d = deps.client.readBlock(open.view.id, blockId, open.choice, open.filters, refresh)
            if (mine != seq) return
            if (d.error == null || raw[blockId] == null) raw[blockId] = d
            val view = DashboardBlocks.view(block, d)
            // A refresh refused as rate limited keeps the figures and says so.
            if (view.failure == BlockFailure.RATE_LIMITED && _state.value.blocks[blockId]?.view?.content != null) {
                notify(DashNotice.RateLimited)
                _state.update { s -> s.copy(blocks = s.blocks + (blockId to s.blocks[blockId]!!.copy(loading = false))) }
                return
            }
            _state.update { s -> s.copy(blocks = s.blocks + (blockId to BlockSlot(view, loading = false))) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (mine != seq) return
            val failure = if (e is ApiError.Offline || (e is ApiError.Http && e.isServerError)) BlockFailure.NETWORK else if (e is ApiError.Http && e.status == 404) BlockFailure.NOT_FOUND else BlockFailure.SOURCE_ERROR
            _state.update { s ->
                val kept = s.blocks[blockId]?.view
                // A cached figure stays drawn with its Updated time; a block with none says why.
                s.copy(blocks = s.blocks + (blockId to BlockSlot(if (kept?.content != null && failure == BlockFailure.NETWORK) kept else BlockView(blockId, null, failure, null, kept?.info ?: emptyInfo), loading = false)))
            }
        }
    }

    private val emptyInfo = sh.liaison.core.dashboards.BlockInfo(null, null, false, 0, false, null, null, null)

    private fun refuseOffline(): Boolean = offline().also { if (it) notify(DashNotice.Offline) }

    /** A new range: every block re-reads, the choice is remembered (latest wins). */
    fun setChoice(choice: RangeChoice) {
        val open = _state.value.open.value ?: return
        if (refuseOffline() || choice == open.choice) return
        apply(open.copy(choice = choice))
    }

    fun setFilters(filters: FilterState) {
        val open = _state.value.open.value ?: return
        if (refuseOffline() || filters == open.filters) return
        apply(open.copy(filters = filters))
    }

    /** Back to the dashboard's default range: forgets the remembered range (and filters). */
    fun resetRange() {
        val open = _state.value.open.value ?: return
        if (refuseOffline()) return
        val next = open.copy(choice = open.defaultChoice)
        _state.update { it.copy(open = it.open.copy(value = next)) }
        val mine = ++seq
        scope.launch {
            runCatching { deps.client.forget(dashboardId) }
            if (next.filters.request.isNotEmpty()) remember(next)
            readBlocks(next, refresh = false, mine)
        }
    }

    private fun apply(next: OpenDashboard) {
        _state.update { it.copy(open = it.open.copy(value = next)) }
        val mine = ++seq
        scope.launch { readBlocks(next, refresh = false, mine) }
        remember(next)
    }

    private fun remember(next: OpenDashboard) {
        rememberJob?.cancel()
        rememberJob = scope.launch {
            // Set-style: the whole choice each time; a lost answer is harmless to send again.
            runCatching { deps.client.remember(dashboardId, next.choice, next.filters) }
        }
    }

    fun refreshAll() {
        val open = _state.value.open.value ?: return
        if (refuseOffline()) return
        val mine = ++seq
        scope.launch { readBlocks(open, refresh = true, mine) }
    }

    fun refreshBlock(blockId: String) {
        val open = _state.value.open.value ?: return
        if (refuseOffline()) return
        _state.update { s -> s.copy(blocks = s.blocks + (blockId to (s.blocks[blockId] ?: BlockSlot()).copy(loading = true))) }
        val mine = seq
        scope.launch { readBlock(open, blockId, true, mine) }
    }

    suspend fun filterOptions(filterId: String, query: String?): FilterOptions {
        val open = _state.value.open.value ?: return FilterOptions(emptyList(), false, true)
        return runCatching { deps.client.filterOptions(dashboardId, filterId, open.choice, open.filters, query) }.getOrElse { FilterOptions(emptyList(), false, true) }
    }

    /** Duplicate as my own: one copy per press, kept by its key until an answer. */
    fun duplicate(onDone: (String) -> Unit) {
        if (refuseOffline() || _state.value.busy) return
        val action = "duplicate"
        val key = keys.key(action)
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                val copy = deps.client.duplicate(dashboardId, key)
                keys.answered(action)
                onDone(copy.id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                keys.failed(action, e)
                notify(DashNotice.DuplicateFailed)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    fun delete(onDone: () -> Unit) {
        if (refuseOffline() || _state.value.busy) return
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                deps.client.delete(dashboardId)
                deps.store { it.forgetDashboard(dashboardId) }
                onDone()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                notify(DashNotice.DeleteFailed)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    /** A file for the share sheet: the PDF, a block's data or its rows, for the range and filters shown. */
    suspend fun export(kind: ExportKind, blockId: String? = null): BinaryAnswer? {
        val open = _state.value.open.value ?: return null
        if (refuseOffline()) return null
        return try {
            when (kind) {
                ExportKind.PDF -> deps.client.pdf(dashboardId, open.choice, open.filters)
                ExportKind.DATA -> deps.client.blockCsv(dashboardId, blockId!!, open.choice, open.filters)
                ExportKind.ROWS -> deps.client.rowsCsv(dashboardId, blockId!!, open.choice, open.filters)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            notify(DashNotice.ExportFailed)
            null
        }
    }
}

enum class ExportKind { PDF, DATA, ROWS }

// ---- drill ---------------------------------------------------------------------------------

data class DrillState(val page: DashLoaded<DrillPage> = DashLoaded())

/** The rows behind a block or a figure, paged by offset (Previous / Next). */
class DrillModel(private val deps: DashboardsDeps, private val open: OpenDashboard, private val blockId: String, private val target: DrillTarget, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow(DrillState())
    val state: StateFlow<DrillState> = _state.asStateFlow()
    private var seq = 0

    fun load(offset: Long = 0) {
        val mine = ++seq
        _state.update { it.copy(page = it.page.copy(loading = true, problem = null)) }
        scope.launch {
            try {
                val p = deps.client.drill(open.view.id, blockId, target, open.choice, open.filters, offset)
                if (mine == seq) _state.update { it.copy(page = DashLoaded(p, loading = false)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (mine == seq) _state.update { it.copy(page = DashLoaded(it.page.value, loading = false, problem = e.dashProblem())) }
            }
        }
    }

    fun next() = _state.value.page.value?.nextOffset?.let { load(it) }

    fun previous() = _state.value.page.value?.let { p -> if (p.hasPrevious) load(maxOf(0, p.offset - DashboardsClient.DRILL_PAGE)) }
}

// ---- history -------------------------------------------------------------------------------

data class HistoryState(val versions: DashLoaded<List<ListDashboardVersionsDataVersionsItem>> = DashLoaded(), val shown: Map<Long, GetDashboardVersionData> = emptyMap())

/** A dashboard's saved versions, read-only (restore stays on the web, D26). */
class HistoryModel(private val deps: DashboardsDeps, private val dashboardId: String, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow(HistoryState())
    val state: StateFlow<HistoryState> = _state.asStateFlow()

    fun load() {
        _state.update { it.copy(versions = DashLoaded()) }
        scope.launch {
            val r = runCatching { deps.client.versions(dashboardId) }
            _state.update { it.copy(versions = DashLoaded(r.getOrNull(), loading = false, problem = r.exceptionOrNull()?.dashProblem())) }
        }
    }

    fun toggle(version: Long) {
        if (_state.value.shown.containsKey(version)) return _state.update { it.copy(shown = it.shown - version) }
        scope.launch {
            runCatching { deps.client.version(dashboardId, version) }.getOrNull()?.let { v -> _state.update { it.copy(shown = it.shown + (version to v)) } }
        }
    }
}

// ---- table ---------------------------------------------------------------------------------

/** A line under a row: a conflict, a refusal. */
data class RowNotice(val rowId: String, val refusal: TableRefusal, val by: String? = null, val column: String? = null)

data class TableState(
    val table: DashLoaded<TableInfo> = DashLoaded(),
    val pages: TablePages = TablePages(),
    val rowsLoading: Boolean = true,
    val rowsFailed: Boolean = false,
    val saving: Boolean = false,
    val notice: RowNotice? = null,
    val changes: DashLoaded<List<ListDashboardTableChangesDataChangesItem>>? = null,
    val historyRow: String? = null,
)

/**
 * A dashboard table: its columns, a page of rows (cursor paging, search), and the writes a
 * person may make: a cell, a row added or deleted, an undo, the settings. Every row write
 * carries its row's version and the action's request key; a conflict re-reads the page and
 * names who changed the row; an undo is never resent blind (the history is read again).
 */
class TableModel(
    private val deps: DashboardsDeps,
    private val tableId: String,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val notify: (DashNotice) -> Unit,
) {
    private val _state = MutableStateFlow(TableState())
    val state: StateFlow<TableState> = _state.asStateFlow()
    private val keys = RequestKeys()
    private var seq = 0
    private var missed = false
    private val refetch = Debounced(scope) { load() }

    fun start() {
        scope.launch {
            deps.cached { it.table(tableId) }?.let { c ->
                _state.update { s -> if (s.table.value == null) s.copy(table = DashLoaded(c.value.table, loading = true, stale = c.stale), pages = TablePages().loaded(c.value.rows, c.value.nextCursor), rowsLoading = true) else s }
            }
            load()
        }
    }

    fun onChange(change: DashboardChange) {
        if (!change.concernsTable(tableId)) return
        if (change is DashboardChange.Table && change.action == "deleted") {
            _state.update { it.copy(table = DashLoaded(null, loading = false, problem = DashProblem.GONE)) }
            return
        }
        // A cell being saved reads its own row: show the rest once it is done.
        if (_state.value.saving) missed = true else refetch.schedule()
    }

    fun retry() = refetch.now()

    suspend fun load() {
        val mine = ++seq
        try {
            val t = deps.client.table(tableId)
            if (mine != seq) return
            _state.update { it.copy(table = DashLoaded(t, loading = false)) }
            readRows(mine)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (mine != seq) return
            deps.handle(e)
            val problem = e.dashProblem()
            if (problem == DashProblem.GONE) deps.store { it.forgetTable(tableId) }
            _state.update { s -> s.copy(table = s.table.copy(loading = false, stale = s.table.value != null && problem != DashProblem.GONE, problem = if (s.table.value == null || problem == DashProblem.GONE) problem else null), rowsLoading = false) }
        }
    }

    private suspend fun readRows(mine: Int) {
        _state.update { it.copy(rowsLoading = true, rowsFailed = false) }
        try {
            val p = deps.client.rows(tableId, _state.value.pages)
            if (mine != seq) return
            _state.update { it.copy(pages = p, rowsLoading = false) }
            val t = _state.value.table.value
            if (t != null && p.page == 1 && p.query.isEmpty()) deps.store { it.putTable(TableSnapshot(t, p.rows, p.nextCursor)) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (mine == seq) _state.update { it.copy(rowsLoading = false, rowsFailed = _state.value.pages.rows.isEmpty()) }
        }
    }

    private fun movePages(f: (TablePages) -> TablePages) {
        _state.update { it.copy(pages = f(it.pages)) }
        val mine = ++seq
        scope.launch { readRows(mine) }
    }

    fun next() = movePages { it.next() }
    fun previous() = movePages { it.previous() }
    fun search(q: String) = movePages { it.search(q) }
    fun sortBy(key: String) = movePages { it.sortBy(key) }

    private fun refuseOffline(): Boolean = offline().also { if (it) notify(DashNotice.Offline) }

    /** A cell's new value; refused locally when it is the same. One save at a time. */
    fun setCell(row: TableRow, column: String, value: JsonElement) {
        if (refuseOffline() || _state.value.saving) return
        val action = "cell:${row.id}:$column"
        val key = keys.key(action, "${row.version}|$value")
        write(row.id, action, key) { deps.client.setCell(tableId, row, column, value, key) }
    }

    fun addRow(cells: Map<String, JsonElement>, onDone: () -> Unit) {
        if (refuseOffline() || _state.value.saving) return
        val action = "add"
        val key = keys.key(action, cells.toString())
        write(null, action, key, onDone) { deps.client.addRow(tableId, cells, key) }
    }

    fun deleteRow(row: TableRow) {
        if (refuseOffline() || _state.value.saving) return
        val action = "delete:${row.id}"
        val key = keys.key(action, row.version.toString())
        write(row.id, action, key) { deps.client.deleteRow(tableId, row, key) }
    }

    private fun write(rowId: String?, action: String, key: String, onDone: () -> Unit = {}, call: suspend () -> sh.liaison.core.contract.UndoDashboardTableChangeData) {
        _state.update { it.copy(saving = true, notice = null) }
        scope.launch {
            try {
                val out = call()
                keys.answered(action)
                val columns = _state.value.table.value?.columns.orEmpty()
                _state.update { it.copy(pages = it.pages.written(out, columns)) }
                // A write answers no formula: read the page again for the values it changed.
                if (columns.any { sh.liaison.core.dashboards.TableCells.isComputed(it) } || rowId == null) readRows(seq)
                if (_state.value.historyRow != null) loadChanges(_state.value.historyRow)
                onDone()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                keys.failed(action, e)
                refused(rowId, e)
            } finally {
                _state.update { it.copy(saving = false) }
                if (missed) {
                    missed = false
                    refetch.schedule(0)
                }
            }
        }
    }

    private suspend fun refused(rowId: String?, e: Throwable) {
        val r = TableRefusal.of(e)
        if (r == TableRefusal.Conflict) {
            // The row shows the other person's version, with their name: never resolved silently.
            readRows(seq)
            val latest = rowId?.let { id -> _state.value.pages.rows.firstOrNull { it.id == id } }
            _state.update { it.copy(notice = RowNotice(rowId ?: "", if (rowId != null && latest == null) TableRefusal.NotFound else r, by = latest?.updatedBy?.label)) }
            return
        }
        if (r == TableRefusal.Failed) notify(DashNotice.SaveFailed)
        _state.update { it.copy(notice = RowNotice(rowId ?: "", r, column = (r as? TableRefusal.InvalidCell)?.column)) }
    }

    fun dismissNotice() = _state.update { it.copy(notice = null) }

    // ---- history ------------------------------------------------------------------------

    fun loadChanges(rowId: String?) {
        _state.update { it.copy(historyRow = rowId, changes = DashLoaded()) }
        scope.launch {
            val r = runCatching { deps.client.changes(tableId, rowId).changes }
            _state.update { it.copy(changes = DashLoaded(r.getOrNull(), loading = false, problem = r.exceptionOrNull()?.dashProblem())) }
        }
    }

    /** Undo a change: on a lost answer the history is read again before it is offered again. */
    fun undo(change: ListDashboardTableChangesDataChangesItem) {
        if (refuseOffline() || _state.value.saving) return
        _state.update { it.copy(saving = true) }
        scope.launch {
            try {
                val out = deps.client.undo(tableId, change.id)
                _state.update { it.copy(pages = it.pages.written(out, it.table.value?.columns.orEmpty())) }
                notify(DashNotice.Undone)
                readRows(seq)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                when (TableRefusal.of(e)) {
                    TableRefusal.Conflict -> {
                        readRows(seq)
                        notify(DashNotice.UndoRefused(_state.value.pages.rows.firstOrNull { it.id == change.rowId }?.updatedBy?.label))
                    }
                    else -> notify(DashNotice.UndoFailed)
                }
            } finally {
                _state.update { it.copy(saving = false) }
                loadChanges(_state.value.historyRow)
            }
        }
    }

    // ---- settings -----------------------------------------------------------------------

    /** Rename or the agent approval toggle, at the table's version; a 409 re-reads and says so. */
    fun updateSettings(name: String? = null, agentApproval: Boolean? = null) {
        val t = _state.value.table.value ?: return
        if (refuseOffline() || _state.value.saving) return
        _state.update { it.copy(saving = true) }
        scope.launch {
            try {
                val next = deps.client.updateTable(t, name, agentApproval)
                _state.update { it.copy(table = DashLoaded(next, loading = false)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e is ApiError.Http && e.status == 409) {
                    notify(DashNotice.SettingsConflict)
                    load()
                } else {
                    notify(DashNotice.SaveFailed)
                }
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }

    fun deleteTable(onDone: () -> Unit) {
        if (refuseOffline() || _state.value.saving) return
        _state.update { it.copy(saving = true) }
        scope.launch {
            try {
                deps.client.deleteTable(tableId)
                deps.store { it.forgetTable(tableId) }
                onDone()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                notify(DashNotice.DeleteFailed)
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }

    suspend fun linkTargets(column: sh.liaison.core.dashboards.TableColumn, q: String) = runCatching { deps.client.linkTargets(column, q) }.getOrDefault(emptyList())
}
