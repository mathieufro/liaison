// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import sh.liaison.mobile.ui.ListDetail
import androidx.compose.runtime.key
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
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import sh.liaison.core.projects.CivilDay
import sh.liaison.core.projects.ProjectCalendar
import sh.liaison.core.projects.ProjectChange
import sh.liaison.core.projects.TimesheetExport
import sh.liaison.core.projects.isPipeline
import sh.liaison.mobile.R
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.designsystem.Toast
import sh.liaison.mobile.shell.ThreadRoute
import sh.liaison.mobile.threads.AttachmentFiles
import sh.liaison.mobile.threads.AttachmentStore
import sh.liaison.mobile.threads.DownloadedFile
import sh.liaison.mobile.threads.ThreadsDeps

// Typed routes of the projects screens (all under the Work tab).

@Serializable data object ProjectsHomeRoute

@Serializable data object ArchivedProjectsRoute

@Serializable data object NewProjectRoute

@Serializable data class ProjectRoute(val projectId: String)

@Serializable data class NewTaskRoute(val projectId: String, val statusId: String? = null)

@Serializable data class TaskRoute(val taskId: String)

@Serializable data object CapacityRoute

@Serializable data class TimesheetRoute(val projectId: String)

@Serializable data class ReconcileRoute(val reconciliationId: String)

/** A project's settings: name, description, statuses, fields. */
@Serializable data class ProjectSettingsRoute(val projectId: String)

/** The routes of this graph, for the shell's tab selection. */
fun isProjectsRoute(route: Any?): Boolean =
    route is ProjectsHomeRoute || route is ArchivedProjectsRoute || route is NewProjectRoute || route is ProjectRoute ||
        route is NewTaskRoute || route is TaskRoute || route is CapacityRoute || route is TimesheetRoute || route is ReconcileRoute ||
        route is ProjectSettingsRoute || route is AutomationsRoute || route is NewAutomationRoute

/** Whether [d] is one of the projects screens (they live under the Work tab). */
fun isProjectsDestination(d: androidx.navigation.NavDestination): Boolean =
    d.hasRoute(ProjectsHomeRoute::class) || d.hasRoute(ArchivedProjectsRoute::class) || d.hasRoute(NewProjectRoute::class) ||
        d.hasRoute(ProjectRoute::class) || d.hasRoute(NewTaskRoute::class) || d.hasRoute(TaskRoute::class) ||
        d.hasRoute(CapacityRoute::class) || d.hasRoute(TimesheetRoute::class) || d.hasRoute(ReconcileRoute::class) ||
        d.hasRoute(ProjectSettingsRoute::class) || d.hasRoute(AutomationsRoute::class) || d.hasRoute(NewAutomationRoute::class)

/** The web path of a project (Copy link, Automations meanwhile on the web). */
fun projectPath(projectId: String) = "/projects/$projectId"

fun taskPath(taskId: String) = "/projects/tasks/$taskId"

