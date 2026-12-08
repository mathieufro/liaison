// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import sh.liaison.mobile.R
import sh.liaison.mobile.assist.ComposerAssist
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.shell.ArchivedThreadsRoute
import sh.liaison.mobile.shell.NewConversationRoute
import sh.liaison.mobile.shell.RepliesRoute
import sh.liaison.mobile.shell.ThreadRoute
import sh.liaison.mobile.shell.ThreadsRoute
import sh.liaison.mobile.ui.ListDetail

/** What the conversation screens share for one workspace: its files, images and the Chats model. */
class ThreadsDeps(val workspace: WorkspaceModel, scope: CoroutineScope, transport: FileTransport = UrlConnectionTransport) {
    val files = ThreadFiles(workspace.connection, transport)
    val images: AttachmentImages = CachedAttachmentImages(files)
    val chats = ChatsModel(workspace, scope)
}

@Composable
fun rememberThreadsDeps(workspace: WorkspaceModel): ThreadsDeps {
    val scope = rememberCoroutineScope()
    return remember(workspace) { ThreadsDeps(workspace, scope) }
}

/** The Chats tab's routes: the list (beside the conversation on wide windows), replies, new, archived. */
fun NavGraphBuilder.threadsGraph(nav: NavController, deps: ThreadsDeps, offline: () -> Boolean) {
    composable<ThreadsRoute> { ChatsPane(nav, deps, selected = null, offline = offline) }
    composable<ThreadRoute> { e ->
        val route = e.toRoute<ThreadRoute>()
        var forwarded by rememberSaveable { mutableStateOf(false) }
        LaunchedEffect(route.replyRootId) {
            // A push about a reply lands on the replies above their conversation.
            if (route.replyRootId != null && !forwarded) {
                forwarded = true
                nav.navigate(RepliesRoute(route.threadId, route.replyRootId))
            }
        }
        ChatsPane(nav, deps, selected = route.threadId, offline = offline)
    }
    composable<RepliesRoute> { e ->
        val route = e.toRoute<RepliesRoute>()
        ConversationHost(deps, route.threadId, route.rootId, offline, onBack = { nav.popBackStack() }, onReplies = {}, onClosed = { nav.popBackStack() })
    }
    composable<NewConversationRoute> { e ->
        val route = e.toRoute<NewConversationRoute>()
        val threads by deps.workspace.threads.collectAsStateWithLifecycle()
        val open: (String) -> Unit = { id ->
            nav.navigate(ThreadRoute(id)) { popUpTo(ThreadsRoute) }
        }
        NewConversationScreen(
            channel = route.channel,
            threads = threads.items.orEmpty(),
            me = deps.chats.me,
            search = deps.chats::searchPeople,
            onOpenExisting = open,
            onStart = { to, title -> deps.chats.open(to, title) },
            onOpened = open,
            onBack = { nav.popBackStack() },
        )
    }
    composable<ArchivedThreadsRoute> {
        val archived by deps.chats.archived.collectAsStateWithLifecycle()
        LaunchedEffect(Unit) { deps.chats.loadArchived() }
        ArchivedScreen(
            state = archived,
            me = deps.chats.me,
            onBack = { nav.popBackStack() },
            onOpen = { nav.navigate(ThreadRoute(it)) },
            onUnarchive = deps.chats::unarchive,
            onRetry = deps.chats::loadArchived,
        )
    }
}

/**
 * The list and the open conversation: side by side on wide windows (tablets, unfolded
 * foldables; "Pick a conversation" until one is open), one at a time on phones.
 * [detail] gets whether the list shows beside it (then it has no back of its own).
 */
@Composable
fun ChatsListDetail(selected: String?, list: @Composable () -> Unit, detail: @Composable (listBeside: Boolean) -> Unit) {
    ListDetail(selected = selected, list = list, empty = { PickConversation() }, detail = detail)
}

