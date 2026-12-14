// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agents

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.PrimaryScrollableTabRow
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.liaison.core.agents.AgentAccess
import sh.liaison.core.agents.AgentColor
import sh.liaison.core.agents.AgentMemory
import sh.liaison.core.agents.AgentTab
import sh.liaison.core.agents.ChannelOption
import sh.liaison.core.agents.MemoryGroup
import sh.liaison.core.agents.RoutineRowView
import sh.liaison.core.agents.RoutineStatus
import sh.liaison.core.agents.Routines
import sh.liaison.core.agents.SkillRowView
import sh.liaison.core.contract.GetAgentDataRunsOn
import sh.liaison.core.contract.ListAgentsDataItem
import sh.liaison.core.contract.ListRoutineTemplatesDataItem
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.AvatarKind
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonIcons
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.shell.capabilityName
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags

// ---- chrome ----------------------------------------------------------------------------------

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AgentScaffold(
    title: String,
    testTag: String,
    offline: Boolean,
    stale: Boolean,
    onBack: (() -> Unit)?,
    actions: @Composable RowScope.() -> Unit = {},
    content: @Composable () -> Unit,
) {
    Scaffold(
        modifier = Modifier.testTag(testTag),
        topBar = {
            TopAppBar(
                title = { Text(title) },
                navigationIcon = {
                    if (onBack != null) IconButton(onClick = onBack, modifier = Modifier.testTag(AppTags.BACK)) { Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back)) }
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

/** Skeleton rows in the final layout (no spinner page). */
@Composable
internal fun Skeleton(testTag: String, count: Int = 4) {
    Column(Modifier.fillMaxWidth().testTag(testTag)) {
        repeat(count) {
            Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).height(40.dp).background(MaterialTheme.colorScheme.surfaceContainerHigh, RoundedCornerShape(6.dp)))
        }
    }
}

/** A read that failed or was refused: never an empty state (checklist item 10). */
@Composable
internal fun ProblemState(problem: AgentProblem, onRetry: () -> Unit, testTag: String = AgentTags.TAB_FAILED) {
    when (problem) {
        AgentProblem.NO_ACCESS -> Text(stringResource(R.string.kernel_agents_noAccess), Modifier.padding(16.dp).testTag(AgentTags.TAB_NO_ACCESS), color = MaterialTheme.colorScheme.onSurfaceVariant)
        AgentProblem.RATE_LIMITED -> ErrorState(stringResource(R.string.kernel_agentProfileRateLimited), onRetry = onRetry, testTag = testTag)
        AgentProblem.GONE -> ErrorState(stringResource(R.string.kernel_agentProfileNotFound), testTag = testTag)
        AgentProblem.FAILED -> ErrorState(stringResource(R.string.native_agents_tabFailed), onRetry = onRetry, testTag = testTag)
    }
}

/** An agent's disc: its picture's initials on its colour. */
@Composable
internal fun AgentDisc(name: String, agentId: String, color: Long?, size: Int = 40) {
    Box(Modifier.size(size.dp).clip(CircleShape).background(AgentColor.of(agentId, color).color()), contentAlignment = Alignment.Center) {
        Avatar(name, kind = AvatarKind.Agent, size = (size - 4).dp, seed = agentId, agentColor = color)
    }
}

/** One trivial confirm naming the target (destructive actions; owner rule: modals only for trivial confirms). */
@Composable
internal fun Confirm(title: String, confirm: String, onConfirm: () -> Unit, onDismiss: () -> Unit, body: String? = null) {
    LiaisonAlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag(AgentTags.CONFIRM),
        title = { Text(title) },
        text = body?.let { { Text(it) } },
        confirmButton = { TextButton(onClick = { onDismiss(); onConfirm() }, modifier = Modifier.testTag(AgentTags.CONFIRM_OK)) { Text(confirm) } },
        dismissButton = { TextButton(onClick = onDismiss, modifier = Modifier.testTag("agents.confirm.cancel")) { Text(stringResource(R.string.kernel_agents_cancel)) } },
    )
}

// ---- directory -------------------------------------------------------------------------------

class DirectoryActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onQuery: (String) -> Unit,
    val onOpenAgent: (handle: String) -> Unit,
    val onOpenRoutine: (agentHandle: String) -> Unit,
    val onNewAgent: () -> Unit,
)

/** The agents directory and switcher: every agent, and a search across agents, skills, routines and memory. */
@Composable
fun AgentsDirectoryScreen(state: DirectoryState, offline: Boolean, actions: DirectoryActions) {
    AgentScaffold(stringResource(R.string.kernel_nav_agents), AgentTags.DIRECTORY, offline, state.agents.stale, actions.onBack, actions = {
        if (state.canCreate) IconButton(onClick = actions.onNewAgent, modifier = Modifier.testTag(AgentTags.NEW_AGENT)) { Icon(LiaisonIcons.Add, contentDescription = stringResource(R.string.kernel_agents_newAgent)) }
    }) {
        val agents = state.agents.value
        LazyColumn(Modifier.fillMaxSize()) {
            item(key = "search") {
                OutlinedTextField(
                    value = state.query,
                    onValueChange = actions.onQuery,
                    label = { Text(stringResource(R.string.kernel_agents_searchPlaceholder)) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(AgentTags.DIRECTORY_SEARCH),
                )
            }
            val results = state.results
            when {
                state.query.isNotBlank() && state.searchFailed -> item(key = "sfail") { ErrorState(stringResource(R.string.native_agents_tabFailed)) }
                state.query.isNotBlank() && results != null -> {
                    val none = results.agents.isEmpty() && results.skills.isEmpty() && results.routines.isEmpty() && results.memories.isEmpty()
                    if (none) item(key = "snone") { Text(stringResource(R.string.kernel_agents_searchEmpty), Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    if (results.agents.isNotEmpty()) {
                        item(key = "h-a") { SectionHeader(stringResource(R.string.kernel_agents_searchGroupAgents)) }
                        items(results.agents, key = { "a-${it.agentId}" }) { a -> ListRow(agentName(a.displayName), supporting = a.handle, onClick = { actions.onOpenAgent(a.handle.removePrefix("@")) }) }
                    }
                    if (results.skills.isNotEmpty()) {
                        item(key = "h-s") { SectionHeader(stringResource(R.string.kernel_agents_searchGroupSkills)) }
                        items(results.skills, key = { "s-${it.id}" }) { s -> ListRow(s.name, supporting = s.description, meta = agentName(s.agentName), onClick = { actions.onOpenAgent(s.agentHandle.removePrefix("@")) }) }
                    }
                    if (results.routines.isNotEmpty()) {
                        item(key = "h-r") { SectionHeader(stringResource(R.string.kernel_agents_searchGroupRoutines)) }
                        items(results.routines, key = { "r-${it.id}" }) { r -> ListRow(r.name, supporting = r.description, meta = agentName(r.agentName), onClick = { actions.onOpenRoutine(r.agentHandle.removePrefix("@")) }) }
                    }
                    if (results.memories.isNotEmpty()) {
                        item(key = "h-m") { SectionHeader(stringResource(R.string.kernel_agents_searchGroupMemory)) }
                        items(results.memories, key = { "m-${it.agentId}-${it.path}" }) { m -> ListRow(m.name, supporting = m.description, meta = agentName(m.agentName), onClick = { actions.onOpenAgent(m.agentHandle.removePrefix("@")) }) }
                    }
                }
                agents == null && state.agents.problem != null -> item(key = "fail") { ProblemState(state.agents.problem, actions.onRetry, AgentTags.DIRECTORY_FAILED) }
                agents == null -> item(key = "load") { Skeleton("agents.directory.loading") }
                else -> items(agents, key = { it.id }) { a -> DirectoryRow(a, actions.onOpenAgent) }
            }
        }
    }
}

@Composable
private fun DirectoryRow(a: ListAgentsDataItem, onOpen: (String) -> Unit) {
    ListRow(
        title = agentName(a.displayName),
        supporting = a.purpose.ifBlank { null },
        overline = a.handle,
        leading = { AgentDisc(a.displayName, a.id, a.avatarColor) },
        onClick = { onOpen(a.handle.removePrefix("@")) },
        testTag = AgentTags.agent(a.id),
    )
}

// ---- the page --------------------------------------------------------------------------------

class PageActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onSwitch: () -> Unit,
    val onTab: (AgentTab) -> Unit,
    val onMessage: () -> Unit,
    val onToggleInstructions: () -> Unit,
    val channelOptions: suspend () -> List<ChannelOption>?,
    val onAddToChannel: (ChannelOption) -> Unit,
    val onOpenChannel: (String) -> Unit,
    val onNewSkill: () -> Unit,
    val onOpenSkill: (SkillRowView) -> Unit,
    val onToggleAppSkill: (SkillRowView) -> Unit,
    val onNewRoutine: () -> Unit,
    val onOpenRoutine: (String) -> Unit,
    val onRoutineEnabled: (String, Boolean) -> Unit,
    val onEnableTemplate: (ListRoutineTemplatesDataItem, String?) -> Unit,
    val onMemoryQuery: (String) -> Unit,
    val onMemorySearch: () -> Unit,
    val onOpenMemory: (String) -> Unit,
    val onNewMemory: () -> Unit,
    val onOpenKnowledge: () -> Unit,
    val onOpenThread: (String) -> Unit,
    val onLoadMore: () -> Unit,
    val settings: SettingsActions,
)

/**
 * One agent's page: the header (picture, name, kind, "{User}'s agent", where it runs, Message)
 * and the tabs the viewer may open, scrolling across; a tab without its right is absent.
 */
@Composable
fun AgentPageScreen(state: AgentPageState, offline: Boolean, actions: PageActions) {
    val page = state.page.value
    val title = page?.let { agentName(it.detail.displayName) } ?: stringResource(R.string.kernel_nav_agent)
    AgentScaffold(title, AgentTags.PAGE, offline, state.page.stale, actions.onBack, actions = {
        IconButton(onClick = actions.onSwitch, modifier = Modifier.testTag(AgentTags.DIRECTORY)) { Icon(sh.liaison.mobile.ui.AppIcons.Search, contentDescription = stringResource(R.string.kernel_agents_searchPlaceholder)) }
    }) {
        val access = state.access
        when {
            page == null && state.page.problem != null -> when (state.page.problem) {
                AgentProblem.GONE, AgentProblem.NO_ACCESS -> ErrorState(stringResource(R.string.kernel_agentProfileNotFound), testTag = AgentTags.PAGE_GONE)
                AgentProblem.RATE_LIMITED -> ErrorState(stringResource(R.string.kernel_agentProfileRateLimited), onRetry = actions.onRetry, testTag = AgentTags.PAGE_FAILED)
                AgentProblem.FAILED -> ErrorState(stringResource(R.string.native_agents_loadFailed), onRetry = actions.onRetry, testTag = AgentTags.PAGE_FAILED)
            }
            page == null || access == null -> Skeleton(AgentTags.PAGE_LOADING, 6)
            else -> Column(Modifier.fillMaxSize()) {
                Header(state, access, actions)
                val tabs = access.visibleTabs
                PrimaryScrollableTabRow(selectedTabIndex = tabs.indexOf(state.tab).coerceAtLeast(0), edgePadding = 8.dp) {
                    tabs.forEach { t ->
                        Tab(selected = t == state.tab, onClick = { actions.onTab(t) }, text = { Text(tabLabel(t)) }, modifier = Modifier.testTag(AgentTags.tab(t)))
                    }
                }
                Box(Modifier.weight(1f)) {
                    when (state.tab) {
                        AgentTab.OVERVIEW -> OverviewTab(state, access, actions)
                        AgentTab.SKILLS -> SkillsTab(state, access, actions)
                        AgentTab.ROUTINES -> RoutinesTab(state, access, actions)
                        AgentTab.MEMORY -> MemoryTab(state, access, actions)
                        AgentTab.KNOWLEDGE -> KnowledgeTab(state, actions)
                        AgentTab.ACTIVITY -> ActivityTab(state, actions)
                        AgentTab.SETTINGS -> SettingsTab(state, access, offline, actions.settings)
                    }
                }
            }
        }
    }
}

@Composable
private fun Header(state: AgentPageState, access: AgentAccess, actions: PageActions) {
    val d = state.page.value!!.detail
    Row(Modifier.fillMaxWidth().padding(16.dp).testTag(AgentTags.HEADER), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        AgentDisc(d.displayName, d.id, d.avatarColor, 48)
        Column(Modifier.weight(1f)) {
            Text(agentName(d.displayName), style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
            kindLabel(state.page.value!!.kind)?.let { Text("$it · ${d.handle}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag(AgentTags.KIND)) }
            Text(
                stringResource(if (d.runsOn == GetAgentDataRunsOn.LOCAL) R.string.kernel_agents_runsOnLocal else R.string.kernel_agents_runsOnLiaison),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (access.canCorrespond) {
            SecondaryButton(stringResource(R.string.kernel_agents_message), actions.onMessage, testTag = AgentTags.MESSAGE, enabled = "message" !in state.busy)
        }
    }
}

// ---- overview --------------------------------------------------------------------------------

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun OverviewTab(state: AgentPageState, access: AgentAccess, actions: PageActions) {
    val d = state.page.value!!.detail
    var picking by remember { mutableStateOf<List<ChannelOption>?>(null) }
    var askChannels by remember { mutableStateOf(false) }
    if (askChannels) {
        androidx.compose.runtime.LaunchedEffect(Unit) {
            picking = actions.channelOptions() ?: emptyList()
            askChannels = false
        }
    }
    LazyColumn(Modifier.fillMaxSize()) {
        item(key = "purpose-h") { SectionHeader(stringResource(R.string.kernel_agents_purpose)) }
        item(key = "purpose") {
            Text(
                d.purpose.ifBlank { stringResource(R.string.kernel_agents_purposeEmpty) },
                Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag(AgentTags.PURPOSE),
                color = if (d.purpose.isBlank()) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
            )
        }
        item(key = "charter-h") { SectionHeader(stringResource(R.string.kernel_agents_charter)) }
        item(key = "charter") {
            Column(Modifier.padding(horizontal = 16.dp)) {
                Text(stringResource(R.string.kernel_agents_charterBody, agentName(d.displayName)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                TextButton(onClick = actions.onToggleInstructions, modifier = Modifier.testTag(AgentTags.SHOW_INSTRUCTIONS)) {
                    Text(stringResource(if (state.showInstructions) R.string.kernel_agents_hideInstructions else R.string.kernel_agents_showInstructions))
                }
                if (state.showInstructions) {
                    val def = state.definition
                    when {
                        def.value != null -> Text(def.value.systemPrompt.ifBlank { stringResource(R.string.kernel_agents_instructionsEmpty) }, style = MaterialTheme.typography.bodySmall, modifier = Modifier.testTag(AgentTags.INSTRUCTIONS))
                        def.problem != null -> ProblemState(def.problem, actions.onToggleInstructions)
                        else -> Skeleton("agents.overview.instructions.loading", 2)
                    }
                }
            }
        }
        item(key = "cap-h") { SectionHeader(stringResource(R.string.kernel_agents_capabilities)) }
        item(key = "cap") {
            if (d.capabilityCategories.isEmpty()) {
                Text(stringResource(R.string.kernel_agents_capabilitiesEmpty), Modifier.padding(horizontal = 16.dp, vertical = 4.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
            } else {
                FlowRow(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    d.capabilityCategories.forEach { Text(capabilityName(it), Modifier.background(MaterialTheme.colorScheme.surfaceContainerHigh, RoundedCornerShape(8.dp)).padding(horizontal = 10.dp, vertical = 6.dp), style = MaterialTheme.typography.labelLarge) }
                }
            }
        }
        item(key = "ch-h") { SectionHeader(stringResource(R.string.kernel_agents_channels)) }
        if (d.channels.isEmpty()) {
            item(key = "ch-none") { Text(stringResource(R.string.kernel_agents_channelsEmpty), Modifier.padding(horizontal = 16.dp, vertical = 4.dp), color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        items(d.channels, key = { "ch-${it.id}" }) { c -> ListRow(c.name, supporting = c.handle, onClick = { actions.onOpenChannel(c.id) }) }
        if (access.canAddToChannel) {
            item(key = "ch-add") {
                SecondaryButton(stringResource(R.string.kernel_agents_addToChannel), { askChannels = true }, Modifier.padding(16.dp), testTag = AgentTags.ADD_TO_CHANNEL)
            }
        }
        d.lastActivityAt?.let { at ->
            item(key = "last") {
                Text(stringResource(R.string.kernel_agents_lastActivity, relativeIso(at, LocalAgentsClock.current()) ?: at), Modifier.padding(16.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
    picking?.let { options ->
        LiaisonBottomSheet(onDismissRequest = { picking = null }, modifier = Modifier.testTag("agents.channels")) {
            Column(Modifier.padding(bottom = 24.dp)) {
                SectionHeader(stringResource(R.string.kernel_agents_addToChannel))
                if (options.isEmpty()) Text(stringResource(R.string.native_agents_noChannels), Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                options.forEach { c -> ListRow(c.name, onClick = { picking = null; actions.onAddToChannel(c) }) }
            }
        }
    }
}

// ---- skills ----------------------------------------------------------------------------------

@Composable
private fun SkillsTab(state: AgentPageState, access: AgentAccess, actions: PageActions) {
    val snap = state.skills
    val sections = snap.value?.sections
    LazyColumn(Modifier.fillMaxSize()) {
        if (access.canCreateSkill) item(key = "new") { SecondaryButton(stringResource(R.string.kernel_agents_newSkill), actions.onNewSkill, Modifier.padding(16.dp), testTag = AgentTags.NEW_SKILL) }
        when {
            sections == null && snap.problem != null -> item(key = "fail") { ProblemState(snap.problem, actions.settings.onRetryTab) }
            sections == null -> item(key = "load") { Skeleton("agents.skills.loading") }
            sections.isEmpty -> item(key = "empty") { EmptyState(stringResource(R.string.kernel_agents_skillsEmpty), testTag = AgentTags.SKILLS_EMPTY) }
            else -> {
                if (sections.grouped) item(key = "own-h") { SectionHeader(stringResource(R.string.kernel_agents_groupAgentSkills)) }
                items(sections.own, key = { it.key }) { r -> ListRow(r.skill.name, supporting = r.skill.description, onClick = { actions.onOpenSkill(r) }, testTag = AgentTags.skill(r.key)) }
                if (sections.grouped) item(key = "app-h") { SectionHeader(stringResource(R.string.kernel_agents_groupAppSkills)) }
                items(sections.app, key = { it.key }) { r ->
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        ListRow(r.skill.name, Modifier.weight(1f), supporting = r.skill.description, overline = r.skill.appName, onClick = { actions.onOpenSkill(r) }, testTag = AgentTags.skill(r.key))
                        if (access.canToggleAppSkills) {
                            Switch(checked = r.appEnabled, onCheckedChange = { actions.onToggleAppSkill(r) }, enabled = "skill:${r.key}" !in state.busy, modifier = Modifier.padding(end = 16.dp).testTag(AgentTags.appSkillSwitch(r.key)).semantics { contentDescription = r.skill.name })
                        }
                    }
                }
            }
        }
    }
}

// ---- routines --------------------------------------------------------------------------------

@Composable
private fun RoutinesTab(state: AgentPageState, access: AgentAccess, actions: PageActions) {
    val all = state.routines
    val now = LocalAgentsClock.current()
    var setup by remember { mutableStateOf<ListRoutineTemplatesDataItem?>(null) }
    LazyColumn(Modifier.fillMaxSize()) {
        if (access.canCreateRoutine) item(key = "new") { SecondaryButton(stringResource(R.string.kernel_agents_newRoutine), actions.onNewRoutine, Modifier.padding(16.dp), testTag = AgentTags.NEW_ROUTINE) }
        val list = all.value
        when {
            list == null && all.problem != null -> item(key = "fail") { ProblemState(all.problem, actions.settings.onRetryTab) }
            list == null -> item(key = "load") { Skeleton("agents.routines.loading") }
            list.isEmpty() -> item(key = "empty") { EmptyState(stringResource(R.string.kernel_agents_routinesEmpty), testTag = AgentTags.ROUTINES_EMPTY) }
            else -> Routines.sections(list, now).forEach { section ->
                section.group?.let { g -> item(key = "h-$g") { SectionHeader(groupLabel(g)) } }
                items(section.rows, key = { it.id }) { r -> RoutineRow(r, now, access, "routine:${r.id}" in state.busy, actions) }
            }
        }
        if (state.templates.isNotEmpty()) {
            item(key = "tpl-h") { SectionHeader(stringResource(R.string.kernel_agents_appTemplates), testTag = AgentTags.TEMPLATES) }
            items(state.templates, key = { "tpl-${it.appName}/${it.templateKey}" }) { t ->
                ListRow(
                    t.templateKey,
                    supporting = t.description,
                    overline = t.appName,
                    meta = stringResource(if (t.enabled) R.string.kernel_agents_enabled else R.string.kernel_agents_enable),
                    onClick = if (t.enabled) null else ({ setup = t }),
                    testTag = AgentTags.template("${t.appName}/${t.templateKey}"),
                )
            }
        }
    }
    setup?.let { t -> TemplateSheet(t, onDismiss = { setup = null }) { time -> setup = null; actions.onEnableTemplate(t, time) } }
}

@Composable
internal fun RoutineRow(r: RoutineRowView, now: Long, access: AgentAccess, busy: Boolean, actions: PageActions) {
    val routine = r.routine
    val next = r.nextRunAt
    val second = when {
        r.done -> stringResource(R.string.kernel_agents_completed)
        r.paused -> RoutineStatus.stoppedReason(routine.lastRunError) ?: routineStatusText(routine.status)
        !routine.enabled -> stringResource(if (routine.kind == "event") R.string.kernel_agents_eventOff else R.string.kernel_agents_scheduleOff)
        next != null -> stringResource(R.string.kernel_agents_nextRun, if (next <= now) stringResource(R.string.kernel_agentUi_nextFireImminent) else relative(next, now))
        else -> null
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        ListRow(
            routine.title?.takeIf { it.isNotBlank() } ?: routine.name,
            Modifier.weight(1f),
            overline = scheduleText(r.schedule),
            supporting = second,
            meta = r.lastRunStatus?.let { runStatusText(it) },
            onClick = { actions.onOpenRoutine(routine.id) },
            testTag = AgentTags.routine(routine.id),
        )
        if (routine.canWrite && access.canWriteRoutines && !r.done) {
            Switch(checked = routine.enabled, onCheckedChange = { actions.onRoutineEnabled(routine.id, it) }, enabled = !busy, modifier = Modifier.padding(end = 16.dp).testTag(AgentTags.routineSwitch(routine.id)).semantics { contentDescription = routine.title?.takeIf { it.isNotBlank() } ?: routine.name })
        }
    }
}

@Composable
private fun TemplateSheet(t: ListRoutineTemplatesDataItem, onDismiss: () -> Unit, onTurnOn: (String?) -> Unit) {
    var time by remember { mutableStateOf("09:00") }
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag("agents.template.sheet")) {
        Column(Modifier.padding(16.dp).padding(bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(t.templateKey, style = MaterialTheme.typography.titleMedium)
            Text(t.description, style = MaterialTheme.typography.bodyMedium)
            if (t.kind == "recurring") {
                OutlinedTextField(time, { time = it }, label = { Text(stringResource(R.string.kernel_agents_templateSetupTime)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("agents.template.time"))
            }
            PrimaryButton(stringResource(R.string.kernel_agents_templateSetupTurnOn), { onTurnOn(if (t.kind == "recurring") time.trim() else null) }, testTag = "agents.template.turnOn")
        }
    }
}

// ---- memory ----------------------------------------------------------------------------------

@Composable
private fun MemoryTab(state: AgentPageState, access: AgentAccess, actions: PageActions) {
    val tree = state.memory
    LazyColumn(Modifier.fillMaxSize()) {
        item(key = "search") {
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    state.memoryQuery,
                    actions.onMemoryQuery,
                    label = { Text(stringResource(R.string.kernel_agentMemorySearchPlaceholder)) },
                    singleLine = true,
                    modifier = Modifier.weight(1f).testTag(AgentTags.MEMORY_SEARCH),
                )
                TextButton(onClick = actions.onMemorySearch, modifier = Modifier.testTag("agents.memory.searchRun")) { Text(stringResource(R.string.kernel_agentMemorySearchRun)) }
            }
        }
        if (access.canWriteMemory) item(key = "new") { SecondaryButton(stringResource(R.string.kernel_agentForms_memoryNew), actions.onNewMemory, Modifier.padding(horizontal = 16.dp), testTag = AgentTags.MEMORY_NEW) }
        if (state.memoryQuery.isNotBlank() && (state.memoryHits.loading || state.memoryHits.value != null || state.memoryHits.problem != null)) {
            val hits = state.memoryHits
            when {
                hits.problem != null -> item(key = "hfail") { Text(stringResource(R.string.kernel_agentMemorySearchFailed), Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error) }
                hits.value == null -> item(key = "hload") { Skeleton("agents.memory.searching", 2) }
                hits.value.isEmpty() -> item(key = "hnone") { Text(stringResource(R.string.kernel_agentMemorySearchEmpty), Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant) }
                else -> items(hits.value, key = { "hit-${it.key}" }) { h -> ListRow(h.path ?: h.threadHandle ?: h.key, supporting = h.snippet, onClick = h.path?.let { p -> { actions.onOpenMemory(p) } }) }
            }
            return@LazyColumn
        }
        val t = tree.value
        when {
            t == null && tree.problem != null -> item(key = "fail") {
                if (tree.problem == AgentProblem.NO_ACCESS) Text(stringResource(R.string.kernel_agentProfileMemoryDenied), Modifier.padding(16.dp).testTag(AgentTags.TAB_NO_ACCESS))
                else ErrorState(stringResource(R.string.kernel_agentMemoryLoadFailed), onRetry = actions.settings.onRetryTab, testTag = AgentTags.TAB_FAILED)
            }
            t == null -> item(key = "load") { Skeleton("agents.memory.loading") }
            else -> {
                if (t.index.full) item(key = "full") { Text(stringResource(R.string.kernel_agentMemoryIndexFull), Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error) }
                else if (t.index.nearLimit) item(key = "near") { Text(stringResource(R.string.kernel_agentMemoryIndexNearLimit, t.index.lines.toString(), AgentMemory.INDEX_MAX_LINES.toString()), Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant) }
                val view = AgentMemory.view(t.files, access.scopes)
                if (t.files.isEmpty()) item(key = "empty") { Text(stringResource(R.string.kernel_agentMemoryEmpty), Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant) }
                MemoryGroup.entries.forEach { g ->
                    item(key = "g-$g") { SectionHeader(memoryGroupLabel(g), testTag = AgentTags.memoryGroup(g)) }
                    val files = view.groups[g].orEmpty()
                    if (files.isEmpty()) item(key = "ge-$g") { Text(stringResource(R.string.kernel_agentMemoryGroupEmpty), Modifier.padding(horizontal = 16.dp, vertical = 4.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    items(files, key = { "f-${it.path}" }) { f -> ListRow(f.name, supporting = f.description.ifBlank { null }, overline = f.path, onClick = { actions.onOpenMemory(f.path) }, testTag = AgentTags.memoryFile(f.path)) }
                }
                if (view.hidden > 0) item(key = "hidden") { Text(stringResource(R.string.kernel_agentMemoryHiddenEntries, view.hidden.toString()), Modifier.padding(16.dp).testTag(AgentTags.MEMORY_HIDDEN), style = MaterialTheme.typography.bodySmall) }
            }
        }
    }
}

// ---- knowledge and activity ------------------------------------------------------------------

@Composable
private fun KnowledgeTab(state: AgentPageState, actions: PageActions) {
    val k = state.knowledge
    val now = LocalAgentsClock.current()
    LazyColumn(Modifier.fillMaxSize()) {
        val list = k.value
        when {
            list == null && k.problem != null -> item(key = "fail") { ProblemState(k.problem, actions.settings.onRetryTab) }
            list == null -> item(key = "load") { Skeleton("agents.knowledge.loading") }
            list.isEmpty() -> item(key = "empty") { EmptyState(stringResource(R.string.kernel_agents_knowledgeEmpty), testTag = AgentTags.KNOWLEDGE_EMPTY) }
            else -> items(list, key = { it.id }) { c ->
                val docs = when (val n = c.documentCount) {
                    null, 0L -> stringResource(R.string.kernel_agents_knowledgeNoDocuments)
                    1L -> stringResource(R.string.kernel_agents_knowledgeDocumentOne)
                    else -> stringResource(R.string.kernel_agents_knowledgeDocumentsMany, n.toString())
                }
                val updated = relativeIso(c.lastUpdatedAt, now)?.let { stringResource(R.string.kernel_agents_knowledgeUpdated, it) }
                ListRow(c.collectionName ?: c.collectionId, supporting = listOfNotNull(docs, updated).joinToString(" · "), testTag = AgentTags.knowledge(c.id))
            }
        }
        item(key = "open") { SecondaryButton(stringResource(R.string.kernel_agents_openInKnowledge), actions.onOpenKnowledge, Modifier.padding(16.dp), testTag = AgentTags.OPEN_KNOWLEDGE) }
    }
}

@Composable
private fun ActivityTab(state: AgentPageState, actions: PageActions) {
    val a = state.activity
    val now = LocalAgentsClock.current()
    LazyColumn(Modifier.fillMaxSize()) {
        val pages = a.value
        when {
            pages == null && a.problem != null -> item(key = "fail") {
                if (a.problem == AgentProblem.FAILED) ErrorState(stringResource(R.string.kernel_agents_activityError), onRetry = actions.settings.onRetryTab, testTag = AgentTags.TAB_FAILED)
                else ProblemState(a.problem, actions.settings.onRetryTab)
            }
            pages == null -> item(key = "load") { Skeleton("agents.activity.loading") }
            pages.rows.isEmpty() -> item(key = "empty") { EmptyState(stringResource(R.string.kernel_agents_activityNone), body = stringResource(R.string.kernel_agents_activityEmpty), testTag = AgentTags.ACTIVITY_EMPTY) }
            else -> {
                itemsIndexed(pages.rows, key = { _, r -> r.key }) { i, r ->
                    val badge = when {
                        r.local -> stringResource(R.string.kernel_agents_activityLocalBadge)
                        r.onComputer -> stringResource(R.string.kernel_agents_activityNodeBadge)
                        else -> null
                    }
                    ListRow(
                        // The agent's act, said as the agent's: never written as the viewer's own.
                        activityText(r.labelKey, r.item.summary),
                        supporting = r.item.threadName ?: r.item.threadId?.let { stringResource(R.string.kernel_agents_activityThread) },
                        meta = listOfNotNull(badge, relativeIso(r.item.at, now)).joinToString(" · "),
                        onClick = r.item.threadId?.let { id -> { actions.onOpenThread(id) } },
                        testTag = AgentTags.activity(i),
                    )
                }
                if (pages.hasMore) item(key = "more") {
                    Column(Modifier.padding(16.dp)) {
                        if (state.moreFailed) Text(stringResource(R.string.kernel_agents_activityError), color = MaterialTheme.colorScheme.error)
                        SecondaryButton(stringResource(R.string.kernel_agents_activityLoadMore), actions.onLoadMore, enabled = !state.loadingMore, testTag = AgentTags.LOAD_MORE)
                    }
                }
            }
        }
    }
}

/** Space so the last row clears a floating control. */
@Composable
internal fun BottomSpace() = Spacer(Modifier.height(24.dp).width(1.dp))
