// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import sh.liaison.core.contract.MoveTaskRequest
import sh.liaison.core.projects.BoardLane
import sh.liaison.core.projects.DealBoard
import sh.liaison.core.projects.DealColumn
import sh.liaison.core.projects.Deals
import sh.liaison.core.projects.InvolvedTask
import sh.liaison.core.projects.Project
import sh.liaison.core.projects.ProjectBoard
import sh.liaison.core.projects.ProjectRow
import sh.liaison.core.projects.ProjectStatus
import sh.liaison.core.projects.ProjectTask
import sh.liaison.core.projects.ProjectsClient
import sh.liaison.core.projects.TaskFilter
import sh.liaison.core.projects.TaskPriority
import sh.liaison.core.projects.TaskTreeRow
import sh.liaison.core.projects.isArchived
import sh.liaison.core.projects.isPipeline
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.LiaisonIcons
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.designsystem.Pill
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags
import sh.liaison.mobile.ui.P3Icons
import sh.liaison.mobile.designsystem.LiaisonCard

// ---- shared chrome ------------------------------------------------------------------------

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ProjectsScaffold(
    title: String,
    testTag: String,
    offline: Boolean,
    stale: Boolean,
    onBack: (() -> Unit)?,
    actions: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit = {},
    /** A mark before the title (a project's colour and icon). */
    titleLeading: (@Composable () -> Unit)? = null,
    content: @Composable () -> Unit,
) {
    Scaffold(
        modifier = Modifier.testTag(testTag),
        topBar = {
            TopAppBar(
                title = {
                    if (titleLeading == null) {
                        Text(title)
                    } else {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            titleLeading()
                            Text(title)
                        }
                    }
                },
                navigationIcon = {
                    if (onBack != null) {
                        IconButton(onClick = onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                            Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back))
                        }
                    }
                },
                actions = actions,
            )
        },
        contentWindowInsets = WindowInsets(0.dp),
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets)) {
            if (offline || stale) OfflineBanner(Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            Box(Modifier.weight(1f)) { content() }
        }
    }
}

@Composable
internal fun Loading(testTag: String) {
    Text(stringResource(R.string.projects_loading), modifier = Modifier.padding(16.dp).testTag(testTag), color = MaterialTheme.colorScheme.onSurfaceVariant)
}

// ---- projects home -------------------------------------------------------------------------

class ProjectsHomeActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onOpenProject: (String) -> Unit,
    val onOpenTask: (String) -> Unit,
    val onNewProject: () -> Unit,
    val onCapacity: () -> Unit,
    val onArchived: () -> Unit,
    val onRelease: (String?) -> Unit,
)