@Composable
private fun ChatsPane(nav: NavController, deps: ThreadsDeps, selected: String?, offline: () -> Boolean) {
    ChatsListDetail(
        selected = selected,
        list = {
            ChatsHost(
                deps,
                selected = selected,
                offline = offline(),
                onOpen = { id -> nav.navigate(ThreadRoute(id)) { if (selected != null) popUpTo(ThreadsRoute) } },
                nav = nav,
            )
        },
        detail = { listBeside ->
            ConversationHost(
                deps,
                selected!!,
                null,
                offline,
                onBack = if (listBeside) null else ({ nav.popBackStack() }),
                onReplies = { root -> nav.navigate(RepliesRoute(selected, root)) },
                onClosed = { nav.popBackStack() },
            )
        },
    )
}

@Composable
private fun ChatsHost(deps: ThreadsDeps, selected: String?, offline: Boolean, onOpen: (String) -> Unit, nav: NavController) {
    val ws = deps.workspace
    val threads by ws.threads.collectAsStateWithLifecycle()
    val mentioned by ws.mentionedThreads.collectAsStateWithLifecycle()
    val profile by ws.profile.collectAsStateWithLifecycle()
    val toasts = remember { SnackbarHostState() }
    val failed = androidx.compose.ui.res.stringResource(R.string.native_conversation_actionFailed)
    LaunchedEffect(deps.chats) { deps.chats.notices.collect { toasts.showSnackbar(failed) } }
    val shared by SharedInbox.pending.collectAsStateWithLifecycle()
    ChatsScreen(
        threads = threads,
        me = deps.chats.me,
        myName = profile?.name,
        mentioned = mentioned,
        selected = selected,
        offline = offline,
        actions = ChatRowActions(
            onOpen = onOpen,
            onRead = deps.chats::markRead,
            onPin = deps.chats::setPinned,
            onMute = deps.chats::setMuted,
            onArchive = deps.chats::archive,
        ),
        onRefresh = deps.chats::refresh,
        onNewMessage = { nav.navigate(NewConversationRoute(channel = false)) },
        onNewChannel = { nav.navigate(NewConversationRoute(channel = true)) },
        onArchived = { nav.navigate(ArchivedThreadsRoute) },
        toasts = toasts,
        banner = shared?.let { s ->
            { SharedInBanner(s, onCancel = SharedInbox::cancel, modifier = androidx.compose.ui.Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) }
        },
    )
}

