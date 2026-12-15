// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.contacts

import android.content.Intent
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.InputChip
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.launch
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import sh.liaison.core.contract.ListContactGroupsDataItem
import sh.liaison.core.contract.ListContactsDataItem
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.PrimaryButton

/** What the contacts list can do (one bag, so a screenshot test passes no lambdas it does not need). */
data class ContactListActions(
    val onBack: () -> Unit = {},
    val onSearch: (String) -> Unit = {},
    val onAll: (Boolean) -> Unit = {},
    val onGroupFilter: (ListContactGroupsDataItem?) -> Unit = {},
    val onOpen: (String) -> Unit = {},
    val onCompanies: () -> Unit = {},
    val onRefresh: () -> Unit = {},
    val onLoadMore: () -> Unit = {},
    val onAddToGroup: (List<String>, ListContactGroupsDataItem?, String?, () -> Unit) -> Unit = { _, _, _, _ -> },
)

/** The name a contact sorts by: its name, else its email (no name and no email sorts under #). */
internal fun sortName(c: ListContactsDataItem): String =
    c.name?.takeIf { it.isNotBlank() } ?: c.email?.takeIf { it.isNotBlank() }.orEmpty()

/** The contact's display name: its name, else its email, else "Unnamed contact"; never an id. */
@Composable
fun contactName(name: String?, email: String?): String =
    name?.takeIf { it.isNotBlank() } ?: email?.takeIf { it.isNotBlank() } ?: stringResource(R.string.contacts_unnamedContact)

