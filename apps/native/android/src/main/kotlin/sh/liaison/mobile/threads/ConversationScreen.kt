// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import kotlinx.serialization.json.JsonObject
import sh.liaison.mobile.agent.AgentReply
import sh.liaison.mobile.agent.AgentAnswerSurface
import sh.liaison.mobile.agent.LocalAnswerSurface
import sh.liaison.mobile.agent.LiveTurn
import sh.liaison.mobile.agent.liveTurnKey
import sh.liaison.mobile.agent.rememberLiveTurns
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import java.time.ZoneId
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import sh.liaison.core.chat.EmojiShortcodes
import sh.liaison.core.contract.ListThreadMessagesDataItemAttachmentsItem
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.AvatarKind
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.designsystem.ToastHost
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags

/** The time zone the conversation's times and days are shown in. */
val LocalChatZone = androidx.compose.runtime.staticCompositionLocalOf<ZoneId> { ZoneId.systemDefault() }

/** What the conversation screen does: every callback goes to [ConversationModel] or the shell. */
class ConversationActions(
    val onBack: (() -> Unit)?,
    val onSend: (String) -> Boolean,
    val onTyping: () -> Unit = {},
    val onLoadOlder: () -> Unit = {},
    val onRetry: () -> Unit = {},
    val onReact: (String, String) -> Unit = { _, _ -> },
    val onReplies: (String) -> Unit = {},
    val onQuote: (ChatMessage?) -> Unit = {},
    val onStartEdit: (String?) -> Unit = {},
    val onSaveEdit: (String, String) -> Unit = { _, _ -> },
    val onDelete: (String) -> Unit = {},
    val canEdit: (ChatMessage) -> Boolean = { false },
    val canDelete: (ChatMessage) -> Boolean = { false },
    val onAttach: () -> AttachLaunchers? = { null },
    val onRemoveAttachment: (String) -> Unit = {},
    val onRetryAttachment: (String) -> Unit = {},
    val onOpenAttachment: (ListThreadMessagesDataItemAttachmentsItem) -> Unit = {},
    val onSearchMentions: suspend (String) -> List<MentionCandidate> = { emptyList() },
    val onMute: (Boolean) -> Unit = {},
    val onPin: (Boolean) -> Unit = {},
    val onArchive: () -> Unit = {},
    val onLeave: () -> Unit = {},
    val onCopy: (String) -> Unit = {},
    /** The composer's dictation and magic wand (ui:dictation-magic-wand): drawn above the field. */
    val assist: (@Composable (TextFieldValue, (TextFieldValue) -> Unit) -> sh.liaison.mobile.assist.AssistUi)? = null,
)

