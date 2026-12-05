// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import sh.liaison.core.api.ApiError
import sh.liaison.core.projects.EditableStatus
import sh.liaison.core.projects.FieldSummary
import sh.liaison.core.projects.ProjectSettingsClient
import sh.liaison.core.projects.StatusDelete
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.ui.P3Icons

data class ProjectSettingsState(
    val loading: Boolean = true,
    val failed: Boolean = false,
    val name: String = "",
    val description: String = "",
    val statuses: List<EditableStatus> = emptyList(),
    val fields: List<FieldSummary>? = null,
    val busy: Boolean = false,
    /** A write refused or failed: the line under the page's title (nothing changed). */
    val error: Boolean = false,
    val offlineRefused: Boolean = false,
    /** Deleting this status found tasks still on it: pick where they go, then Move & delete. */
    val inUse: Pair<EditableStatus, List<EditableStatus>>? = null,
    val saved: Boolean = false,
)

/**
 * A project's settings on a phone (web project settings, StatusManager, DeleteStatusDialog): name
 * and description, the statuses (add, rename, "Counts as done", move up or down, delete, moving
 * the tasks still on it first), the task fields (read). Writes are refused offline, one at a time.
 */
class ProjectSettingsModel(
    private val client: ProjectSettingsClient,
    private val projectId: String,
    private val scope: CoroutineScope,
    private val isOffline: () -> Boolean,
) {
    private val _state = MutableStateFlow(ProjectSettingsState())
    val state: StateFlow<ProjectSettingsState> = _state.asStateFlow()

    fun load() {
        _state.update { it.copy(loading = true, failed = false) }
        scope.launch {
            try {
                val p = client.load(projectId)
                _state.update { it.copy(loading = false, name = p.name, description = p.description, statuses = p.statuses) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(loading = false, failed = true) }
                return@launch
            }
            val fields = runCatching { client.fields(projectId) }.onFailure { if (it is CancellationException) throw it }.getOrNull()
            _state.update { it.copy(fields = fields ?: emptyList()) }
        }
    }

    fun edit(name: String = _state.value.name, description: String = _state.value.description) =
        _state.update { it.copy(name = name, description = description, saved = false) }

    private fun write(block: suspend () -> Unit) {
        if (isOffline()) return _state.update { it.copy(offlineRefused = true, error = false) }
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, error = false, offlineRefused = false) }
        scope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(error = true) }
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    fun saveProject() = write {
        val s = _state.value
        if (s.name.isBlank()) return@write
        client.rename(projectId, s.name, s.description)
        _state.update { it.copy(saved = true) }
    }

    fun add(label: String, done: () -> Unit) = write {
        if (label.isBlank()) return@write
        val list = client.add(projectId, label)
        _state.update { it.copy(statuses = list) }
        done()
    }

    fun relabel(id: String, label: String, done: () -> Unit) = write {
        if (label.isBlank()) return@write
        _state.update { it.copy(statuses = client.relabel(projectId, id, label)) }
        done()
    }

    fun setTerminal(id: String, terminal: Boolean) = write { _state.update { it.copy(statuses = client.setTerminal(projectId, id, terminal)) } }

    fun move(id: String, by: Int) = write {
        val moved = client.move(projectId, _state.value.statuses.map { it.id }, id, by) ?: return@write
        _state.update { it.copy(statuses = moved) }
    }

    fun delete(status: EditableStatus) = write {
        when (val answer = client.delete(projectId, status.id)) {
            StatusDelete.Deleted -> _state.update { it.copy(statuses = client.statuses(projectId)) }
            is StatusDelete.InUse -> _state.update { it.copy(inUse = status to answer.targets) }
        }
    }

    fun moveTasksAndDelete(targetId: String) = write {
        val (status, _) = _state.value.inUse ?: return@write
        client.moveTasksAndDelete(projectId, status.id, targetId)
        _state.update { it.copy(inUse = null, statuses = client.statuses(projectId)) }
    }

    fun cancelDelete() = _state.update { it.copy(inUse = null) }
}

class ProjectSettingsActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onEdit: (name: String, description: String) -> Unit,
    val onSave: () -> Unit,
    val onAdd: (String, () -> Unit) -> Unit,
    val onRelabel: (String, String, () -> Unit) -> Unit,
    val onTerminal: (String, Boolean) -> Unit,
    val onMove: (String, Int) -> Unit,
    val onDelete: (EditableStatus) -> Unit,
    val onMoveAndDelete: (String) -> Unit,
    val onCancelDelete: () -> Unit,
)

