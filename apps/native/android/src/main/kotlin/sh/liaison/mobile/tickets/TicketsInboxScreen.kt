// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.tickets

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import sh.liaison.core.tickets.Ticket
import sh.liaison.core.tickets.TicketView
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.shell.LocalNow
import sh.liaison.mobile.shell.LocalZone
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags

/** What the inbox does on a tap (the model's calls; tests pass no-ops). */
class TicketsInboxActions(
    val onBack: (() -> Unit)? = null,
    val onOpen: (String) -> Unit = {},
    val onView: (TicketView) -> Unit = {},
    val onInbox: (String?) -> Unit = {},
    val onType: (String) -> Unit = {},
    val onRefresh: () -> Unit = {},
    val onLoadMore: () -> Unit = {},
    val onNew: () -> Unit = {},
    val onSelect: () -> Unit = {},
    val onDone: () -> Unit = {},
    val onToggle: (String) -> Unit = {},
    /** Swipe Assign, and the bulk Assign: the sheet's choice for these tickets. */
    val onAssign: (Collection<String>) -> Unit = {},
    /** Swipe Close, and the bulk Close. */
    val onClose: (Collection<String>) -> Unit = {},
    val onPriority: (Collection<String>) -> Unit = {},
    val onMove: (Collection<String>) -> Unit = {},
    val onMerge: (Collection<String>) -> Unit = {},
    /** The bulk "Set B2B / B2C…". */
    val onAudience: (Collection<String>) -> Unit = {},
    val onDismissNotice: () -> Unit = {},
)