/**
 * A conversation (tab:kernel:thread), or the replies under one message ([replies]):
 * the nav bar with the thread menu, the messages oldest at the top (a LazyColumn keyed
 * by message, reversed so the newest stays in view and older pages load above without
 * a jump), and the composer pinned above the keyboard.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConversationScreen(
    state: ConversationState,
    me: String,
    offline: Boolean,
    composer: TextFieldValue,
    onComposer: (TextFieldValue) -> Unit,
    actions: ConversationActions,
    replies: Boolean = false,
    toasts: SnackbarHostState = remember { SnackbarHostState() },
    zone: ZoneId = ZoneId.systemDefault(),
    listState: LazyListState = rememberLazyListState(),
    /** Whose agent turns stream live at the foot of the list (null in previews). */
    threadId: String? = null,
    /** The Call control and the Join bar (null: calls not offered here). */
    calls: sh.liaison.mobile.calls.ConversationCalls? = null,
) {
    var sheetFor by remember { mutableStateOf<ChatMessage?>(null) }
    var reactionsFor by remember { mutableStateOf<ChatMessage?>(null) }
    var pickerFor by remember { mutableStateOf<String?>(null) } // message key, or "" for the composer
    var deleteFor by remember { mutableStateOf<ChatMessage?>(null) }
    var attachOpen by remember { mutableStateOf(false) }
    var detailsOpen by remember { mutableStateOf(false) }
    var leaveOpen by remember { mutableStateOf(false) }
    val header = state.header
    val title = when {
        replies -> stringResource(R.string.kernel_replyThreads_title)
        header != null -> conversationName(header.name)
        else -> stringResource(R.string.kernel_replyThreads_title)
    }
    androidx.compose.runtime.CompositionLocalProvider(LocalChatZone provides zone) {
    Scaffold(
        modifier = Modifier.testTag(if (replies) ThreadTags.REPLIES else ThreadTags.THREAD),
        topBar = {
            TopAppBar(
                title = {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        // A channel wears its tint here as in the list.
                        if (!replies && header?.isChannel == true && threadId != null) ChannelGlyph(threadId, size = 28.dp, testTag = ThreadTags.THREAD_CHANNEL_GLYPH)
                        Column(Modifier.testTag(ThreadTags.THREAD_TITLE)) {
                            Text(title, style = MaterialTheme.typography.titleMedium)
                            val sub = subtitle(state, replies)
                            if (sub != null) Text(sub, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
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
                    if (!replies && calls != null) sh.liaison.mobile.calls.CallNavActions(calls.entry, calls.onCall, calls.onCallAndRing)
                    if (!replies && header != null) ThreadMenu(header, actions, onDetails = { detailsOpen = true }, onLeave = { leaveOpen = true })
                },
            )
        },
        snackbarHost = { ToastHost(toasts) },
        contentWindowInsets = WindowInsets(0.dp),
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets)) {
            if (!replies) calls?.joinBar?.let { people -> sh.liaison.mobile.calls.CallJoinBar(people, calls.onJoin) }
            if (offline) OfflineBanner(Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            Box(Modifier.weight(1f).fillMaxWidth()) {
                val messages = state.messages
                when {
                    messages == null && state.failed -> ErrorState(
                        stringResource(if (replies) R.string.kernel_replyThreads_repliesLoadFailed else R.string.native_shell_loadFailed),
                        onRetry = actions.onRetry,
                    )
                    messages == null -> Unit
                    messages.isEmpty() && state.root == null -> EmptyState(stringResource(R.string.kernel_threadsUi_noMessagesYetStartTheConversation), icon = AppIcons.Chat, testTag = ThreadTags.EMPTY)
                    else -> MessageList(
                        state = state,
                        me = me,
                        threadId = threadId,
                        zone = zone,
                        listState = listState,
                        actions = actions,
                        replies = replies,
                        onActions = { sheetFor = it },
                        onReactions = { reactionsFor = it },
                    )
                }
            }
            ComposerArea(
                state = state,
                value = composer,
                onValue = onComposer,
                actions = actions,
                replies = replies,
                onAttach = { attachOpen = true },
                onEmoji = { pickerFor = "" },
            )
        }
    }
    }

    sheetFor?.let { m ->
        MessageActionsSheet(
            message = m,
            replies = replies,
            actions = actions,
            onDismiss = { sheetFor = null },
            onMoreEmoji = {
                sheetFor = null
                pickerFor = m.item.id
            },
            onDelete = {
                sheetFor = null
                deleteFor = m
            },
        )
    }
    reactionsFor?.let { m ->
        val live = state.messages?.firstOrNull { it.item.id == m.item.id } ?: state.root?.takeIf { it.item.id == m.item.id } ?: m
        ReactionsSheet(live, me, actions, onDismiss = { reactionsFor = null }, onAdd = {
            reactionsFor = null
            pickerFor = m.item.id
        })
    }
    pickerFor?.let { target ->
        EmojiPickerSheet(onDismiss = { pickerFor = null }) { emoji ->
            pickerFor = null
            if (target.isEmpty()) {
                val v = composer
                val next = v.text.substring(0, v.selection.start) + emoji + v.text.substring(v.selection.end)
                onComposer(TextFieldValue(next, androidx.compose.ui.text.TextRange(v.selection.start + emoji.length)))
            } else {
                actions.onReact(target, emoji)
            }
        }
    }
    deleteFor?.let { m ->
        LiaisonAlertDialog(
            onDismissRequest = { deleteFor = null },
            title = { Text(stringResource(R.string.kernel_messageDeleteConfirmTitle)) },
            text = { Text(stringResource(R.string.kernel_messageDeleteConfirmBody)) },
            confirmButton = {
                TextButton(onClick = {
                    deleteFor = null
                    actions.onDelete(m.item.id)
                }, modifier = Modifier.testTag(ThreadTags.DELETE_CONFIRM)) { Text(stringResource(R.string.kernel_common_delete)) }
            },
            dismissButton = {
                TextButton(onClick = { deleteFor = null }, modifier = Modifier.testTag(ThreadTags.DELETE_CANCEL)) { Text(stringResource(R.string.kernel_common_cancel)) }
            },
        )
    }
    if (attachOpen) {
        AttachSheet(onDismiss = { attachOpen = false }) { which ->
            attachOpen = false
            val launchers = actions.onAttach() ?: return@AttachSheet
            when (which) {
                0 -> launchers.camera()
                1 -> launchers.photos()
                else -> launchers.files()
            }
        }
    }
    if (detailsOpen && header != null) DetailsSheet(header, onDismiss = { detailsOpen = false })
    if (leaveOpen) {
        LiaisonAlertDialog(
            onDismissRequest = { leaveOpen = false },
            title = { Text(stringResource(R.string.kernel_leaveThisThread)) },
            confirmButton = {
                TextButton(onClick = {
                    leaveOpen = false
                    actions.onLeave()
                }, modifier = Modifier.testTag(ThreadTags.LEAVE_CONFIRM)) { Text(stringResource(R.string.kernel_threadsUi_leave)) }
            },
            dismissButton = {
                TextButton(onClick = { leaveOpen = false }, modifier = Modifier.testTag(ThreadTags.LEAVE_CANCEL)) { Text(stringResource(R.string.kernel_common_cancel)) }
            },
        )
    }
}

@Composable
private fun subtitle(state: ConversationState, replies: Boolean): String? {
    if (replies) return null
    state.agentWorking?.let { name ->
        val agent = if (name.isNotEmpty()) agentDisplayName(name) + " · " else ""
        return agent + stringResource(R.string.kernel_agentStateWorking)
    }
    if (state.onlineCount > 0) return stringResource(R.string.kernel_threadOnlineCount, state.onlineCount.toString())
    return null
}

@Composable
private fun ThreadMenu(header: ThreadHeader, actions: ConversationActions, onDetails: () -> Unit, onLeave: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }, modifier = Modifier.testTag(ThreadTags.THREAD_MENU)) {
            Icon(ThreadIcons.MoreVert, contentDescription = stringResource(R.string.native_conversation_moreActions))
        }
        LiaisonDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            fun item(label: Int, tag: String, icon: androidx.compose.ui.graphics.vector.ImageVector, run: () -> Unit): @Composable () -> Unit = {
                DropdownMenuItem(
                    text = { Text(stringResource(label)) },
                    leadingIcon = { Icon(icon, contentDescription = null) },
                    onClick = {
                        open = false
                        run()
                    },
                    modifier = Modifier.testTag(tag),
                )
            }
            item(if (header.isPinned) R.string.kernel_threadsUi_unpin else R.string.kernel_threadsUi_pin, ThreadTags.THREAD_MENU_PIN, ThreadIcons.Pin) { actions.onPin(!header.isPinned) }()
            item(if (header.isMuted) R.string.kernel_threadsUi_unmute else R.string.kernel_threadsUi_mute, ThreadTags.THREAD_MENU_MUTE, ThreadIcons.Muted) { actions.onMute(!header.isMuted) }()
            item(R.string.kernel_threadsUi_archiveThread, ThreadTags.THREAD_MENU_ARCHIVE, ThreadIcons.Archive) { actions.onArchive() }()
            if (header.isChannel) item(R.string.kernel_threadDescription, ThreadTags.THREAD_MENU_DETAILS, ThreadIcons.Info, onDetails)()
            item(R.string.kernel_threadsUi_leave, ThreadTags.THREAD_MENU_LEAVE, ThreadIcons.Leave, onLeave)()
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DetailsSheet(header: ThreadHeader, onDismiss: () -> Unit) {
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(ThreadTags.DETAILS_SHEET)) {
        Column(Modifier.padding(horizontal = 24.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(conversationName(header.name), style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
            Text(stringResource(R.string.kernel_threadTopic), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
            Text(header.topic ?: "—")
            Text(stringResource(R.string.kernel_threadDescription), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
            Text(header.description ?: "—")
            Spacer(Modifier.padding(bottom = 24.dp))
        }
    }
}

// ---- the message list -----------------------------------------------------------------------

@Composable
private fun MessageList(
    state: ConversationState,
    me: String,
    threadId: String?,
    zone: ZoneId,
    listState: LazyListState,
    actions: ConversationActions,
    replies: Boolean,
    onActions: (ChatMessage) -> Unit,
    onReactions: (ChatMessage) -> Unit,
) {
    val messages = state.messages.orEmpty()
    val rows = remember(messages, zone, state.firstUnreadId, state.unreadAtOpen) {
        ChatLogic.timeline(messages, zone, state.firstUnreadId, state.unreadAtOpen).asReversed()
    }
    val scope = rememberCoroutineScope()
    val rootId = state.root?.item?.id
    val liveTurns = if (threadId == null) emptyList() else rememberLiveTurns(threadId).filter { it.stream.replyRootId == rootId }
    val style = ChatLogic.chatStyle(state.header)
    val agentChat = style == ChatStyle.AgentChat
    val agentName = (state.header?.name as? ConversationName.Agent)?.let { conversationName(it) }
    // "New activity below": a message arrived while the user reads older ones.
    var seenNewest by remember { mutableStateOf(rows.firstOrNull()?.key) }
    val newest = rows.firstOrNull()?.key
    val atBottom by remember { derivedStateOf { listState.firstVisibleItemIndex <= 1 } }
    val newBelow = newest != seenNewest && !atBottom
    LaunchedEffect(newest, atBottom) { if (atBottom) seenNewest = newest }
    // The list follows its foot (the newest row, or an agent's live turn under it) when the person
    // was at the foot, and when the newest row is their own message just sent. A row arriving
    // below keeps the rows on screen where they were (the list anchors by key), so "at the foot"
    // is read by key: the foot from before the change is still on screen.
    val foot: Any? = liveTurns.lastOrNull()?.let { liveTurnKey(threadId.orEmpty(), it) } ?: newest
    var previousFoot by remember { mutableStateOf(foot) }
    LaunchedEffect(foot) {
        val shown = listState.layoutInfo.visibleItemsInfo.map { it.key }
        val wasAtFoot = shown.isEmpty() || previousFoot in shown
        val own = (rows.firstOrNull() as? ChatLogic.TimelineItem.Message)?.message?.item?.let { ChatLogic.isOwn(it, me) } == true
        if (foot != previousFoot && (wasAtFoot || (own && newest != seenNewest))) {
            listState.animateScrollToItem(0)
            seenNewest = newest
        }
        previousFoot = foot
    }
    // Older pages load as the top comes near.
    LaunchedEffect(listState, rows.size) {
        snapshotFlow { listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0 }
            .collect { last -> if (last >= rows.size - OLDER_PREFETCH) actions.onLoadOlder() }
    }
    Box(Modifier.fillMaxSize()) {
        LazyColumn(
            state = listState,
            reverseLayout = true,
            modifier = Modifier.fillMaxSize().testTag(ThreadTags.MESSAGES),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(vertical = 8.dp),
        ) {
            // Live agent turns sit below the newest message (the list is reversed): each agent its own block.
            for (live in liveTurns.asReversed()) {
                item(key = liveTurnKey(threadId.orEmpty(), live), contentType = "liveTurn") {
                    val raw = live.agentId?.let { state.agentNames[it] }?.takeIf { it.isNotBlank() }
                    val name = raw?.let { agentDisplayName(it) }
                    if (agentChat) {
                        // A chat with one agent: the turn as it lands (avatar, name, the answer on its surface).
                        val spoken = name ?: stringResource(R.string.kernel_agent)
                        Column(Modifier.padding(start = 16.dp, end = 16.dp, top = TURN_GAP).semantics { text = AnnotatedString(spoken) }) {
                            AgentTurnAuthor(spoken, seed = live.agentId, time = null)
                            Spacer(Modifier.height(6.dp))
                            CompositionLocalProvider(LocalAnswerSurface provides true) { LiveTurn(threadId.orEmpty(), live, name, Modifier, showHeader = false) }
                        }
                    } else {
                        LiveTurn(threadId.orEmpty(), live, name, Modifier.padding(start = 12.dp, end = 16.dp, top = 10.dp))
                    }
                }
            }
            items(rows, key = { it.key }, contentType = { it::class }) { row ->
                when (row) {
                    is ChatLogic.TimelineItem.Day -> DaySeparator(row, quiet = agentChat)
                    is ChatLogic.TimelineItem.Unread -> UnreadMarker(row.count)
                    is ChatLogic.TimelineItem.Message -> MessageRow(
                        message = row.message,
                        grouped = row.grouped,
                        editing = state.editingId == row.message.item.id,
                        actions = actions,
                        onActions = onActions,
                        onReactions = onReactions,
                        showReplies = !replies,
                        style = style,
                    )
                }
            }
            state.root?.let { root ->
                item(key = "root", contentType = "root") {
                    Column {
                        MessageRow(root, grouped = false, editing = state.editingId == root.item.id, actions = actions, onActions = onActions, onReactions = onReactions, showReplies = false, style = style)
                        HorizontalDivider(Modifier.padding(vertical = 8.dp))
                    }
                }
            }
            if (state.loadingOlder) {
                item(key = "older", contentType = "older") {
                    Text(
                        stringResource(R.string.kernel_threadsUi_loadingOlderMessages),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.fillMaxWidth().padding(12.dp).testTag(ThreadTags.LOADING_OLDER),
                    )
                }
            }
            // The agent a chat is with, once at the top of the conversation (its answers carry no name).
            if (agentName != null && !replies && !state.hasOlder && !state.loadingOlder) {
                item(key = "agentHeader", contentType = "agentHeader") { AgentChatHeader(agentName) }
            }
        }
        if (newBelow) {
            Surface(
                onClick = { scope.launch { listState.animateScrollToItem(0) } },
                shape = RoundedCornerShape(20.dp),
                color = MaterialTheme.colorScheme.secondaryContainer,
                modifier = Modifier.align(Alignment.BottomCenter).padding(12.dp).testTag(ThreadTags.NEW_BELOW),
            ) {
                Row(Modifier.padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(ThreadIcons.ArrowDown, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(stringResource(R.string.kernel_threadsUi_newActivityBelow), style = MaterialTheme.typography.labelLarge)
                }
            }
        }
    }
}

private const val OLDER_PREFETCH = 5

@Composable
private fun DaySeparator(day: ChatLogic.TimelineItem.Day, quiet: Boolean = false) {
    if (quiet) {
        // A chat with an agent: a small centred date, no rules.
        Text(
            dayLabel(day.date),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth().padding(top = 16.dp, bottom = 4.dp, start = 16.dp, end = 16.dp)
                .semantics { heading() }.testTag(ThreadTags.day(day.date)),
        )
        return
    }
    Row(Modifier.fillMaxWidth().padding(vertical = 12.dp, horizontal = 16.dp).testTag(ThreadTags.day(day.date)), verticalAlignment = Alignment.CenterVertically) {
        HorizontalDivider(Modifier.weight(1f))
        Text(
            dayLabel(day.date),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 12.dp).semantics { heading() },
        )
        HorizontalDivider(Modifier.weight(1f))
    }
}

/** The agent a chat is with: its identity avatar and name, once, at the top of the conversation. */
@Composable
private fun AgentChatHeader(name: String) {
    Column(
        Modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 16.dp, top = 24.dp, bottom = 8.dp)
            .semantics(mergeDescendants = true) { heading() }
            .testTag(ThreadTags.AGENT_HEADER),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Avatar(name.ifBlank { "?" }, kind = AvatarKind.Agent, size = 56.dp, testTag = "${ThreadTags.AGENT_HEADER}.avatar")
        Text(name, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
    }
}

@Composable
private fun UnreadMarker(count: Int) {
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp, horizontal = 16.dp).testTag(ThreadTags.UNREAD_MARKER), verticalAlignment = Alignment.CenterVertically) {
        HorizontalDivider(Modifier.weight(1f), color = MaterialTheme.colorScheme.primary)
        Text(
            stringResource(R.string.kernel_threadsUi_unreadCount, count.toString()),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier.padding(horizontal = 12.dp),
        )
        HorizontalDivider(Modifier.weight(1f), color = MaterialTheme.colorScheme.primary)
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun MessageRow(
    message: ChatMessage,
    grouped: Boolean,
    editing: Boolean,
    actions: ConversationActions,
    onActions: (ChatMessage) -> Unit,
    onReactions: (ChatMessage) -> Unit,
    showReplies: Boolean,
    /** How the conversation draws its turns (a chat with an agent: bubbles and answers). */
    style: ChatStyle = ChatStyle.Log,
) {
    val m = message.item
    val deleted = ChatLogic.isDeleted(m)
    val agent = m.authorType == "agent"
    val name = authorName(m)
    val clickable = if (deleted || editing || message.state != SendState.SENT) Modifier else {
        Modifier.combinedClickable(
            onClick = { onActions(message) },
            onLongClick = { onActions(message) },
            onClickLabel = stringResource(R.string.native_conversation_moreActions),
        )
    }
    val layout = ChatLogic.rowLayout(m.authorType, style)
    if (layout != RowLayout.Log) {
        ChatTurnRow(message, layout, grouped, editing, name, clickable, actions, onReactions, showReplies)
        return
    }
    Row(
        Modifier
            .fillMaxWidth()
            .then(clickable)
            .alpha(if (message.state == SendState.SENDING) 0.6f else 1f)
            .padding(start = 12.dp, end = 16.dp, top = if (grouped) LOG_GROUPED_GAP else LOG_GROUP_GAP)
            .testTag(ThreadTags.message(message.key)),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(Modifier.width(LOG_AVATAR)) {
            if (!grouped) {
                Avatar(
                    name.ifBlank { "?" },
                    kind = if (agent) AvatarKind.Agent else AvatarKind.Person,
                    size = LOG_AVATAR,
                    seed = if (agent) m.authorAgentId ?: m.authorId else m.authorId,
                    testTag = "${ThreadTags.message(message.key)}.avatar",
                    roundedSquare = true,
                )
            }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (!grouped) {
                // Name and time on one line (they wrap, never clip, at large font scales).
                Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        name,
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                        modifier = Modifier.weight(1f, fill = false).alignByBaseline(),
                    )
                    Text(
                        clockTime(m.createdAt, LocalChatZone.current),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = LOG_TIME_ALPHA),
                        modifier = Modifier.alignByBaseline(),
                    )
                }
            }
            MessageBody(message, name, editing, actions)
            MessageExtras(message, showReplies, actions, onReactions)
        }
    }
}

