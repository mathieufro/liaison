// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.dashboards

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.navigation.NavDestination
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import sh.liaison.core.dashboards.DashboardChange
import sh.liaison.core.dashboards.DashboardTime
import sh.liaison.core.dashboards.DrillTarget
import sh.liaison.core.dashboards.OpenDashboard
import sh.liaison.core.dashboards.RecordLink
import sh.liaison.core.routing.Router
import sh.liaison.core.sharing.ShareResource
import sh.liaison.core.sharing.SharingClient
import sh.liaison.mobile.R
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.designsystem.Toast
import sh.liaison.mobile.shared.ShareSheet
import sh.liaison.mobile.shared.ShareSheetActions
import sh.liaison.mobile.shared.ShareSheetModel
import sh.liaison.mobile.threads.AttachmentFiles
import sh.liaison.mobile.threads.AttachmentStore
import sh.liaison.mobile.threads.DownloadedFile

// Typed routes of the dashboards screens (all under the Work tab).

@Serializable data object DashboardsRoute

@Serializable data object NewTableRoute

@Serializable data class DashboardRoute(val dashboardId: String, val rangeQuery: String? = null)

@Serializable data class DashboardTableRoute(val tableId: String)

@Serializable data class DrillRoute(
    val dashboardId: String,
    val blockId: String,
    val title: String,
    val category: String? = null,
    val series: String? = null,
    val layer: String? = null,
    val row: Int? = null,
)

@Serializable data class VersionsRoute(val dashboardId: String, val canEdit: Boolean)

fun isDashboardsDestination(d: NavDestination): Boolean =
    d.hasRoute(DashboardsRoute::class) || d.hasRoute(NewTableRoute::class) || d.hasRoute(DashboardRoute::class) ||
        d.hasRoute(DashboardTableRoute::class) || d.hasRoute(DrillRoute::class) || d.hasRoute(VersionsRoute::class)

/** The dashboards open in this process, for the drill screen (the range and filters shown). */
private object OpenDashboards {
    val byId = ConcurrentHashMap<String, OpenDashboard>()
}

