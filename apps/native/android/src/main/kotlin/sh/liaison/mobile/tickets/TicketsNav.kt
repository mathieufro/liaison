// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.tickets

import android.content.Context
import android.content.Intent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.contract.ListApprovalsDataItem
import sh.liaison.core.tickets.TicketAttachment
import sh.liaison.core.tickets.TicketChange
import sh.liaison.core.tickets.TicketsClient
import sh.liaison.mobile.R
import sh.liaison.mobile.ui.ListDetail
import sh.liaison.mobile.agent.ApprovalItemCard
import sh.liaison.mobile.agent.LocalAgentDesk
import sh.liaison.mobile.agent.LocalEditApproval
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.shell.TicketRoute
import sh.liaison.mobile.shell.TicketsRoute
import sh.liaison.mobile.threads.AttachmentFiles
import sh.liaison.mobile.threads.AttachmentStore
import sh.liaison.mobile.threads.DownloadedFile
import sh.liaison.mobile.threads.PickedFile
import sh.liaison.mobile.threads.ThreadFiles
import sh.liaison.mobile.threads.UrlConnectionTransport
import sh.liaison.mobile.threads.rememberAttachLaunchers

/** The `tickets:reply` approvals waiting on the person, by ticket (the agent drafts: "Draft ready"). */
fun draftsByTicket(approvals: List<ListApprovalsDataItem>?): Map<String, ListApprovalsDataItem> =
    approvals.orEmpty()
        .filter { it.toolName == "tickets:reply" }
        .mapNotNull { a -> (a.currentPayload["ticketId"] as? JsonPrimitive)?.contentOrNull?.let { it to a } }
        .toMap()

/**
 * The tickets screens of one workspace: one client, the inbox model, the open tickets'
 * models (at most [OPEN_TICKETS]), the realtime frames fanned out to them.
 */
class TicketsDeps(val workspace: WorkspaceModel, private val scope: CoroutineScope, private val offline: () -> Boolean) {
    val client = TicketsClient(workspace.connection.api)
    val files = ThreadFiles(workspace.connection, UrlConnectionTransport)
    private val cache = workspace.connection.cache?.let { c -> TicketsCache(c, { workspace.connection.sessionScope.value }) }
    val inbox = TicketsModel(client, scope, offline, cache, onError = workspace::handle)
    private val open = LinkedHashMap<String, TicketModel>()

    private val staging = object : TicketFileStaging {
        override suspend fun session(ticketId: String): String = files.createSessionFor("tickets", "ticket", ticketId)

        override suspend fun upload(sessionId: String, file: PickedFile, ordinal: Long, onProgress: (Float) -> Unit): String =
            files.upload(sessionId, file, ordinal, onProgress).id

        override suspend fun remove(fileId: String) {
            files.delete(fileId)
        }
    }

    fun ticket(id: String): TicketModel = synchronized(open) {
        val model = open.remove(id) ?: TicketModel(id, client, scope, offline, staging, cache, onError = workspace::handle)
        open[id] = model
        while (open.size > OPEN_TICKETS) open.remove(open.keys.first())
        model
    }

    fun onChange(change: TicketChange) {
        inbox.onChange(change)
        synchronized(open) { open.values.toList() }.forEach { it.onChange(change) }
    }

    /** Members to assign to, matching [query] (name or email) when given. */
    suspend fun members(query: String? = null): Members? = try {
        Members.load(query) { q, limit -> workspace.connection.api.listMembers(q = q, limit = limit).let { r -> r.data.map { Assignee(it.id, it.name) } to (r.meta?.total ?: r.data.size.toLong()) } }
    } catch (e: kotlin.coroutines.cancellation.CancellationException) {
        throw e
    } catch (_: sh.liaison.core.api.ApiError) {
        null
    }

    /** "Find a person": the members matching what is typed, a moment after the last key. */
    fun searchMembers(scope: CoroutineScope, job: kotlinx.coroutines.Job?, query: String, set: (Members?) -> Unit): kotlinx.coroutines.Job =
        scope.launch {
            job?.cancel()
            kotlinx.coroutines.delay(300)
            members(query)?.let(set)
        }

    companion object {
        const val OPEN_TICKETS: Int = 3
    }
}

