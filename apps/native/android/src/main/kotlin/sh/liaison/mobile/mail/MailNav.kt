// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import java.net.URI
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import sh.liaison.core.mail.AlarmClearOutcome
import sh.liaison.core.mail.MailAddress
import sh.liaison.core.mail.MailAttachment
import sh.liaison.core.mail.MailClient
import sh.liaison.core.mail.MailContent
import sh.liaison.core.mail.MailMessage
import sh.liaison.core.mail.MailPermissions
import sh.liaison.core.mail.MailboxController
import sh.liaison.core.mail.MailboxStatus
import sh.liaison.core.mail.MailboxUnlockOption
import sh.liaison.core.mailbox.crypto.MailboxUnlockMethod
import sh.liaison.core.mailbox.crypto.WrapBlobPayload
import sh.liaison.mobile.R
import sh.liaison.mobile.agent.activity
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.threads.AttachmentFiles
import sh.liaison.mobile.threads.ThreadFiles
import sh.liaison.mobile.threads.UrlConnectionTransport
import sh.liaison.mobile.threads.rememberAttachLaunchers
import sh.liaison.mobile.ui.ListDetail

@Serializable data object MailRoute

@Serializable data class MailConversationRoute(val conversationId: String)

/** The composer: a new message, or a reply / reply all / forward of [messageId] in [conversationId]. */
@Serializable data class MailComposeRoute(val mode: ComposeMode = ComposeMode.NEW, val conversationId: String? = null, val messageId: String? = null)

/**
 * Mail on one workspace: the client, the list model, the open conversations'
 * models (at most [OPEN_CONVERSATIONS]), the composer, and the workspace's
 * private mailbox (its keys in memory only, zeroed on lock, sign-out and switch).
 */
class MailDeps(val workspace: WorkspaceModel, private val scope: CoroutineScope, private val offline: () -> Boolean) {
    val client = MailClient(workspace.connection.api)
    val mailbox: MailboxController get() = workspace.mailbox
    private val files = ThreadFiles(workspace.connection, UrlConnectionTransport)
    private val cache = workspace.connection.cache?.let { c -> MailCache(c, { workspace.connection.sessionScope.value }) }
    private fun userId(): String = workspace.profile.value?.userId ?: workspace.connection.sessionScope.value?.userId.orEmpty()
    val list = MailListModel(client, mailbox, scope, offline, cache, ::userId, onError = workspace::handle, agent = workspace.mailboxAgent)
    private val open = LinkedHashMap<String, MailConversationModel>()
    private var composer: Pair<MailComposeRoute, MailComposeModel>? = null

    fun conversation(id: String): MailConversationModel = synchronized(open) {
        val model = open.remove(id) ?: MailConversationModel(id, client, mailbox, scope, offline, { list.state.value.accounts }, list::onRowChanged)
        open[id] = model
        while (open.size > OPEN_CONVERSATIONS) open.remove(open.keys.first())
        model
    }

    /** The composer for [route]: the same one while it stays open (rotation keeps the text). */
    fun composer(route: MailComposeRoute, onSent: (String?) -> Unit): MailComposeModel {
        composer?.let { (r, m) -> if (r == route && !m.state.value.sent) return m }
        val source = route.conversationId?.let { synchronized(open) { open[it] }?.state?.value }
        val message = source?.messages?.firstOrNull { it.id == route.messageId }
        val accounts = list.state.value.accounts
        val initial = initialCompose(route.mode, accounts, source, message)
        val model = MailComposeModel(
            client = client,
            scope = scope,
            offline = offline,
            upload = { draftId, file, ordinal -> files.uploadTo("mail", "draft", draftId, file, ordinal) {}.id },
            removeFile = { id -> files.delete(id) },
            initial = initial,
            conversationId = route.conversationId.takeIf { route.mode != ComposeMode.FORWARD && route.mode != ComposeMode.NEW },
            replyToMessageId = route.messageId.takeIf { route.mode == ComposeMode.REPLY || route.mode == ComposeMode.REPLY_ALL },
            onSent = onSent,
        )
        composer = route to model
        return model
    }

    fun closeComposer() {
        composer?.second?.let { if (!it.state.value.sent) it.discard() }
        composer = null
    }

    fun onMailEvent(entity: String? = null) = list.onMailEvent(entity)

