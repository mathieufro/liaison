// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Badge
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MediumFlexibleTopAppBar
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import sh.liaison.core.contract.ListThreadsDataItem
import sh.liaison.mobile.R
import sh.liaison.mobile.app.ListState
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.AvatarKind
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonSearchField
import sh.liaison.mobile.designsystem.rowTitleStyle
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.designsystem.ToastHost
import sh.liaison.mobile.shell.displayRowTime
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags

/** What a Chats row's actions do (each one optimistic, rolled back by the model). */
class ChatRowActions(
    val onOpen: (String) -> Unit,
    val onRead: (String) -> Unit,
    val onPin: (String, Boolean) -> Unit,
    val onMute: (String, Boolean) -> Unit,
    val onArchive: (String) -> Unit,
)

/**
 * Chats (tab:kernel:chats): a large title with the compose menu and the archived threads,
 * a search field, and the sections in the web's order. Pull to refresh; a row swipes to
 * Read (start to end) or Pin/Unpin (end to start); a long press opens the chat actions.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ChatsScreen(
    threads: ListState<ListThreadsDataItem>,
    me: String,
    myName: String?,
    mentioned: Set<String>,
    selected: String?,
    offline: Boolean,
    actions: ChatRowActions,
    onRefresh: () -> Unit,
    onNewMessage: () -> Unit,
    onNewChannel: () -> Unit,
    onArchived: () -> Unit,
    toasts: SnackbarHostState = remember { SnackbarHostState() },
    /** Above the list: a share from another app waiting for a conversation. */
    banner: (@Composable () -> Unit)? = null,
) {
    var query by rememberSaveable { mutableStateOf("") }
    var expand by rememberSaveable { mutableStateOf(false) }
    var actionsFor by remember { mutableStateOf<ListThreadsDataItem?>(null) }
    val scroll = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
    val localize: (ConversationName) -> String = nameLocalizer()
    val items = threads.items
    val sections = remember(items, me, myName, query, expand, localize) {
        items?.let { ChatLogic.sections(it, me, myName, query, expand, localize) }
    }
    Scaffold(
        modifier = Modifier.nestedScroll(scroll.nestedScrollConnection).testTag(ThreadTags.CHATS),
        topBar = {
            // The tabs' medium flexible bar (see TabPage): short at rest, folded once scrolled.
            MediumFlexibleTopAppBar(
                title = { Text(stringResource(R.string.kernel_chats)) },
                actions = {
                    IconButton(onClick = onArchived, modifier = Modifier.testTag(ThreadTags.CHATS_ARCHIVED)) {
                        Icon(ThreadIcons.Archive, contentDescription = stringResource(R.string.kernel_archivedThreads))
                    }
                    ComposeMenu(onNewMessage, onNewChannel)
                },
                scrollBehavior = scroll,
            )
        },
        snackbarHost = { ToastHost(toasts) },
        contentWindowInsets = WindowInsets(0.dp),
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets)) {
            if (offline) OfflineBanner(Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            banner?.invoke()
            SearchField(query, { query = it })
            PullToRefreshBox(isRefreshing = threads.loading && items != null, onRefresh = onRefresh, modifier = Modifier.fillMaxSize()) {
                when {
                    sections == null && threads.failed -> ErrorState(stringResource(R.string.kernel_threadsLoadFailed), onRetry = onRefresh)
                    sections == null -> Box(Modifier.fillMaxSize())
                    sections.isEmpty && query.isNotBlank() -> EmptyState(stringResource(R.string.kernel_threadsUi_noThreadsMatchYourFilters), testTag = ThreadTags.CHATS_EMPTY_SEARCH)
                    sections.isEmpty && threads.failed -> ErrorState(stringResource(R.string.kernel_threadsLoadFailed), onRetry = onRefresh)
                    sections.isEmpty -> EmptyState(
                        stringResource(R.string.native_shell_threadsEmptyTitle),
                        icon = AppIcons.Chat,
                        actionLabel = stringResource(R.string.kernel_chatsList_startConversation),
                        onAction = onNewMessage,
                    )
                    else -> ChatsList(sections, me, mentioned, selected, actions, onLongPress = { actionsFor = it }, onExpand = { expand = true })
                }
            }
        }
    }
    actionsFor?.let { t -> RowActionsSheet(t, actions, onDismiss = { actionsFor = null }) }
}