/** The projects screens, for [workspace]. */
fun NavGraphBuilder.projectsGraph(nav: NavController, workspace: WorkspaceModel, threads: ThreadsDeps, offline: () -> Boolean) {
    automationsGraph(nav, workspace, offline) { row ->
        nav.navigate(sh.liaison.mobile.agents.RoutineRoute(row.ownerAgentId ?: "self", row.id))
    }
    composable<ProjectsHomeRoute> { ProjectsPane(nav, workspace, offline, selected = null) }
    composable<ArchivedProjectsRoute> {
        val scope = rememberCoroutineScope()
        val model = remember(workspace) { ProjectsHomeModel(ProjectsDeps.of(workspace), scope, offline) }
        LaunchedEffect(model) { model.loadArchived() }
        val state by model.state.collectAsStateWithLifecycle()
        ArchivedProjectsScreen(state.archived, offline(), onBack = { nav.popBackStack() }, onRetry = model::loadArchived, onOpen = { nav.navigate(ProjectRoute(it)) })
    }
    composable<NewProjectRoute> {
        val scope = rememberCoroutineScope()
        val model = remember(workspace) { ProjectsHomeModel(ProjectsDeps.of(workspace), scope, offline) }
        val state by model.state.collectAsStateWithLifecycle()
        Noticed { notify ->
            NewProjectScreen(offline(), state.creating, onBack = { nav.popBackStack() }) { name, description, time ->
                model.create(name, description, time, onDone = { p -> if (p != null) nav.navigate(ProjectRoute(p.id)) { popUpTo<NewProjectRoute> { inclusive = true } } }, onNotice = notify)
            }
        }
    }
    composable<ProjectRoute> { e -> ProjectsPane(nav, workspace, offline, selected = e.toRoute<ProjectRoute>().projectId) }
    composable<NewTaskRoute> { e ->
        val route = e.toRoute<NewTaskRoute>()
        val scope = rememberCoroutineScope()
        Noticed { notify ->
            val deps = remember(workspace) { ProjectsDeps.of(workspace) }
            val model = remember(route.projectId) { ProjectModel(deps, route.projectId, scope, offline, notify) }
            LaunchedEffect(model) { model.start() }
            val state by model.state.collectAsStateWithLifecycle()
            NewTaskScreen(state.board.value?.project?.isPipeline == true, offline(), state.busy, onBack = { nav.popBackStack() }) { title ->
                model.createTask(title, route.statusId) { task -> if (task != null) nav.navigate(TaskRoute(task.id)) { popUpTo<NewTaskRoute> { inclusive = true } } }
            }
        }
    }
    composable<TaskRoute> { e ->
        val route = e.toRoute<TaskRoute>()
        val scope = rememberCoroutineScope()
        val context = LocalContext.current
        val profile by workspace.profile.collectAsStateWithLifecycle()
        Noticed { notify ->
            val model = remember(route.taskId) { TaskModel(ProjectsDeps.of(workspace), route.taskId, scope, offline, notify) }
            LaunchedEffect(model) { model.start() }
            Realtime(workspace) { model.onChange(it) }
            val state by model.state.collectAsStateWithLifecycle()
            // Opened from a link or a push: back goes to the task's project, as on the web.
            val projectId = state.task.value?.project?.id
            val fromProject = nav.previousBackStackEntry?.destination?.hasRoute(ProjectRoute::class) == true
            val back = {
                if (projectId != null && !fromProject) {
                    nav.navigate(ProjectRoute(projectId)) { popUpTo<TaskRoute> { inclusive = true } }
                } else {
                    nav.popBackStack()
                }
                Unit
            }
            BackHandler(enabled = projectId != null && !fromProject) { back() }
            LaunchedEffect(state.deleted) { if (state.deleted) back() }
            TaskScreen(
                state,
                profile?.userId,
                offline(),
                TaskActions(
                    onBack = back,
                    onRetry = model::retry,
                    onOpenProject = { nav.navigate(ProjectRoute(it)) },
                    onEdit = model::edit,
                    onDelete = model::delete,
                    onDiscussion = { nav.navigate(ThreadRoute(it)) },
                    onCopyKey = { key ->
                        copy(context, key)
                        notify(ProjectNotice.KeyCopied(key))
                    },
                    onCopyLink = {
                        copy(context, workspace.server.origin + taskPath(route.taskId))
                        notify(ProjectNotice.LinkCopied)
                    },
                    onAddItem = model::addChecklistItem,
                    onSetState = model::setState,
                    onRemoveItem = model::removeChecklistItem,
                    onSetField = model::setField,
                ),
            )
        }
    }
    composable<ProjectSettingsRoute> { e ->
        val route = e.toRoute<ProjectSettingsRoute>()
        val scope = rememberCoroutineScope()
        val deps = remember(workspace) { ProjectsDeps.of(workspace) }
        val model = remember(route.projectId) {
            ProjectSettingsModel(sh.liaison.core.projects.ProjectSettingsClient(workspace.connection.api), route.projectId, scope, offline)
        }
        var canWrite by remember { mutableStateOf(false) }
        LaunchedEffect(model) {
            model.load()
            canWrite = runCatching { deps.client.permissions().projectsWrite }.getOrDefault(false)
        }
        val state by model.state.collectAsStateWithLifecycle()
        LaunchedEffect(state.saved) { if (state.saved) nav.popBackStack() }
        ProjectSettingsScreen(
            state,
            canWrite,
            offline(),
            ProjectSettingsActions(
                onBack = { nav.popBackStack() },
                onRetry = model::load,
                onEdit = { n, d -> model.edit(n, d) },
                onSave = model::saveProject,
                onAdd = model::add,
                onRelabel = model::relabel,
                onTerminal = model::setTerminal,
                onMove = model::move,
                onDelete = model::delete,
                onMoveAndDelete = model::moveTasksAndDelete,
                onCancelDelete = model::cancelDelete,
            ),
        )
    }
    composable<CapacityRoute> {
        val scope = rememberCoroutineScope()
        Noticed { notify ->
            val deps = remember(workspace) { ProjectsDeps.of(workspace) }
            val model = remember(workspace) { CapacityModel(deps, scope, offline, notify, ::weekOf) }
            var canMove by remember { mutableStateOf(false) }
            LaunchedEffect(model) {
                model.load()
                canMove = runCatching { deps.client.permissions().capacityMove }.getOrDefault(false)
            }
            val state by model.state.collectAsStateWithLifecycle()
            CapacityScreen(
                state,
                canMove,
                offline(),
                CapacityActions(
                    onBack = { nav.popBackStack() },
                    onRetry = model::load,
                    onNextWeek = model::setNextWeek,
                    onWhoCanTake = model::whoCanTake,
                    onCloseCandidates = model::closeCandidates,
                    onMove = model::move,
                ),
            )
        }
    }
    composable<TimesheetRoute> { e ->
        val route = e.toRoute<TimesheetRoute>()
        val scope = rememberCoroutineScope()
        val context = LocalContext.current
        val profile by workspace.profile.collectAsStateWithLifecycle()
        Noticed { notify ->
            val model = remember(route.projectId) { TimesheetModel(ProjectsDeps.of(workspace), route.projectId, ProjectCalendar.month(today()), scope, offline, notify) }
            LaunchedEffect(model) { model.load() }
            val state by model.state.collectAsStateWithLifecycle()
            var file by remember { mutableStateOf<Pair<TimesheetExport.File, java.io.File>?>(null) }
            TimesheetScreen(
                state,
                offline(),
                TimesheetActions(
                    onBack = { nav.popBackStack() },
                    onRetry = model::load,
                    onShift = model::shift,
                    onExport = { format, accept ->
                        model.export(format, accept) { made ->
                            scope.launch {
                                // The file comes through the files route (bearer to this server only) and stays in this user's folder.
                                val downloaded = runCatching { threads.files.download(made.fileId) }.getOrNull()
                                val me = profile?.userId
                                if (downloaded == null || me == null) return@launch notify(ProjectNotice.ExportFailed)
                                val target = AttachmentStore.of(context).target(workspace.server.origin, me, made.fileId, downloaded.name.ifBlank { made.filename })
                                val written = runCatching { target.parentFile?.mkdirs(); target.writeBytes(downloaded.bytes) }.isSuccess
                                if (written) file = made to target else notify(ProjectNotice.ExportFailed)
                            }
                        }
                    },
                    onDismissConfirm = model::dismissConfirm,
                ),
            )
            file?.let { (made, target) ->
                ExportedFileSheet(
                    name = made.filename,
                    onOpen = {
                        scope.launch {
                            val ok = AttachmentFiles.open(context, target, DownloadedFile(made.filename, mimeOf(made.format), target.readBytes()))
                            if (!ok) notify(ProjectNotice.OpenFailed)
                        }
                    },
                    onShare = { share(context, target, mimeOf(made.format)) },
                    onDismiss = { file = null },
                )
            }
        }
    }
    composable<ReconcileRoute> { e ->
        val route = e.toRoute<ReconcileRoute>()
        val scope = rememberCoroutineScope()
        val model = remember(route.reconciliationId) { ReconcileModel(ProjectsDeps.of(workspace), route.reconciliationId, scope) }
        LaunchedEffect(model) { model.load() }
        val state by model.state.collectAsStateWithLifecycle()
        val off by model.off.collectAsStateWithLifecycle()
        ReconcileScreen(state, offline(), onBack = { nav.popBackStack() }, onRetry = model::load, off = off)
    }
}