/** A team log's author picture (a rounded square, as Slack draws it). */
private val LOG_AVATAR = 36.dp

/** Lines of one author's group sit this far apart; groups, [LOG_GROUP_GAP]. */
private val LOG_GROUPED_GAP = 2.dp
private val LOG_GROUP_GAP = 12.dp

/** The time beside the author: a quieter, tertiary tone of the secondary text (it keeps 4.5:1 on the brand surfaces). */
private const val LOG_TIME_ALPHA = 0.85f

/** Widest a person's bubble grows in a chat with an agent (of the row's width). */
private const val BUBBLE_WIDTH = 0.8f

/**
 * A turn of a chat with one agent: the person's message as a tinted bubble at the end edge; the
 * agent's turn opens with its avatar, name and time, then the answer on its own surface.
 * TalkBack says who wrote each.
 */
@Composable
private fun ChatTurnRow(
    message: ChatMessage,
    layout: RowLayout,
    grouped: Boolean,
    editing: Boolean,
    name: String,
    clickable: Modifier,
    actions: ConversationActions,
    onReactions: (ChatMessage) -> Unit,
    showReplies: Boolean,
) {
    val m = message.item
    val bubble = layout == RowLayout.UserBubble
    Column(
        Modifier
            .fillMaxWidth()
            .then(clickable)
            .alpha(if (message.state == SendState.SENDING) 0.6f else 1f)
            .padding(start = 16.dp, end = 16.dp, top = if (grouped) 4.dp else TURN_GAP, bottom = 2.dp)
            .semantics { text = AnnotatedString(name) }
            .testTag(ThreadTags.message(message.key)),
        horizontalAlignment = if (bubble) Alignment.End else Alignment.Start,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (bubble && !editing) {
            val hasText = ChatLogic.isDeleted(m) || m.content.orEmpty().isNotBlank() || m.editedAt != null
            if (hasText) {
                Box(Modifier.fillMaxWidth(BUBBLE_WIDTH), contentAlignment = Alignment.TopEnd) {
                    // A plain box, not a Surface: a Surface would take the row's tap for itself.
                    Box(
                        Modifier
                            .testTag(ThreadTags.bubble(message.key))
                            .clip(BubbleShape)
                            .background(userBubbleFill())
                            .padding(horizontal = 14.dp, vertical = 9.dp),
                    ) {
                        CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurface) {
                            MessageBody(message, name, editing = false, actions = actions, files = false)
                        }
                    }
                }
            }
            for (a in m.attachments.sortedBy { it.ordinal }) AttachmentView(a, actions)
        } else if (editing) {
            MessageBody(message, name, editing, actions)
        } else {
            if (!grouped) AgentTurnAuthor(name, seed = m.authorAgentId ?: m.authorId, time = clockTime(m.createdAt, LocalChatZone.current))
            if (!ChatLogic.isDeleted(m) && m.metadata.carriesTurn()) {
                // The turn's words sit on the answer surface; its tool rows and cards stay apart,
                // so a card is never drawn inside another.
                CompositionLocalProvider(LocalAnswerSurface provides true) { MessageBody(message, name, editing = false, actions = actions) }
            } else {
                AgentAnswerSurface { MessageBody(message, name, editing = false, actions = actions) }
            }
        }
        MessageExtras(message, showReplies, actions, onReactions)
    }
}

