// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.tickets

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.server.SessionScope
import sh.liaison.core.tickets.InboxCounts
import sh.liaison.core.tickets.Ticket
import sh.liaison.core.tickets.TicketChange
import sh.liaison.core.tickets.TicketInbox
import sh.liaison.core.tickets.TicketPermissions
import sh.liaison.core.tickets.TicketQuery
import sh.liaison.core.tickets.TicketView
import sh.liaison.core.tickets.TicketWrite
import sh.liaison.core.tickets.TicketsClient
import sh.liaison.core.tickets.isSearchUnavailable

/** Where the tickets screens keep their rows between launches (null: no device cache). */
class TicketsCache(val cache: LiaisonCache, val scope: () -> SessionScope?, val dispatcher: CoroutineDispatcher = Dispatchers.IO)

/** What the inbox shows. */
data class TicketsInboxState(
    val query: TicketQuery = TicketQuery(),
    /** The rows, in the server's order; null until something (cache or server) is known. */
    val rows: List<Ticket>? = null,
    val loading: Boolean = true,
    /** The last first-page load failed (never shown as "No tickets match this view."). */
    val failed: Boolean = false,
    val nextCursor: String? = null,
    val loadingMore: Boolean = false,
    val loadMoreFailed: Boolean = false,
    /** The search index is down: a search says so; the views still work. */
    val searchUnavailable: Boolean = false,
    /** Chip counts, only once counted (no number before). */
    val counts: Map<TicketView, Long> = emptyMap(),
    val inboxes: List<TicketInbox> = emptyList(),
    val unread: InboxCounts = InboxCounts(),
    val permissions: TicketPermissions = TicketPermissions.NONE,
    /** Ticket ids with a pending agent reply ("Draft ready"). */
    val drafts: Set<String> = emptySet(),
    /** Selected ticket ids while selecting (null: not selecting). */
    val selection: Set<String>? = null,
    /** A message about the last action (submitted for approval, failed, offline). */
    val notice: TicketNotice? = null,
    /** How many tickets the last bulk action could not change (with [TicketNotice.PARTIAL]). */
    val failedCount: Int = 0,
    /** A swipe or bulk action is running: one at a time (the bar's buttons wait). */
    val busy: Boolean = false,
) {
    val hasMore: Boolean get() = nextCursor != null
}

/** A short line after an action: what happened, never "done" for a write waiting on approval. */
enum class TicketNotice { PENDING, FAILED, OFFLINE, ASSIGN_FAILED, PARTIAL }

/**
 * The tickets inbox: a smart view (or an inbox, or a search) read from the cache first,
 * then page after page from the server to the end; chip counts and unread per inbox;
 * realtime events patch rows in place and recount. Swipe and bulk actions go through the
 * tickets tool routes, each with its request key; offline they are refused.
 */