@Composable
fun rememberTicketsDeps(workspace: WorkspaceModel, offline: () -> Boolean): TicketsDeps {
    val scope = rememberCoroutineScope()
    val deps = remember(workspace) { TicketsDeps(workspace, scope, offline) }
    val session by workspace.realtime.collectAsStateWithLifecycle()
    LaunchedEffect(session) {
        session?.events?.collect { event -> TicketChange.of(event)?.let(deps::onChange) }
    }
    val desk = LocalAgentDesk.current
    if (desk != null) {
        val approvals by desk.approvals.state.collectAsStateWithLifecycle()
        LaunchedEffect(approvals.approvals) { deps.inbox.setDrafts(draftsByTicket(approvals.approvals).keys) }
    }
    return deps
}

/** The Tickets routes: the inbox and one ticket (Work tab). */
fun NavGraphBuilder.ticketsGraph(nav: NavController, deps: () -> TicketsDeps, offline: () -> Boolean) {
    composable<TicketsRoute> { TicketsPane(nav, deps(), offline, selected = null) }
    composable<TicketRoute> { e -> TicketsPane(nav, deps(), offline, selected = e.toRoute<TicketRoute>().ticketId) }
}

/** The inbox and the open ticket: side by side on wide windows, one at a time on phones. */
@Composable
private fun TicketsPane(nav: NavController, deps: TicketsDeps, offline: () -> Boolean, selected: String?) {
    ListDetail(
        selected = selected,
        list = {
            TicketsInboxHost(nav, deps, offline(), onOpen = { id ->
                nav.navigate(TicketRoute(id)) { if (selected != null) popUpTo<TicketsRoute>() }
            })
        },
        detail = { listBeside ->
            TicketHost(deps, selected!!, offline, showBack = !listBeside, onBack = {
                if (!nav.popBackStack()) nav.navigate(TicketsRoute)
            })
        },
    )
}

@Composable
private fun TicketsInboxHost(nav: NavController, deps: TicketsDeps, offline: Boolean, onOpen: (String) -> Unit) {
    val state by deps.inbox.state.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { deps.inbox.open() }
    var sheet by rememberSaveable { mutableStateOf<String?>(null) }
    var targets by rememberSaveable { mutableStateOf<List<String>>(emptyList()) }
    var members by remember { mutableStateOf<Members?>(null) }
    var memberSearch by remember { mutableStateOf<kotlinx.coroutines.Job?>(null) }
    val scope = rememberCoroutineScope()
    val me = deps.workspace.profile.collectAsStateWithLifecycle().value?.userId
    fun openSheet(kind: String, ids: Collection<String>) {
        targets = ids.toList()
        sheet = kind
        if (kind == "assign" && members == null) scope.launch { members = deps.members() }
    }
    TicketsInboxScreen(
        state = state,
        offline = offline,
        actions = TicketsInboxActions(
            onBack = { nav.popBackStack() },
            onOpen = onOpen,
            onView = deps.inbox::selectView,
            onInbox = deps.inbox::selectInbox,
            onType = deps.inbox::type,
            onRefresh = deps.inbox::reload,
            onLoadMore = deps.inbox::loadMore,
            onNew = { nav.navigate(sh.liaison.mobile.shell.NewTicketRoute) },
            onSelect = deps.inbox::startSelecting,
            onDone = deps.inbox::stopSelecting,
            onToggle = deps.inbox::toggle,
            onAssign = { openSheet("assign", it) },
            onClose = { openSheet("close", it) },
            onPriority = { openSheet("priority", it) },
            onMove = { openSheet("move", it) },
            onMerge = { openSheet("merge", it) },
            onAudience = { openSheet("audience", it) },
            onDismissNotice = deps.inbox::clearNotice,
        ),
    )
    sheet?.let { kind ->
        BulkSheet(kind, targets, state, members, me, deps, onSearch = { q -> memberSearch = deps.searchMembers(scope, memberSearch, q) { members = it } }, onClose = { sheet = null })
    }
}