/**
 * Contacts (charter app-tab:contacts:contact-list): search with the "all senders" escape,
 * People / All, a group filter, the People / Companies scope, A-Z sections, rows with Email and Call swipes built
 * only from the contact's own fields, select mode to add to a group, paging to the end,
 * pull to refresh; cached rows offline. Never reads or writes the device's address book.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun ContactListScreen(
    state: ContactListState,
    groups: List<ListContactGroupsDataItem>?,
    showCompanies: Boolean,
    offline: Boolean,
    actions: ContactListActions,
    toasts: SnackbarHostState? = null,
) {
    var query by rememberSaveable(state.filter.all) { mutableStateOf(state.filter.query) }
    var selected by remember { mutableStateOf(setOf<String>()) }
    var groupSheet by remember { mutableStateOf<GroupSheetPurpose?>(null) }
    val listState = rememberLazyListState()
    val atEnd by remember { derivedStateOf { listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index?.let { it >= listState.layoutInfo.totalItemsCount - 5 } == true } }
    LaunchedEffect(atEnd, state.items?.size, state.hasMore) { if (atEnd && state.hasMore) actions.onLoadMore() }

    ContactsPage(stringResource(R.string.kernel_nav_contacts), offline, ContactsTags.LIST, actions.onBack, toasts) {
        sh.liaison.mobile.designsystem.LiaisonSearchField(
            query = query,
            onQueryChange = {
                query = it
                actions.onSearch(it)
            },
            placeholder = stringResource(if (state.filter.all) R.string.contacts_searchAllSenders else R.string.contacts_searchPeople),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(ContactsTags.SEARCH),
        )
        if (showCompanies) {
            ContactsScopeBar(ContactsScope.People, onScope = { if (it == ContactsScope.Companies) actions.onCompanies() })
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            FilterChip(selected = !state.filter.all, onClick = { actions.onAll(false) }, label = { Text(stringResource(R.string.contacts_modePeople)) }, modifier = Modifier.testTag(ContactsTags.FILTER_PEOPLE))
            FilterChip(selected = state.filter.all, onClick = { actions.onAll(true) }, label = { Text(stringResource(R.string.contacts_modeAll)) }, modifier = Modifier.testTag(ContactsTags.FILTER_ALL))
            val name = state.filter.groupName
            if (name != null) {
                InputChip(
                    selected = true,
                    onClick = { actions.onGroupFilter(null) },
                    label = { Text(stringResource(R.string.contacts_groups_filteredBy, name)) },
                    trailingIcon = { Icon(sh.liaison.mobile.designsystem.LiaisonIcons.Close, contentDescription = stringResource(R.string.contacts_groups_clearFilter)) },
                    modifier = Modifier.testTag(ContactsTags.GROUP_CLEAR),
                )
            } else {
                TextButton(onClick = { groupSheet = GroupSheetPurpose.Filter }, modifier = Modifier.testTag(ContactsTags.GROUP_FILTER)) { Text(stringResource(R.string.contacts_groups_title)) }
            }
        }
        QuietLine(stringResource(if (state.filter.all) R.string.contacts_modeAllHint else R.string.contacts_modePeopleHint))
        if (selected.isNotEmpty()) {
            SelectionBar(selected.size, onAdd = { groupSheet = GroupSheetPurpose.Add }, onClear = { selected = emptySet() })
        }
        val items = state.items
        Box(Modifier.fillMaxSize()) {
            when {
                items == null && state.failed -> ErrorState(
                    title = stringResource(R.string.native_shell_loadFailed),
                    onRetry = actions.onRefresh,
                    testTag = ContactsTags.FAILED,
                )
                items == null -> QuietLine(stringResource(R.string.native_contacts_loading), Modifier.testTag(ContactsTags.LOADING))
                else -> PullToRefreshBox(isRefreshing = state.loading && !state.fromCache, onRefresh = actions.onRefresh) {
                    LazyColumn(Modifier.fillMaxSize(), state = listState) {
                        // Only a search or a filter makes "N of M" worth a line.
                        if (items.isNotEmpty() && state.filter.narrowed) {
                            item(key = "count") { QuietLine(stringResource(R.string.contacts_countOf, items.size.toString(), state.total.toString()), Modifier.testTag(ContactsTags.COUNT)) }
                        }
                        val row: @Composable (ListContactsDataItem) -> Unit = { c ->
                            ContactRow(
                                c,
                                selecting = selected.isNotEmpty(),
                                selected = c.id in selected,
                                onOpen = { actions.onOpen(c.id) },
                                onToggle = { selected = if (c.id in selected) selected - c.id else selected + c.id },
                            )
                        }
                        if (state.filter.query.isNotBlank()) {
                            // A search keeps the server's best matches first, in one block.
                            items(items, key = { it.id }) { c -> row(c) }
                        } else {
                            ContactsIndex.sections(items) { sortName(it) }.forEach { section ->
                                stickyHeader(key = "section-${section.key}") { SectionLetter(section.key) }
                                items(section.rows, key = { it.id }) { c -> row(c) }
                            }
                        }
                        if (items.isEmpty()) {
                            item(key = "empty") { EmptyList(state, onSearchAll = { actions.onAll(true) }) }
                        }
                        if (state.hasMore && !state.fromCache) {
                            item(key = "more") {
                                TextButton(onClick = actions.onLoadMore, enabled = !state.loadingMore, modifier = Modifier.padding(horizontal = 8.dp).testTag(ContactsTags.MORE)) {
                                    Text(stringResource(R.string.kernel_nodeSessions_list_loadMore))
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    when (val purpose = groupSheet) {
        null -> Unit
        else -> GroupSheet(
            groups = groups.orEmpty(),
            allowNew = purpose == GroupSheetPurpose.Add,
            onDismiss = { groupSheet = null },
            onPick = { g ->
                groupSheet = null
                if (purpose == GroupSheetPurpose.Filter) {
                    actions.onGroupFilter(g)
                } else {
                    actions.onAddToGroup(selected.toList(), g, null) { selected = emptySet() }
                }
            },
            onNew = { name ->
                groupSheet = null
                actions.onAddToGroup(selected.toList(), null, name) { selected = emptySet() }
            },
        )
    }
}

enum class GroupSheetPurpose { Filter, Add }

@Composable
private fun EmptyList(state: ContactListState, onSearchAll: () -> Unit) {
    val q = state.filter.query.trim()
    when {
        q.isNotEmpty() -> EmptyState(
            title = stringResource(R.string.contacts_noMatch, q),
            actionLabel = if (!state.filter.all) stringResource(R.string.contacts_searchAllSendersInstead) else null,
            onAction = if (!state.filter.all) onSearchAll else null,
            testTag = ContactsTags.EMPTY,
        )
        state.filter.groupId != null -> EmptyState(title = stringResource(R.string.contacts_groups_emptyGroup), testTag = ContactsTags.EMPTY)
        state.filter.all -> EmptyState(title = stringResource(R.string.contacts_noContactsYet), body = stringResource(R.string.contacts_appearAutomatically), testTag = ContactsTags.EMPTY)
        else -> EmptyState(title = stringResource(R.string.contacts_noPeopleYet), body = stringResource(R.string.contacts_appearAutomatically), testTag = ContactsTags.EMPTY)
    }
}

@Composable
private fun SelectionBar(count: Int, onAdd: () -> Unit, onClear: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(ContactsTags.SELECTION),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(stringResource(R.string.contacts_groups_selectedCount, count.toString()), Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
        TextButton(onClick = onAdd, modifier = Modifier.testTag(ContactsTags.SELECTION_ADD)) { Text(stringResource(R.string.contacts_groups_addToGroup)) }
        TextButton(onClick = onClear, modifier = Modifier.testTag(ContactsTags.SELECTION_CLEAR)) { Text(stringResource(R.string.contacts_groups_clearSelection)) }
    }
}

/** One contact: swipe right to email, left to call, each only when the contact has that field. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
private fun ContactRow(c: ListContactsDataItem, selecting: Boolean, selected: Boolean, onOpen: () -> Unit, onToggle: () -> Unit) {
    val context = LocalContext.current
    val email = c.email?.takeIf { it.isNotBlank() }
    val phone = c.phone?.takeIf { it.isNotBlank() }
    val mail = email?.let { { context.startActivity(Intent(Intent.ACTION_SENDTO, "mailto:$it".toUri())) } }
    val call = phone?.let { { context.startActivity(Intent(Intent.ACTION_DIAL, "tel:${it.filter { ch -> ch.isDigit() || ch == '+' }}".toUri())) } }
    val name = contactName(c.name, c.email)
    val emailLabel = stringResource(R.string.contacts_fieldEmail)
    val phoneLabel = stringResource(R.string.contacts_fieldPhone)
    val swipe = rememberSwipeToDismissBoxState()
    val rowScope = rememberCoroutineScope()
    SwipeToDismissBox(
        state = swipe,
        onDismiss = { v ->
            when (v) {
                SwipeToDismissBoxValue.StartToEnd -> mail?.invoke()
                SwipeToDismissBoxValue.EndToStart -> call?.invoke()
                else -> Unit
            }
            // The row never leaves: the swipe was a shortcut, it springs back.
            rowScope.launch { swipe.reset() }
        },
        enableDismissFromStartToEnd = mail != null && !selecting,
        enableDismissFromEndToStart = call != null && !selecting,
        backgroundContent = {
            Row(Modifier.fillMaxSize().padding(horizontal = 24.dp), verticalAlignment = Alignment.CenterVertically) {
                if (swipe.dismissDirection == SwipeToDismissBoxValue.StartToEnd) Text(emailLabel) else { Box(Modifier.weight(1f)); Text(phoneLabel) }
            }
        },
        modifier = Modifier.semantics {
            customActions = listOfNotNull(
                mail?.let { m -> CustomAccessibilityAction(emailLabel) { m(); true } },
                call?.let { k -> CustomAccessibilityAction(phoneLabel) { k(); true } },
            )
        },
    ) {
        // Apple Contacts: the name, and the company as the only secondary line.
        val supporting = companyLine(name, c.company)
        Column(Modifier.fillMaxWidth()) {
            ListItem(
                modifier = Modifier.fillMaxWidth()
                    .combinedClickable(onClick = { if (selecting) onToggle() else onOpen() }, onLongClick = onToggle)
                    .testTag(ContactsTags.row(c.id)),
                headlineContent = { Text(name) },
                supportingContent = {
                    Column {
                        if (supporting != null) Text(supporting)
                        if (c.isAutomated) Text(stringResource(R.string.contacts_detectedAsANotificationOrNo), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                },
                leadingContent = {
                    if (selecting) {
                        Checkbox(checked = selected, onCheckedChange = { onToggle() })
                    } else {
                        Avatar(name, size = 40.dp, seed = c.id)
                    }
                },
            )
        }
    }
}

/** Groups: pick one (to filter, or to add the selection to), or name a new one. */
@Composable
fun GroupSheet(
    groups: List<ListContactGroupsDataItem>,
    allowNew: Boolean,
    onDismiss: () -> Unit,
    onPick: (ListContactGroupsDataItem) -> Unit,
    onNew: (String) -> Unit,
    /** The groups the contact is in (its page): ticked, and a tap takes it out (web AddToGroupMenu). */
    memberOf: Set<String> = emptySet(),
) {
    var name by remember { mutableStateOf("") }
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(ContactsTags.GROUP_SHEET)) {
        SectionTitle(stringResource(if (allowNew) R.string.contacts_groups_addToGroup else R.string.contacts_groups_title))
        if (groups.isEmpty()) QuietLine(stringResource(R.string.contacts_groups_noGroupsYet))
        LazyColumn {
            items(groups, key = { it.id }) { g ->
                val ticked = g.id in memberOf
                val removeLabel = stringResource(R.string.contacts_groups_removeFrom, g.name)
                ListRow(
                    title = g.name,
                    supporting = pluralStringResource(R.plurals.native_contacts_members, g.memberCount.toInt(), g.memberCount.toInt()),
                    leading = if (ticked) ({ Icon(sh.liaison.mobile.designsystem.LiaisonIcons.Check, contentDescription = removeLabel) }) else null,
                    onClick = { onPick(g) },
                    testTag = ContactsTags.group(g.id),
                )
            }
        }
        if (allowNew) {
            SectionTitle(stringResource(R.string.contacts_groups_newGroup))
            OutlinedTextField(
                value = name,
                onValueChange = { name = it.take(120) },
                label = { Text(stringResource(R.string.contacts_groups_groupName)) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag(ContactsTags.NEW_GROUP_NAME),
            )
            PrimaryButton(
                stringResource(R.string.contacts_groups_create),
                onClick = { onNew(name) },
                enabled = name.isNotBlank(),
                modifier = Modifier.padding(16.dp),
                testTag = ContactsTags.NEW_GROUP_CREATE,
            )
        }
    }
}
