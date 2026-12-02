// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agents

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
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
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.navigation.NavDestination
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import sh.liaison.core.agents.AgentAccess
import sh.liaison.core.agents.AgentChange
import sh.liaison.core.agents.AgentTab
import sh.liaison.core.agents.AgentsClient
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.designsystem.Toast

// Typed routes of the agent screens (all under the Work tab).

/** The agents directory and switcher. */
@Serializable data object AgentsDirectoryRoute

/** One agent's page; [handle] without `@` (`self`: the person's own); [tab] a sub route or null. */
@Serializable data class AgentRoute(val handle: String = AgentsClient.SELF, val tab: String? = null)

@Serializable data object NewAgentRoute

/** A skill of [agentId]: [key] its id, or `app/<app>/<name>` for an app skill. */
@Serializable data class SkillRoute(val agentId: String, val key: String)

/** New skill ([skillId] null) or Edit skill. */
@Serializable data class SkillFormRoute(val agentId: String, val skillId: String? = null)

@Serializable data class RoutineRoute(val agentId: String, val routineId: String)

/** New routine ([routineId] null) or Edit routine. */
@Serializable data class RoutineFormRoute(val agentId: String, val routineId: String? = null)

@Serializable data class RunRoute(val routineId: String, val runId: String, val title: String)

@Serializable data class MemoryFileRoute(val agentId: String, val path: String, val agentName: String)

@Serializable data object MemoryFormRoute

fun isAgentsDestination(d: NavDestination): Boolean =
    d.hasRoute(AgentsDirectoryRoute::class) || d.hasRoute(AgentRoute::class) || d.hasRoute(NewAgentRoute::class) ||
        d.hasRoute(SkillRoute::class) || d.hasRoute(SkillFormRoute::class) || d.hasRoute(RoutineRoute::class) ||
        d.hasRoute(RoutineFormRoute::class) || d.hasRoute(RunRoute::class) || d.hasRoute(MemoryFileRoute::class) || d.hasRoute(MemoryFormRoute::class)

fun isAgentsRoute(route: Any?): Boolean =
    route == AgentsDirectoryRoute || route is AgentRoute || route == NewAgentRoute || route is SkillRoute || route is SkillFormRoute ||
        route is RoutineRoute || route is RoutineFormRoute || route is RunRoute || route is MemoryFileRoute || route == MemoryFormRoute

/** The scopes the token grants, for the screens that show an action only to who may take it. */
@Composable
private fun rememberScopes(deps: AgentsDeps): List<String> {
    var scopes by remember { mutableStateOf(emptyList<String>()) }
    LaunchedEffect(deps) { scopes = deps.scopes() }
    return scopes
}

/**
 * The agent screens, for [workspace]. [onThread] opens a conversation; [openPath] routes a web
 * path of this workspace (Open in Knowledge) through the app's router.
 */