/** One conversation (or its replies) bound to its model: state, notices, pickers, files, copy. */
@Composable
fun ConversationHost(
    deps: ThreadsDeps,
    threadId: String,
    rootId: String?,
    offline: () -> Boolean,
    onBack: (() -> Unit)?,
    onReplies: (String) -> Unit,
    onClosed: () -> Unit,
) {
    val offlineNow by rememberUpdatedState(offline)
    val model: ConversationModel = viewModel(key = "conversation:$threadId:${rootId.orEmpty()}") {
        ConversationModel(deps.workspace, threadId, rootId, deps.files, isOffline = { offlineNow() })
    }
    LaunchedEffect(model) { model.start() }
    DisposableEffect(model) {
        model.setVisible(true)
        onDispose { model.setVisible(false) }
    }
    val state by model.state.collectAsStateWithLifecycle()
    var composer by rememberSaveable(threadId, rootId, stateSaver = TextFieldValue.Saver) { mutableStateOf(TextFieldValue("")) }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val toasts = remember { SnackbarHostState() }
    val res = context.resources
    LaunchedEffect(model) {
        model.notices.collect { n ->
            when (n) {
                is ConversationNotice.SendFailed -> {
                    val restored = ChatLogic.restoreFailedText(composer.text, n.text)
                    if (restored != composer.text) composer = TextFieldValue(restored, androidx.compose.ui.text.TextRange(restored.length))
                    toasts.showSnackbar(res.getString(if (n.offline) R.string.native_conversation_offlineRefused else R.string.kernel_sendMessageFailed))
                }
                ConversationNotice.OfflineRefused -> toasts.showSnackbar(res.getString(R.string.native_conversation_offlineRefused))
                ConversationNotice.ActionFailed -> toasts.showSnackbar(res.getString(R.string.native_conversation_actionFailed))
                ConversationNotice.Closed -> onClosed()
            }
        }
    }
    val launchers = rememberAttachLaunchers(
        onPicked = { uri ->
            scope.launch {
                when (val picked = AttachmentFiles.read(context, uri)) {
                    is AttachmentFiles.Picked.File -> model.attach(picked.file)
                    is AttachmentFiles.Picked.TooLarge -> model.attachTooLarge(
                        picked.name,
                        picked.mimeType,
                        picked.sizeBytes,
                        res.getString(R.string.native_conversation_attachmentTooLarge, (ConversationModel.MAX_ATTACHMENT_BYTES / (1024 * 1024)).toString()),
                    )
                    null -> Unit
                }
            }
        },
        onCameraShot = { file ->
            scope.launch {
                val bytes = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { file.readBytes().also { file.delete() } }
                model.attach(PickedFile(file.name, "image/jpeg", bytes))
            }
        },
    )
    // A share from another app (Chats' banner) lands in the first conversation opened after it.
    LaunchedEffect(model) {
        val shared = SharedInbox.take() ?: return@LaunchedEffect
        for (picked in shared.files) {
            when (picked) {
                is AttachmentFiles.Picked.File -> model.attach(picked.file)
                is AttachmentFiles.Picked.TooLarge -> model.attachTooLarge(
                    picked.name,
                    picked.mimeType,
                    picked.sizeBytes,
                    res.getString(R.string.native_conversation_attachmentTooLarge, (ConversationModel.MAX_ATTACHMENT_BYTES / (1024 * 1024)).toString()),
                )
            }
        }
        shared.text?.let { text ->
            val joined = if (composer.text.isBlank()) text else composer.text + "\n" + text
            composer = TextFieldValue(joined, androidx.compose.ui.text.TextRange(joined.length))
        }
    }
    val me = deps.chats.me
    val (calls, callCards) = sh.liaison.mobile.calls.rememberConversationCalls(deps.workspace, model.threadId, state.header, state.messages, me)
    CompositionLocalProvider(LocalAttachmentImages provides deps.images, sh.liaison.mobile.calls.LocalCallCards provides callCards) {
        ConversationScreen(
            state = state,
            me = me,
            threadId = model.threadId,
            offline = offline(),
            composer = composer,
            onComposer = { composer = it },
            replies = rootId != null,
            toasts = toasts,
            calls = calls,
            actions = ConversationActions(
                onBack = onBack,
                onSend = model::send,
                onTyping = model::onTypingInput,
                onLoadOlder = model::loadOlder,
                onRetry = model::retry,
                onReact = model::toggleReaction,
                onReplies = onReplies,
                onQuote = model::setQuote,
                onStartEdit = model::startEdit,
                onSaveEdit = model::saveEdit,
                onDelete = model::delete,
                canEdit = model::canEdit,
                canDelete = model::canDelete,
                onAttach = { launchers },
                onRemoveAttachment = model::removeAttachment,
                onRetryAttachment = model::retryAttachment,
                onOpenAttachment = { a ->
                    scope.launch {
                        val target = { name: String -> AttachmentStore.of(context).target(deps.workspace.server.origin, me, a.id, name) }
                        val ok = runCatching { deps.files.download(a.id) }.getOrNull()?.let { AttachmentFiles.open(context, target(it.name), it) }
                        if (ok == null) toasts.showSnackbar(res.getString(R.string.kernel_filesUi_downloadFailed))
                        else if (!ok) toasts.showSnackbar(res.getString(R.string.native_conversation_openFailed))
                    }
                },
                onSearchMentions = deps.chats::searchPeople,
                onMute = model::setMuted,
                onPin = model::setPinned,
                onArchive = model::archive,
                onLeave = model::leave,
                onCopy = { text ->
                    (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText(null, text))
                    scope.launch { toasts.showSnackbar(res.getString(R.string.kernel_settingsUi_copied)) }
                },
                assist = { value, onValue -> ComposerAssist(deps.workspace, value, onValue) },
            ),
        )
    }
}