/** The dashboards screens, for [workspace]. [openLink] routes a record a row links to. */
fun NavGraphBuilder.dashboardsGraph(
    nav: NavController,
    workspace: WorkspaceModel,
    offline: () -> Boolean,
    onAskAgent: () -> Unit,
    openRecord: (RecordLink) -> Unit,
) {
    fun open(link: RecordLink) = openRecord(link)
    composable<DashboardsRoute> {
        val scope = rememberCoroutineScope()
        val deps = remember(workspace) { DashboardsDeps.of(workspace) }
        val model = remember(workspace) { IndexModel(deps, scope, offline) }
        LaunchedEffect(model) { model.start() }
        Realtime(workspace) { model.onChange(it) }
        val state by model.state.collectAsStateWithLifecycle()
        DashboardsIndexScreen(
            state,
            offline(),
            IndexActions(
                onBack = { nav.popBackStack() },
                onRetry = model::retry,
                onQuery = model::setQuery,
                onOpenDashboard = { nav.navigate(DashboardRoute(it)) },
                onOpenTable = { nav.navigate(DashboardTableRoute(it)) },
                onNewTable = { nav.navigate(NewTableRoute) },
                onAskAgent = onAskAgent,
            ),
        )
    }
    composable<NewTableRoute> {
        val scope = rememberCoroutineScope()
        val model = remember(workspace) { IndexModel(DashboardsDeps.of(workspace), scope, offline) }
        val state by model.state.collectAsStateWithLifecycle()
        Noticed { notify ->
            NewTableScreen(state, offline(), onBack = { nav.popBackStack() }) { name ->
                model.createTable(name, onDone = { t -> nav.navigate(DashboardTableRoute(t.id)) { popUpTo<NewTableRoute> { inclusive = true } } }, notify = notify)
            }
        }
    }
    composable<DashboardRoute> { e ->
        val route = e.toRoute<DashboardRoute>()
        val scope = rememberCoroutineScope()
        val context = LocalContext.current
        val profile by workspace.profile.collectAsStateWithLifecycle()
        Noticed { notify ->
            val deps = remember(workspace) { DashboardsDeps.of(workspace) }
            val link = remember(route.rangeQuery) { route.rangeQuery?.let { DashboardTime.linkChoice(it) } ?: sh.liaison.core.dashboards.LinkChoice() }
            val model = remember(route.dashboardId) { DashboardModel(deps, route.dashboardId, link, scope, offline, notify) }
            LaunchedEffect(model) { model.start() }
            Realtime(workspace) { model.onChange(it) }
            val state by model.state.collectAsStateWithLifecycle()
            state.open.value?.let { OpenDashboards.byId[route.dashboardId] = it }
            var sharing by remember { mutableStateOf(false) }
            var sendRegularly by remember { mutableStateOf(false) }
            var file by remember { mutableStateOf<java.io.File?>(null) }
            var fileMime by remember { mutableStateOf("application/pdf") }
            fun export(kind: ExportKind, blockId: String?) {
                scope.launch {
                    val answer = model.export(kind, blockId) ?: return@launch
                    val me = profile?.userId ?: return@launch notify(DashNotice.ExportFailed)
                    val name = if (kind == ExportKind.PDF) "${state.open.value?.view?.title ?: "dashboard"}.pdf" else "$blockId.csv"
                    // The file stays in this user's folder (wiped at sign-out with the other downloads).
                    val target = AttachmentStore.of(context).target(workspace.server.origin, me, "dash-${route.dashboardId}-${blockId ?: "pdf"}-${kind.name}", name)
                    val ok = runCatching { target.parentFile?.mkdirs(); target.writeBytes(answer.bytes) }.isSuccess
                    if (!ok) return@launch notify(DashNotice.ExportFailed)
                    fileMime = if (kind == ExportKind.PDF) "application/pdf" else "text/csv"
                    file = target
                }
            }
            DashboardScreen(
                state,
                offline(),
                DashboardActions(
                    onBack = { nav.popBackStack() },
                    onRetry = model::retry,
                    onChoice = model::setChoice,
                    onResetRange = model::resetRange,
                    onFilters = model::setFilters,
                    filterOptions = { id, q -> model.filterOptions(id, q) },
                    blocks = BlockActions(
                        onDrill = { blockId, t ->
                            val title = state.open.value?.blocks?.firstOrNull { it.id == blockId }?.title.orEmpty()
                            nav.navigate(DrillRoute(route.dashboardId, blockId, title, t.category, t.series, t.layer, t.row))
                        },
                        onRefresh = model::refreshBlock,
                        onExport = { blockId, rows -> export(if (rows) ExportKind.ROWS else ExportKind.DATA, blockId) },
                        onOpenLink = ::open,
                    ),
                    onRefreshAll = model::refreshAll,
                    onShare = { if (offline()) notify(DashNotice.Offline) else sharing = true },
                    onPdf = { export(ExportKind.PDF, null) },
                    onDuplicate = { model.duplicate { id -> nav.navigate(DashboardRoute(id)) } },
                    onHistory = { nav.navigate(VersionsRoute(route.dashboardId, state.open.value?.view?.canEdit == true)) },
                    onSendRegularly = { sendRegularly = true },
                    onDelete = { model.delete { nav.popBackStack() } },
                    editableTable = { tableId, columns, stale -> EmbeddedTable(workspace, tableId, columns, stale, offline, notify) },
                ),
            )
            if (sharing) {
                ResourceShare(workspace, ShareResource.DASHBOARD, route.dashboardId, stringResource(R.string.kernel_dashboards_sharing_title, state.open.value?.view?.title.orEmpty()), offline, "/dashboard/${route.dashboardId}") { sharing = false }
            }
            if (sendRegularly) SendRegularlySheet(state.open.value?.view?.title.orEmpty(), onDismiss = { sendRegularly = false }, onAskAgent = { sendRegularly = false; onAskAgent() })
            file?.let { f ->
                ExportedSheet(f.name, onOpen = {
                    scope.launch { if (!AttachmentFiles.open(context, f, DownloadedFile(f.name, fileMime, f.readBytes()))) notify(DashNotice.OpenFailed) }
                }, onShare = { shareFile(context, f, fileMime) }, onDismiss = { file = null })
            }
        }
    }
    composable<DrillRoute> { e ->
        val route = e.toRoute<DrillRoute>()
        val scope = rememberCoroutineScope()
        val open = OpenDashboards.byId[route.dashboardId]
        if (open == null) {
            // The dashboard is no longer in this process (the app came back from the background): show it again.
            LaunchedEffect(route) { nav.popBackStack() }
            return@composable
        }
        val model = remember(route) { DrillModel(DashboardsDeps.of(workspace), open, route.blockId, DrillTarget(route.category, route.series, route.layer, route.row), scope) }
        LaunchedEffect(model) { model.load() }
        val state by model.state.collectAsStateWithLifecycle()
        DrillScreen(route.title, state, offline(), onBack = { nav.popBackStack() }, onRetry = { model.load() }, onPrevious = model::previous, onNext = model::next, onOpen = ::open)
    }
    composable<VersionsRoute> { e ->
        val route = e.toRoute<VersionsRoute>()
        val scope = rememberCoroutineScope()
        val deps = remember(workspace) { DashboardsDeps.of(workspace) }
        val model = remember(route.dashboardId) { HistoryModel(deps, route.dashboardId, scope) }
        LaunchedEffect(model) { model.load() }
        val state by model.state.collectAsStateWithLifecycle()
        VersionsScreen(state, route.canEdit, offline(), onBack = { nav.popBackStack() }, onRetry = model::load, onToggle = model::toggle, blocksOf = deps.client::versionBlocks)
    }
    composable<DashboardTableRoute> { e ->
        val route = e.toRoute<DashboardTableRoute>()
        Noticed { notify ->
            var sharing by remember { mutableStateOf(false) }
            val holder = rememberTable(workspace, route.tableId, offline, notify)
            val state by holder.model.state.collectAsStateWithLifecycle()
            TableScreen(state, offline(), holder.actions(onBack = { nav.popBackStack() }, onShare = { if (offline()) notify(DashNotice.Offline) else sharing = true }, onDeleted = { nav.popBackStack() }))
            if (sharing) {
                ResourceShare(workspace, ShareResource.DASHBOARD_TABLE, route.tableId, stringResource(R.string.kernel_dashboards_tables_sharingTitle, state.table.value?.name.orEmpty()), offline, "/dashboard-table/${route.tableId}") { sharing = false }
            }
        }
    }
}

