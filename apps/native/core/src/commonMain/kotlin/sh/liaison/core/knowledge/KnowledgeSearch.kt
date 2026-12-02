// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.knowledge

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import sh.liaison.core.contract.SearchKnowledgeData
import sh.liaison.core.contract.SearchKnowledgeDataHitsItem
import sh.liaison.core.contract.SearchKnowledgeDataSourceStatusesItemState
import sh.liaison.core.contract.SearchKnowledgeRequest

/** What a search hit opens: a page, a remote document linked in (a source link), or another source's item. */
sealed interface HitTarget {
    data class Page(val id: String) : HitTarget

    data class SourceLink(val id: String) : HitTarget

    /** Another source's document: opened at its own [url] (system browser), when it has one. */
    data class Remote(val source: String, val url: String?) : HitTarget

    companion object {
        /** As the web's `entityTypeForHit`: the hit's own type first, else local = page, other = remote. */
        fun of(hit: SearchKnowledgeDataHitsItem): HitTarget = when {
            hit.type == "document" -> Page(hit.sourceEntityId)
            hit.type == "source_link" -> SourceLink(hit.sourceEntityId)
            hit.source == "knowledge" || hit.source == "local" -> Page(hit.sourceEntityId)
            else -> Remote(hit.source, hit.url)
        }
    }
}

/** A source that did not answer in full (web: a calm line under the results, Retry when it may help). */
data class SourceTrouble(val source: String, val state: SearchKnowledgeDataSourceStatusesItemState, val retryable: Boolean)

data class SearchState(
    val query: String = "",
    val hits: List<SearchKnowledgeDataHitsItem> = emptyList(),
    val loading: Boolean = false,
    val loadingMore: Boolean = false,
    /** The search failed (not an empty answer): the screen says so with Retry. */
    val failed: Boolean = false,
    /** A next page exists (some source gave a cursor). */
    val canLoadMore: Boolean = false,
    val trouble: List<SourceTrouble> = emptyList(),
) {
    /** Searched, answered, nothing found ("No results."), never shown while loading or after a failure. */
    val empty: Boolean get() = query.isNotBlank() && !loading && !failed && hits.isEmpty()
}

/**
 * Knowledge search with paging (`POST /api/knowledge/search`, web `KnowledgeSearchView`):
 * typing searches after [debounceMs], the latest query wins (an older answer is dropped);
 * [loadMore] sends the cursors the last page returned, for the sources that gave one, and
 * appends the new hits once each (a hit is a source and its entity id). A source that was
 * unavailable can be asked again alone ([retrySource]).
 */
class KnowledgeSearch(
    private val search: suspend (SearchKnowledgeRequest) -> SearchKnowledgeData,
    private val scope: CoroutineScope,
    private val debounceMs: Long = 300,
    private val pageSize: Long = 25,
) {
    private val _state = MutableStateFlow(SearchState())
    val state: StateFlow<SearchState> = _state.asStateFlow()

    private var job: Job? = null
    private var cursors: Map<String, String> = emptyMap()
    private var generation = 0

    fun query(text: String) {
        job?.cancel()
        generation += 1
        cursors = emptyMap()
        if (text.isBlank()) {
            _state.value = SearchState(query = text)
            return
        }
        _state.value = SearchState(query = text, loading = true)
        val gen = generation
        job = scope.launch {
            delay(debounceMs)
            fetch(gen, SearchKnowledgeRequest(query = text.trim(), limit = pageSize), append = false)
        }
    }

    /** Retry after a failed search: the same query at once. */
    fun retry() {
        val q = _state.value.query
        if (q.isBlank()) return
        job?.cancel()
        generation += 1
        cursors = emptyMap()
        _state.update { it.copy(loading = true, failed = false) }
        val gen = generation
        job = scope.launch { fetch(gen, SearchKnowledgeRequest(query = q.trim(), limit = pageSize), append = false) }
    }

    fun loadMore() {
        val s = _state.value
        if (s.loading || s.loadingMore || !s.canLoadMore || cursors.isEmpty()) return
        _state.update { it.copy(loadingMore = true) }
        val gen = generation
        val request = SearchKnowledgeRequest(query = s.query.trim(), limit = pageSize, cursors = cursors, sources = cursors.keys.toList())
        job = scope.launch { fetch(gen, request, append = true) }
    }

    /** Asks [source] again alone; its hits join the list. */
    fun retrySource(source: String) {
        val s = _state.value
        if (s.query.isBlank() || s.loading) return
        val gen = generation
        _state.update { it.copy(loadingMore = true) }
        job = scope.launch { fetch(gen, SearchKnowledgeRequest(query = s.query.trim(), limit = pageSize, sources = listOf(source)), append = true) }
    }

    private suspend fun fetch(gen: Int, request: SearchKnowledgeRequest, append: Boolean) {
        val answer = try {
            search(request)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            if (gen != generation) return
            _state.update { if (append) it.copy(loadingMore = false) else it.copy(loading = false, failed = true, hits = emptyList()) }
            return
        }
        if (gen != generation) return
        val asked = request.sources?.toSet()
        // Cursors: replace those of the sources just asked, keep the others.
        cursors = if (asked == null) answer.cursors else cursors.filterKeys { it !in asked } + answer.cursors
        val trouble = answer.sourceStatuses
            .filter { it.state in TROUBLE }
            .map { SourceTrouble(it.source, it.state, it.retryable) }
        _state.update { s ->
            val merged = if (append) {
                val seen = s.hits.mapTo(HashSet()) { key(it) }
                s.hits + answer.hits.filter { seen.add(key(it)) }
            } else {
                answer.hits.distinctBy(::key)
            }
            val keptTrouble = if (asked == null) trouble else s.trouble.filter { it.source !in asked } + trouble
            s.copy(hits = merged, loading = false, loadingMore = false, failed = false, canLoadMore = cursors.isNotEmpty(), trouble = keptTrouble)
        }
    }

    companion object {
        fun key(hit: SearchKnowledgeDataHitsItem): String = "${hit.source}:${hit.sourceEntityId}"

        private val TROUBLE = setOf(
            SearchKnowledgeDataSourceStatusesItemState.PARTIAL,
            SearchKnowledgeDataSourceStatusesItemState.UNAVAILABLE,
            SearchKnowledgeDataSourceStatusesItemState.UNAUTHORIZED,
            SearchKnowledgeDataSourceStatusesItemState.RATE_LIMITED,
            SearchKnowledgeDataSourceStatusesItemState.ERROR,
        )
    }
}