    companion object {
        const val OPEN_CONVERSATIONS: Int = 3
    }
}

/**
 * The composer's first state (web MailCompose / MailReplyBar): a reply goes to the
 * sender (the original recipients for a reply to one's own message), reply all adds
 * everyone but the person's own addresses, a forward carries the original as text
 * the person sees and can change. Sent from the conversation's account.
 */
internal fun initialCompose(mode: ComposeMode, accounts: List<sh.liaison.core.mail.MailAccount>, source: MailConversationState?, message: MailMessage?): ComposeState {
    val own = accounts.map { it.emailAddress.lowercase() }.toSet()
    val accountId = source?.row?.accountId ?: accounts.firstOrNull { it.personal }?.id ?: accounts.firstOrNull()?.id
    fun join(list: List<MailAddress>) = list.distinctBy { it.email.lowercase() }.filter { it.email.lowercase() !in own }.joinToString(", ") { it.email }
    val subject = source?.subject() ?: message?.subject
    return when (mode) {
        ComposeMode.NEW -> ComposeState(mode = mode, accounts = accounts, accountId = accountId)
        ComposeMode.REPLY, ComposeMode.REPLY_ALL -> {
            val outbound = message?.direction == "outbound"
            val primary = if (outbound) message?.to.orEmpty() else listOfNotNull(message?.from)
            val to = if (mode == ComposeMode.REPLY_ALL && !outbound) primary + message?.to.orEmpty() else primary
            ComposeState(
                mode = mode,
                accounts = accounts,
                accountId = accountId,
                to = join(to),
                cc = if (mode == ComposeMode.REPLY_ALL) join(message?.cc.orEmpty()) else "",
                subject = MailClient.replySubject(subject),
            )
        }
        ComposeMode.FORWARD -> ComposeState(
            mode = mode,
            accounts = accounts,
            accountId = accountId,
            subject = MailClient.forwardSubject(subject),
            body = message?.let { MailContent.quote("---------- ${it.from?.display.orEmpty()} ${it.sentAt.orEmpty()}", source?.text(it)) }.orEmpty(),
        )
    }
}

@Composable
fun rememberMailDeps(workspace: WorkspaceModel, offline: () -> Boolean): MailDeps {
    val scope = rememberCoroutineScope()
    val deps = remember(workspace) { MailDeps(workspace, scope, offline) }
    val session by workspace.realtime.collectAsStateWithLifecycle()
    LaunchedEffect(session) {
        session?.events?.collect { event ->
            if (event is sh.liaison.core.realtime.RealtimeEvent.Event && event.payload.app == "mail") deps.onMailEvent(event.payload.entity)
        }
    }
    return deps
}

/** The unlock sheet's two ways, wired: the typed password, or this device's passkey (Credential Manager PRF). */
@Composable
private fun rememberUnlock(deps: MailDeps, scope: CoroutineScope, onDone: () -> Unit): Pair<(MailboxUnlockOption, String) -> Unit, (MailboxUnlockOption) -> Unit> {
    val activity = LocalContext.current.activity()
    val rpId = remember(deps) { runCatching { URI(deps.workspace.server.origin).host }.getOrNull().orEmpty() }
    val withPassphrase: (MailboxUnlockOption, String) -> Unit = { option, secret ->
        scope.launch { if (deps.mailbox.unlock(option) { secret }) onDone() }
    }
    val withPasskey: (MailboxUnlockOption) -> Unit = { option ->
        scope.launch {
            val passkey = activity?.let { MailboxPasskey(it, rpId) }
            if (deps.mailbox.unlock(option) { blob: WrapBlobPayload -> passkey?.prfSecret(blob) ?: error("no activity") }) onDone()
        }
    }
    return withPassphrase to withPasskey
}