@Composable
private fun TicketHost(deps: TicketsDeps, ticketId: String, offline: () -> Boolean, showBack: Boolean, onBack: () -> Unit) {
    val model = remember(ticketId) { deps.ticket(ticketId) }
    val state by model.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val offlineNow by rememberUpdatedState(offline)
    LaunchedEffect(model) { model.open() }
    LaunchedEffect(state.closedOut) { if (state.closedOut) onBack() }
    var composing by rememberSaveable { mutableStateOf(false) }
    var more by rememberSaveable { mutableStateOf(false) }
    var members by remember { mutableStateOf<Members?>(null) }
    var memberSearch by remember { mutableStateOf<kotlinx.coroutines.Job?>(null) }
    val me = deps.workspace.profile.collectAsStateWithLifecycle().value?.userId
    val desk = LocalAgentDesk.current
    val edit = LocalEditApproval.current
    val approvals = desk?.approvals?.state?.collectAsStateWithLifecycle()?.value
    val draft = draftsByTicket(approvals?.approvals)[ticketId]
    val launchers = rememberAttachLaunchers(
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
                model.attach(PickedFile(file.name, "image/jpeg", bytes))
            }
        },
    )
    // Save to device: the person picks the place in the system's save dialog (no storage permission).
    var saving by remember { mutableStateOf<TicketAttachment?>(null) }
    val saver = androidx.activity.compose.rememberLauncherForActivityResult(sh.liaison.mobile.shared.SaveDocument()) { uri ->
        val a = saving
        saving = null
        if (uri != null && a != null) {
            scope.launch {
                withFile(context, deps, me, a) { f, _ ->
                    withContext(Dispatchers.IO) { runCatching { context.contentResolver.openOutputStream(uri)?.use { it.write(f.bytes) } != null }.getOrDefault(false) }
                }
            }
        }
    }
    val fileActions = TicketFileActions(
        open = { a -> scope.launch { withFile(context, deps, me, a) { f, target -> AttachmentFiles.open(context, target, f) } } },
        share = { a -> scope.launch { withFile(context, deps, me, a) { f, target -> shareFile(context, target, f) } } },
        save = { a ->
            saving = a
            saver.launch(sh.liaison.mobile.shared.SaveDocument.Request(a.filename, a.mimeType))
        },
        print = { a -> scope.launch { withFile(context, deps, me, a) { f, target -> TicketPrint.print(context, target, f) } } },
    )
    TicketScreen(
        state = state,
        offline = offlineNow(),
        myUserId = me,
        draft = draft,
        actions = TicketActions(
            onBack = onBack.takeIf { showBack },
            onRetry = model::retry,
            onOlder = model::loadOlder,
            onCompose = { mode ->
                model.setMode(mode)
                composing = true
            },
            onSummary = model::summary,
            onMore = {
                more = true
                model.loadPickers()
                if (members == null) scope.launch { members = deps.members() }
            },
            onEditNote = { m, text -> model.act("editNote:${m.id}|$text") { c, k -> c.editNote(ticketId, m.id, text, k) } },
            onDeleteNote = { m -> model.act("deleteNote:${m.id}") { c, k -> c.deleteNote(ticketId, m.id, k) } },
            onShowQuoted = { m -> model.showQuoted(m.id) },
            onDismissNotice = model::clearNotice,
            files = fileActions,
            draftCard = if (desk == null) null else { item ->
                ApprovalItemCard(
                    item = item,
                    onApprove = { desk.approvals.approve(item, null) },
                    onDeny = { reason -> desk.approvals.deny(item, reason, null) },
                    onEdit = edit?.let { e -> { e(item.id) } },
                )
            },
        ),
    )
    if (composing) {
        ComposerSheet(
            state,
            ComposerActions(
                onText = model::setText,
                onMode = model::setMode,
                onAddCc = model::addCc,
                onRemoveCc = model::removeCc,
                onTemplates = model::loadTemplates,
                onTemplate = model::insertTemplate,
                onCamera = launchers.camera,
                onPhotos = launchers.photos,
                onFiles = launchers.files,
                onRemoveFile = model::removeFile,
                onSend = {
                    model.send()?.invokeOnCompletion {
                        if (model.state.value.composer.error == null) composing = false
                    }
                },
                onClose = { composing = false },
                assist = { v, o -> sh.liaison.mobile.assist.ComposerAssist(deps.workspace, v, o) },
            ),
        )
    }
    if (more) {
        TicketMoreSheet(
            state = state,
            members = members,
            myUserId = me,
            actions = MoreActions(
                run = { name, optimistic, action -> model.act(name, optimistic, action) },
                onShare = {
                    val link = deps.workspace.server.origin + "/tickets/" + ticketId
                    context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link), null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                },
                onLoadPickers = model::loadPickers,
                onLoadMailAccounts = model::loadMailAccounts,
                onSearchMembers = { q -> memberSearch = deps.searchMembers(scope, memberSearch, q) { members = it } },
                onClose = { more = false },
            ),
        )
    }
}