private val BubbleShape = RoundedCornerShape(18.dp)

/**
 * The person's bubble: a blue wash (the avatar palette's first hue, as on iOS), so it never
 * reads as the agent's grey surface beside it; the text keeps the surface's colour (AA).
 */
@Composable
private fun userBubbleFill(): androidx.compose.ui.graphics.Color =
    sh.liaison.mobile.designsystem.BrandColors.hex(sh.liaison.core.theme.BrandColours.PERSON_AVATARS[0])
        .copy(alpha = if (sh.liaison.mobile.designsystem.isDarkScheme()) 0.38f else 0.14f)

/** Air above a new turn (either voice) in a chat with an agent, against 4 dp within one. */
internal val TURN_GAP = 18.dp

/**
 * The start of an agent's turn in a chat with it: its identity avatar, name and time on one
 * line (Claude, Messages with an assistant).
 */
@Composable
internal fun AgentTurnAuthor(name: String, seed: String?, time: String?) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.padding(bottom = 2.dp).testTag(ThreadTags.AGENT_TURN_AUTHOR),
    ) {
        Avatar(name.ifBlank { "?" }, kind = AvatarKind.Agent, size = 28.dp, seed = seed)
        Text(
            name,
            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
            modifier = Modifier.weight(1f, fill = false).alignByBaseline(),
        )
        if (time != null) {
            Text(
                time,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = LOG_TIME_ALPHA),
                modifier = Modifier.alignByBaseline(),
            )
        }
    }
}


