// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.toRoute
import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.ListRoutineTemplatesDataItem
import sh.liaison.core.contract.ListRoutinesDataItem
import sh.liaison.core.projects.AutomationDraft
import sh.liaison.core.projects.AutomationProblem
import sh.liaison.core.projects.AutomationStatus
import sh.liaison.core.projects.Project
import sh.liaison.core.projects.ProjectAutomations
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.shell.TabPage

/** app-tab:projects:automations: a project's Automations. */
@Serializable data class AutomationsRoute(val projectId: String)

/** "New automation" of a project (a pushed page, never a popup). */
@Serializable data class NewAutomationRoute(val projectId: String)

object AutomationTags {
    const val SCREEN = "automations-screen"
    const val EMPTY = "automations-empty"
    const val FAILED = "automations-failed"
    const val REFUSED = "automations-refused"
    const val NEW = "automations-new"
    const val NEW_SCREEN = "automation-new"
    const val NAME = "automation-new-name"
    const val DESCRIPTION = "automation-new-description"
    const val MISSING = "automation-new-missing"
    const val SAVE = "automation-new-save"
    const val SAVE_FAILED = "automation-new-failed"
    fun row(id: String) = "automations-row-$id"
    fun switch(id: String) = "automations-switch-$id"
    fun template(key: String) = "automation-template-$key"
    fun status(label: String) = "automation-new-status-$label"
}

data class AutomationsState(
    val project: Project? = null,
    val rows: List<ListRoutinesDataItem>? = null,
    val failed: Boolean = false,
    val refused: Boolean = false,
    val toggling: Set<String> = emptySet(),
    val templates: List<ListRoutineTemplatesDataItem>? = null,
    val draft: AutomationDraft? = null,
    val saving: Boolean = false,
    val saveFailed: Boolean = false,
)

/** The project's automations through the routines routes; the rules are the core's (same as iOS). */
class AutomationsModel(
    private val api: LiaisonApi,
    private val projects: sh.liaison.core.projects.ProjectsClient,
    val projectId: String,
    private val scope: CoroutineScope,
    private val now: () -> Long = { System.currentTimeMillis() },
) {
    private val _state = MutableStateFlow(AutomationsState())
    val state: StateFlow<AutomationsState> = _state.asStateFlow()

    private suspend fun <T> attempt(block: suspend () -> T): T? = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    fun load() {
        _state.update { it.copy(failed = false) }
        scope.launch { reload() }
    }

    private suspend fun reload() {
        if (_state.value.project == null) attempt { projects.project(projectId) }?.let { p -> _state.update { it.copy(project = p) } }
        val mine = attempt { api.listRoutines(visibility = "mine", includeLastRun = "1") }
        val shared = attempt { api.listRoutines(visibility = "shared", includeLastRun = "1") }
        _state.update {
            if (mine == null || shared == null) it.copy(failed = it.rows == null)
            else it.copy(rows = ProjectAutomations.forProject(mine, shared, projectId), failed = false)
        }
    }

    fun setEnabled(row: ListRoutinesDataItem, on: Boolean) {
        if (row.id in _state.value.toggling) return
        _state.update { it.copy(toggling = it.toggling + row.id, refused = false) }
        scope.launch {
            val ok = attempt { api.updateRoutine(row.id, ProjectAutomations.enabledRequest(on)) } != null
            _state.update { it.copy(toggling = it.toggling - row.id, refused = !ok) }
            reload()
        }
    }

    fun loadTemplates() {
        if (_state.value.templates != null) return
        scope.launch {
            val all = attempt { api.listRoutineTemplates() }.orEmpty()
            _state.update { it.copy(templates = ProjectAutomations.templates(all)) }
        }
    }

    fun start(template: ListRoutineTemplatesDataItem, templateTitle: String) {
        val p = _state.value.project ?: return
        val draft = ProjectAutomations.draft(template, p.id, p.name, p.statuses.map { AutomationStatus(it.id, it.label) }, templateTitle, now())
        _state.update { it.copy(draft = draft, saveFailed = false) }
    }

    fun edit(transform: (AutomationDraft) -> AutomationDraft) = _state.update { s -> s.copy(draft = s.draft?.let(transform)) }

    fun clearDraft() = _state.update { it.copy(draft = null, saveFailed = false) }

    fun save(onDone: () -> Unit) {
        val draft = _state.value.draft ?: return
        if (ProjectAutomations.problem(draft) != null || _state.value.saving) return
        _state.update { it.copy(saving = true, saveFailed = false) }
        scope.launch {
            val ok = attempt { api.createRoutine(ProjectAutomations.request(draft), idempotencyKey = draft.name) } != null
            _state.update { it.copy(saving = false, saveFailed = !ok, draft = if (ok) null else it.draft) }
            if (ok) {
                reload()
                onDone()
            }
        }
    }
}