/**
 * The tickets inbox (charter app-tab:tickets:inbox): the view chips with their counts,
 * search across every ticket, rows with their calm pills, swipe Assign / Close and the bulk
 * bar only for people whose scopes allow them, paging to the end, pull to refresh, the
 * cached rows offline under the offline banner.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun TicketsInboxScreen(state: TicketsInboxState, offline: Boolean, actions: TicketsInboxActions) {
    var navigatorOpen by rememberSaveable { mutableStateOf(false) }
    val selecting = state.selection != null
    val canAct = state.permissions.write || state.permissions.close
    Scaffold(
        modifier = Modifier.testTag(TicketTags.INBOX),
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0.dp),
        topBar = {
            TopAppBar(
                title = {
                    TextButton(onClick = { navigatorOpen = true }, modifier = Modifier.testTag(TicketTags.NAVIGATOR)) {
                        Text(navigatorTitle(state), style = MaterialTheme.typography.titleLarge)
                        Icon(sh.liaison.mobile.designsystem.LiaisonIcons.ExpandMore, contentDescription = stringResource(R.string.kernel_ticketsChooseView))
                    }
                },
                navigationIcon = {
                    if (actions.onBack != null) {
                        IconButton(onClick = actions.onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                            Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back))
                        }
                    }
                },
                actions = {
                    if (canAct) {
                        TextButton(onClick = if (selecting) actions.onDone else actions.onSelect, modifier = Modifier.testTag(TicketTags.SELECT)) {
                            Text(stringResource(if (selecting) R.string.kernel_ticketsSelectDone else R.string.kernel_ticketsSelect))
                        }
                    }
                    if (state.permissions.write && !selecting) {
                        IconButton(onClick = actions.onNew, modifier = Modifier.testTag(TicketTags.NEW)) {
                            Icon(sh.liaison.mobile.designsystem.LiaisonIcons.Add, contentDescription = stringResource(R.string.tickets_newTicket))
                        }
                    }
                },
            )
        },
        bottomBar = { if (selecting) BulkBar(state, actions) },
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets)) {
            if (offline) OfflineBanner(Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            SearchField(state.query.text, actions.onType)
            if (state.query.isSearch) {
                Text(
                    stringResource(R.string.tickets_searchAllScopeHint),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag(TicketTags.SEARCH_HINT),
                )
            } else {
                Chips(state, actions.onView)
            }
            if (state.searchUnavailable && state.query.isSearch) {
                Text(
                    stringResource(R.string.tickets_searchIsTemporarilyUnavailableFiltersAnd),
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(16.dp).testTag(TicketTags.SEARCH_UNAVAILABLE),
                )
            }
            state.notice?.let { Notice(it, actions.onDismissNotice, TicketTags.NOTICE, count = state.failedCount) }
            Box(Modifier.fillMaxSize()) { Body(state, actions, canAct) }
        }
    }
    if (navigatorOpen) Navigator(state, onDismiss = { navigatorOpen = false }, actions)
}

@Composable
private fun navigatorTitle(state: TicketsInboxState): String =
    state.query.inboxId?.let { id -> state.inboxes.firstOrNull { it.id == id }?.name } ?: stringResource(R.string.kernel_ticketsTitle)

@Composable
private fun SearchField(text: String, onType: (String) -> Unit) {
    OutlinedTextField(
        value = text,
        onValueChange = onType,
        placeholder = { Text(stringResource(R.string.tickets_searchTickets)) },
        singleLine = true,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(TicketTags.SEARCH),
    )
}

@Composable
private fun Chips(state: TicketsInboxState, onView: (TicketView) -> Unit) {
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        for (view in TicketView.CHIPS) {
            val count = state.counts[view]
            val label = viewLabel(view)
            FilterChip(
                selected = state.query.view == view && state.query.inboxId == null,
                onClick = { onView(view) },
                label = { Text(if (count != null) "$label $count" else label) },
                modifier = Modifier.testTag(TicketTags.chip(view)),
            )
        }
    }
}

@Composable
private fun Body(state: TicketsInboxState, actions: TicketsInboxActions, canAct: Boolean) {
    val rows = state.rows
    PullToRefreshBox(isRefreshing = state.loading && rows != null, onRefresh = actions.onRefresh, modifier = Modifier.fillMaxSize()) {
        when {
            rows != null && rows.isNotEmpty() -> TicketList(rows, state, actions, canAct)
            rows == null && state.loading -> Box(Modifier.fillMaxSize())
            state.failed && rows.isNullOrEmpty() -> ErrorState(stringResource(R.string.native_shell_loadFailed), onRetry = actions.onRefresh, testTag = TicketTags.FAILED)
            else -> EmptyState(stringResource(R.string.tickets_noTicketsMatchThisView), testTag = TicketTags.EMPTY)
        }
    }
}

@Composable
private fun TicketList(rows: List<Ticket>, state: TicketsInboxState, actions: TicketsInboxActions, canAct: Boolean) {
    val list = rememberLazyListState()
    val atEnd by remember { derivedStateOf { (list.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0) >= list.layoutInfo.totalItemsCount - 3 } }
    LaunchedEffect(atEnd, state.nextCursor) { if (atEnd && state.hasMore && !state.loadMoreFailed) actions.onLoadMore() }
    LazyColumn(Modifier.fillMaxSize(), state = list) {
        items(rows, key = { it.id }) { t ->
            if (state.selection == null && canAct) {
                SwipeRow(t, state, actions)
            } else {
                TicketRow(t, state, actions)
            }
            HorizontalDivider()
        }
        if (state.loadMoreFailed) {
            item(key = "more") {
                Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.native_tickets_loadMoreFailed), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                    TextButton(onClick = actions.onLoadMore, modifier = Modifier.testTag(TicketTags.LOAD_MORE)) { Text(stringResource(R.string.native_kit_retry)) }
                }
            }
        }
    }
}

/** Swipe right: Assign; swipe left: Close (each only with its scope). The swipe opens the sheet, never acts alone. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SwipeRow(t: Ticket, state: TicketsInboxState, actions: TicketsInboxActions) {
    val canAssign = state.permissions.write
    val canClose = state.permissions.close && !t.isClosed
    val swipe = rememberSwipeToDismissBoxState(
        confirmValueChange = { v ->
            when (v) {
                SwipeToDismissBoxValue.StartToEnd -> if (canAssign) actions.onAssign(listOf(t.id))
                SwipeToDismissBoxValue.EndToStart -> if (canClose) actions.onClose(listOf(t.id))
                SwipeToDismissBoxValue.Settled -> Unit
            }
            false
        },
    )
    SwipeToDismissBox(
        state = swipe,
        enableDismissFromStartToEnd = canAssign,
        enableDismissFromEndToStart = canClose,
        backgroundContent = {
            Row(Modifier.fillMaxSize().padding(horizontal = 24.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.kernel_ticketAssign), modifier = Modifier.weight(1f).testTag(TicketTags.swipeAssign(t.id)))
                Text(stringResource(R.string.kernel_ticketClose), modifier = Modifier.testTag(TicketTags.swipeClose(t.id)))
            }
        },
    ) { TicketRow(t, state, actions) }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TicketRow(t: Ticket, state: TicketsInboxState, actions: TicketsInboxActions) {
    val now = LocalNow.current ?: java.time.Instant.now()
    val zone = LocalZone.current ?: java.time.ZoneId.systemDefault()
    val selected = state.selection?.contains(t.id)
    val inbox = t.sourceInboxId?.let { id -> state.inboxes.firstOrNull { it.id == id }?.name }
    val line = listOfNotNull(
        "#" + t.handle,
        t.party ?: stringResource(R.string.tickets_noContact),
        inbox,
        shortTime(t.lastMessageAt ?: t.updatedAt ?: t.createdAt, now, zone).takeIf { it.isNotEmpty() },
    ).joinToString(" · ")
    ListItem(
        modifier = Modifier
            .fillMaxWidth()
            .testTag(TicketTags.row(t.id))
            .clickable { if (selected != null) actions.onToggle(t.id) else actions.onOpen(t.id) },
        leadingContent = if (selected != null) {
            { Checkbox(checked = selected, onCheckedChange = { actions.onToggle(t.id) }, modifier = Modifier.testTag("${TicketTags.row(t.id)}.check")) }
        } else {
            null
        },
        headlineContent = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (t.unread) {
                    Icon(
                        sh.liaison.mobile.ui.P3Icons.Dot,
                        contentDescription = stringResource(R.string.native_kit_unread),
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.padding(end = 2.dp).size(8.dp),
                    )
                }
                Text(t.subject.ifBlank { stringResource(R.string.tickets_noSubject) }, fontWeight = if (t.unread) FontWeight.SemiBold else FontWeight.Normal)
            }
        },
        supportingContent = {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(line, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Pills(t, state.drafts.contains(t.id), now.toEpochMilli())
            }
        },
    )
}

/** The row's pills, in the web's order: SLA, Waiting on us, Draft ready, Replied, the status; the assignee. The status carries the web's dot colour beside its word. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun Pills(t: Ticket, draft: Boolean, now: Long) {
    val labels = buildList {
        when (slaPill(t, now)) {
            SlaPill.BREACHED -> add(stringResource(R.string.kernel_ticketsSlaBreached))
            SlaPill.RISK -> add(stringResource(R.string.kernel_ticketPillSla))
            null -> Unit
        }
        if (t.waitingOnUs) add(stringResource(R.string.kernel_ticketPillWaiting))
        if (draft) add(stringResource(R.string.kernel_ticketPillDraft))
        if (!t.waitingOnUs && t.lastOutboundAt != null && !t.isClosed) add(stringResource(R.string.kernel_ticketPillReplied))
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        val style = MaterialTheme.typography.labelSmall
        for (label in labels) TicketChip(label, style)
        TicketChip(statusLabel(t.status), style, dot = sh.liaison.mobile.designsystem.ticketStatusColor(t.status))
        t.assigneeLabel?.let { TicketChip(it, style) }
    }
}

/**
 * One ticket chip: a word on a quiet container, with the web's status dot or priority colour
 * and glyph when it has one (the word always stays, so colour is never the only cue).
 */