/** A table's model and its member directory, for the table screen and an editable block. */
internal class TableHolder(val model: TableModel, private val people: () -> List<Pair<String, String>>) {
    fun actions(onBack: () -> Unit, onShare: () -> Unit, onDeleted: () -> Unit) = TableActions(
        onBack = onBack,
        onRetry = model::retry,
        onSearch = model::search,
        onNext = model::next,
        onPrevious = model::previous,
        onSort = model::sortBy,
        onCell = model::setCell,
        onAddRow = model::addRow,
        onDeleteRow = model::deleteRow,
        onHistory = model::loadChanges,
        onUndo = model::undo,
        onRename = { model.updateSettings(name = it) },
        onApproval = { model.updateSettings(agentApproval = it) },
        onShare = onShare,
        onDelete = { model.deleteTable(onDeleted) },
        onDismissNotice = model::dismissNotice,
        personName = { id -> people().firstOrNull { it.first == id }?.second },
        people = people,
        linkTargets = { c, q -> model.linkTargets(c, q) },
    )
}

@Composable
internal fun rememberTable(workspace: WorkspaceModel, tableId: String, offline: () -> Boolean, notify: (DashNotice) -> Unit): TableHolder {
    val scope = rememberCoroutineScope()
    val deps = remember(workspace) { DashboardsDeps.of(workspace) }
    val model = remember(tableId) { TableModel(deps, tableId, scope, offline, notify) }
    var people by remember { mutableStateOf(emptyList<Pair<String, String>>()) }
    LaunchedEffect(model) {
        model.start()
        people = runCatching { SharingClient(workspace.connection.api).members(ShareResource.DASHBOARD_TABLE).map { it.userId to it.name } }.getOrDefault(emptyList())
    }
    Realtime(workspace) { model.onChange(it) }
    return remember(model) { TableHolder(model) { people } }
}

/** An editable table block: the table's grid inside the dashboard. */
@Composable
private fun EmbeddedTable(workspace: WorkspaceModel, tableId: String, columns: List<String>?, staleAfterDays: Int?, offline: () -> Boolean, notify: (DashNotice) -> Unit) {
    val holder = rememberTable(workspace, tableId, offline, notify)
    val state by holder.model.state.collectAsStateWithLifecycle()
    val table = state.table.value
    when {
        table != null -> TableGrid(table, state, offline(), holder.actions({}, {}, {}), LocalDashClock.current(), columns, staleAfterDays, embedded = true)
        state.table.problem == DashProblem.GONE -> Text(stringResource(R.string.kernel_dashboards_tables_notFound))
        state.table.problem != null -> Text(stringResource(R.string.kernel_dashboards_tables_loadFailed))
        else -> SkeletonRows("dashboards.block.table.loading", 3)
    }
}

/** The shared share sheet over one dashboard or table (PUT replaces the sharing). */
@Composable
private fun ResourceShare(workspace: WorkspaceModel, resource: ShareResource, id: String, title: String, offline: () -> Boolean, path: String, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val model = remember(id) { ShareSheetModel(SharingClient(workspace.connection.api), resource, id, scope) }
    LaunchedEffect(model) { model.load() }
    val state by model.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.saved) { if (state.saved) onDismiss() }
    val profile by workspace.profile.collectAsStateWithLifecycle()
    ShareSheet(
        title,
        model.options,
        state,
        offline(),
        profile?.userId,
        ShareSheetActions(
            onEdit = model::edit,
            onDone = { model.save(offline()) },
            onCancel = onDismiss,
            onRetry = model::load,
            onCopyLink = { copy(context, workspace.server.origin + path) },
        ),
    )
}