/** The unlock and the alarm-clear sheets of a mail screen. */
@Composable
private fun MailboxSheets(deps: MailDeps, unlocking: Boolean, onUnlockDone: () -> Unit, clearing: Boolean, onClearDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    val state by deps.mailbox.state.collectAsStateWithLifecycle()
    // A keyring with no mailbox password, just opened with its passkey: set one (web MailboxUnlock).
    var settingPassword by remember { mutableStateOf(false) }
    if (settingPassword) MailboxSetPasswordSheet(deps.mailbox) { settingPassword = false }
    val (passphrase, passkey) = rememberUnlock(deps, scope) {
        if (deps.mailbox.state.value.status == MailboxStatus.UNLOCKED && !deps.mailbox.state.value.hasPassphrase) settingPassword = true
        onUnlockDone()
    }
    if (unlocking) {
        MailboxUnlockSheet(state, stringResource(R.string.kernel_mailboxEncryption_unlock_title), onUnlockDone, passphrase, passkey)
    }
    if (clearing) {
        var failed by remember { mutableStateOf<Int?>(null) }
        val activity = LocalContext.current.activity()
        val rpId = remember(deps) { runCatching { URI(deps.workspace.server.origin).host }.getOrNull().orEmpty() }
        fun report(outcome: AlarmClearOutcome) {
            when (outcome) {
                AlarmClearOutcome.CLEARED -> onClearDone()
                AlarmClearOutcome.REFUSED -> failed = R.string.kernel_mailboxAlarmClear_err_refused
                AlarmClearOutcome.NOT_RECORDED -> failed = R.string.kernel_mailboxAlarmClear_err_notRecorded
            }
        }
        MailboxUnlockSheet(
            state = state,
            title = stringResource(R.string.kernel_mailboxAlarmClear_title),
            onDismiss = onClearDone,
            onPassphrase = { option, secret -> scope.launch { report(deps.mailbox.clearAlarm(option) { secret }) } },
            onPasskey = { option ->
                scope.launch {
                    val key = activity?.let { MailboxPasskey(it, rpId) }
                    report(deps.mailbox.clearAlarm(option) { blob -> key?.prfSecret(blob) ?: error("no activity") })
                }
            },
            intro = stringResource(if (state.hasPassphrase) R.string.kernel_mailboxAlarmClear_passwordHint else R.string.kernel_mailboxAlarmClear_passkeyHint),
            extra = { MailboxAlarmDetails(state.findings, failed) },
        )
    }
}

/** The mail routes (Work tab): the list, one conversation, the composer. */
fun NavGraphBuilder.mailGraph(nav: NavController, deps: () -> MailDeps, offline: () -> Boolean) {
    composable<MailRoute> { MailPane(nav, deps(), offline, selected = null) }
    composable<MailConversationRoute> { e -> MailPane(nav, deps(), offline, selected = e.toRoute<MailConversationRoute>().conversationId) }
    composable<MailComposeRoute> { e ->
        val d = deps()
        val route = e.toRoute<MailComposeRoute>()
        val context = LocalContext.current
        val scope = rememberCoroutineScope()
        val model = remember(route) {
            d.composer(route) { conversationId ->
                d.list.reload()
                scope.launch {
                    d.closeComposer()
                    nav.popBackStack()
                    // A replayed send (its first answer was lost) names no conversation: the list shows it.
                    if (conversationId != null && (route.mode == ComposeMode.NEW || route.mode == ComposeMode.FORWARD)) nav.navigate(MailConversationRoute(conversationId))
                }
            }
        }
        val state by model.state.collectAsStateWithLifecycle()
        val attach = rememberAttachLaunchers(
            onPicked = { uri ->
                scope.launch {
                    when (val picked = AttachmentFiles.read(context, uri)) {
                        is AttachmentFiles.Picked.File -> model.attach(picked.file)
                        else -> Unit
                    }
                }
            },
            onCameraShot = { file ->
                scope.launch {
                    val bytes = withContext(Dispatchers.IO) { file.readBytes().also { file.delete() } }
                    model.attach(sh.liaison.mobile.threads.PickedFile(file.name, "image/jpeg", bytes))
                }
            },
        )
        MailComposeScreen(
            state = state,
            offline = offline(),
            actions = MailComposeActions(
                onClose = {
                    d.closeComposer()
                    nav.popBackStack()
                },
                onAccount = model::setAccount,
                onTo = model::setTo,
                onCc = model::setCc,
                onBcc = model::setBcc,
                onSubject = model::setSubject,
                onBody = model::setBody,
                onAttach = attach.files,
                onRemove = model::remove,
                onSend = model::send,
                onSendAgain = model::sendAgain,
            ),
        )
    }
}

