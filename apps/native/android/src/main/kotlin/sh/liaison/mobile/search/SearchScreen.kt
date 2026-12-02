// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.search

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.shell.appDisplayName
import sh.liaison.mobile.shell.TabPage
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.P3Icons

object SearchTags {
    const val SCREEN = "search.screen"
    const val FIELD = "search.field"
    const val CLEAR = "search.clear"
    const val HINT = "search.hint"
    const val SEARCHING = "search.searching"
    const val NO_RESULTS = "search.noResults"
    const val UNAVAILABLE = "search.unavailable"
    const val FAILED = "search.failed"
    const val RANGE = "search.range"
    const val LOAD_MORE = "search.loadMore"
    fun recent(i: Int) = "search.recent.$i"
    fun removeRecent(i: Int) = "search.recent.$i.remove"
    fun appChip(app: String) = "search.chip.app.$app"
    fun typeChip(type: String) = "search.chip.type.$type"
    fun hit(id: String) = "search.hit.$id"
}

/** A record type's chip label ("Tickets"), from the web's catalogue (every `kernel.searchUi.entityTypeChips` type); else the type itself. */
@Composable
fun typeChipLabel(type: String): String = entityLabel(type, plural = true)

@Composable
private fun entityLabel(type: String, plural: Boolean): String {
    val res = (if (plural) TYPE_CHIPS else TYPE_NAMES)[type] ?: return type.replace('_', ' ')
    return stringResource(res)
}

internal val TYPE_CHIPS = mapOf(
    "document" to R.string.kernel_searchUi_entityTypeChips_document,
    "task" to R.string.kernel_searchUi_entityTypeChips_task,
    "ticket" to R.string.kernel_searchUi_entityTypeChips_ticket,
    "project" to R.string.kernel_searchUi_entityTypeChips_project,
    "contact" to R.string.kernel_searchUi_entityTypeChips_contact,
    "thread" to R.string.kernel_searchUi_entityTypeChips_thread,
    "message" to R.string.kernel_searchUi_entityTypeChips_message,
    "conversation" to R.string.kernel_searchUi_entityTypeChips_conversation,
    "file" to R.string.kernel_searchUi_entityTypeChips_file,
    "event" to R.string.kernel_searchUi_entityTypeChips_event,
    "invoice" to R.string.kernel_searchUi_entityTypeChips_invoice,
    "order" to R.string.kernel_searchUi_entityTypeChips_order,
    "product" to R.string.kernel_searchUi_entityTypeChips_product,
    "customer" to R.string.kernel_searchUi_entityTypeChips_customer,
    "company" to R.string.kernel_searchUi_entityTypeChips_company,
    "user" to R.string.kernel_searchUi_entityTypeChips_user,
    "collection" to R.string.kernel_searchUi_entityTypeChips_collection,
    "deal" to R.string.kernel_searchUi_entityTypeChips_deal,
    "finding" to R.string.kernel_searchUi_entityTypeChips_finding,
    "incident" to R.string.kernel_searchUi_entityTypeChips_incident,
    "shipment" to R.string.kernel_searchUi_entityTypeChips_shipment,
    "skill" to R.string.kernel_searchUi_entityTypeChips_skill,
)

internal val TYPE_NAMES = mapOf(
    "document" to R.string.kernel_searchUi_entityTypes_document,
    "task" to R.string.kernel_searchUi_entityTypes_task,
    "ticket" to R.string.kernel_searchUi_entityTypes_ticket,
    "project" to R.string.kernel_searchUi_entityTypes_project,
    "contact" to R.string.kernel_searchUi_entityTypes_contact,
    "thread" to R.string.kernel_searchUi_entityTypes_thread,
    "message" to R.string.kernel_searchUi_entityTypes_message,
    "conversation" to R.string.kernel_searchUi_entityTypes_conversation,
    "file" to R.string.kernel_searchUi_entityTypes_file,
    "event" to R.string.kernel_searchUi_entityTypes_event,
    "invoice" to R.string.kernel_searchUi_entityTypes_invoice,
    "order" to R.string.kernel_searchUi_entityTypes_order,
    "product" to R.string.kernel_searchUi_entityTypes_product,
    "customer" to R.string.kernel_searchUi_entityTypes_customer,
    "company" to R.string.kernel_searchUi_entityTypes_company,
    "user" to R.string.kernel_searchUi_entityTypes_user,
    "collection" to R.string.kernel_searchUi_entityTypes_collection,
    "deal" to R.string.kernel_searchUi_entityTypes_deal,
    "finding" to R.string.kernel_searchUi_entityTypes_finding,
    "incident" to R.string.kernel_searchUi_entityTypes_incident,
    "shipment" to R.string.kernel_searchUi_entityTypes_shipment,
    "skill" to R.string.kernel_searchUi_entityTypes_skill,
)

class SearchActions(
    val onType: (String) -> Unit,
    val onSubmit: (String) -> Unit,
    val onClear: () -> Unit,
    val onRemoveRecent: (String) -> Unit,
    val onToggleApp: (String) -> Unit,
    val onToggleType: (String) -> Unit,
    val onLoadMore: () -> Unit,
    val onOpen: (SearchHit) -> Unit,
)