/** A made file: Open (an app on the device) or Share (the system share sheet). */
@Composable
private fun ExportedSheet(name: String, onOpen: () -> Unit, onShare: () -> Unit, onDismiss: () -> Unit) {
    sh.liaison.mobile.designsystem.LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag("dashboards.file")) {
        androidx.compose.foundation.layout.Column(Modifier.padding(16.dp).padding(bottom = 16.dp), verticalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp)) {
            Text(name)
            sh.liaison.mobile.designsystem.SecondaryButton(stringResource(R.string.native_projects_open), onOpen, testTag = "dashboards.file.open")
            sh.liaison.mobile.designsystem.SecondaryButton(stringResource(R.string.native_projects_share), onShare, testTag = "dashboards.file.share")
        }
    }
}

@Composable
private fun Realtime(workspace: WorkspaceModel, onChange: (DashboardChange) -> Unit) {
    val session by workspace.realtime.collectAsStateWithLifecycle()
    val handler by rememberUpdatedState(onChange)
    LaunchedEffect(session) {
        session?.events?.collect { e -> DashboardChange.of(e)?.let(handler) }
    }
}

/** A screen with its one-line messages below it. */
@Composable
internal fun Noticed(content: @Composable (notify: (DashNotice) -> Unit) -> Unit) {
    var notice by remember { mutableStateOf<DashNotice?>(null) }
    Box(Modifier.fillMaxSize()) {
        content { notice = it }
        notice?.let { n ->
            LaunchedEffect(n) {
                delay(4_000)
                if (notice == n) notice = null
            }
            Toast(message = noticeText(n), onDismiss = { notice = null }, modifier = Modifier.align(Alignment.BottomCenter).padding(16.dp).testTag(DashTags.NOTICE))
        }
    }
}

@Composable
internal fun noticeText(n: DashNotice): String = when (n) {
    DashNotice.Offline -> stringResource(R.string.native_dashboards_offlineWrite)
    DashNotice.Failed -> stringResource(R.string.kernel_dashboards_tables_createFailed)
    DashNotice.DuplicateFailed -> stringResource(R.string.kernel_dashboards_duplicateFailed)
    DashNotice.ExportFailed -> stringResource(R.string.kernel_dashboards_exportFailed)
    DashNotice.OpenFailed -> stringResource(R.string.native_projects_openFailed)
    DashNotice.DeleteFailed -> stringResource(R.string.native_dashboards_deleteFailed)
    DashNotice.RateLimited -> stringResource(R.string.kernel_dashboards_blockRateLimited)
    DashNotice.Undone -> stringResource(R.string.native_dashboards_undone)
    is DashNotice.UndoRefused -> n.name?.let { stringResource(R.string.kernel_dashboards_tables_undoChangedSince, it) } ?: stringResource(R.string.kernel_dashboards_tables_undoChangedSinceAnon)
    DashNotice.UndoFailed -> stringResource(R.string.kernel_dashboards_tables_undoFailed)
    DashNotice.SettingsConflict -> stringResource(R.string.kernel_dashboards_tables_settingsConflict)
    DashNotice.SaveFailed -> stringResource(R.string.kernel_dashboards_tables_saveFailed)
    DashNotice.Pending -> stringResource(R.string.native_projects_pending)
}

private fun copy(context: Context, text: String) {
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
    clipboard.setPrimaryClip(ClipData.newPlainText(text, text))
}

private fun shareFile(context: Context, file: java.io.File, mime: String) {
    val uri = FileProvider.getUriForFile(context, AttachmentFiles.authority(context), file)
    val send = Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    context.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
}

/**
 * Where a record a row links to opens: an app's entity through the attention grammar, a web
 * path through the router on this workspace's host; anything the app has no screen for opens
 * on the web (Open in browser), never a dead end.
 */
fun recordDestination(link: RecordLink, origin: String): sh.liaison.core.routing.Destination? = when (link) {
    is RecordLink.Entity -> Router.parseCustomScheme("liaison://attention/${link.app}/${link.entityType}/${link.id}")
    is RecordLink.Path -> (Router.route(origin + link.href, sh.liaison.core.routing.RouterContext(sh.liaison.core.server.ServerOrigin.parse(origin))) as? sh.liaison.core.routing.RouteResult.Open)?.destination
}
