// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.search

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.SearchPageDataItem
import sh.liaison.core.platform.SecureStore
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.Router
import sh.liaison.core.server.ServerOrigin

/** One hit as the list shows it. */
data class SearchHit(
    val id: String,
    val app: String,
    val entityType: String,
    val entityId: String,
    val title: String?,
    val body: String?,
    val destination: Destination,
)

/** The chips of a result set: one per app and one per record type, never two that read the same. */
data class SearchChips(val apps: List<String>, val types: List<String>)

sealed interface SearchResults {
    /** No query yet: the hint and the recent searches. */
    data object Idle : SearchResults

    data object Searching : SearchResults

    data class Page(val hits: List<SearchHit>, val offset: Int, val total: Int, val loadingMore: Boolean = false) : SearchResults {
        val hasMore: Boolean get() = offset + hits.size < total
    }

    /** The index is not up yet (503): said so, never "No results". */
    data object Unavailable : SearchResults

    data object Failed : SearchResults
}

data class SearchState(
    val query: String = "",
    val results: SearchResults = SearchResults.Idle,
    val recent: List<String> = emptyList(),
    val app: String? = null,
    val type: String? = null,
    /** The chips of the unfiltered result set, plus any chip that is on. */
    val chips: SearchChips = SearchChips(emptyList(), emptyList()),
    /** The hits the chips were built from (the last unfiltered page). */
    val chipHits: List<SearchHit> = emptyList(),
    /** The query [chipHits] answered: a new query rebuilds the chips from its own results. */
    val chipQuery: String? = null,
)

/**
 * The Search tab (web SearchTab): the query debounced, one page of the server's own
 * (RLS-scoped) search at a time, scope chips from the result set, recent searches kept
 * on this device per server and user. A slower answer to an older query never replaces
 * a newer one.
 */