object ProjectSettingsTags {
    const val SCREEN = "project.settings"
    const val NAME = "project.settings.name"
    const val DESCRIPTION = "project.settings.description"
    const val SAVE = "project.settings.save"
    const val ERROR = "project.settings.error"
    const val NEW_STATUS = "project.settings.status.new"
    const val ADD_STATUS = "project.settings.status.add"
    fun status(id: String) = "project.settings.status.$id"
    fun terminal(id: String) = "project.settings.status.$id.done"
    fun menu(id: String) = "project.settings.status.$id.menu"
    fun action(id: String, name: String) = "project.settings.status.$id.$name"
    fun rename(id: String) = "project.settings.status.$id.label"
    const val DELETE_CONFIRM = "project.settings.status.delete.confirm"
    const val MOVE_TARGETS = "project.settings.status.moveTargets"
    fun moveTarget(id: String) = "project.settings.status.moveTarget.$id"
    const val MOVE_DELETE = "project.settings.status.moveDelete"
    fun field(key: String) = "project.settings.field.$key"
}

/** The project settings page: a full screen (create/edit work is never a popup). */
@Composable
fun ProjectSettingsScreen(state: ProjectSettingsState, canWrite: Boolean, offline: Boolean, actions: ProjectSettingsActions) {
    var renaming by rememberSaveable { mutableStateOf<String?>(null) }
    var deleting by remember { mutableStateOf<EditableStatus?>(null) }
    ProjectsScaffold(
        title = stringResource(R.string.projects_editProject),
        testTag = ProjectSettingsTags.SCREEN,
        offline = offline,
        stale = false,
        onBack = actions.onBack,
    ) {
        if (state.failed) {
            sh.liaison.mobile.designsystem.ErrorState(stringResource(R.string.projects_thisProjectCanTBeOpened), onRetry = actions.onRetry, testTag = "project.settings.failed")
            return@ProjectsScaffold
        }
        LazyColumn(Modifier.fillMaxSize()) {
            if (state.error || state.offlineRefused) {
                item(key = "error") {
                    Text(
                        stringResource(if (state.offlineRefused) R.string.native_projects_offlineWrite else R.string.projects_projectUpdateFailed),
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.padding(16.dp).testTag(ProjectSettingsTags.ERROR),
                    )
                }
            }
            item(key = "project") {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = state.name,
                        onValueChange = { actions.onEdit(it, state.description) },
                        label = { Text(stringResource(R.string.projects_projectName)) },
                        singleLine = true,
                        enabled = canWrite,
                        modifier = Modifier.fillMaxWidth().testTag(ProjectSettingsTags.NAME),
                    )
                    OutlinedTextField(
                        value = state.description,
                        onValueChange = { actions.onEdit(state.name, it) },
                        label = { Text(stringResource(R.string.projects_descriptionOptional)) },
                        minLines = 2,
                        enabled = canWrite,
                        modifier = Modifier.fillMaxWidth().testTag(ProjectSettingsTags.DESCRIPTION),
                    )
                    if (canWrite) {
                        PrimaryButton(
                            stringResource(if (state.busy) R.string.kernel_common_saving else R.string.projects_save),
                            onClick = actions.onSave,
                            enabled = !state.busy && state.name.isNotBlank(),
                            testTag = ProjectSettingsTags.SAVE,
                        )
                    }
                }
            }
            item(key = "statuses.head") { SettingsSection(stringResource(R.string.projects_statuses)) }
            items(state.statuses, key = { "status." + it.id }) { s ->
                if (renaming == s.id) {
                    var label by rememberSaveable(s.id) { mutableStateOf(s.label) }
                    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                        OutlinedTextField(label, { label = it }, singleLine = true, modifier = Modifier.weight(1f).testTag(ProjectSettingsTags.rename(s.id)))
                        TextButton(onClick = { actions.onRelabel(s.id, label) { renaming = null } }, enabled = label.isNotBlank() && !state.busy) { Text(stringResource(R.string.projects_save)) }
                        TextButton(onClick = { renaming = null }) { Text(stringResource(R.string.kernel_common_cancel)) }
                    }
                } else {
                    StatusRow(s, state, canWrite, actions, onRename = { renaming = s.id }, onDelete = { deleting = s })
                }
            }
            state.inUse?.let { (status, targets) ->
                item(key = "statuses.inUse") { MoveTargets(status, targets, state.busy, actions) }
            }
            if (canWrite) item(key = "statuses.add") { AddStatusRow(state.busy, actions.onAdd) }
            item(key = "fields.head") { SettingsSection(stringResource(R.string.projects_fields_managerTitle)) }
            val fields = state.fields
            when {
                fields == null -> Unit
                fields.isEmpty() -> item(key = "fields.none") { Hint(stringResource(R.string.projects_fields_none)) }
                else -> items(fields, key = { "field." + it.key }) { f ->
                    ListItem(headlineContent = { Text(f.label) }, supportingContent = { Text(f.type) }, modifier = Modifier.testTag(ProjectSettingsTags.field(f.key)))
                }
            }
            item(key = "fields.hint") { Hint(stringResource(R.string.projects_fields_managerHint)) }
        }
    }
    deleting?.let { s ->
        LiaisonAlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text(stringResource(R.string.projects_deleteStatus)) },
            text = { Text(s.label) },
            confirmButton = {
                TextButton(onClick = { deleting = null; actions.onDelete(s) }, modifier = Modifier.testTag(ProjectSettingsTags.DELETE_CONFIRM)) { Text(stringResource(R.string.kernel_common_delete)) }
            },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text(stringResource(R.string.kernel_common_cancel)) } },
        )
    }
}