/** Downloads [a] into the person's attachment folder of this server, then runs [use]. */
private suspend fun withFile(context: Context, deps: TicketsDeps, me: String?, a: TicketAttachment, use: suspend (DownloadedFile, File) -> Boolean) {
    val user = me ?: return
    val file = runCatching { deps.files.download(a.id) }.getOrNull() ?: return
    val target = AttachmentStore.of(context).target(deps.workspace.server.origin, user, a.id, file.name)
    use(file, target)
}

/** Shares a downloaded file out through the system share sheet (a content URI, read permission only). */
private suspend fun shareFile(context: Context, target: File, file: DownloadedFile): Boolean {
    val written = withContext(Dispatchers.IO) { runCatching { target.parentFile?.mkdirs(); target.writeBytes(file.bytes) }.isSuccess }
    if (!written) return false
    val uri = FileProvider.getUriForFile(context, AttachmentFiles.authority(context), target)
    val send = Intent(Intent.ACTION_SEND).setType(file.mimeType).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    context.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    return true
}

/** The inbox's swipe and bulk actions: a page of choices, then one call per ticket. */
@Composable
private fun BulkSheet(kind: String, ids: List<String>, state: TicketsInboxState, members: Members?, me: String?, deps: TicketsDeps, onSearch: (String) -> Unit, onClose: () -> Unit) {
    val inbox = deps.inbox
    sh.liaison.mobile.designsystem.LiaisonBottomSheet(onDismissRequest = onClose, modifier = Modifier.testTag("tickets.bulkSheet.$kind")) {
        val row = @Composable { label: String, id: String, onClick: () -> Unit ->
            androidx.compose.material3.ListItem(
                headlineContent = { androidx.compose.material3.Text(label) },
                modifier = Modifier.fillMaxWidth().testTag("tickets.bulkSheet.$kind.$id").clickable {
                    onClick()
                    onClose()
                },
            )
        }
        when (kind) {
            "assign" -> {
                if (me != null) row(androidx.compose.ui.res.stringResource(R.string.kernel_ticketAssignToMe), "me") { inbox.act("assign|$me", ids) { t, id, k -> t.assign(id, me, k) } }
                row(androidx.compose.ui.res.stringResource(R.string.kernel_ticketUnassign), "none") { inbox.act("assign|", ids) { t, id, k -> t.assign(id, null, k) } }
                MemberSearch(members, onSearch, "tickets.bulkSheet.$kind")
                for (m in members?.items.orEmpty().filter { it.id != me }) row(m.name, m.id) { inbox.act("assign|${m.id}", ids) { t, id, k -> t.assign(id, m.id, k) } }
            }
            "close" -> for (r in sh.liaison.core.tickets.Ticket.CLOSE_REASONS) {
                row(closeReasonLabel(r), r) { inbox.act("close|$r", ids) { t, id, k -> t.close(id, r, k) } }
            }
            "priority" -> for (p in sh.liaison.core.tickets.Ticket.PRIORITIES) row(priorityLabel(p), p) { inbox.act("priority|$p", ids) { t, id, k -> t.setPriority(id, p, k) } }
            "audience" -> {
                for (a in TicketsClient.AUDIENCES) row(audienceLabel(a), a) { inbox.act("audience|$a", ids) { t, id, k -> t.setAudience(id, a, k) } }
                row(androidx.compose.ui.res.stringResource(R.string.native_tickets_clearAudience), "none") { inbox.act("audience|", ids) { t, id, k -> t.setAudience(id, null, k) } }
            }
            "move" -> for (i in state.inboxes) row(i.name, i.id) { inbox.act("move|${i.id}", ids) { t, id, k -> t.moveToInbox(id, i.id, k) } }
            "merge" -> for (id in ids) {
                val handle = state.rows.orEmpty().firstOrNull { it.id == id }?.let { "#" + it.handle + " · " + it.subject } ?: id
                row(handle, id) { inbox.mergeSelected(id) }
            }
        }
    }
}