class SearchModel(
    private val api: LiaisonApi,
    private val scope: CoroutineScope,
    private val recent: RecentSearches,
    private val debounceMs: Long = 250,
    private val onError: (ApiError) -> Unit = {},
    /** The chip's label (app name or record type), to leave out two chips that read the same. */
    private val chipLabel: (String) -> String = { it },
) {
    private val _state = MutableStateFlow(SearchState(recent = recent.list()))
    val state: StateFlow<SearchState> = _state.asStateFlow()
    private var job: Job? = null
    private var generation = 0

    /** The tab opened: the recent searches of the user signed in now. */
    fun opened() = _state.update { it.copy(recent = recent.list()) }

    fun type(query: String) {
        _state.update { it.copy(query = query) }
        schedule(debounceMs)
    }

    /** The search button or a recent search: no debounce, kept in the recent list. */
    fun submit(query: String = _state.value.query) {
        _state.update { it.copy(query = query) }
        remember(query)
        schedule(0)
    }

    fun clear() {
        job?.cancel()
        generation++
        _state.update { it.copy(query = "", results = SearchResults.Idle, app = null, type = null, chips = SearchChips(emptyList(), emptyList()), chipHits = emptyList(), chipQuery = null) }
    }

    fun toggleApp(app: String) {
        _state.update { it.copy(app = if (it.app == app) null else app) }
        schedule(0)
    }

    fun toggleType(type: String) {
        _state.update { it.copy(type = if (it.type == type) null else type) }
        schedule(0)
    }

    fun removeRecent(query: String) {
        recent.remove(query)
        _state.update { it.copy(recent = recent.list()) }
    }

    /** The hit was opened: its query joins the recent searches. */
    fun opened(hit: SearchHit) {
        remember(_state.value.query)
    }

    fun loadMore() {
        val s = _state.value
        val page = s.results as? SearchResults.Page ?: return
        if (!page.hasMore || page.loadingMore) return
        val gen = generation
        _state.update { it.copy(results = page.copy(loadingMore = true)) }
        job = scope.launch {
            try {
                val answer = fetch(s.query, page.offset + page.hits.size, s.app, s.type)
                if (gen != generation) return@launch
                _state.update { cur ->
                    val p = cur.results as? SearchResults.Page ?: return@update cur
                    cur.copy(results = p.copy(hits = p.hits + answer.hits, total = answer.total, loadingMore = false))
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                if (gen == generation) _state.update { cur -> (cur.results as? SearchResults.Page)?.let { cur.copy(results = it.copy(loadingMore = false)) } ?: cur }
                onError(e)
            }
        }
    }

    private fun remember(query: String) {
        if (query.isBlank()) return
        recent.add(query)
        _state.update { it.copy(recent = recent.list()) }
    }

    private fun schedule(delayMs: Long) {
        job?.cancel()
        val gen = ++generation
        val s = _state.value
        if (s.query.isBlank()) {
            _state.update { it.copy(results = SearchResults.Idle, chips = SearchChips(emptyList(), emptyList())) }
            return
        }
        _state.update { it.copy(results = SearchResults.Searching) }
        job = scope.launch {
            delay(delayMs)
            try {
                val page = fetch(s.query, 0, s.app, s.type)
                // The chips come from the unfiltered set of THIS query, so turning a chip on keeps
                // the others, and a new query never shows the previous one's apps and types.
                val held = _state.value.takeIf { it.chipQuery == s.query }?.chipHits
                val chipSource = when {
                    s.app == null && s.type == null -> page.hits
                    held != null -> held
                    else -> fetch(s.query, 0, null, null).hits
                }
                if (gen != generation) return@launch
                _state.update {
                    it.copy(
                        results = SearchResults.Page(page.hits, 0, page.total),
                        chips = chipsOf(chipSource, it.app, it.type, chipLabel),
                        chipHits = chipSource,
                        chipQuery = s.query,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                if (gen != generation) return@launch
                val unavailable = e is ApiError.Http && e.status == 503
                _state.update { it.copy(results = if (unavailable) SearchResults.Unavailable else SearchResults.Failed) }
                if (!unavailable) onError(e)
            }
        }
    }

    private data class Fetched(val hits: List<SearchHit>, val total: Int)

    private suspend fun fetch(query: String, offset: Int, app: String?, type: String?): Fetched {
        val page = api.searchPage(query, limit = PAGE, offset = offset, app = app, entityType = type)
        return Fetched(page.data.map(::hitOf), (page.meta?.total ?: page.data.size.toLong()).toInt())
    }

    companion object {
        const val PAGE = 20

        fun hitOf(item: SearchPageDataItem): SearchHit {
            val entityId = item.entity_id ?: item.id
            return SearchHit(item.id, item.app, item.entity_type, entityId, item.title?.takeIf { it.isNotBlank() }, item.body?.takeIf { it.isNotBlank() }, destinationOf(item, entityId))
        }

        /**
         * A message hit opens its conversation (the replies screen when it lives in one); a thread hit
         * its thread; any other record its own screen when the app has one (core Router.entityDestination).
         */
        fun destinationOf(item: SearchPageDataItem, entityId: String): Destination =
            when {
                item.app == "kernel" && item.entity_type == "message" && item.thread_id != null ->
                    Destination.Thread(item.thread_id!!, replyRootId = item.replyRootId, focusMessageId = entityId)
                item.app == "kernel" && (item.entity_type == "thread" || item.entity_type == "conversation") -> Destination.Thread(entityId)
                else -> Router.entityDestination(item.app, item.entity_type, entityId)
            }

        /** web search-chips.ts: an app chip that reads like a type chip is left out, unless it is on. */
        fun chipsOf(hits: List<SearchHit>, selectedApp: String?, selectedType: String?, label: (String) -> String = { it }): SearchChips {
            val types = (hits.map { it.entityType } + listOfNotNull(selectedType)).distinct().sorted()
            val typeLabels = types.map { label(it).lowercase() }.toSet()
            val apps = (hits.map { it.app } + listOfNotNull(selectedApp)).distinct().sorted()
                .filter { it == selectedApp || label(it).lowercase() !in typeLabels }
            return SearchChips(apps, types)
        }
    }
}

/**
 * Recent searches of one user on one server, on this device only (never sent anywhere),
 * newest first, at most [MAX]; cleared when that user signs out of that server.
 */
class RecentSearches(private val store: SecureStore, private val server: ServerOrigin, private val userId: () -> String?) {
    fun list(): List<String> {
        val key = key() ?: return emptyList()
        return store.get(key)?.let { runCatching { json.decodeFromString(serializer, it) }.getOrNull() } ?: emptyList()
    }

    fun add(query: String) {
        val key = key() ?: return
        val q = query.trim()
        if (q.isEmpty()) return
        store.set(key, json.encodeToString(serializer, (listOf(q) + list().filterNot { it.equals(q, ignoreCase = true) }).take(MAX)))
    }

    fun remove(query: String) {
        val key = key() ?: return
        store.set(key, json.encodeToString(serializer, list().filterNot { it == query }))
    }

    private fun key(): String? = userId()?.let { keyOf(server, it) }

    companion object {
        const val MAX = 8
        private val json = Json
        private val serializer = ListSerializer(String.serializer())

        fun keyOf(server: ServerOrigin, userId: String): String = "liaison.native.recentSearches@${server.origin}#$userId"

        fun clear(store: SecureStore, server: ServerOrigin, userId: String) = store.remove(keyOf(server, userId))
    }
}