@Composable
fun nameLocalizer(): (ConversationName) -> String {
    val deleted = stringResource(R.string.kernel_deletedUser)
    val personal = stringResource(R.string.kernel_agents_kindPersonal)
    val owners = stringResource(R.string.kernel_agents_ownersAgent)
    val justYou = stringResource(R.string.kernel_threadsUi_justYou)
    return remember(deleted, personal, owners, justYou) {
        { n ->
            fun agent(raw: String) = when {
                raw == AgentNames.DELETED_USER -> deleted
                raw == AgentNames.PERSONAL -> personal
                AgentNames.ownerOf(raw) != null -> owners.replace("%1\$s", AgentNames.ownerOf(raw)!!)
                else -> raw
            }
            when (n) {
                is ConversationName.Title -> n.text
                is ConversationName.Agent -> agent(n.rawName)
                is ConversationName.People -> n.firstNames.joinToString(", ") { if (it == AgentNames.DELETED_USER) deleted else it }
                ConversationName.JustYou -> justYou
            }
        }
    }
}

@Composable
private fun ComposeMenu(onNewMessage: () -> Unit, onNewChannel: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }, modifier = Modifier.testTag(ThreadTags.CHATS_COMPOSE)) {
            Icon(ThreadIcons.Edit, contentDescription = stringResource(R.string.kernel_newConversation_compose))
        }
        LiaisonDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.kernel_newConversation_newMessage)) },
                leadingIcon = { Icon(AppIcons.Chat, contentDescription = null) },
                onClick = {
                    open = false
                    onNewMessage()
                },
                modifier = Modifier.testTag(ThreadTags.CHATS_NEW_MESSAGE),
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.kernel_newConversation_newChannel)) },
                leadingIcon = { Icon(ThreadIcons.Channel, contentDescription = null) },
                onClick = {
                    open = false
                    onNewChannel()
                },
                modifier = Modifier.testTag(ThreadTags.CHATS_NEW_CHANNEL),
            )
        }
    }
}

@Composable
private fun SearchField(query: String, onQuery: (String) -> Unit) {
    val hint = stringResource(R.string.kernel_searchThreads)
    LiaisonSearchField(
        query = query,
        onQueryChange = onQuery,
        placeholder = hint,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .testTag(ThreadTags.CHATS_SEARCH)
            .semantics { contentDescription = hint },
    )
}

@Composable
private fun ChatsList(
    sections: ChatSections,
    me: String,
    mentioned: Set<String>,
    selected: String?,
    actions: ChatRowActions,
    onLongPress: (ListThreadsDataItem) -> Unit,
    onExpand: () -> Unit,
) {
    val state = rememberLazyListState()
    LazyColumn(state = state, modifier = Modifier.fillMaxSize().testTag(ThreadTags.CHATS_LIST)) {
        section("agents", R.string.kernel_chatsList_agents, sections.agents, me, mentioned, selected, actions, onLongPress)
        section("unread", R.string.kernel_chatsList_unread, sections.unread, me, mentioned, selected, actions, onLongPress)
        section("dms", R.string.kernel_directMessages, sections.directMessages, me, mentioned, selected, actions, onLongPress)
        section("channels", R.string.kernel_channels, sections.channels, me, mentioned, selected, actions, onLongPress, always = sections.foldedChannels > 0)
        if (sections.foldedChannels > 0) {
            item(key = "more-channels", contentType = "more") {
                val n = sections.foldedChannels
                val label = if (n == 1) stringResource(R.string.kernel_chatsList_moreChannelsOne, n.toString()) else stringResource(R.string.kernel_chatsList_moreChannelsMany, n.toString())
                TextButton(onClick = onExpand, modifier = Modifier.padding(horizontal = 8.dp).testTag(ThreadTags.CHATS_MORE_CHANNELS)) { Text(label) }
            }
        }
    }
}