@Composable
private fun StatusRow(s: EditableStatus, state: ProjectSettingsState, canWrite: Boolean, actions: ProjectSettingsActions, onRename: () -> Unit, onDelete: () -> Unit) {
    var menu by remember { mutableStateOf(false) }
    val index = state.statuses.indexOfFirst { it.id == s.id }
    ListItem(
        headlineContent = { Text(projectStatusText(s.label)) },
        supportingContent = if (s.terminal && !canWrite) ({ Text(stringResource(R.string.projects_countsAsDone)) }) else null,
        leadingContent = if (canWrite) ({
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(checked = s.terminal, onCheckedChange = { actions.onTerminal(s.id, it) }, enabled = !state.busy, modifier = Modifier.testTag(ProjectSettingsTags.terminal(s.id)))
            }
        }) else null,
        trailingContent = if (canWrite) ({
            Box {
                IconButton(onClick = { menu = true }, modifier = Modifier.testTag(ProjectSettingsTags.menu(s.id))) {
                    Icon(P3Icons.More, contentDescription = stringResource(R.string.projects_projectActions))
                }
                LiaisonDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    DropdownMenuItem(text = { Text(stringResource(R.string.kernel_common_rename)) }, onClick = { menu = false; onRename() }, modifier = Modifier.testTag(ProjectSettingsTags.action(s.id, "rename")))
                    if (index > 0) DropdownMenuItem(text = { Text(stringResource(R.string.projects_fields_moveUp)) }, onClick = { menu = false; actions.onMove(s.id, -1) }, modifier = Modifier.testTag(ProjectSettingsTags.action(s.id, "up")))
                    if (index < state.statuses.size - 1) DropdownMenuItem(text = { Text(stringResource(R.string.projects_fields_moveDown)) }, onClick = { menu = false; actions.onMove(s.id, 1) }, modifier = Modifier.testTag(ProjectSettingsTags.action(s.id, "down")))
                    DropdownMenuItem(text = { Text(stringResource(R.string.kernel_common_delete)) }, onClick = { menu = false; onDelete() }, modifier = Modifier.testTag(ProjectSettingsTags.action(s.id, "delete")))
                }
            }
        }) else null,
        overlineContent = if (canWrite && s.terminal) ({ Text(stringResource(R.string.projects_countsAsDone)) }) else null,
        modifier = Modifier.fillMaxWidth().testTag(ProjectSettingsTags.status(s.id)),
    )
}

@Composable
private fun AddStatusRow(busy: Boolean, onAdd: (String, () -> Unit) -> Unit) {
    var label by rememberSaveable { mutableStateOf("") }
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(
            label,
            { label = it },
            singleLine = true,
            placeholder = { Text(stringResource(R.string.projects_newStatusLabel)) },
            modifier = Modifier.weight(1f).testTag(ProjectSettingsTags.NEW_STATUS),
        )
        TextButton(onClick = { onAdd(label) { label = "" } }, enabled = label.isNotBlank() && !busy, modifier = Modifier.testTag(ProjectSettingsTags.ADD_STATUS)) {
            Text(stringResource(R.string.projects_addStatus))
        }
    }
}

/** Tasks still use the status: pick where they go, then "Move & delete" (web DeleteStatusDialog). */
@Composable
private fun MoveTargets(status: EditableStatus, targets: List<EditableStatus>, busy: Boolean, actions: ProjectSettingsActions) {
    var target by remember(status.id) { mutableStateOf<String?>(null) }
    Column(Modifier.fillMaxWidth().padding(16.dp).testTag(ProjectSettingsTags.MOVE_TARGETS)) {
        Text(stringResource(R.string.projects_deleteStatus) + ": " + projectStatusText(status.label), style = MaterialTheme.typography.titleSmall)
        Text(stringResource(R.string.projects_moveTasksTo), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 4.dp))
        for (t in targets) {
            Row(
                Modifier.fillMaxWidth().selectable(selected = target == t.id, role = Role.RadioButton) { target = t.id }.padding(vertical = 4.dp).testTag(ProjectSettingsTags.moveTarget(t.id)),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(selected = target == t.id, onClick = null)
                Text(projectStatusText(t.label), modifier = Modifier.padding(start = 12.dp))
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = { target?.let(actions.onMoveAndDelete) }, enabled = target != null && !busy, modifier = Modifier.testTag(ProjectSettingsTags.MOVE_DELETE)) {
                Text(stringResource(R.string.projects_moveDelete))
            }
            TextButton(onClick = actions.onCancelDelete) { Text(stringResource(R.string.kernel_common_cancel)) }
        }
    }
}

@Composable
private fun SettingsSection(title: String) {
    Text(title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 4.dp))
}

@Composable
private fun Hint(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
}