/** The list and the open conversation: side by side on wide windows, one at a time on phones. */
@Composable
private fun MailPane(nav: NavController, d: MailDeps, offline: () -> Boolean, selected: String?) {
    ListDetail(
        selected = selected,
        list = {
            MailListHost(nav, d, offline, onOpen = { id ->
                nav.navigate(MailConversationRoute(id)) { if (selected != null) popUpTo<MailRoute>() }
            })
        },
        detail = { listBeside -> MailConversationHost(nav, d, selected!!, offline, showBack = !listBeside) },
    )
}

@Composable
private fun MailListHost(nav: NavController, d: MailDeps, offline: () -> Boolean, onOpen: (String) -> Unit) {
    val state by d.list.state.collectAsStateWithLifecycle()
    val mailbox by d.mailbox.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var unlocking by rememberSaveable { mutableStateOf(false) }
    var clearing by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(Unit) { d.list.open() }
    MailListScreen(
        state = state,
        mailbox = mailbox,
        offline = offline(),
        actions = MailListActions(
            onBack = { nav.popBackStack() },
            onOpen = onOpen,
            onFolder = d.list::setFolder,
            onSearch = d.list::search,
            onRefresh = d.list::refresh,
            onLoadMore = d.list::loadMore,
            onCompose = { nav.navigate(MailComposeRoute()) },
            onStar = d.list::star,
            onUnlock = { unlocking = true },
            onLock = { scope.launch { d.mailbox.lock() } },
            onAlarm = { clearing = true },
            onDismissNotice = d.list::clearNotice,
        ),
    )
    MailboxSheets(d, unlocking, { unlocking = false }, clearing, { clearing = false })
}

@Composable
private fun MailConversationHost(nav: NavController, d: MailDeps, conversationId: String, offline: () -> Boolean, showBack: Boolean) {
    val model = remember(conversationId) { d.conversation(conversationId) }
    val state by model.state.collectAsStateWithLifecycle()
    val mailbox by d.mailbox.state.collectAsStateWithLifecycle()
    val list by d.list.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var unlocking by rememberSaveable { mutableStateOf(false) }
    var clearing by rememberSaveable { mutableStateOf(false) }
    var saving by remember { mutableStateOf<MailAttachment?>(null) }
    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { uri ->
        val attachment = saving
        saving = null
        if (uri != null && attachment != null) {
            // The person chose where the file goes: the bytes are written there, nowhere else.
            model.attachment(attachment) { bytes ->
                withContext(Dispatchers.IO) { context.contentResolver.openOutputStream(uri)?.use { it.write(bytes) } ?: error("not writable") }
            }
        }
    }
    LaunchedEffect(model) {
        if (d.list.state.value.accounts.isEmpty()) d.list.open()
        model.open()
    }
    LaunchedEffect(state.closed) { if (state.closed && !nav.popBackStack()) nav.navigate(MailRoute) }
    MailConversationScreen(
        state = state,
        mailbox = mailbox,
        permissions = list.permissions.takeIf { it != MailPermissions.NONE } ?: MailPermissions(read = true),
        offline = offline(),
        actions = MailConversationActions(
            onBack = ({ if (!nav.popBackStack()) nav.navigate(MailRoute) }).takeIf { showBack },
            onRetry = model::open,
            onOlder = model::loadOlder,
            onReply = { m, all -> nav.navigate(MailComposeRoute(if (all) ComposeMode.REPLY_ALL else ComposeMode.REPLY, conversationId, m.id)) },
            onForward = { m -> nav.navigate(MailComposeRoute(ComposeMode.FORWARD, conversationId, m.id)) },
            onArchive = model::archive,
            onTrash = model::trash,
            onRestore = model::restore,
            onStar = model::star,
            onUnread = {
                model.markRead(false)
                nav.popBackStack()
            },
            onShowImages = model::showImages,
            onAlwaysImages = model::alwaysShowImages,
            onAttachment = { a ->
                saving = a
                save.launch(a.filename)
            },
            onUnlock = { unlocking = true },
            onLock = { scope.launch { d.mailbox.lock() } },
            onAlarm = { clearing = true },
            onDismissNotice = model::clearNotice,
        ),
        resources = model.resources,
    )
    MailboxSheets(d, unlocking, { unlocking = false }, clearing, { clearing = false })
}