@Composable
fun TicketChip(
    label: String,
    style: androidx.compose.ui.text.TextStyle,
    dot: androidx.compose.ui.graphics.Color? = null,
    tone: androidx.compose.ui.graphics.Color? = null,
    glyph: String? = null,
) {
    androidx.compose.material3.Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        contentColor = tone ?: MaterialTheme.colorScheme.onSurfaceVariant,
        shape = MaterialTheme.shapes.small,
    ) {
        androidx.compose.foundation.layout.Row(
            Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
            verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            if (dot != null) {
                androidx.compose.foundation.layout.Box(
                    Modifier.size(7.dp).background(dot, androidx.compose.foundation.shape.CircleShape),
                )
            }
            // The glyph is its own text, hidden from TalkBack: the word is what is read and found.
            if (glyph != null) {
                Text(glyph, style = style, modifier = Modifier.clearAndSetSemantics {})
            }
            Text(label, style = style)
        }
    }
}

@Composable
private fun BulkBar(state: TicketsInboxState, actions: TicketsInboxActions) {
    val sel = state.selection.orEmpty()
    androidx.compose.material3.BottomAppBar(modifier = Modifier.testTag(TicketTags.BULK_BAR)) {
        Column(Modifier.padding(horizontal = 8.dp)) {
            Text(
                if (sel.isEmpty()) stringResource(R.string.native_tickets_nothingSelected) else pluralStringResource(R.plurals.native_tickets_selected, sel.size, sel.size),
                style = MaterialTheme.typography.labelMedium,
            )
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                // One action at a time: the bar waits while one runs.
                val enabled = sel.isNotEmpty() && !state.busy
                if (state.permissions.close) BulkButton("close", stringResource(R.string.tickets_closeTicket2), enabled) { actions.onClose(sel) }
                if (state.permissions.write) {
                    BulkButton("assign", stringResource(R.string.kernel_ticketAssign), enabled) { actions.onAssign(sel) }
                    BulkButton("priority", stringResource(R.string.tickets_priority), enabled) { actions.onPriority(sel) }
                    BulkButton("audience", stringResource(R.string.native_tickets_setAudience), enabled) { actions.onAudience(sel) }
                    BulkButton("move", stringResource(R.string.tickets_move), enabled) { actions.onMove(sel) }
                    BulkButton("merge", stringResource(R.string.tickets_merge), sel.size >= 2 && !state.busy) { actions.onMerge(sel) }
                }
            }
        }
    }
}