/**
 * The Search tab (charter tab:kernel:search): the field focused on open, recent searches
 * before a query, results with scope chips, the range and more on scroll.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SearchScreen(state: SearchState, offline: Boolean, actions: SearchActions, autoFocus: Boolean = true) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { if (autoFocus) runCatching { focus.requestFocus() } }
    TabPage(stringResource(R.string.kernel_searchTitle), offline, SearchTags.SCREEN) {
        Column(Modifier.fillMaxSize().imePadding()) {
            OutlinedTextField(
                value = state.query,
                onValueChange = actions.onType,
                placeholder = { Text(stringResource(R.string.kernel_searchEverything)) },
                leadingIcon = { Icon(AppIcons.Search, contentDescription = null) },
                trailingIcon = if (state.query.isNotEmpty()) {
                    {
                        IconButton(onClick = actions.onClear, modifier = Modifier.testTag(SearchTags.CLEAR)) {
                            Icon(P3Icons.Close, contentDescription = stringResource(R.string.native_search_clear))
                        }
                    }
                } else {
                    null
                },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { actions.onSubmit(state.query) }),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).focusRequester(focus).testTag(SearchTags.FIELD),
            )
            val chips = state.chips
            if (chips.apps.size + chips.types.size > 1 || state.app != null || state.type != null) {
                FlowRow(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (app in chips.apps) {
                        FilterChip(selected = state.app == app, onClick = { actions.onToggleApp(app) }, label = { Text(appDisplayName(app)) }, modifier = Modifier.testTag(SearchTags.appChip(app)))
                    }
                    for (type in chips.types) {
                        FilterChip(selected = state.type == type, onClick = { actions.onToggleType(type) }, label = { Text(typeChipLabel(type)) }, modifier = Modifier.testTag(SearchTags.typeChip(type)))
                    }
                }
            }
            when (val r = state.results) {
                SearchResults.Idle -> Recent(state, actions)
                SearchResults.Searching -> Row(Modifier.padding(16.dp).testTag(SearchTags.SEARCHING), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    CircularProgressIndicator(Modifier.padding(2.dp))
                    Text(stringResource(R.string.kernel_searchUi_searching))
                }
                SearchResults.Unavailable -> ErrorState(stringResource(R.string.kernel_searchUi_unavailable), onRetry = { actions.onSubmit(state.query) }, testTag = SearchTags.UNAVAILABLE)
                SearchResults.Failed -> ErrorState(stringResource(R.string.native_shell_loadFailed), onRetry = { actions.onSubmit(state.query) }, testTag = SearchTags.FAILED)
                is SearchResults.Page ->
                    if (r.hits.isEmpty()) {
                        EmptyState(stringResource(R.string.kernel_searchUi_noResults, state.query), icon = AppIcons.Search, testTag = SearchTags.NO_RESULTS)
                    } else {
                        Results(r, actions)
                    }
            }
        }
    }
}

@Composable
private fun Recent(state: SearchState, actions: SearchActions) {
    LazyColumn(Modifier.fillMaxSize()) {
        item(key = "hint") {
            Text(
                stringResource(R.string.kernel_searchUi_emptyHint),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp).testTag(SearchTags.HINT),
            )
        }
        if (state.recent.isNotEmpty()) item(key = "recentTitle") { SectionHeader(stringResource(R.string.native_search_recentTitle)) }
        state.recent.forEachIndexed { i, q ->
            item(key = "recent-$q") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    ListRow(
                        title = q,
                        leading = { Icon(P3Icons.History, contentDescription = null) },
                        onClick = { actions.onSubmit(q) },
                        testTag = SearchTags.recent(i),
                        modifier = Modifier.weight(1f),
                    )
                    IconButton(onClick = { actions.onRemoveRecent(q) }, modifier = Modifier.testTag(SearchTags.removeRecent(i))) {
                        Icon(P3Icons.Close, contentDescription = stringResource(R.string.native_search_removeRecent, q))
                    }
                }
            }
        }
    }
}

@Composable
private fun Results(page: SearchResults.Page, actions: SearchActions) {
    val list = rememberLazyListState()
    val nearEnd by remember { derivedStateOf { list.layoutInfo.visibleItemsInfo.lastOrNull()?.index?.let { it >= list.layoutInfo.totalItemsCount - 3 } ?: false } }
    LaunchedEffect(nearEnd, page.hits.size) { if (nearEnd && page.hasMore) actions.onLoadMore() }
    LazyColumn(Modifier.fillMaxSize(), state = list) {
        item(key = "range") {
            Text(
                stringResource(R.string.kernel_searchUi_range, "1", page.hits.size.toString(), page.total.toString()),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag(SearchTags.RANGE),
            )
        }
        items(page.hits, key = { it.id }) { hit ->
            val type = entityLabel(hit.entityType, plural = false)
            ListRow(
                title = hit.title ?: type.replaceFirstChar { it.titlecase() },
                overline = "${appDisplayName(hit.app)} · $type",
                supporting = hit.body?.take(SNIPPET),
                onClick = { actions.onOpen(hit) },
                testTag = SearchTags.hit(hit.id),
            )
        }
        if (page.hasMore) {
            item(key = "more") {
                TextButton(onClick = actions.onLoadMore, enabled = !page.loadingMore, modifier = Modifier.padding(8.dp).testTag(SearchTags.LOAD_MORE)) {
                    Text(stringResource(R.string.kernel_nodeSessions_list_loadMore))
                }
            }
        }
    }
}

private const val SNIPPET = 200