/**
 * The projects home: "Projects." with its counts, the active projects (newest edit first),
 * the tasks the person was recently involved in (narrowed by release), Capacity and Archived.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ProjectsHomeScreen(state: ProjectsHomeState, offline: Boolean, actions: ProjectsHomeActions) {
    val projects = state.projects
    ProjectsScaffold(
        title = stringResource(R.string.projects_projects),
        testTag = ProjectTags.HOME,
        offline = offline,
        stale = projects.stale,
        onBack = actions.onBack,
        actions = {
            if (state.permissions.projectsWrite) {
                IconButton(onClick = actions.onNewProject, modifier = Modifier.testTag(ProjectTags.NEW_PROJECT)) {
                    Icon(LiaisonIcons.Add, contentDescription = stringResource(R.string.projects_newProject))
                }
            }
        },
    ) {
        val rows = projects.value
        when {
            rows == null && projects.problem != null -> ErrorState(stringResource(R.string.native_projects_homeFailed), onRetry = actions.onRetry, testTag = ProjectTags.HOME_FAILED)
            rows == null -> Loading(ProjectTags.HOME)
            else -> LazyColumn(Modifier.fillMaxSize()) {
                item(key = "head") {
                    Column(Modifier.padding(16.dp)) {
                        Text(stringResource(R.string.projects_projects2), style = MaterialTheme.typography.headlineSmall, modifier = Modifier.semantics { heading() })
                        Text(tasksCountText(rows.sumOf { it.taskCount }), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                if (state.permissions.capacityRead) {
                    item(key = "capacity") {
                        ListRow(stringResource(R.string.projects_capacity_tab), onClick = actions.onCapacity, testTag = ProjectTags.CAPACITY_ROW)
                    }
                }
                item(key = "archived") {
                    ListRow(stringResource(R.string.projects_archivedProjects), onClick = actions.onArchived, testTag = ProjectTags.ARCHIVED_ROW)
                }
                item(key = "active-h") { SectionHeader(stringResource(R.string.projects_activeProjects)) }
                if (rows.isEmpty()) {
                    item(key = "active-empty") {
                        EmptyState(stringResource(R.string.projects_noActiveProjectsYet), testTag = ProjectTags.HOME_EMPTY)
                    }
                }
                items(rows.sortedByDescending { it.updatedAt }, key = { "p-${it.id}" }) { p -> ProjectCardRow(p, actions.onOpenProject) }
                item(key = "inv-h") {
                    Column {
                        SectionHeader(stringResource(R.string.projects_recentlyInvolved))
                        FlowRow(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            ReleaseFilter(state.releases.map { it.value }, state.release, actions.onRelease)
                        }
                    }
                }
                involvedItems(state, actions)
            }
        }
    }
}

private fun androidx.compose.foundation.lazy.LazyListScope.involvedItems(state: ProjectsHomeState, actions: ProjectsHomeActions) {
    val involved = state.involved
    val list = involved.value
    when {
        list == null && involved.problem != null -> item(key = "inv-failed") {
            Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.native_projects_involvedFailed), modifier = Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant)
                TextButton(onClick = actions.onRetry, modifier = Modifier.testTag(ProjectTags.INVOLVED_FAILED)) { Text(stringResource(R.string.native_kit_retry)) }
            }
        }
        list == null -> item(key = "inv-loading") { Loading("projects.home.involvedLoading") }
        list.isEmpty() -> item(key = "inv-empty") {
            Column(Modifier.padding(16.dp).testTag(ProjectTags.INVOLVED_EMPTY)) {
                Text(stringResource(if (state.release != null) R.string.projects_noTasksMatchFilters else R.string.projects_recentlyInvolvedHint), color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (state.release != null) TextButton(onClick = { actions.onRelease(null) }) { Text(stringResource(R.string.projects_clearFilters)) }
            }
        }
        else -> {
            if (state.release != null) {
                item(key = "inv-count") {
                    // The server caps the list (no paging): at the cap, never claim it is all of them.
                    val count = if (list.size >= ProjectsClient.INVOLVED_LIMIT) stringResource(R.string.native_projects_involvedCapped, list.size.toString())
                    else stringResource(R.string.projects_showingNofM, list.size.toString(), list.size.toString())
                    Text(count, modifier = Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            items(list, key = { "i-${it.id}" }) { t -> InvolvedRow(t, actions.onOpenTask) }
        }
    }
}

@Composable
private fun ProjectCardRow(p: ProjectRow, onOpen: (String) -> Unit) {
    ListRow(
        title = p.name,
        overline = p.key,
        supporting = stringResource(R.string.native_projects_projectLine, tasksCountText(p.taskCount), dayText(p.updatedAt).orEmpty()),
        meta = p.owner.name,
        onClick = { onOpen(p.id) },
        testTag = ProjectTags.project(p.id),
    )
}

@Composable
private fun InvolvedRow(t: InvolvedTask, onOpen: (String) -> Unit) {
    val parts = listOfNotNull(
        t.statusLabel?.let { projectStatusText(it) },
        t.timeboxMinutes?.let { stringResource(R.string.native_projects_planned, minutesText(it)) },
        t.dueDate?.let { dayText(it) },
    )
    ListRow(
        title = t.title,
        overline = listOfNotNull(t.key, t.projectName).joinToString(" · "),
        supporting = involvementText(t),
        meta = parts.joinToString(" · ").ifEmpty { null },
        onClick = { onOpen(t.id) },
        testTag = ProjectTags.involved(t.id),
    )
}

@Composable
private fun ReleaseFilter(releases: List<String>, chosen: String?, onPick: (String?) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        FilterChip(
            selected = chosen != null,
            onClick = { open = true },
            label = { Text(chosen?.let { if (it == TaskFilter.NO_RELEASE) stringResource(R.string.projects_release_filter_none) else stringResource(R.string.projects_release_title, it) } ?: stringResource(R.string.projects_release_filter_menuLabel)) },
            modifier = Modifier.testTag(ProjectTags.RELEASE_FILTER),
        )
        LiaisonDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            if (chosen != null) DropdownMenuItem(text = { Text(stringResource(R.string.projects_release_filter_clear)) }, onClick = { open = false; onPick(null) })
            DropdownMenuItem(text = { Text(stringResource(R.string.projects_release_filter_none)) }, onClick = { open = false; onPick(TaskFilter.NO_RELEASE) })
            releases.forEach { r -> DropdownMenuItem(text = { Text(stringResource(R.string.projects_release_title, r)) }, onClick = { open = false; onPick(r) }) }
        }
    }
}

/** Archived projects: a pushed list (each opens read only, with Restore). */
@Composable
fun ArchivedProjectsScreen(archived: Loaded<List<ProjectRow>>?, offline: Boolean, onBack: () -> Unit, onRetry: () -> Unit, onOpen: (String) -> Unit) {
    ProjectsScaffold(stringResource(R.string.projects_archivedProjects), "projects.archived", offline, stale = false, onBack = onBack) {
        val rows = archived?.value
        when {
            rows == null && archived?.problem != null -> ErrorState(stringResource(R.string.projects_archivedProjectsLoadFailed), onRetry = onRetry, testTag = "projects.archived.failed")
            rows == null -> Loading("projects.archived.loading")
            rows.isEmpty() -> EmptyState(stringResource(R.string.projects_noArchivedProjects), testTag = "projects.archived.empty")
            else -> LazyColumn(Modifier.fillMaxSize()) { items(rows, key = { it.id }) { ProjectCardRow(it, onOpen) } }
        }
    }
}