@Composable
private fun BulkButton(id: String, label: String, enabled: Boolean, onClick: () -> Unit) {
    TextButton(onClick = onClick, enabled = enabled, modifier = Modifier.testTag(TicketTags.bulk(id))) { Text(label) }
}

/** "Choose a view": All and each inbox with its unread count. */
@Composable
private fun Navigator(state: TicketsInboxState, onDismiss: () -> Unit, actions: TicketsInboxActions) {
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag("${TicketTags.NAVIGATOR}.sheet")) {
        Text(stringResource(R.string.kernel_ticketsChooseView), style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(16.dp))
        NavigatorRow(stringResource(R.string.tickets_allInboxes), state.unread.totalUnread, TicketTags.inbox(null)) {
            actions.onInbox(null)
            onDismiss()
        }
        for (inbox in state.inboxes) {
            NavigatorRow(inbox.name, state.unread.counts.firstOrNull { it.inboxId == inbox.id }?.unread, TicketTags.inbox(inbox.id)) {
                actions.onInbox(inbox.id)
                onDismiss()
            }
        }
    }
}

@Composable
private fun NavigatorRow(name: String, unread: Long?, tag: String, onClick: () -> Unit) {
    ListItem(
        headlineContent = { Text(name) },
        trailingContent = if (unread != null && unread > 0) {
            { Text(unread.toString(), style = MaterialTheme.typography.labelMedium) }
        } else {
            null
        },
        modifier = Modifier.fillMaxWidth().testTag(tag).clickable(onClick = onClick),
    )
}

/** A short line after an action; dismissible. */
@Composable
fun Notice(notice: TicketNotice, onDismiss: () -> Unit, tag: String, count: Int = 0) {
    val text = when (notice) {
        TicketNotice.PENDING -> stringResource(R.string.tickets_submittedForApproval)
        TicketNotice.FAILED -> stringResource(R.string.native_tickets_actionFailed)
        TicketNotice.OFFLINE -> stringResource(R.string.native_tickets_offlineRefused)
        TicketNotice.ASSIGN_FAILED -> stringResource(R.string.native_tickets_assignFailed)
        TicketNotice.PARTIAL -> pluralStringResource(R.plurals.native_tickets_partialFailed, count, count)
    }
    androidx.compose.material3.Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHighest,
        shape = MaterialTheme.shapes.small,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(tag),
    ) {
        Row(Modifier.padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
            TextButton(onClick = onDismiss, modifier = Modifier.testTag("$tag.dismiss")) { Text(stringResource(R.string.native_kit_dismiss)) }
        }
    }
}