private fun LazyListScope.section(
    name: String,
    title: Int,
    rows: List<ChatEntry>,
    me: String,
    mentioned: Set<String>,
    selected: String?,
    actions: ChatRowActions,
    onLongPress: (ListThreadsDataItem) -> Unit,
    always: Boolean = false,
) {
    if (rows.isEmpty() && !always) return
    item(key = "section:$name", contentType = "section") {
        SectionHeader(stringResource(title), testTag = ThreadTags.section(name))
    }
    items(rows, key = { "$name:${it.thread.id}" }, contentType = { "row" }) { entry ->
        SwipeableChatRow(entry, me, entry.thread.id in mentioned, entry.thread.id == selected, actions, onLongPress)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SwipeableChatRow(
    entry: ChatEntry,
    me: String,
    mentioned: Boolean,
    selected: Boolean,
    actions: ChatRowActions,
    onLongPress: (ListThreadsDataItem) -> Unit,
) {
    val t = entry.thread
    val state = rememberSwipeToDismissBoxState()
    val scope = rememberCoroutineScope()
    val pinned = t.isPinnedByUser
    val readLabel = stringResource(R.string.kernel_markRead)
    val pinLabel = stringResource(if (pinned) R.string.kernel_threadsUi_unpin else R.string.kernel_threadsUi_pin)
    val moreLabel = stringResource(R.string.native_conversation_moreActions)
    SwipeToDismissBox(
        state = state,
        backgroundContent = {
            val toRead = state.dismissDirection == SwipeToDismissBoxValue.StartToEnd
            Row(
                Modifier.fillMaxSize().background(MaterialTheme.colorScheme.secondaryContainer).padding(horizontal = 24.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = if (toRead) Arrangement.Start else Arrangement.End,
            ) {
                Icon(if (toRead) ThreadIcons.MarkRead else ThreadIcons.Pin, contentDescription = null, tint = MaterialTheme.colorScheme.onSecondaryContainer)
                Spacer(Modifier.width(8.dp))
                Text(if (toRead) readLabel else pinLabel, color = MaterialTheme.colorScheme.onSecondaryContainer)
            }
        },
        enableDismissFromStartToEnd = t.unreadCount > 0,
        onDismiss = { value ->
            when (value) {
                SwipeToDismissBoxValue.StartToEnd -> actions.onRead(t.id)
                SwipeToDismissBoxValue.EndToStart -> actions.onPin(t.id, !pinned)
                else -> Unit
            }
            scope.launch { state.reset() }
        },
        modifier = Modifier.semantics {
            customActions = listOfNotNull(
                if (t.unreadCount > 0) CustomAccessibilityAction(readLabel) { actions.onRead(t.id); true } else null,
                CustomAccessibilityAction(pinLabel) { actions.onPin(t.id, !pinned); true },
                CustomAccessibilityAction(moreLabel) { onLongPress(t); true },
            )
        },
    ) {
        ChatRow(entry, me, mentioned, selected, onClick = { actions.onOpen(t.id) }, onLongClick = { onLongPress(t) })
    }
}

/** One conversation row: avatar or channel mark, name, time, preview, pinned/muted marks, unread count. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun ChatRow(entry: ChatEntry, me: String, mentioned: Boolean, selected: Boolean, onClick: () -> Unit, onLongClick: () -> Unit) {
    val t = entry.thread
    val name = conversationName(ChatLogic.name(t, me))
    val agent = ChatLogic.soleAgent(t, me) != null
    val unread = ChatLogic.needsReading(t)
    val pageFallback = stringResource(R.string.kernel_editor_pageUnavailable)
    val fileLabel = stringResource(R.string.kernel_editor_fileToken)
    val preview = t.lastMessage?.let { lm ->
        val text = lm.content?.takeIf { it.isNotBlank() }
            ?.let { ChatLogic.previewText(it, pageFallback, fileLabel) }
            ?.takeIf { it.isNotEmpty() } ?: return@let null
        when (val by = ChatLogic.previewAuthor(t, me)) {
            is ChatLogic.PreviewAuthor.Agent -> "${by.rawName?.let { agentDisplayName(it) } ?: stringResource(R.string.kernel_threadsUi_agent)}: $text"
            is ChatLogic.PreviewAuthor.Person -> "${by.name}: $text"
            ChatLogic.PreviewAuthor.None -> text
        }
    }
    val container = if (selected) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surface
    ListItem(
        modifier = Modifier
            .fillMaxWidth()
            .combinedClickable(onClick = onClick, onLongClick = onLongClick, onLongClickLabel = stringResource(R.string.native_conversation_moreActions))
            .testTag(ThreadTags.row(t.id)),
        leadingContent = {
            if (ChatLogic.isChannel(t)) {
                ChannelGlyph(t.id, testTag = "${ThreadTags.row(t.id)}.channel")
            } else {
                Avatar(name, kind = if (agent) AvatarKind.Agent else AvatarKind.Person, seed = ChatLogic.avatarSeed(t, me), testTag = "${ThreadTags.row(t.id)}.avatar")
            }
        },
        headlineContent = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(name, style = rowTitleStyle(unread), modifier = Modifier.weight(1f, fill = false))
                if (entry.mine) {
                    Text(stringResource(R.string.kernel_chatsList_yours), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        },
        // A preview is a glimpse, the conversation holds the message: two lines at the usual font
        // scales, so one long agent answer never fills the column; large text wraps whole.
        supportingContent = preview?.let { p ->
            { Text(p, maxLines = ChatLogic.previewMaxLines(LocalDensity.current.fontScale), overflow = TextOverflow.Ellipsis) }
        },
        trailingContent = {
            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(displayRowTime(t.lastMessage?.createdAt ?: t.updatedAt), style = MaterialTheme.typography.labelSmall)
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (t.isPinned || t.isPinnedByUser) {
                        Icon(ThreadIcons.Pin, contentDescription = stringResource(R.string.kernel_pinned), modifier = Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    if (t.isMuted) {
                        Icon(ThreadIcons.Muted, contentDescription = stringResource(R.string.kernel_muted), modifier = Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    if (t.unreadCount > 0) UnreadBadge(t.unreadCount, mentioned, quiet = t.isMuted, testTag = "${ThreadTags.row(t.id)}.unread")
                }
            }
        },
        colors = ListItemDefaults.colors(containerColor = container),
    )
}

/** "N unread" as a quiet count; a mention gets the one stronger pill ("@"), as on the web. */
@Composable
private fun UnreadBadge(count: Long, mentioned: Boolean, quiet: Boolean, testTag: String) {
    val label = stringResource(R.string.kernel_chatsList_unreadCount, count.toString()) +
        if (mentioned) ", " + stringResource(R.string.kernel_chatsList_mentioned) else ""
    val (bg, fg) = when {
        mentioned && !quiet -> MaterialTheme.colorScheme.primary to MaterialTheme.colorScheme.onPrimary
        quiet -> MaterialTheme.colorScheme.surfaceContainerHighest to MaterialTheme.colorScheme.onSurfaceVariant
        else -> MaterialTheme.colorScheme.secondaryContainer to MaterialTheme.colorScheme.onSecondaryContainer
    }
    Badge(containerColor = bg, contentColor = fg, modifier = Modifier.testTag(testTag).semantics { contentDescription = label }) {
        Text((if (mentioned) "@ " else "") + count.coerceAtMost(99).toString())
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RowActionsSheet(t: ListThreadsDataItem, actions: ChatRowActions, onDismiss: () -> Unit) {
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(ThreadTags.ROW_ACTIONS)) {
        SheetAction(
            if (t.isPinnedByUser) R.string.kernel_threadsUi_unpin else R.string.kernel_threadsUi_pin,
            ThreadIcons.Pin,
            ThreadTags.ACTION_PIN,
        ) {
            actions.onPin(t.id, !t.isPinnedByUser)
            onDismiss()
        }
        SheetAction(if (t.isMuted) R.string.kernel_threadsUi_unmute else R.string.kernel_threadsUi_mute, ThreadIcons.Muted, ThreadTags.ACTION_MUTE) {
            actions.onMute(t.id, !t.isMuted)
            onDismiss()
        }
        if (t.unreadCount > 0) {
            SheetAction(R.string.kernel_markRead, ThreadIcons.MarkRead, ThreadTags.ACTION_READ) {
                actions.onRead(t.id)
                onDismiss()
            }
        }
        SheetAction(R.string.kernel_threadsUi_archiveThread, ThreadIcons.Archive, ThreadTags.ACTION_ARCHIVE) {
            actions.onArchive(t.id)
            onDismiss()
        }
        Spacer(Modifier.padding(bottom = 16.dp))
    }
}

/** One action of a bottom sheet: an icon and its label, full width. */
@Composable
fun SheetAction(label: Int, icon: androidx.compose.ui.graphics.vector.ImageVector, testTag: String, onClick: () -> Unit) {
    ListItem(
        headlineContent = { Text(stringResource(label)) },
        leadingContent = { Icon(icon, contentDescription = null) },
        modifier = Modifier.fillMaxWidth().combinedClickable(onClick = onClick).testTag(testTag),
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
    )
}

/** The archived conversations, each with Unarchive (a pushed screen). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ArchivedScreen(
    state: ListState<ListThreadsDataItem>,
    me: String,
    onBack: () -> Unit,
    onOpen: (String) -> Unit,
    onUnarchive: (String) -> Unit,
    onRetry: () -> Unit,
) {
    Scaffold(
        modifier = Modifier.testTag(ThreadTags.ARCHIVED_SCREEN),
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.kernel_archivedThreads)) },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                        Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back))
                    }
                },
            )
        },
        contentWindowInsets = WindowInsets(0.dp),
    ) { insets ->
        Box(Modifier.fillMaxSize().padding(insets)) {
            val items = state.items
            when {
                items == null && state.failed -> ErrorState(stringResource(R.string.native_shell_loadFailed), onRetry = onRetry)
                items == null -> Unit
                items.isEmpty() -> EmptyState(stringResource(R.string.kernel_threadsUi_noArchivedThreads), icon = ThreadIcons.Archive)
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    items(items, key = { it.id }) { t ->
                        Column {
                            ChatRow(ChatEntry(t), me, mentioned = false, selected = false, onClick = { onOpen(t.id) }, onLongClick = {})
                            TextButton(
                                onClick = { onUnarchive(t.id) },
                                modifier = Modifier.padding(start = 72.dp).testTag(ThreadTags.unarchive(t.id)),
                            ) {
                                Icon(ThreadIcons.Unarchive, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(8.dp))
                                Text(stringResource(R.string.kernel_threadsUi_unarchiveThread))
                            }
                            HorizontalDivider()
                        }
                    }
                }
            }
        }
    }
}

/** The detail pane with no conversation open (tablets): "Pick a conversation". */
@Composable
fun PickConversation() {
    Box(Modifier.fillMaxSize().testTag(ThreadTags.CHATS_PICK), contentAlignment = Alignment.Center) {
        EmptyState(stringResource(R.string.kernel_chatsList_pickTitle), body = stringResource(R.string.kernel_chatsList_pickBody), icon = AppIcons.Chat)
    }
}

/** A small round mark (a dot) used by the typing and reconnecting lines. */
@Composable
fun Dot(color: Color) {
    Box(Modifier.size(6.dp).background(color, CircleShape))
}


/**
 * A channel's "#" tile: a white glyph on the channel's own tint (the avatar palette seeded by
 * its id, `BrandColours.channelTint`), a rounded square beside the people's discs; the same
 * colour in the list and the conversation's top bar.
 */
@Composable
internal fun ChannelGlyph(threadId: String, size: androidx.compose.ui.unit.Dp = 40.dp, testTag: String = "") {
    Box(
        Modifier
            .size(size)
            .background(sh.liaison.mobile.designsystem.BrandColors.channel(threadId), RoundedCornerShape(size * 0.3f))
            .then(if (testTag.isEmpty()) Modifier else Modifier.testTag(testTag)),
        contentAlignment = Alignment.Center,
    ) {
        Icon(ThreadIcons.Channel, contentDescription = null, tint = sh.liaison.mobile.designsystem.BrandColors.onAvatar, modifier = Modifier.size(size * 0.55f))
    }
}