fun NavGraphBuilder.agentsGraph(
    nav: NavController,
    workspace: WorkspaceModel,
    offline: () -> Boolean,
    onThread: (String) -> Unit,
    openPath: (String) -> Unit,
) {
    composable<AgentsDirectoryRoute> {
        val scope = rememberCoroutineScope()
        val model = remember(workspace) { DirectoryModel(AgentsDeps.of(workspace), scope, offline) }
        LaunchedEffect(model) { model.start() }
        val state by model.state.collectAsStateWithLifecycle()
        AgentsDirectoryScreen(
            state,
            offline(),
            DirectoryActions(
                onBack = { nav.popBackStack() },
                onRetry = model::retry,
                onQuery = model::setQuery,
                onOpenAgent = { nav.navigate(AgentRoute(it)) },
                onOpenRoutine = { nav.navigate(AgentRoute(it, AgentTab.ROUTINES.path)) },
                onNewAgent = { nav.navigate(NewAgentRoute) },
            ),
        )
    }
    composable<NewAgentRoute> {
        val scope = rememberCoroutineScope()
        Noticed { notify ->
            val model = remember(workspace) { NewAgentModel(AgentsDeps.of(workspace), scope, offline, notify) }
            val state by model.state.collectAsStateWithLifecycle()
            NewAgentScreen(state, offline(), { nav.popBackStack() }, model::edit) {
                model.create { handle -> nav.navigate(AgentRoute(handle)) { popUpTo<NewAgentRoute> { inclusive = true } } }
            }
        }
    }
    composable<AgentRoute> { e ->
        val route = e.toRoute<AgentRoute>()
        val scope = rememberCoroutineScope()
        val context = LocalContext.current
        Noticed { notify ->
            val deps = remember(workspace) { AgentsDeps.of(workspace) }
            val model = remember(route.handle) { AgentPageModel(deps, route.handle, scope, offline, notify) }
            LaunchedEffect(model) { model.start(AgentTab.ofPath(route.tab)) }
            Realtime(workspace) { model.onChange(it) }
            val state by model.state.collectAsStateWithLifecycle()
            val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
                if (uri == null) return@rememberLauncherForActivityResult
                scope.launch {
                    val read = withContext(Dispatchers.IO) {
                        runCatching { context.contentResolver.getType(uri) to context.contentResolver.openInputStream(uri)!!.use { it.readBytes() } }.getOrNull()
                    }
                    if (read == null) notify(AgentNotice.Picture(null)) else model.setPicture(read.second, read.first)
                }
            }
            val agentId = state.agentId
            AgentPageScreen(
                state,
                offline(),
                PageActions(
                    onBack = { nav.popBackStack() },
                    onRetry = model::retry,
                    onSwitch = { nav.navigate(AgentsDirectoryRoute) },
                    onTab = model::selectTab,
                    onMessage = { model.message(onThread) },
                    onToggleInstructions = model::toggleInstructions,
                    channelOptions = { if (offline()) { notify(AgentNotice.Offline); null } else model.channelOptions() },
                    onAddToChannel = model::addToChannel,
                    onOpenChannel = onThread,
                    onNewSkill = { if (offline()) notify(AgentNotice.Offline) else agentId?.let { nav.navigate(SkillFormRoute(it)) } },
                    onOpenSkill = { r -> agentId?.let { nav.navigate(SkillRoute(it, r.key)) } },
                    onToggleAppSkill = model::toggleAppSkill,
                    onNewRoutine = { if (offline()) notify(AgentNotice.Offline) else agentId?.let { nav.navigate(RoutineFormRoute(it)) } },
                    onOpenRoutine = { id -> agentId?.let { nav.navigate(RoutineRoute(it, id)) } },
                    onRoutineEnabled = model::setRoutineEnabled,
                    onEnableTemplate = model::enableTemplate,
                    onMemoryQuery = model::setMemoryQuery,
                    onMemorySearch = model::searchMemory,
                    onOpenMemory = { path -> agentId?.let { nav.navigate(MemoryFileRoute(it, path, state.page.value?.detail?.displayName.orEmpty())) } },
                    onNewMemory = { if (offline()) notify(AgentNotice.Offline) else nav.navigate(MemoryFormRoute) },
                    onOpenKnowledge = { openPath("/knowledge") },
                    onOpenThread = onThread,
                    onLoadMore = model::loadMore,
                    settings = SettingsActions(
                        onRetryTab = model::retry,
                        onEdit = model::editSettings,
                        onSave = model::saveSettings,
                        onColor = model::setColor,
                        onChoosePicture = { if (offline()) notify(AgentNotice.Offline) else picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                        onRemovePicture = model::removePicture,
                        onArchive = { model.archive { nav.popBackStack() } },
                    ),
                ),
            )
            // A skill, routine or memory written on a pushed screen: the tab reads again on return.
            LaunchedEffect(e.lifecycle) {
                var first = true
                e.lifecycle.currentStateFlow.collect { st ->
                    if (st == androidx.lifecycle.Lifecycle.State.RESUMED) {
                        if (first) return@collect run { first = false }
                        when (model.state.value.tab) {
                            AgentTab.SKILLS -> model.reloadSkills()
                            AgentTab.ROUTINES -> model.reloadRoutines()
                            AgentTab.MEMORY -> model.reloadMemory()
                            else -> Unit
                        }
                    }
                }
            }
        }
    }
    composable<SkillRoute> { e ->
        val route = e.toRoute<SkillRoute>()
        val scope = rememberCoroutineScope()
        Noticed { notify ->
            val deps = remember(workspace) { AgentsDeps.of(workspace) }
            val model = remember(route.key) { SkillModel(deps, route.agentId, route.key, scope, offline, notify) }
            LaunchedEffect(model) { model.start() }
            val state by model.state.collectAsStateWithLifecycle()
            val scopes = rememberScopes(deps)
            SkillScreen(
                state,
                offline(),
                canToggle = sh.liaison.core.auth.TokenScopes.granted(AgentAccess.SKILLS_WRITE, scopes),
                SkillActions(
                    onBack = { nav.popBackStack() },
                    onRetry = model::retry,
                    onToggle = model::toggle,
                    onEdit = { state.row.value?.skill?.id?.let { nav.navigate(SkillFormRoute(route.agentId, it)) } },
                    onFork = { model.fork { id -> nav.navigate(SkillRoute(route.agentId, id)) { popUpTo<SkillRoute> { inclusive = true } } } },
                    onDelete = { model.delete { nav.popBackStack() } },
                ),
            )
        }
    }
    composable<SkillFormRoute> { e ->
        val route = e.toRoute<SkillFormRoute>()
        val scope = rememberCoroutineScope()
        Noticed { notify ->
            val model = remember(route) { SkillFormModel(AgentsDeps.of(workspace), route.agentId, route.skillId, scope, offline, notify) }
            LaunchedEffect(model) { model.start() }
            val state by model.state.collectAsStateWithLifecycle()
            SkillFormScreen(state, offline(), route.skillId == null, { nav.popBackStack() }, model::edit) {
                model.save { id -> nav.navigate(SkillRoute(route.agentId, id)) { popUpTo<SkillFormRoute> { inclusive = true } } }
            }
        }
    }
    composable<RoutineRoute> { e ->
        val route = e.toRoute<RoutineRoute>()
        val scope = rememberCoroutineScope()
        Noticed { notify ->
            val deps = remember(workspace) { AgentsDeps.of(workspace) }
            val model = remember(route.routineId) { RoutineModel(deps, route.agentId, route.routineId, scope, offline, notify) }
            LaunchedEffect(e.lifecycle) {
                var first = true
                e.lifecycle.currentStateFlow.collect {
                    if (it != androidx.lifecycle.Lifecycle.State.RESUMED) return@collect
                    // Back from Edit: read the routine again.
                    if (first) model.start() else model.retry()
                    first = false
                }
            }
            Realtime(workspace) { model.onChange(it) }
            val state by model.state.collectAsStateWithLifecycle()
            val scopes = rememberScopes(deps)
            RoutineScreen(
                state,
                offline(),
                canWrite = sh.liaison.core.auth.TokenScopes.granted(AgentAccess.ROUTINES_WRITE, scopes),
                RoutineActions(
                    onBack = { nav.popBackStack() },
                    onRetry = model::retry,
                    onRunNow = model::runNow,
                    onEnabled = model::setEnabled,
                    onEdit = { nav.navigate(RoutineFormRoute(route.agentId, route.routineId)) },
                    onDelete = { model.delete { nav.popBackStack() } },
                    onOpenRun = { runId -> nav.navigate(RunRoute(route.routineId, runId, state.routine.value?.name.orEmpty())) },
                    onOpenThread = onThread,
                    onOlder = model::loadOlder,
                ),
            )
        }
    }
    composable<RoutineFormRoute> { e ->
        val route = e.toRoute<RoutineFormRoute>()
        val scope = rememberCoroutineScope()
        Noticed { notify ->
            val model = remember(route) { RoutineFormModel(AgentsDeps.of(workspace), route.agentId, route.routineId, scope, offline, notify) }
            LaunchedEffect(model) { model.start() }
            val state by model.state.collectAsStateWithLifecycle()
            RoutineFormScreen(state, offline(), route.routineId == null, { nav.popBackStack() }, model::edit) {
                model.save { id ->
                    if (route.routineId == null) nav.navigate(RoutineRoute(route.agentId, id)) { popUpTo<RoutineFormRoute> { inclusive = true } } else nav.popBackStack()
                }
            }
        }
    }
    composable<RunRoute> { e ->
        val route = e.toRoute<RunRoute>()
        val scope = rememberCoroutineScope()
        val model = remember(route) { RunModel(AgentsDeps.of(workspace), route.routineId, route.runId, scope) }
        LaunchedEffect(model) { model.start() }
        val state by model.state.collectAsStateWithLifecycle()
        RunScreen(route.title, state, offline(), { nav.popBackStack() }, model::start)
    }
    composable<MemoryFileRoute> { e ->
        val route = e.toRoute<MemoryFileRoute>()
        val scope = rememberCoroutineScope()
        Noticed { notify ->
            val deps = remember(workspace) { AgentsDeps.of(workspace) }
            val model = remember(route) { MemoryFileModel(deps, route.agentId, route.path, scope, offline, notify) }
            LaunchedEffect(model) { model.start() }
            val state by model.state.collectAsStateWithLifecycle()
            val scopes = rememberScopes(deps)
            MemoryFileScreen(
                route.path,
                state,
                offline(),
                canWrite = sh.liaison.core.auth.TokenScopes.granted(AgentAccess.MEMORY_WRITE, scopes),
                editable = model.editable,
                threadHandle = model.threadHandle,
                typed = model.typedEntry != null,
                agentDisplay = agentName(route.agentName),
                MemoryFileActions(
                    onBack = { nav.popBackStack() },
                    onRetry = model::start,
                    onEdit = model::startEditing,
                    onCancel = model::cancelEditing,
                    onText = model::setText,
                    onSave = model::save,
                    onForget = { model.forget { nav.popBackStack() } },
                    onDelete = { model.delete { nav.popBackStack() } },
                ),
            )
        }
    }
    composable<MemoryFormRoute> {
        val scope = rememberCoroutineScope()
        Noticed { notify ->
            val model = remember(workspace) { MemoryFormModel(AgentsDeps.of(workspace), scope, offline, notify) }
            val state by model.state.collectAsStateWithLifecycle()
            MemoryFormScreen(state, offline(), { nav.popBackStack() }, model::edit) { model.save { nav.popBackStack() } }
        }
    }
}

@Composable
private fun Realtime(workspace: WorkspaceModel, onChange: (AgentChange) -> Unit) {
    val session by workspace.realtime.collectAsStateWithLifecycle()
    val handler by rememberUpdatedState(onChange)
    LaunchedEffect(session) {
        session?.events?.collect { e -> AgentChange.of(e)?.let(handler) }
    }
}

/** A screen with its one-line messages below it. */
@Composable
internal fun Noticed(content: @Composable (notify: (AgentNotice) -> Unit) -> Unit) {
    var notice by remember { mutableStateOf<AgentNotice?>(null) }
    Box(Modifier.fillMaxSize()) {
        content { notice = it }
        notice?.let { n ->
            LaunchedEffect(n) {
                delay(4_000)
                if (notice == n) notice = null
            }
            Toast(message = noticeText(n), onDismiss = { notice = null }, modifier = Modifier.align(Alignment.BottomCenter).padding(16.dp).testTag(AgentTags.NOTICE))
        }
    }
}