/** A message's content: a call card, "deleted", the edit field, an agent's turn, or its text and files. */
@Composable
private fun MessageBody(message: ChatMessage, name: String, editing: Boolean, actions: ConversationActions, files: Boolean = true) {
    val m = message.item
    val deleted = ChatLogic.isDeleted(m)
    val agent = m.authorType == "agent"
    val callCard = remember(m.metadata) { sh.liaison.mobile.calls.CallLogic.card(m.metadata) }
    val callCards = sh.liaison.mobile.calls.LocalCallCards.current
    when {
        !deleted && callCard != null && callCards != null -> sh.liaison.mobile.calls.CallCard(callCard, callCards)
        deleted -> Text(stringResource(R.string.kernel_messageDeleted), fontStyle = FontStyle.Italic, color = MaterialTheme.colorScheme.onSurfaceVariant)
        editing -> EditField(m.id, m.content.orEmpty(), actions)
        agent && m.metadata.carriesTurn() -> {
            // The landed reply keeps the turn it streamed: thinking, tools and their cards.
            AgentReply(m.id, m.content, JsonObject(m.metadata.orEmpty()), name, showHeader = false)
            if (files) for (a in m.attachments.sortedBy { it.ordinal }) AttachmentView(a, actions)
        }
        else -> {
            val content = m.content.orEmpty()
            if (content.isNotBlank() || m.editedAt != null) {
                val edited = if (m.editedAt != null) " " + stringResource(R.string.kernel_threadsUi_edited) else ""
                Text(messageText(content + edited), style = MaterialTheme.typography.bodyLarge)
            }
            if (files) for (a in m.attachments.sortedBy { it.ordinal }) AttachmentView(a, actions)
        }
    }
}