// ---- new project -----------------------------------------------------------------------------

/** New project as a pushed screen: name (required), description, the time and budgets switch. */
@Composable
fun NewProjectScreen(offline: Boolean, creating: Boolean, onBack: () -> Unit, onCreate: (String, String?, Boolean) -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    var description by rememberSaveable { mutableStateOf("") }
    var time by rememberSaveable { mutableStateOf(false) }
    ProjectsScaffold(stringResource(R.string.projects_newProject), ProjectTags.NEW_PROJECT_SCREEN, offline, stale = false, onBack = onBack) {
        Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.ime).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedTextField(name, { name = it }, label = { Text(stringResource(R.string.projects_projectName)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag(ProjectTags.NEW_PROJECT_NAME))
            OutlinedTextField(description, { description = it }, label = { Text(stringResource(R.string.projects_descriptionOptional)) }, modifier = Modifier.fillMaxWidth().testTag(ProjectTags.NEW_PROJECT_DESCRIPTION))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.projects_timeBudgets_label), modifier = Modifier.weight(1f))
                Switch(time, { time = it }, modifier = Modifier.testTag(ProjectTags.NEW_PROJECT_TIME))
            }
            PrimaryButton(
                stringResource(R.string.projects_createProject),
                { onCreate(name, description.ifBlank { null }, time) },
                enabled = name.isNotBlank() && !creating,
                testTag = ProjectTags.NEW_PROJECT_CREATE,
            )
        }
    }
}

// ---- one project -----------------------------------------------------------------------------

class ProjectActions(
    /** Null beside the projects list on a wide window (the list is the way back). */
    val onBack: (() -> Unit)?,
    val onRetry: () -> Unit,
    val onOpenTask: (String) -> Unit,
    val onNewTask: (String?) -> Unit,
    val onMove: (String, MoveTaskRequest) -> Unit,
    val onMoveDeal: (String, String) -> Unit,
    val onShowList: (Boolean) -> Unit,
    val onFilter: (TaskFilter) -> Unit,
    val onArchive: (Boolean) -> Unit,
    val onOpenTrash: () -> Unit,
    val onCloseTrash: () -> Unit,
    val onRestoreTask: (String) -> Unit,
    val onCopyLink: () -> Unit,
    val onAutomations: () -> Unit,
    val onTimesheet: () -> Unit,
    val onSaveLostReason: (String, String) -> Unit,
    val onDismissLostReason: () -> Unit,
    /** Project settings: name, description, statuses, fields. */
    val onSettings: () -> Unit = {},
)

/**
 * A project: its header, Board / List, the board as horizontal status lanes on a phone
 * (columns side by side on a tablet), moves through each card's menu, Project actions,
 * New task, Trash; a pipeline shows its deal board.
 */