class TicketsModel(
    private val tickets: TicketsClient,
    private val scope: CoroutineScope,
    private val isOffline: () -> Boolean,
    private val cache: TicketsCache? = null,
    private val onError: (ApiError) -> Unit = {},
    private val searchDebounceMs: Long = 300,
) {
    private val _state = MutableStateFlow(TicketsInboxState())
    val state: StateFlow<TicketsInboxState> = _state.asStateFlow()
    private var loadJob: Job? = null
    private var searchJob: Job? = null
    private var countJob: Job? = null
    private var seq = 0
    /** Each ticket's write of a swipe or bulk action keeps its key until it has an answer. */
    private val keys = RequestKeys()

    /** The screen appeared: cached rows at once, then the server. */
    fun open() {
        scope.launch { _state.update { it.copy(permissions = tickets.permissions()) } }
        reload()
        loadSideLists()
    }

    fun selectView(view: TicketView) = setQuery(TicketQuery(view = view))

    fun selectInbox(inboxId: String?) = setQuery(TicketQuery(view = TicketView.DEFAULT, inboxId = inboxId))

    /** Typing in search: debounced, then a search across every ticket. */
    fun type(text: String) {
        _state.update { it.copy(query = it.query.copy(text = text)) }
        searchJob?.cancel()
        searchJob = scope.launch {
            delay(searchDebounceMs)
            reload()
        }
    }

    private fun setQuery(query: TicketQuery) {
        searchJob?.cancel()
        _state.update { it.copy(query = query, rows = null, nextCursor = null, failed = false, searchUnavailable = false) }
        reload()
    }

    /** Pull to refresh, Retry, a resync: the first page again, and the counts. */
    fun reload() {
        val query = _state.value.query
        val mine = ++seq
        loadJob?.cancel()
        loadJob = scope.launch {
            readCached(query)
            _state.update { it.copy(loading = true, failed = false, loadMoreFailed = false) }
            try {
                val page = tickets.search(query)
                if (mine != seq) return@launch
                _state.update { it.copy(rows = page.items, nextCursor = page.nextCursor, loading = false, failed = false, searchUnavailable = false) }
                writeCached(query, page.items)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                if (mine != seq) return@launch
                if (query.isSearch && e.isSearchUnavailable()) {
                    _state.update { it.copy(loading = false, searchUnavailable = true) }
                } else {
                    _state.update { it.copy(loading = false, failed = true) }
                    onError(e)
                }
            }
        }
        recount()
    }

    /** The end of the list came into view: the next page, until the server has no more. */
    fun loadMore() {
        val s = _state.value
        val cursor = s.nextCursor ?: return
        if (s.loadingMore) return
        val mine = seq
        _state.update { it.copy(loadingMore = true, loadMoreFailed = false) }
        scope.launch {
            try {
                val page = tickets.search(s.query, cursor = cursor)
                if (mine != seq) return@launch
                _state.update { st ->
                    val known = st.rows.orEmpty().map { it.id }.toSet()
                    st.copy(rows = st.rows.orEmpty() + page.items.filterNot { it.id in known }, nextCursor = page.nextCursor, loadingMore = false)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                _state.update { it.copy(loadingMore = false, loadMoreFailed = true) }
                onError(e)
            }
        }
    }

    private fun recount() {
        countJob?.cancel()
        countJob = scope.launch {
            for (view in TicketView.CHIPS) {
                try {
                    val n = tickets.count(view)
                    _state.update { it.copy(counts = it.counts + (view to n)) }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: ApiError) {
                    // Keep the last count rather than blank it (web refreshFilterCounts).
                }
            }
            try {
                val unread = tickets.inboxCounts()
                _state.update { it.copy(unread = unread) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
            }
        }
    }

    private fun loadSideLists() {
        scope.launch {
            try {
                val inboxes = tickets.inboxes().filter { it.archivedAt == null }
                _state.update { it.copy(inboxes = inboxes) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
            }
        }
    }

    /** The pending agent drafts (approvals of `tickets:reply`), by ticket id. */
    fun setDrafts(ticketIds: Set<String>) = _state.update { it.copy(drafts = ticketIds) }

    /** A realtime change: a row is patched in place or leaves the view; the chips recount. */
    fun onChange(change: TicketChange) {
        when (change) {
            is TicketChange.Resync -> reload()
            is TicketChange.Lists -> if (change.entity == "inbox") loadSideLists()
            is TicketChange.TicketChanged, is TicketChange.Conversation, is TicketChange.Sla -> scheduleRefresh()
        }
    }

    private var refreshJob: Job? = null

    /**
     * One refetch per burst of events, keeping every page already loaded (the scroll stays):
     * pages are read until there are as many rows as were shown. An answer for a view the
     * person has left since (a chip tapped meanwhile) is dropped, never shown under the new one.
     */
    private fun scheduleRefresh() {
        refreshJob?.cancel()
        refreshJob = scope.launch {
            delay(REFRESH_DEBOUNCE_MS)
            val mine = seq
            val query = _state.value.query
            val loaded = (_state.value.rows?.size ?: 0).coerceAtLeast(TicketsClient.PAGE)
            try {
                val rows = ArrayList<Ticket>()
                var cursor: String? = null
                do {
                    val page = tickets.search(query, cursor = cursor, limit = (loaded - rows.size).coerceIn(TicketsClient.PAGE, MAX_REFRESH))
                    if (mine != seq) return@launch
                    val known = rows.map { it.id }.toSet()
                    rows += page.items.filterNot { it.id in known }
                    cursor = page.nextCursor
                } while (cursor != null && rows.size < loaded)
                if (mine != seq || _state.value.query != query) return@launch
                _state.update { it.copy(rows = rows, nextCursor = cursor) }
                writeCached(query, rows)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // The rows stay; the next event or a pull refreshes them.
            }
            recount()
        }
    }

    // ---- selection and actions --------------------------------------------------------------

    fun startSelecting() = _state.update { it.copy(selection = emptySet()) }

    fun stopSelecting() = _state.update { it.copy(selection = null) }

    fun toggle(ticketId: String) = _state.update { s ->
        val sel = s.selection ?: return@update s
        s.copy(selection = if (ticketId in sel) sel - ticketId else sel + ticketId)
    }

    fun clearNotice() = _state.update { it.copy(notice = null) }

    /**
     * Runs [action] for each of [ticketIds], one action at a time ([TicketsInboxState.busy]).
     * [name] names the action with its content (`close|resolved`): each ticket's write keeps
     * its request key until it has an answer, so the same action pressed again after a lost
     * answer is answered by the first run, never sent twice. Every ticket is tried; when
     * some fail, the notice says how many ([TicketNotice.PARTIAL]). Then the list refreshes.
     */
    fun act(name: String, ticketIds: Collection<String>, action: suspend (TicketsClient, id: String, key: String) -> TicketWrite): Job? {
        if (isOffline()) {
            _state.update { it.copy(notice = TicketNotice.OFFLINE) }
            return null
        }
        if (_state.value.busy) return null
        _state.update { it.copy(busy = true) }
        return scope.launch {
            var pending = false
            var failed = 0
            try {
                for (id in ticketIds) {
                    val action0 = "$name:$id"
                    try {
                        val answer = action(tickets, id, keys.key(action0))
                        keys.answered(action0)
                        if (answer is TicketWrite.Pending) pending = true
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: ApiError) {
                        keys.failed(action0, e)
                        failed++
                    }
                }
            } finally {
                val all = failed == ticketIds.size
                _state.update {
                    it.copy(
                        busy = false,
                        selection = null,
                        failedCount = failed,
                        notice = when {
                            failed > 0 && all -> TicketNotice.FAILED
                            failed > 0 -> TicketNotice.PARTIAL
                            pending -> TicketNotice.PENDING
                            else -> null
                        },
                    )
                }
            }
            scheduleRefresh()
        }
    }

    /** Merges the selected tickets into [targetId] (one of them). */
    fun mergeSelected(targetId: String): Job? {
        val sources = _state.value.selection.orEmpty() - targetId
        if (sources.isEmpty()) return null
        return act("merge|$targetId", sources) { t, source, key -> t.mergeInto(source, targetId, key) }
    }

    /** A search is never cached: its terms are not kept on the device, and it has no lasting list. */
    private suspend fun readCached(query: TicketQuery) {
        if (query.isSearch) return
        val c = cache ?: return
        val bound = c.scope() ?: return
        if (_state.value.rows != null) return
        val rows = withContext(c.dispatcher) { c.cache.entityList(bound, KIND, query.cacheKey, Ticket.serializer()).value }
        if (rows.isNotEmpty()) _state.update { if (it.rows == null) it.copy(rows = rows) else it }
    }

    private suspend fun writeCached(query: TicketQuery, rows: List<Ticket>) {
        if (query.isSearch) return
        val c = cache ?: return
        val bound = c.scope() ?: return
        withContext(c.dispatcher) { c.cache.putEntityList(bound, KIND, query.cacheKey, rows.take(MAX_CACHED), Ticket.serializer()) { it.id } }
    }

    companion object {
        const val KIND: String = "ticket"
        const val REFRESH_DEBOUNCE_MS: Long = 400
        const val MAX_REFRESH: Int = 100
        const val MAX_CACHED: Int = 200
    }
}