/** A template's title (`projects.automations.template_<key>`); an unknown template keeps its description. */
@Composable
private fun templateTitle(key: String): String = when (key) {
    "assign-on-status" -> stringResource(R.string.projects_automations_template_assign_on_status)
    "remind-if-still" -> stringResource(R.string.projects_automations_template_remind_if_still)
    "sla-to-reach" -> stringResource(R.string.projects_automations_template_sla_to_reach)
    "notify-on-status" -> stringResource(R.string.projects_automations_template_notify_on_status)
    else -> key
}

@Composable
private fun lastRunLine(row: ListRoutinesDataItem): String {
    val run = ProjectAutomations.lastRun(row) ?: return stringResource(R.string.projects_automations_neverRan)
    val at = runCatching { java.time.Instant.parse(run.at) }.getOrNull()
    val whenText = at?.let { android.text.format.DateUtils.getRelativeTimeSpanString(it.toEpochMilli()).toString() } ?: run.at
    return stringResource(R.string.projects_automations_lastRun, whenText, run.status)
}

@Composable
fun AutomationsScreen(state: AutomationsState, offline: Boolean, onToggle: (ListRoutinesDataItem, Boolean) -> Unit, onOpen: (ListRoutinesDataItem) -> Unit, onNew: () -> Unit, onRetry: () -> Unit, onBack: () -> Unit) {
    TabPage(stringResource(R.string.projects_automations_title), offline, AutomationTags.SCREEN, onBack = onBack, actions = {
        TextButton(onClick = onNew, enabled = state.project != null, modifier = Modifier.testTag(AutomationTags.NEW)) {
            Text(stringResource(R.string.projects_automations_new))
        }
    }) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                state.project?.let { Text(it.name, style = MaterialTheme.typography.titleMedium) }
                Text(stringResource(R.string.projects_automations_explainer), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (state.refused) {
                    Text(stringResource(R.string.projects_automations_saveFailed), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.testTag(AutomationTags.REFUSED))
                }
            }
            val rows = state.rows
            when {
                rows == null && state.failed -> ErrorState(stringResource(R.string.projects_automations_loadFailed), onRetry = onRetry, testTag = AutomationTags.FAILED)
                rows == null -> Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                rows.isEmpty() -> EmptyState(stringResource(R.string.projects_automations_empty), testTag = AutomationTags.EMPTY)
                else -> for (row in rows) {
                    val label = ProjectAutomations.label(row)
                    Row(
                        Modifier.fillMaxWidth().clickable { onOpen(row) }.padding(horizontal = 16.dp, vertical = 10.dp).testTag(AutomationTags.row(row.id)),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(label, style = MaterialTheme.typography.bodyLarge)
                            Text(lastRunLine(row), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        val on = stringResource(R.string.projects_automations_enabled)
                        Switch(
                            checked = row.enabled,
                            onCheckedChange = { onToggle(row, it) },
                            enabled = row.canWrite && row.id !in state.toggling && !offline,
                            modifier = Modifier.testTag(AutomationTags.switch(row.id)).semantics { contentDescription = "$on: $label" },
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun NewAutomationScreen(
    state: AutomationsState,
    offline: Boolean,
    onTemplate: (ListRoutineTemplatesDataItem, String) -> Unit,
    onEdit: ((AutomationDraft) -> AutomationDraft) -> Unit,
    onSave: () -> Unit,
    onBack: () -> Unit,
) {
    TabPage(stringResource(R.string.projects_automations_new), offline, AutomationTags.NEW_SCREEN, onBack = onBack) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            val draft = state.draft
            if (draft == null) {
                Text(stringResource(R.string.projects_automations_pickTemplate), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                val templates = state.templates
                when {
                    templates == null -> CircularProgressIndicator()
                    templates.isEmpty() -> Text(stringResource(R.string.projects_automations_noTemplates))
                    else -> for (t in templates) {
                        val title = templateTitle(t.templateKey)
                        OutlinedButton(onClick = { onTemplate(t, title) }, modifier = Modifier.fillMaxWidth().testTag(AutomationTags.template(t.templateKey))) {
                            Column(Modifier.fillMaxWidth()) {
                                Text(title, style = MaterialTheme.typography.bodyLarge)
                                Text(t.description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }
            } else {
                OutlinedTextField(
                    value = draft.title, onValueChange = { v -> onEdit { ProjectAutomations.withTitle(it, v) } },
                    label = { Text(stringResource(R.string.projects_automations_name)) }, singleLine = true,
                    modifier = Modifier.fillMaxWidth().testTag(AutomationTags.NAME),
                )
                OutlinedTextField(
                    value = draft.description, onValueChange = { v -> onEdit { ProjectAutomations.withDescription(it, v) } },
                    label = { Text(stringResource(R.string.projects_automations_description)) },
                    modifier = Modifier.fillMaxWidth().testTag(AutomationTags.DESCRIPTION),
                )
                val missing = ProjectAutomations.missingStatuses(draft)
                if (missing.isNotEmpty()) {
                    Text(stringResource(R.string.projects_automations_missingStatuses, missing.joinToString(", ")), modifier = Modifier.testTag(AutomationTags.MISSING))
                    for (label in missing) {
                        var open by remember(label) { mutableStateOf(false) }
                        Box {
                            OutlinedButton(onClick = { open = true }, modifier = Modifier.testTag(AutomationTags.status(label))) { Text(label) }
                            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                                for (s in state.project?.statuses.orEmpty()) {
                                    DropdownMenuItem(text = { Text(s.label) }, onClick = {
                                        open = false
                                        onEdit { ProjectAutomations.choose(it, label, s.id) }
                                    })
                                }
                            }
                        }
                    }
                }
                when (ProjectAutomations.problem(draft)) {
                    AutomationProblem.NAME_REQUIRED -> Text(stringResource(R.string.projects_automations_nameRequired), style = MaterialTheme.typography.bodySmall)
                    AutomationProblem.DESCRIPTION_REQUIRED -> Text(stringResource(R.string.projects_automations_descriptionRequired), style = MaterialTheme.typography.bodySmall)
                    else -> Unit
                }
                if (state.saveFailed) {
                    Text(stringResource(R.string.projects_automations_saveFailed), modifier = Modifier.testTag(AutomationTags.SAVE_FAILED))
                }
                Button(
                    onClick = onSave,
                    enabled = ProjectAutomations.problem(draft) == null && !state.saving && !offline,
                    modifier = Modifier.testTag(AutomationTags.SAVE),
                ) { Text(stringResource(R.string.projects_automations_save)) }
            }
        }
    }
}

/** The Automations screens in the projects graph. */
fun NavGraphBuilder.automationsGraph(
    nav: NavController,
    workspace: sh.liaison.mobile.app.WorkspaceModel,
    offline: () -> Boolean,
    onOpenRoutine: (ListRoutinesDataItem) -> Unit,
) {
    composable<AutomationsRoute> { e ->
        val route = e.toRoute<AutomationsRoute>()
        val model = rememberAutomations(workspace, route.projectId)
        androidx.compose.runtime.LaunchedEffect(model) { model.load() }
        val state by model.state.collectAsStateWithLifecycle()
        AutomationsScreen(
            state, offline(), onToggle = model::setEnabled, onOpen = onOpenRoutine,
            onNew = { nav.navigate(NewAutomationRoute(route.projectId)) }, onRetry = model::load, onBack = { nav.popBackStack() },
        )
    }
    composable<NewAutomationRoute> { e ->
        val route = e.toRoute<NewAutomationRoute>()
        val model = rememberAutomations(workspace, route.projectId)
        androidx.compose.runtime.LaunchedEffect(model) {
            model.load()
            model.loadTemplates()
        }
        val state by model.state.collectAsStateWithLifecycle()
        NewAutomationScreen(
            state, offline(), onTemplate = model::start, onEdit = model::edit,
            onSave = { model.save { nav.popBackStack() } },
            onBack = { if (state.draft != null) model.clearDraft() else nav.popBackStack() },
        )
    }
}

@Composable
private fun rememberAutomations(workspace: sh.liaison.mobile.app.WorkspaceModel, projectId: String): AutomationsModel {
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    return remember(projectId) { AutomationsModel(workspace.connection.api, sh.liaison.core.projects.ProjectsClient(workspace.connection.api), projectId, scope) }
}