@Composable
fun ProjectScreen(state: ProjectState, releases: List<String>, offline: Boolean, actions: ProjectActions) {
    val snap = state.board.value
    val project = snap?.project
    var menu by remember { mutableStateOf(false) }
    var confirmArchive by remember { mutableStateOf(false) }
    ProjectsScaffold(
        title = project?.name ?: stringResource(R.string.projects_project),
        testTag = ProjectTags.PROJECT,
        offline = offline,
        stale = state.board.stale,
        onBack = actions.onBack,
        titleLeading = project?.let { p -> { ProjectBadge(p.icon, p.color, p.key) } },
        actions = {
            if (project != null) {
                ViewMenu(state.showList, actions.onShowList)
                Box {
                    IconButton(onClick = { menu = true }, modifier = Modifier.testTag(ProjectTags.PROJECT_ACTIONS)) {
                        Icon(P3Icons.More, contentDescription = stringResource(R.string.projects_projectActions))
                    }
                    LiaisonDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        fun item(name: String, text: @Composable () -> String, run: () -> Unit) = Triple(name, text, run)
                        val entries = buildList {
                            add(item("settings", { stringResource(R.string.projects_editProject) }, actions.onSettings))
                            add(item("automations", { stringResource(R.string.projects_automations_title) }, actions.onAutomations))
                            if (project.timeBudgets == true && state.permissions.datedSheetRead) add(item("timesheet", { stringResource(R.string.projects_timesheet_tab) }, actions.onTimesheet))
                            add(item("trash", { stringResource(R.string.projects_trash) }, actions.onOpenTrash))
                            add(item("link", { stringResource(R.string.native_projects_copyLink) }, actions.onCopyLink))
                            if (state.permissions.projectsWrite) {
                                if (project.isArchived) add(item("restore", { stringResource(R.string.projects_restoreProject) }) { actions.onArchive(true) })
                                else add(item("archive", { stringResource(R.string.projects_archiveProject) }) { confirmArchive = true })
                            }
                        }
                        entries.forEach { (name, text, run) ->
                            DropdownMenuItem(text = { Text(text()) }, onClick = { menu = false; run() }, modifier = Modifier.testTag(ProjectTags.action(name)))
                        }
                    }
                }
            }
        },
    ) {
        when {
            snap == null && state.board.problem == LoadProblem.GONE ->
                ErrorState(stringResource(R.string.projects_thisProjectCanTBeOpened), body = stringResource(R.string.projects_itMayHaveBeenDeletedOr), testTag = ProjectTags.PROJECT_GONE)
            snap == null && state.board.problem != null ->
                ErrorState(stringResource(R.string.projects_thisProjectCanTBeOpened), onRetry = actions.onRetry, testTag = ProjectTags.PROJECT_FAILED)
            snap == null -> Loading(ProjectTags.PROJECT)
            else -> ProjectBody(state, snap.project, snap.tasks, releases, actions)
        }
    }
    if (confirmArchive && project != null) {
        LiaisonAlertDialog(
            onDismissRequest = { confirmArchive = false },
            title = { Text(stringResource(R.string.projects_archiveProjectConfirmTitle)) },
            text = { Text(stringResource(R.string.projects_archiveProjectConfirmBody, project.name)) },
            confirmButton = { TextButton(onClick = { confirmArchive = false; actions.onArchive(false) }, modifier = Modifier.testTag("projects.project.archiveConfirm")) { Text(stringResource(R.string.projects_archiveAction)) } },
            dismissButton = { TextButton(onClick = { confirmArchive = false }) { Text(stringResource(R.string.native_kit_cancel)) } },
        )
    }
    state.trash?.let { TrashSheet(it, project?.isArchived == false && state.permissions.tasksWrite, actions) }
    state.askLostReason?.let { LostReasonDialog(it, actions) }
}

/** Board or list as a menu in the top bar (Linear's display menu), not a text button. */
@Composable
private fun ViewMenu(showList: Boolean, onShowList: (Boolean) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }, modifier = Modifier.testTag(ProjectTags.VIEW_TOGGLE)) {
            Icon(
                if (showList) ProjectIcons.ViewList else ProjectIcons.ViewBoard,
                contentDescription = stringResource(R.string.native_projects_layout),
            )
        }
        LiaisonDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            listOf(false to ProjectTags.VIEW_BOARD, true to ProjectTags.VIEW_LIST).forEach { (list, tag) ->
                DropdownMenuItem(
                    text = { Text(stringResource(if (list) R.string.projects_listView else R.string.projects_kanbanView)) },
                    leadingIcon = { Icon(if (list) ProjectIcons.ViewList else ProjectIcons.ViewBoard, contentDescription = null) },
                    trailingIcon = { if (list == showList) Icon(ProjectIcons.Check, contentDescription = null) },
                    onClick = { open = false; if (list != showList) onShowList(list) },
                    modifier = Modifier.testTag(tag),
                )
            }
        }
    }
}