/** A message's reactions and its replies link. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MessageExtras(message: ChatMessage, showReplies: Boolean, actions: ConversationActions, onReactions: (ChatMessage) -> Unit) {
    val m = message.item
    val deleted = ChatLogic.isDeleted(m)
    if (!deleted && m.reactions.isNotEmpty()) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            for (r in m.reactions) {
                // A shortcode (`thumbsup`, `:tada:`) shows its emoji, an unknown one its name: never a box.
                val shown = EmojiShortcodes.display(r.emoji)
                val label = stringResource(R.string.kernel_threadsUi_reactWith, shown) + ", " + r.count
                val accent = MaterialTheme.colorScheme.primary
                // A capsule: emoji and count; the user's own reaction wears the accent's tint and edge.
                Surface(
                    onClick = { onReactions(message) },
                    shape = CircleShape,
                    color = if (r.reacted) accent.copy(alpha = 0.14f).compositeOver(MaterialTheme.colorScheme.surface) else MaterialTheme.colorScheme.surfaceContainerHigh,
                    border = if (r.reacted) BorderStroke(1.dp, accent.copy(alpha = 0.6f)) else null,
                    modifier = Modifier.testTag(ThreadTags.reaction(message.key, r.emoji)).semantics { contentDescription = label },
                ) {
                    Row(
                        Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(shown, style = MaterialTheme.typography.labelLarge)
                        Text(
                            r.count.toString(),
                            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                            color = if (r.reacted) accent else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
    if (showReplies && !deleted && m.replyCount > 0) {
        val n = m.replyCount.toInt()
        TextButton(onClick = { actions.onReplies(m.id) }, modifier = Modifier.testTag(ThreadTags.replies(message.key))) {
            Text(if (n == 1) stringResource(R.string.kernel_replyThreads_replyCountOne) else stringResource(R.string.kernel_replyThreads_replyCountMany, n.toString()))
        }
    }
}

@Composable
private fun EditField(id: String, initial: String, actions: ConversationActions) {
    var value by remember(id) { mutableStateOf(TextFieldValue(initial, androidx.compose.ui.text.TextRange(initial.length))) }
    val chip = MentionTransformation(MaterialTheme.colorScheme.onSecondaryContainer, MaterialTheme.colorScheme.secondaryContainer)
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(stringResource(R.string.native_conversation_editing), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
        OutlinedTextField(
            value = value,
            onValueChange = { value = it },
            visualTransformation = chip,
            modifier = Modifier.fillMaxWidth().testTag(ThreadTags.EDIT_FIELD),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = { actions.onStartEdit(null) }, modifier = Modifier.testTag(ThreadTags.EDIT_CANCEL)) { Text(stringResource(R.string.kernel_common_cancel)) }
            TextButton(onClick = { actions.onSaveEdit(id, value.text) }, modifier = Modifier.testTag(ThreadTags.EDIT_SAVE)) { Text(stringResource(R.string.kernel_common_save)) }
        }
    }
}

/** An image inline (from the loader), any other file as a name + size row that opens in a viewer app. */
@Composable
private fun AttachmentView(a: ListThreadMessagesDataItemAttachmentsItem, actions: ConversationActions) {
    val loader = LocalAttachmentImages.current
    if (a.mimeType.startsWith("image/") && loader != null) {
        val image by produceState<androidx.compose.ui.graphics.ImageBitmap?>(null, a.id) { value = loader.load(a.id) }
        val img = image
        if (img != null) {
            Image(
                bitmap = img,
                contentDescription = a.filename,
                contentScale = ContentScale.Fit,
                modifier = Modifier
                    .widthIn(max = 280.dp)
                    .heightIn(max = 280.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .combinedClickableCompat { actions.onOpenAttachment(a) }
                    .testTag(ThreadTags.attachment(a.id)),
            )
            return
        }
    }
    Surface(
        onClick = { actions.onOpenAttachment(a) },
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = Modifier.widthIn(max = 320.dp).testTag(ThreadTags.attachment(a.id)),
    ) {
        Row(Modifier.padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Icon(if (a.mimeType.startsWith("image/")) ThreadIcons.Image else ThreadIcons.File, contentDescription = null)
            Column(Modifier.weight(1f, fill = false)) {
                Text(a.filename, style = MaterialTheme.typography.bodyMedium)
                Text(fileSize(a.sizeBytes), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
private fun Modifier.combinedClickableCompat(onClick: () -> Unit): Modifier = this.then(Modifier.combinedClickable(onClick = onClick))

// ---- the composer area ----------------------------------------------------------------------

@Composable
private fun ComposerArea(
    state: ConversationState,
    value: TextFieldValue,
    onValue: (TextFieldValue) -> Unit,
    actions: ConversationActions,
    replies: Boolean,
    onAttach: () -> Unit,
    onEmoji: () -> Unit,
) {
    val query = remember(value) { Mentions.queryAt(value.text, value.selection.end) }
    val candidates by produceState<List<MentionCandidate>>(emptyList(), query?.query) {
        val q = query?.query
        if (q == null) {
            this.value = emptyList()
            return@produceState
        }
        delay(MENTION_DEBOUNCE_MS)
        this.value = runCatching { actions.onSearchMentions(q) }.getOrDefault(emptyList())
    }
    sh.liaison.mobile.designsystem.ComposerDock(Modifier.testTag(ThreadTags.COMPOSER)) {
        if (query != null && candidates.isNotEmpty()) MentionSuggestions(candidates) { c -> Mentions.insert(value.text, query, c)?.let { (t, caret) -> onValue(TextFieldValue(t, androidx.compose.ui.text.TextRange(caret))) } }
        ChatLogic.typingLine(state.typing)?.let { line ->
            StatusLine(typingText(line), ThreadTags.TYPING)
        }
        if (state.reconnecting) StatusLine(stringResource(R.string.kernel_reconnecting), ThreadTags.RECONNECTING)
        if (state.queuedText != null) StatusLine(stringResource(R.string.kernel_filesUi_sendWhenUploaded), ThreadTags.COMPOSER_HOLD)
        state.quote?.let { q -> QuoteBar(q, onRemove = { actions.onQuote(null) }) }
        for (a in state.attachments) PendingRow(a, actions)
        val assist = actions.assist?.invoke(value, onValue)
        assist?.note?.invoke()
        val canSend = (value.text.isNotBlank() || state.attachments.isNotEmpty()) && state.attachments.none { it.failed }
        val placeholder = stringResource(if (replies) R.string.kernel_replyThreads_replyPlaceholder else R.string.kernel_writeAMessage)
        sh.liaison.mobile.designsystem.ComposerBox(
            canSend = canSend || state.queuedText != null,
            onSend = { if (actions.onSend(value.text)) onValue(TextFieldValue("")) },
            sendDescription = stringResource(R.string.native_kit_send),
            sendTag = ThreadTags.COMPOSER_SEND,
            modifier = Modifier.testTag(ThreadTags.COMPOSER + sh.liaison.mobile.designsystem.COMPOSER_BOX_SUFFIX),
            leading = {
                IconButton(onClick = onAttach, modifier = Modifier.testTag(ThreadTags.COMPOSER_ATTACH)) {
                    Icon(ThreadIcons.Attach, contentDescription = stringResource(R.string.kernel_filesUi_attach))
                }
            },
            trailing = {
                IconButton(onClick = onEmoji, modifier = Modifier.testTag(ThreadTags.COMPOSER_EMOJI)) {
                    Icon(ThreadIcons.Emoji, contentDescription = stringResource(R.string.kernel_composeEmoji))
                }
                assist?.buttons?.invoke()
            },
            replacement = assist?.takeIf { it.replacesBox }?.line,
        ) { m ->
            sh.liaison.mobile.designsystem.ComposerTextField(
                value = value,
                onValueChange = {
                    if (it.text != value.text) actions.onTyping()
                    onValue(it)
                },
                placeholder = placeholder,
                testTag = ThreadTags.COMPOSER_FIELD,
                visualTransformation = MentionTransformation(MaterialTheme.colorScheme.onSecondaryContainer, MaterialTheme.colorScheme.secondaryContainer),
                modifier = m,
            )
        }
    }
}

private const val MENTION_DEBOUNCE_MS = 200L

@Composable
private fun StatusLine(text: String, tag: String) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp).testTag(tag).semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Dot(MaterialTheme.colorScheme.onSurfaceVariant)
        Text(text, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun MentionSuggestions(candidates: List<MentionCandidate>, onPick: (MentionCandidate) -> Unit) {
    val label = stringResource(R.string.native_conversation_mentionSuggestions)
    Column(Modifier.fillMaxWidth().heightIn(max = 240.dp).testTag(ThreadTags.MENTIONS).semantics { contentDescription = label }) {
        for (c in candidates.take(MAX_SUGGESTIONS)) {
            val name = if (c.kind == "agent") agentDisplayName(c.label) else c.label
            ListItem(
                headlineContent = { Text(name) },
                supportingContent = c.secondary?.let { s -> { Text(s) } },
                leadingContent = { Avatar(name, kind = if (c.kind == "agent") AvatarKind.Agent else AvatarKind.Person, size = 32.dp, seed = c.id, testTag = "${ThreadTags.mention(c.id)}.avatar") },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                modifier = Modifier.fillMaxWidth().combinedClickableCompat { onPick(c) }.testTag(ThreadTags.mention(c.id)),
            )
        }
    }
}

private const val MAX_SUGGESTIONS = 5

@Composable
private fun QuoteBar(q: ChatMessage, onRemove: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp).background(MaterialTheme.colorScheme.surfaceContainerHigh, RoundedCornerShape(8.dp)).padding(8.dp).testTag(ThreadTags.QUOTE_BAR),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(stringResource(R.string.kernel_replyThreads_quoting, authorName(q.item)), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            Text(Mentions.plain(q.item.content.orEmpty()), style = MaterialTheme.typography.bodySmall)
        }
        IconButton(onClick = onRemove, modifier = Modifier.testTag(ThreadTags.QUOTE_REMOVE)) {
            Icon(sh.liaison.mobile.designsystem.LiaisonIcons.Close, contentDescription = stringResource(R.string.kernel_replyThreads_removeQuote))
        }
    }
}

@Composable
private fun PendingRow(a: PendingAttachment, actions: ConversationActions) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp).testTag(ThreadTags.pending(a.localId))) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(if (a.mimeType.startsWith("image/")) ThreadIcons.Image else ThreadIcons.File, contentDescription = null, modifier = Modifier.size(20.dp))
            Column(Modifier.weight(1f)) {
                Text(a.name, style = MaterialTheme.typography.bodyMedium)
                when {
                    a.failed -> Text(
                        a.failureReason?.let { stringResource(R.string.kernel_filesUi_attachmentFailed, it) } ?: stringResource(R.string.kernel_filesUi_attachmentFailedGeneric),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    )
                    a.uploading -> {
                        val pct = (a.progress * 100).toInt()
                        val label = stringResource(R.string.native_conversation_uploadProgress, a.name, pct.toString())
                        LinearProgressIndicator(progress = { a.progress }, modifier = Modifier.fillMaxWidth().padding(top = 4.dp).semantics { contentDescription = label })
                    }
                    else -> Text(fileSize(a.sizeBytes.toDouble()), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            if (a.failed) {
                TextButton(onClick = { actions.onRetryAttachment(a.localId) }, modifier = Modifier.testTag(ThreadTags.pendingRetry(a.localId))) { Text(stringResource(R.string.kernel_common_retry2)) }
            }
            IconButton(onClick = { actions.onRemoveAttachment(a.localId) }, modifier = Modifier.testTag(ThreadTags.pendingRemove(a.localId))) {
                Icon(sh.liaison.mobile.designsystem.LiaisonIcons.Close, contentDescription = stringResource(R.string.kernel_filesUi_removeFile, a.name))
            }
        }
    }
}

// ---- sheets ---------------------------------------------------------------------------------

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun MessageActionsSheet(
    message: ChatMessage,
    replies: Boolean,
    actions: ConversationActions,
    onDismiss: () -> Unit,
    onMoreEmoji: () -> Unit,
    onDelete: () -> Unit,
) {
    val m = message.item
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(ThreadTags.ACTIONS_SHEET)) {
        FlowRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            for (e in EmojiSets.FAVORITES) {
                val label = stringResource(R.string.kernel_threadsUi_reactWith, e)
                Surface(
                    onClick = {
                        onDismiss()
                        actions.onReact(m.id, e)
                    },
                    shape = RoundedCornerShape(20.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                    modifier = Modifier.testTag(ThreadTags.quickReact(e)).semantics { contentDescription = label },
                ) { Text(e, modifier = Modifier.padding(10.dp), style = MaterialTheme.typography.titleLarge) }
            }
            Surface(
                onClick = onMoreEmoji,
                shape = RoundedCornerShape(20.dp),
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.testTag(ThreadTags.MORE_EMOJI),
            ) {
                Icon(ThreadIcons.Emoji, contentDescription = stringResource(R.string.native_conversation_moreEmoji), modifier = Modifier.padding(12.dp))
            }
        }
        if (!replies) {
            SheetAction(R.string.kernel_replyThreads_replyInThread, ThreadIcons.Reply, ThreadTags.ACTION_REPLY) {
                onDismiss()
                actions.onReplies(m.id)
            }
        }
        SheetAction(R.string.kernel_replyThreads_quote, ThreadIcons.Quote, ThreadTags.ACTION_QUOTE) {
            onDismiss()
            actions.onQuote(message)
        }
        if (!m.content.isNullOrBlank()) {
            SheetAction(R.string.kernel_threadsUi_copyText, ThreadIcons.Copy, ThreadTags.ACTION_COPY) {
                onDismiss()
                actions.onCopy(Mentions.plain(m.content.orEmpty()))
            }
        }
        if (actions.canEdit(message)) {
            SheetAction(R.string.kernel_common_edit, ThreadIcons.Edit, ThreadTags.ACTION_EDIT) {
                onDismiss()
                actions.onStartEdit(m.id)
            }
        }
        if (actions.canDelete(message)) SheetAction(R.string.kernel_common_delete, ThreadIcons.Delete, ThreadTags.ACTION_DELETE, onDelete)
        Spacer(Modifier.padding(bottom = 16.dp))
    }
}

/** Who reacted with what; the user's own reactions removable, one more addable. Never toggles by itself. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ReactionsSheet(message: ChatMessage, me: String, actions: ConversationActions, onDismiss: () -> Unit, onAdd: () -> Unit) {
    val you = stringResource(R.string.kernel_threadsUi_reactorsYou)
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(ThreadTags.REACTIONS_SHEET)) {
        Text(
            stringResource(R.string.kernel_threadsUi_reactionsTitle),
            style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp).semantics { heading() },
        )
        for (r in message.item.reactions) {
            val others = r.users.filter { it.id != me }.mapNotNull { it.name?.takeIf { n -> n.isNotBlank() } }
            val who = (if (r.reacted) listOf(you) else emptyList()) + others
            ListItem(
                headlineContent = { Text(who.distinct().joinToString(", ").ifBlank { r.count.toString() }) },
                leadingContent = { Text(EmojiShortcodes.display(r.emoji), style = MaterialTheme.typography.titleLarge) },
                trailingContent = if (r.reacted) {
                    {
                        TextButton(onClick = { actions.onReact(message.item.id, r.emoji) }, modifier = Modifier.testTag(ThreadTags.removeReaction(r.emoji))) {
                            Text(stringResource(R.string.kernel_common_remove))
                        }
                    }
                } else {
                    null
                },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
            )
        }
        TextButton(onClick = onAdd, modifier = Modifier.padding(horizontal = 16.dp).testTag(ThreadTags.REACTIONS_ADD)) {
            Icon(ThreadIcons.Emoji, contentDescription = null)
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.kernel_addReaction))
        }
        Spacer(Modifier.padding(bottom = 16.dp))
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun EmojiPickerSheet(onDismiss: () -> Unit, onPick: (String) -> Unit) {
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(ThreadTags.EMOJI_PICKER)) {
        LazyVerticalGrid(columns = GridCells.Adaptive(52.dp), modifier = Modifier.fillMaxWidth().heightIn(max = 420.dp).padding(horizontal = 12.dp)) {
            items(EmojiSets.ALL, key = { it }) { e ->
                val label = stringResource(R.string.kernel_threadsUi_reactWith, e)
                Box(
                    Modifier.size(52.dp).combinedClickableCompat { onPick(e) }.testTag(ThreadTags.emoji(e)).semantics { contentDescription = label },
                    contentAlignment = Alignment.Center,
                ) { Text(e, style = MaterialTheme.typography.headlineSmall) }
            }
        }
        Spacer(Modifier.padding(bottom = 16.dp))
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AttachSheet(onDismiss: () -> Unit, onPick: (Int) -> Unit) {
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(ThreadTags.ATTACH_SHEET)) {
        SheetAction(R.string.native_conversation_camera, ThreadIcons.Camera, ThreadTags.ATTACH_CAMERA) { onPick(0) }
        SheetAction(R.string.native_conversation_photos, ThreadIcons.Image, ThreadTags.ATTACH_PHOTOS) { onPick(1) }
        SheetAction(R.string.native_conversation_files, ThreadIcons.File, ThreadTags.ATTACH_FILES) { onPick(2) }
        Spacer(Modifier.padding(bottom = 16.dp))
    }
}

/** A persisted agent message that carries its turn (tool calls, a timeline or reasoning). */
private fun Map<String, kotlinx.serialization.json.JsonElement>?.carriesTurn(): Boolean {
    if (this == null) return false
    fun nonEmpty(k: String) = (this[k] as? kotlinx.serialization.json.JsonArray)?.isNotEmpty() == true
    val reasoning = (this["reasoning"] as? kotlinx.serialization.json.JsonPrimitive)?.content?.isNotBlank() == true
    return nonEmpty("toolCalls") || nonEmpty("timeline") || reasoning
}