/**
 * The projects and the open project's board: side by side on wide windows (the web's
 * sidebar beside the board), one at a time on phones, where the routes stack as before.
 */
@Composable
private fun ProjectsPane(nav: NavController, workspace: WorkspaceModel, offline: () -> Boolean, selected: String?) {
    ListDetail(
        selected = selected,
        list = { ProjectsHomeHost(nav, workspace, offline, onOpen = { id -> nav.navigate(ProjectRoute(id)) { if (selected != null) popUpTo<ProjectsHomeRoute>() } }) },
        detail = { listBeside -> key(selected) { ProjectHost(nav, workspace, selected!!, offline, showBack = !listBeside) } },
    )
}

@Composable
private fun ProjectsHomeHost(nav: NavController, workspace: WorkspaceModel, offline: () -> Boolean, onOpen: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    val deps = remember(workspace) { ProjectsDeps.of(workspace) }
    val model = remember(workspace) { ProjectsHomeModel(deps, scope, offline) }
    LaunchedEffect(model) { model.start() }
    Realtime(workspace) { model.onChange(it) }
    val state by model.state.collectAsStateWithLifecycle()
    ProjectsHomeScreen(
        state,
        offline(),
        ProjectsHomeActions(
            onBack = { nav.popBackStack() },
            onRetry = model::retry,
            onOpenProject = onOpen,
            onOpenTask = { nav.navigate(TaskRoute(it)) },
            onNewProject = { nav.navigate(NewProjectRoute) },
            onCapacity = { nav.navigate(CapacityRoute) },
            onArchived = { nav.navigate(ArchivedProjectsRoute) },
            onRelease = model::setRelease,
        ),
    )
}