@Composable
private fun ProjectBody(state: ProjectState, project: Project, tasks: List<ProjectTask>, releases: List<String>, actions: ProjectActions) {
    val canWrite = state.permissions.tasksWrite && !project.isArchived
    var about by rememberSaveable { mutableStateOf(false) }
    val description = project.description?.takeIf { it.isNotBlank() }
    Column(Modifier.fillMaxSize()) {
        // The compact header (Linear's): the name and mark are in the bar; here the key and
        // "About" (the description lives behind it), the deal totals, the filters.
        Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(project.key, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
                if (description != null) {
                    TextButton(onClick = { about = true }, modifier = Modifier.testTag(ProjectTags.ABOUT)) {
                        Icon(ProjectIcons.Info, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(stringResource(R.string.native_projects_about))
                    }
                }
            }
            if (project.isPipeline) state.deals?.value?.let { DealLine(it) }
            if (project.isArchived) {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.testTag(ProjectTags.ARCHIVED_NOTE)) {
                    Text(stringResource(R.string.projects_thisProjectIsArchivedOpenThe), modifier = Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (state.permissions.projectsWrite) TextButton(onClick = { actions.onArchive(true) }, modifier = Modifier.testTag("projects.project.restore")) { Text(stringResource(R.string.projects_restoreProject)) }
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                ReleaseFilter(releases, state.filter.release) { actions.onFilter(state.filter.copy(release = it)) }
                if (canWrite) {
                    Spacer(Modifier.weight(1f))
                    AssistChip(
                        onClick = { actions.onNewTask(null) },
                        label = { Text(stringResource(if (project.isPipeline) R.string.projects_deals_newDeal else R.string.projects_newTask)) },
                        leadingIcon = { Icon(LiaisonIcons.Add, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        modifier = Modifier.testTag(ProjectTags.NEW_TASK),
                    )
                }
            }
        }
        sh.liaison.mobile.apphost.AddOnSlotCards("project:detail:panel", project.id)
        HorizontalDivider()
        if (about && description != null) AboutSheet(project, description) { about = false }
        val deals = state.deals
        when {
            project.isPipeline && !state.showList && deals?.value != null -> DealBoardView(deals.value, canWrite, actions)
            project.isPipeline && !state.showList && deals?.problem != null ->
                ErrorState(stringResource(R.string.projects_deals_boardFailed), onRetry = actions.onRetry, testTag = ProjectTags.DEALS_FAILED)
            state.showList -> TaskList(project, ProjectBoard.tree(project, tasks), canWrite, actions)
            else -> Lanes(project, ProjectBoard.lanes(project, tasks), canWrite, actions)
        }
    }
}

@Composable
private fun DealLine(board: DealBoard) {
    val (count, sums) = Deals.openTotals(board)
    val text = when {
        sums.isNullOrEmpty() && count == 1L -> stringResource(R.string.projects_deals_sublineNoAmountOne)
        sums.isNullOrEmpty() -> stringResource(R.string.projects_deals_sublineNoAmount, count.toString())
        count == 1L -> stringResource(R.string.projects_deals_sublineOne, sumsText(sums))
        else -> stringResource(R.string.projects_deals_subline, count.toString(), sumsText(sums))
    }
    Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** Phone: one full-width lane per status, swiped sideways; tablet: the columns side by side. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Lanes(project: Project, lanes: List<BoardLane>, canWrite: Boolean, actions: ProjectActions) {
    BoxWithConstraints(Modifier.fillMaxSize()) {
        if (maxWidth >= 600.dp) {
            LazyRow(Modifier.fillMaxSize(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                items(lanes, key = { it.status.id }) { lane -> Lane(project, lane, canWrite, actions, Modifier.width(300.dp)) }
            }
        } else {
            val pager = rememberPagerState(initialPage = ProjectBoard.openingLane(lanes.map { it.tasks.size })) { lanes.size }
            HorizontalPager(pager, Modifier.fillMaxSize(), key = { lanes[it].status.id }) { page ->
                Lane(project, lanes[page], canWrite, actions, Modifier.fillMaxSize())
            }
        }
    }
}

@Composable
private fun Lane(project: Project, lane: BoardLane, canWrite: Boolean, actions: ProjectActions, modifier: Modifier) {
    val today = boardToday()
    LazyColumn(modifier.testTag(ProjectTags.lane(lane.status.id)), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item(key = "h") {
            // The column's header (Linear): status mark, name, count.
            Row(
                Modifier.padding(horizontal = 16.dp, vertical = 8.dp).semantics(mergeDescendants = true) { heading() },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                StatusMark(lane.status)
                Text(projectStatusText(lane.status.label), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f, fill = false))
                Text(lane.count.toString(), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (lane.tasks.isEmpty()) item(key = "e") { Text(stringResource(R.string.native_projects_emptyLane), modifier = Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant) }
        items(lane.tasks, key = { it.id }) { t -> TaskCard(project, lane, t, canWrite, isOverdue(t.dueDate, lane.status.terminal, today), actions) }
    }
}

/**
 * A board card (Linear's issue card): the key small and quiet, the title, release and labels as
 * pills, then the priority glyph, the checklist counter, the due date (red only when overdue)
 * and the assignee's avatar trailing; the move menu at the end.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TaskCard(project: Project, lane: BoardLane, task: ProjectTask, canWrite: Boolean, overdue: Boolean, actions: ProjectActions) {
    LiaisonCard(
        onClick = { actions.onOpenTask(task.id) },
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag(ProjectTags.card(task.id)),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    ) {
        Row(Modifier.padding(start = 12.dp, top = 10.dp, bottom = 10.dp, end = if (canWrite) 0.dp else 12.dp), verticalAlignment = Alignment.Top) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (task.blocked) Icon(ProjectIcons.Block, contentDescription = stringResource(R.string.projects_blocked), tint = dangerColor(), modifier = Modifier.size(14.dp))
                    task.key?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.8f)) }
                }
                Text(task.title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                if (task.release != null || task.labels.isNotEmpty()) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        task.release?.let { Pill(stringResource(R.string.projects_release_title, it)) }
                        task.labels.forEach { l -> Pill(stringResource(R.string.projects_labels_chip, l.groupName, l.valueName)) }
                    }
                }
                val checklist = task.checklist?.takeIf { project.checklistOnCards && it.total > 0 }
                val due = dayText(task.dueDate)
                val hasMeta = task.priority != TaskPriority.NORMAL.wire || checklist != null || due != null
                if (hasMeta || task.assignee != null) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        FlowRow(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            if (task.priority != TaskPriority.NORMAL.wire) PriorityMark(task.priority)
                            checklist?.let {
                                Text(stringResource(R.string.projects_checklist_detail_complete, it.complete.toString(), it.total.toString()), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            due?.let { DueChip(it, overdue) }
                        }
                        task.assignee?.let { a -> Avatar(a.name, size = 20.dp, seed = a.id, testTag = "${ProjectTags.card(task.id)}.assignee") }
                    }
                }
            }
            if (canWrite) MoveMenu(project, lane, task, actions)
        }
    }
}

/** The card's menu: Move to… each other status, Move up / Move down in its lane. */
@Composable
private fun MoveMenu(project: Project, lane: BoardLane?, task: ProjectTask, actions: ProjectActions) {
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }, modifier = Modifier.testTag(ProjectTags.cardMenu(task.id))) {
            Icon(P3Icons.More, contentDescription = stringResource(R.string.native_projects_moveTo))
        }
        LiaisonDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            Text(stringResource(R.string.native_projects_moveTo), style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
            ProjectBoard.otherStatuses(project, task).forEach { s: ProjectStatus ->
                DropdownMenuItem(text = { Text(projectStatusText(s.label)) }, onClick = { open = false; actions.onMove(task.id, ProjectBoard.moveToStatus(s.id)) }, modifier = Modifier.testTag(ProjectTags.moveTo(s.id)))
            }
            if (lane != null) {
                ProjectBoard.moveInLane(lane, task.id, up = true)?.let { m ->
                    DropdownMenuItem(text = { Text(stringResource(R.string.projects_fields_moveUp)) }, onClick = { open = false; actions.onMove(task.id, m) }, modifier = Modifier.testTag(ProjectTags.moveTo("up")))
                }
                ProjectBoard.moveInLane(lane, task.id, up = false)?.let { m ->
                    DropdownMenuItem(text = { Text(stringResource(R.string.projects_fields_moveDown)) }, onClick = { open = false; actions.onMove(task.id, m) }, modifier = Modifier.testTag(ProjectTags.moveTo("down")))
                }
            }
        }
    }
}

/** The list view: a tree with subtasks, each row as Linear's: status mark, key and status, title, then priority, due date and assignee. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TaskList(project: Project, rows: List<TaskTreeRow>, canWrite: Boolean, actions: ProjectActions) {
    if (rows.isEmpty()) return EmptyState(stringResource(R.string.projects_noTasks), testTag = "projects.project.listEmpty")
    val statuses = project.statuses.associateBy { it.id }
    val today = boardToday()
    LazyColumn(Modifier.fillMaxSize()) {
        items(rows, key = { it.task.id }) { r ->
            val t = r.task
            val status = statuses[t.statusId]
            Row(Modifier.padding(start = (r.depth * 16).dp), verticalAlignment = Alignment.CenterVertically) {
                Row(
                    Modifier.weight(1f).clickable { actions.onOpenTask(t.id) }.testTag(ProjectTags.row(t.id)).padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    status?.let { Box(Modifier.padding(top = 2.dp)) { StatusMark(it) } }
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            if (t.blocked) Icon(ProjectIcons.Block, contentDescription = stringResource(R.string.projects_blocked), tint = dangerColor(), modifier = Modifier.size(14.dp))
                            t.key?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.8f)) }
                            status?.let { Text(projectStatusText(it.label), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        }
                        Text(t.title, style = MaterialTheme.typography.bodyLarge)
                        val due = dayText(t.dueDate)
                        if (t.priority != TaskPriority.NORMAL.wire || due != null || t.assignee != null) {
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                if (t.priority != TaskPriority.NORMAL.wire) PriorityMark(t.priority)
                                due?.let { DueChip(it, isOverdue(t.dueDate, status?.terminal == true, today)) }
                                t.assignee?.let { a -> Avatar(a.name, size = 20.dp, seed = a.id, testTag = "${ProjectTags.row(t.id)}.assignee") }
                            }
                        }
                    }
                }
                if (canWrite) MoveMenu(project, null, t, actions)
            }
        }
    }
}

// ---- deal board --------------------------------------------------------------------------------

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun DealBoardView(board: DealBoard, canWrite: Boolean, actions: ProjectActions) {
    val pager = rememberPagerState { board.columns.size }
    HorizontalPager(pager, Modifier.fillMaxSize(), key = { board.columns[it].statusId }) { page ->
        val column = board.columns[page]
        LazyColumn(Modifier.fillMaxSize().testTag(ProjectTags.lane(column.statusId)), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            item(key = "h") {
                Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                    Text(stringResource(R.string.native_projects_laneCount, column.label, column.count.toString()), style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
                    Deals.columnSums(column)?.let { Text(sumsText(it), color = MaterialTheme.colorScheme.onSurfaceVariant) }
                }
            }
            items(column.deals, key = { it.taskId }) { d -> DealCard(board, column, d, canWrite, actions) }
        }
    }
}

@Composable
private fun DealCard(board: DealBoard, column: DealColumn, deal: sh.liaison.core.projects.Deal, canWrite: Boolean, actions: ProjectActions) {
    var open by remember { mutableStateOf(false) }
    LiaisonCard(
        onClick = { actions.onOpenTask(deal.taskId) },
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag(ProjectTags.deal(deal.taskId)),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    ) {
        Row(Modifier.padding(start = 12.dp, top = 8.dp, bottom = 8.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(deal.key, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(deal.title, style = MaterialTheme.typography.bodyLarge)
                deal.companyName?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
                Text(dealAmountText(Deals.amount(board, deal)), style = MaterialTheme.typography.bodyMedium)
                deal.nextStep?.let { Text(stringResource(R.string.projects_deals_next, it), style = MaterialTheme.typography.bodyMedium) }
                val outcome = Deals.outcome(column, deal)
                when {
                    outcome != null -> Text(
                        stringResource(if (outcome.first) R.string.projects_deals_wonOn else R.string.projects_deals_lostOn, dayText(outcome.second).orEmpty()),
                        style = MaterialTheme.typography.labelMedium,
                    )
                    else -> Deals.quiet(deal)?.let { Text(quietText(it), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                }
            }
            if (canWrite) {
                Box {
                    IconButton(onClick = { open = true }, modifier = Modifier.testTag(ProjectTags.cardMenu(deal.taskId))) {
                        Icon(P3Icons.More, contentDescription = stringResource(R.string.native_projects_moveTo))
                    }
                    LiaisonDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                        board.columns.filter { it.statusId != column.statusId }.forEach { c ->
                            DropdownMenuItem(text = { Text(c.label) }, onClick = { open = false; actions.onMoveDeal(deal.taskId, c.statusId) }, modifier = Modifier.testTag(ProjectTags.moveTo(c.statusId)))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LostReasonDialog(taskId: String, actions: ProjectActions) {
    var reason by rememberSaveable { mutableStateOf("") }
    LiaisonAlertDialog(
        onDismissRequest = actions.onDismissLostReason,
        title = { Text(stringResource(R.string.native_projects_lostReasonTitle)) },
        text = {
            OutlinedTextField(reason, { reason = it }, placeholder = { Text(stringResource(R.string.projects_deals_lostReasonPlaceholder)) }, modifier = Modifier.testTag("projects.project.lostReason"))
        },
        confirmButton = { TextButton(onClick = { actions.onSaveLostReason(taskId, reason) }, enabled = reason.isNotBlank(), modifier = Modifier.testTag("projects.project.lostReason.save")) { Text(stringResource(R.string.projects_save)) } },
        dismissButton = { TextButton(onClick = actions.onDismissLostReason) { Text(stringResource(R.string.native_kit_cancel)) } },
    )
}

/** "About": the project's description and owner on a sheet, so the board keeps the screen. */
@Composable
private fun AboutSheet(project: Project, description: String, onDismiss: () -> Unit) {
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(ProjectTags.ABOUT_SHEET)) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                ProjectBadge(project.icon, project.color, project.key, size = 36.dp)
                Column(Modifier.weight(1f)) {
                    Text(project.name, style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
                    Text(project.key, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            Text(description, style = MaterialTheme.typography.bodyLarge)
        }
    }
}

// ---- trash -------------------------------------------------------------------------------------

@Composable
private fun TrashSheet(trash: Loaded<List<ProjectTask>>, canRestore: Boolean, actions: ProjectActions) {
    LiaisonBottomSheet(onDismissRequest = actions.onCloseTrash, modifier = Modifier.testTag(ProjectTags.TRASH)) {
        Text(stringResource(R.string.projects_trash), style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(horizontal = 16.dp).semantics { heading() })
        Text(stringResource(R.string.projects_trashHint), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp))
        val rows = trash.value
        when {
            rows == null && trash.problem != null -> Text(stringResource(R.string.projects_trashLoadFailed), modifier = Modifier.padding(16.dp))
            rows == null -> Loading("projects.project.trashLoading")
            rows.isEmpty() -> Text(stringResource(R.string.projects_trashEmpty), modifier = Modifier.padding(16.dp))
            else -> LazyColumn {
                items(rows, key = { it.id }) { t ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        ListRow(t.title, overline = t.key, modifier = Modifier.weight(1f))
                        if (canRestore) TextButton(onClick = { actions.onRestoreTask(t.id) }, modifier = Modifier.testTag(ProjectTags.trashRestore(t.id))) { Text(stringResource(R.string.projects_restoreTask)) }
                    }
                }
            }
        }
        Spacer(Modifier.padding(16.dp))
    }
}

// ---- new task ----------------------------------------------------------------------------------

/** New task (or deal) as a pushed screen: its title, then Create. */
@Composable
fun NewTaskScreen(pipeline: Boolean, offline: Boolean, busy: Boolean, onBack: () -> Unit, onCreate: (String) -> Unit) {
    var title by rememberSaveable { mutableStateOf("") }
    ProjectsScaffold(stringResource(if (pipeline) R.string.projects_deals_newDeal else R.string.projects_newTask), ProjectTags.NEW_TASK_SCREEN, offline, stale = false, onBack = onBack) {
        Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.ime).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedTextField(
                title,
                { title = it },
                label = { Text(stringResource(R.string.projects_title)) },
                placeholder = { Text(stringResource(R.string.projects_whatNeedsDoing)) },
                modifier = Modifier.fillMaxWidth().testTag(ProjectTags.NEW_TASK_TITLE),
            )
            PrimaryButton(stringResource(R.string.projects_create), { onCreate(title) }, enabled = title.isNotBlank() && !busy, testTag = ProjectTags.NEW_TASK_CREATE)
        }
    }
}