@Composable
private fun ProjectHost(nav: NavController, workspace: WorkspaceModel, projectId: String, offline: () -> Boolean, showBack: Boolean) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    Noticed { notify ->
        val deps = remember(workspace) { ProjectsDeps.of(workspace) }
        val model = remember(projectId) { ProjectModel(deps, projectId, scope, offline, notify) }
        var releases by remember { mutableStateOf(emptyList<String>()) }
        LaunchedEffect(model) {
            model.start()
            releases = runCatching { deps.client.releases().map { it.value } }.getOrDefault(emptyList())
        }
        Realtime(workspace) { model.onChange(it) }
        val state by model.state.collectAsStateWithLifecycle()
        ProjectScreen(
            state,
            releases,
            offline(),
            ProjectActions(
                onBack = ({ nav.popBackStack(); Unit }).takeIf { showBack },
                onRetry = model::retry,
                onOpenTask = { nav.navigate(TaskRoute(it)) },
                onNewTask = { nav.navigate(NewTaskRoute(projectId, it)) },
                onMove = model::move,
                onMoveDeal = model::moveDeal,
                onShowList = model::setShowList,
                onFilter = model::setFilter,
                onArchive = model::archive,
                onOpenTrash = model::openTrash,
                onCloseTrash = model::closeTrash,
                onRestoreTask = model::restoreTask,
                onCopyLink = {
                    copy(context, workspace.server.origin + projectPath(projectId))
                    notify(ProjectNotice.LinkCopied)
                },
                onAutomations = { nav.navigate(AutomationsRoute(projectId)) },
                onTimesheet = { nav.navigate(TimesheetRoute(projectId)) },
                onSettings = { nav.navigate(ProjectSettingsRoute(projectId)) },
                onSaveLostReason = model::saveLostReason,
                onDismissLostReason = model::dismissLostReason,
            ),
        )
    }
}

/** Feeds [onChange] the projects meaning of the workspace's realtime events. */
@Composable
private fun Realtime(workspace: WorkspaceModel, onChange: (ProjectChange) -> Unit) {
    val session by workspace.realtime.collectAsStateWithLifecycle()
    val handler by rememberUpdatedState(onChange)
    LaunchedEffect(session) {
        session?.events?.collect { e -> ProjectChange.of(e)?.let(handler) }
    }
}

/** A screen with its one-line messages below it (a toast with Undo when the change has one). */
@Composable
internal fun Noticed(content: @Composable (notify: (ProjectNotice) -> Unit) -> Unit) {
    var notice by remember { mutableStateOf<ProjectNotice?>(null) }
    Box(Modifier.fillMaxSize()) {
        content { notice = it }
        notice?.let { n ->
            LaunchedEffect(n) {
                delay(if (n.undo() != null) 8_000 else 4_000)
                if (notice == n) notice = null
            }
            val undo = n.undo()
            Toast(
                message = noticeText(n),
                actionLabel = undo?.let { stringResource(R.string.projects_deals_undo) },
                onAction = undo?.let { u -> { notice = null; u() } },
                onDismiss = { notice = null },
                modifier = Modifier.align(Alignment.BottomCenter).padding(16.dp).testTag(ProjectTags.NOTICE),
            )
        }
    }
}

/** Today in the device's zone (the month and week the screens open on). */
internal fun today(zone: ZoneId = ZoneId.systemDefault()): CivilDay = LocalDate.now(zone).let { CivilDay(it.year, it.monthValue, it.dayOfMonth) }

internal fun weekOf(next: Boolean): String = if (next) ProjectCalendar.nextIsoWeek(today()) else ProjectCalendar.isoWeek(today())

internal fun mimeOf(format: String): String = if (format == "csv") "text/csv" else "application/pdf"

private fun copy(context: Context, text: String) {
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
    clipboard.setPrimaryClip(ClipData.newPlainText(text, text))
}

private fun share(context: Context, file: java.io.File, mime: String) {
    val uri = FileProvider.getUriForFile(context, AttachmentFiles.authority(context), file)
    val send = Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    context.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
}
