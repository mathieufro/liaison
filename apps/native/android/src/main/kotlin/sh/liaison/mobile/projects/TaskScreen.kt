// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import sh.liaison.core.contract.CreateProjectDataFieldsItem
import sh.liaison.core.projects.ChecklistItem
import sh.liaison.core.projects.ChecklistState
import sh.liaison.core.projects.Checklists
import sh.liaison.core.projects.Clearable
import sh.liaison.core.projects.Project
import sh.liaison.core.projects.ProjectBoard
import sh.liaison.core.projects.TaskChecklist
import sh.liaison.core.projects.TaskDetail
import sh.liaison.core.projects.TaskEdit
import sh.liaison.core.projects.TaskFields
import sh.liaison.core.projects.TaskPriority
import sh.liaison.core.projects.isArchived
import sh.liaison.core.theme.BrandColours
import sh.liaison.mobile.R
import sh.liaison.mobile.dashboards.CellEditorFields
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.Pill
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.designsystem.ticketPriorityColor
import sh.liaison.mobile.ui.P3Icons

class TaskActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onOpenProject: (String) -> Unit,
    val onEdit: (TaskEdit) -> Unit,
    val onDelete: () -> Unit,
    val onDiscussion: (String) -> Unit,
    val onCopyKey: (String) -> Unit,
    val onCopyLink: () -> Unit,
    /** Adds an item; the callback runs once it was saved (the field clears only then). */
    val onAddItem: (String, () -> Unit) -> Unit,
    /** Item, level, state, note; the callback runs once it was saved (a Fail note closes only then). */
    val onSetState: (String, String?, ChecklistState, String?, () -> Unit) -> Unit,
    val onRemoveItem: (String) -> Unit,
    /** One task field set to a value (JsonNull empties it): web TaskFieldsSection. */
    val onSetField: (String, JsonElement) -> Unit = { _, _ -> },
)

/**
 * A task: its project above it, the key with Copy, the meta (status, assignee, due date,
 * priority, release, blocked), fields, the description, the status history, the checklist
 * with its validation states, the discussion (the P3 conversation), Copy link and Delete.
 * Nothing is editable on an archived project's task or without the tasks write scope.
 */
@Composable
fun TaskScreen(state: TaskState, me: String?, offline: Boolean, actions: TaskActions) {
    val snap = state.task.value
    var menu by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    val canWrite = snap != null && state.permissions.tasksWrite && !snap.project.isArchived
    // A field's editor is a screen of its own over the task (create/edit flows are full screens).
    var editingField by rememberSaveable { mutableStateOf<String?>(null) }
    val field = editingField?.let { k -> snap?.project?.fields?.firstOrNull { it.key == k } }
    if (snap != null && field != null && canWrite) {
        TaskFieldScreen(field, snap.task.fields[field.key], offline, onBack = { editingField = null }) { value ->
            editingField = null
            actions.onSetField(field.key, value)
        }
        return
    }
    ProjectsScaffold(
        title = snap?.task?.key ?: stringResource(R.string.projects_task),
        testTag = ProjectTags.TASK,
        offline = offline,
        stale = state.task.stale,
        onBack = actions.onBack,
        actions = {
            if (snap != null) {
                Box {
                    IconButton(onClick = { menu = true }, modifier = Modifier.testTag("projects.task.menu")) {
                        Icon(P3Icons.More, contentDescription = stringResource(R.string.projects_projectActions))
                    }
                    LiaisonDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(text = { Text(stringResource(R.string.native_projects_copyLink)) }, onClick = { menu = false; actions.onCopyLink() })
                        if (canWrite) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.projects_deleteTask)) },
                                onClick = { menu = false; confirmDelete = true },
                                modifier = Modifier.testTag(ProjectTags.TASK_DELETE),
                            )
                        }
                    }
                }
            }
        },
    ) {
        when {
            snap == null && state.task.problem == LoadProblem.GONE -> ErrorState(stringResource(R.string.projects_taskNotFound), testTag = ProjectTags.TASK_GONE)
            snap == null && state.task.problem != null -> ErrorState(stringResource(R.string.native_projects_taskFailed), onRetry = actions.onRetry, testTag = ProjectTags.TASK_FAILED)
            snap == null -> Loading(ProjectTags.TASK)
            else -> TaskBody(snap.task, snap.project, snap.checklist, state.checklistProblem, canWrite && !state.busy, me, actions) { editingField = it }
        }
    }
    if (confirmDelete && snap != null) {
        LiaisonAlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text(stringResource(if (snap.task.childCount > 0) R.string.native_projects_deleteSubtasks else R.string.projects_deleteTaskConfirm)) },
            confirmButton = { TextButton(onClick = { confirmDelete = false; actions.onDelete() }, modifier = Modifier.testTag("projects.task.deleteConfirm")) { Text(stringResource(R.string.projects_deleteTask)) } },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text(stringResource(R.string.projects_deleteTaskCancel)) } },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TaskBody(
    task: TaskDetail,
    project: Project,
    checklist: TaskChecklist?,
    checklistProblem: LoadProblem?,
    canWrite: Boolean,
    me: String?,
    actions: TaskActions,
    onEditField: (String) -> Unit,
) {
    var editing by remember { mutableStateOf(false) }
    // The checklist's dialogs live outside the list: an item scrolled away keeps its question.
    var confirmRemove by rememberSaveable { mutableStateOf<String?>(null) }
    var failNoteFor by rememberSaveable { mutableStateOf<List<String>?>(null) }
    val statuses = ProjectBoard.statuses(project)
    LazyColumn(Modifier.fillMaxSize().testTag(ProjectTags.TASK_LIST)) {
        // Linear's issue: the title large, the properties as one wrapping row of chips, then the
        // description, the checklist and the discussion; fields and the history after.
        item(key = "head") {
            Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                TextButton(onClick = { actions.onOpenProject(project.id) }, modifier = Modifier.testTag(ProjectTags.TASK_PROJECT)) {
                    ProjectBadge(project.icon, project.color, project.key, size = 20.dp)
                    Spacer(Modifier.width(8.dp))
                    Text(project.name)
                }
                task.key?.let { key ->
                    TextButton(onClick = { actions.onCopyKey(key) }, modifier = Modifier.testTag(ProjectTags.TASK_KEY)) { Text(key) }
                }
                Text(
                    task.title,
                    style = MaterialTheme.typography.headlineMedium,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.semantics { heading() },
                )
                Text(
                    stringResource(R.string.projects_createdByLine, task.createdByAgentLabel ?: task.createdByName ?: stringResource(R.string.projects_checklist_detail_someone), dayText(task.createdAt).orEmpty()),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (canWrite) TextButton(onClick = { editing = true }, modifier = Modifier.testTag(ProjectTags.TASK_EDIT)) { Text(stringResource(R.string.native_projects_editTask)) }
            }
        }
        item(key = "meta") { Properties(task, statuses, canWrite, me, actions) }
        item(key = "desc") {
            Column {
                // Sentence case, never the uppercase "DESCRIPTION".
                SectionHeader(stringResource(R.string.native_projects_descriptionTitle))
                Text(
                    task.description?.takeIf { it.isNotBlank() } ?: stringResource(R.string.native_projects_noDescription),
                    style = MaterialTheme.typography.bodyLarge,
                    modifier = Modifier.padding(horizontal = 16.dp),
                )
            }
        }
        if (checklist != null) checklistItems(checklist, canWrite, me, actions, failNoteFor, onAskRemove = { confirmRemove = it }, onAskFail = { failNoteFor = it })
        // A checklist that did not load is never drawn as "no checklist": say so, with Retry
        // (the previous list, when there is one, stays above).
        if (checklistProblem != null) {
            if (checklist == null) item(key = "cl-h") { SectionHeader(stringResource(R.string.projects_checklist_detail_title)) }
            item(key = "cl-error") { ChecklistLoadFailed(actions.onRetry) }
        }
        item(key = "discussion") {
            Column {
                SectionHeader(stringResource(R.string.native_projects_discussionTitle))
                Column(Modifier.padding(horizontal = 16.dp)) {
                    PrimaryButton(stringResource(R.string.native_projects_openDiscussion), { actions.onDiscussion(task.threadId) }, testTag = ProjectTags.TASK_DISCUSSION)
                }
            }
        }
        if (project.fields.isNotEmpty()) {
            item(key = "fields-h") { SectionHeader(stringResource(R.string.projects_fields_title)) }
            items(project.fields, key = { "f-${it.key}" }) { f ->
                val value = task.fields[f.key]
                val editable = canWrite && TaskFields.editable(f.type.wire)
                val label = f.label + if (f.required == true) " *" else ""
                when {
                    // A checkbox toggles in place, as on the web.
                    editable && f.type.wire == "checkbox" -> ListRow(
                        label,
                        leading = { Switch(checked = value.isTrue(), onCheckedChange = null) },
                        onClick = { actions.onSetField(f.key, JsonPrimitive(!value.isTrue())) },
                        testTag = "projects.task.field.${f.key}",
                    )
                    editable -> ListRow(
                        label,
                        supporting = fieldText(value) ?: stringResource(R.string.projects_fields_notSet),
                        onClick = { onEditField(f.key) },
                        testTag = "projects.task.field.${f.key}",
                    )
                    else -> ListRow(label, supporting = fieldText(value) ?: stringResource(R.string.projects_fields_notSet), testTag = "projects.task.field.${f.key}")
                }
            }
        }
        item(key = "addonSlots") { sh.liaison.mobile.apphost.AddOnSlotCards("project:task:actions", task.id) }
        item(key = "history-h") { SectionHeader(stringResource(R.string.projects_statusHistory_title)) }
        if (task.transitions.isEmpty()) {
            item(key = "history-empty") { Text(stringResource(R.string.projects_statusHistory_empty), modifier = Modifier.padding(horizontal = 16.dp)) }
        }
        items(task.transitions, key = { "t-${it.id}" }) { tr ->
            val unknown = stringResource(R.string.projects_statusHistory_unknownStatus)
            val line = if (tr.fromStatusId == null) stringResource(R.string.projects_statusHistory_created, tr.toStatusLabel ?: unknown)
            else stringResource(R.string.projects_statusHistory_moved, tr.fromStatusLabel ?: unknown, tr.toStatusLabel ?: unknown)
            ListRow(line, supporting = transitionActor(tr.actorType, tr.actorName), meta = dayText(tr.at))
        }
        item(key = "end") { Spacer(Modifier.height(24.dp)) }
    }
    if (editing) EditTaskSheet(task, onDismiss = { editing = false }) { edit -> editing = false; actions.onEdit(edit) }
    confirmRemove?.let { itemId ->
        LiaisonAlertDialog(
            onDismissRequest = { confirmRemove = null },
            title = { Text(stringResource(R.string.projects_checklist_detail_removeConfirm)) },
            confirmButton = { TextButton(onClick = { confirmRemove = null; actions.onRemoveItem(itemId) }, modifier = Modifier.testTag("projects.task.checklist.removeConfirm")) { Text(stringResource(R.string.projects_checklist_detail_removeConfirmAction)) } },
            dismissButton = { TextButton(onClick = { confirmRemove = null }, modifier = Modifier.testTag("projects.task.checklist.removeCancel")) { Text(stringResource(R.string.projects_checklist_detail_cancel)) } },
        )
    }
}

/** A field's value as text (a list joined, null when not set). */
private fun JsonElement?.isTrue(): Boolean = (this as? JsonPrimitive)?.booleanOrNull == true

/**
 * "Edit {field}": one task field's typed editor as a screen of its own (the table cell editors and
 * checks, core TaskFields); Save sends only this field, an unchanged value goes back with nothing sent.
 */
@Composable
private fun TaskFieldScreen(field: CreateProjectDataFieldsItem, before: JsonElement?, offline: Boolean, onBack: () -> Unit, onSave: (JsonElement) -> Unit) {
    BackHandler(onBack = onBack)
    ProjectsScaffold(
        title = stringResource(R.string.projects_fields_edit, field.label),
        testTag = "projects.task.fieldEditor",
        offline = offline,
        stale = false,
        onBack = onBack,
    ) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            CellEditorFields(
                TaskFields.column(field), before, { emptyList() }, { _, _ -> emptyList() }, onUnchanged = onBack,
                requiredLine = stringResource(R.string.projects_fields_requiredError),
                numberLine = stringResource(R.string.projects_fields_numberError),
                onSave = onSave,
            )
        }
    }
}

internal fun fieldText(v: JsonElement?): String? = when (v) {
    null, JsonNull -> null
    is JsonPrimitive -> v.content.takeIf { it.isNotBlank() }
    is JsonArray -> v.mapNotNull { (it as? JsonPrimitive)?.content }.joinToString(", ").ifBlank { null }
    else -> null
}

/**
 * The properties as one wrapping row of chips (Linear's issue properties): status, priority,
 * assignee, due date, release, blocked, then the timebox and labels. Each opens the menu,
 * picker or dialog its row opened; TalkBack reads "Status, In progress".
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Properties(task: TaskDetail, statuses: List<sh.liaison.core.projects.ProjectStatus>, canWrite: Boolean, me: String?, actions: TaskActions) {
    val status = statuses.firstOrNull { it.id == task.statusId }
    val today = boardToday()
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(ProjectTags.TASK_PROPERTIES),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        MenuChip(
            label = stringResource(R.string.native_projects_status),
            value = status?.label?.let { projectStatusText(it) }.orEmpty(),
            enabled = canWrite,
            testTag = ProjectTags.TASK_STATUS,
            options = statuses.filter { it.id != task.statusId }.map { projectStatusText(it.label) to { actions.onEdit(TaskEdit(statusId = it.id)) } },
        ) { status?.let { StatusMark(it) } }
        MenuChip(
            label = stringResource(R.string.projects_priority),
            value = priorityText(TaskPriority.of(task.priority)),
            enabled = canWrite,
            testTag = ProjectTags.TASK_PRIORITY,
            tone = ticketPriorityColor(task.priority),
            options = TaskPriority.entries.filter { it.wire != task.priority }.map { p -> priorityText(p) to { actions.onEdit(TaskEdit(priority = p)) } },
        ) { Text(BrandColours.TICKET_PRIORITY_GLYPH[task.priority] ?: "-", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold) }
        val assignee = task.assignee
        MenuChip(
            label = stringResource(R.string.projects_assignee),
            value = assignee?.name ?: stringResource(R.string.projects_unassigned),
            enabled = canWrite,
            testTag = ProjectTags.TASK_ASSIGNEE,
            options = buildList {
                if (me != null && task.assigneeId != me) add(stringResource(R.string.projects_assignToMe) to { actions.onEdit(TaskEdit(assigneeId = Clearable(me))) })
                if (task.assigneeId != null) add(stringResource(R.string.native_projects_unassign) to { actions.onEdit(TaskEdit(assigneeId = Clearable(null))) })
            },
        ) { assignee?.let { Avatar(it.name, size = 20.dp, seed = it.id, testTag = "${ProjectTags.TASK_ASSIGNEE}.avatar") } }
        DueRow(task.dueDate, isOverdue(task.dueDate, status?.terminal == true, today), canWrite, actions)
        ReleaseRow(task.release, canWrite, actions)
        if (canWrite || task.blocked) {
            PropertyChip(
                label = stringResource(R.string.projects_blocked),
                value = stringResource(if (task.blocked) R.string.projects_blocked else R.string.projects_notBlocked),
                testTag = ProjectTags.TASK_BLOCKED,
                tone = if (task.blocked) dangerColor() else null,
                onClick = if (canWrite) ({ actions.onEdit(TaskEdit(blocked = !task.blocked)) }) else null,
            ) { Icon(ProjectIcons.Block, contentDescription = null, modifier = Modifier.size(16.dp)) }
        }
        task.timeboxMinutes?.let { PropertyChip(stringResource(R.string.projects_time_timebox), minutesText(it), "projects.task.timebox") }
        task.labels.forEach { l -> Pill(stringResource(R.string.projects_labels_chip, l.groupName, l.valueName)) }
    }
}

/** A property chip with a menu of the changes allowed (none: read only). */
@Composable
private fun MenuChip(
    label: String,
    value: String,
    enabled: Boolean,
    testTag: String,
    options: List<Pair<String, () -> Unit>>,
    tone: Color? = null,
    leading: @Composable RowScope.() -> Unit = {},
) {
    var open by remember { mutableStateOf(false) }
    Box {
        PropertyChip(label, value, testTag, tone = tone, onClick = if (enabled && options.isNotEmpty()) ({ open = true }) else null, leading = leading)
        LiaisonDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            options.forEachIndexed { i, (text, run) ->
                DropdownMenuItem(text = { Text(text) }, onClick = { open = false; run() }, modifier = Modifier.testTag("$testTag.option.$i"))
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DueRow(due: String?, overdue: Boolean, canWrite: Boolean, actions: TaskActions) {
    var picking by remember { mutableStateOf(false) }
    val label = stringResource(R.string.projects_dueDate)
    // Red only once it is past; TalkBack hears "Overdue" before the date.
    PropertyChip(
        label = if (overdue) stringResource(R.string.native_projects_dueOverdue, label) else label,
        value = dayText(due) ?: stringResource(R.string.projects_addDueDate),
        testTag = ProjectTags.TASK_DUE,
        tone = if (overdue) dangerColor() else null,
        onClick = if (canWrite) ({ picking = true }) else null,
    ) { Icon(ProjectIcons.Event, contentDescription = null, modifier = Modifier.size(16.dp)) }
    if (picking) {
        val picker = rememberDatePickerState(initialSelectedDateMillis = due?.let { sh.liaison.core.projects.CivilDay.parse(it) }?.let { it.epochDay * 86_400_000L })
        LiaisonBottomSheet(onDismissRequest = { picking = false }) {
            DatePicker(picker)
            Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (due != null) TextButton(onClick = { picking = false; actions.onEdit(TaskEdit(dueDate = Clearable(null))) }) { Text(stringResource(R.string.projects_dueNone)) }
                Spacer(Modifier.weight(1f))
                TextButton(
                    onClick = {
                        picking = false
                        picker.selectedDateMillis?.let { ms ->
                            val day = Instant.ofEpochMilli(ms).atZone(ZoneOffset.UTC).toLocalDate().toString()
                            actions.onEdit(TaskEdit(dueDate = Clearable(day)))
                        }
                    },
                    enabled = picker.selectedDateMillis != null,
                    modifier = Modifier.testTag("projects.task.due.save"),
                ) { Text(stringResource(R.string.projects_save)) }
            }
        }
    }
}

@Composable
private fun ReleaseRow(release: String?, canWrite: Boolean, actions: TaskActions) {
    var editing by remember { mutableStateOf(false) }
    PropertyChip(
        label = stringResource(R.string.projects_release_label),
        value = release?.let { stringResource(R.string.projects_release_title, it) } ?: stringResource(R.string.projects_release_add),
        testTag = ProjectTags.TASK_RELEASE,
        onClick = if (canWrite) ({ editing = true }) else null,
    )
    if (editing) {
        var text by rememberSaveable { mutableStateOf(release.orEmpty()) }
        LiaisonAlertDialog(
            onDismissRequest = { editing = false },
            title = { Text(stringResource(R.string.projects_release_label)) },
            text = { OutlinedTextField(text, { text = it.take(40) }, placeholder = { Text(stringResource(R.string.projects_release_placeholder)) }, singleLine = true, modifier = Modifier.testTag("projects.task.release.field")) },
            confirmButton = {
                TextButton(onClick = { editing = false; actions.onEdit(TaskEdit(release = Clearable(text.trim().ifEmpty { null }))) }, modifier = Modifier.testTag("projects.task.release.save")) {
                    Text(stringResource(R.string.projects_save))
                }
            },
            dismissButton = { TextButton(onClick = { editing = false }) { Text(stringResource(R.string.native_kit_cancel)) } },
        )
    }
}

/** Edit title and description in a full-height sheet (never a popup over the page). */
@Composable
private fun EditTaskSheet(task: TaskDetail, onDismiss: () -> Unit, onSave: (TaskEdit) -> Unit) {
    var title by rememberSaveable { mutableStateOf(task.title) }
    var description by rememberSaveable { mutableStateOf(task.description.orEmpty()) }
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag("projects.task.editSheet")) {
        Column(Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.ime).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(R.string.native_projects_editTask), style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
            OutlinedTextField(title, { title = it }, label = { Text(stringResource(R.string.projects_title)) }, modifier = Modifier.fillMaxWidth().testTag("projects.task.edit.title"))
            OutlinedTextField(description, { description = it }, label = { Text(stringResource(R.string.projects_description)) }, minLines = 4, modifier = Modifier.fillMaxWidth().testTag("projects.task.edit.description"))
            PrimaryButton(
                stringResource(R.string.projects_save),
                {
                    onSave(
                        TaskEdit(
                            title = title.trim().takeIf { it.isNotEmpty() && it != task.title },
                            description = description.takeIf { it != task.description.orEmpty() },
                        ),
                    )
                },
                enabled = title.isNotBlank(),
                testTag = "projects.task.edit.save",
            )
        }
    }
}

// ---- checklist ------------------------------------------------------------------------------

private fun androidx.compose.foundation.lazy.LazyListScope.checklistItems(
    checklist: TaskChecklist,
    canWrite: Boolean,
    me: String?,
    actions: TaskActions,
    failNoteFor: List<String>?,
    onAskRemove: (String) -> Unit,
    onAskFail: (List<String>?) -> Unit,
) {
    item(key = "cl-h") {
        Column(Modifier.padding(horizontal = 16.dp)) {
            SectionHeader(stringResource(R.string.projects_checklist_detail_title))
            val (done, total) = Checklists.complete(checklist)
            val failing = Checklists.failing(checklist)
            Text(
                listOfNotNull(
                    stringResource(R.string.projects_checklist_detail_complete, done.toString(), total.toString()),
                    if (failing > 0) stringResource(R.string.projects_checklist_detail_failing, failing.toString()) else null,
                ).joinToString(" · "),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
    items(Checklists.items(checklist), key = { "cl-${it.id}" }) { item -> ChecklistRow(checklist, item, canWrite, me, actions, failNoteFor?.takeIf { it[0] == item.id }?.get(1), onAskRemove, onAskFail) }
    if (canWrite) item(key = "cl-add") { AddItem(actions) }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ChecklistRow(
    checklist: TaskChecklist,
    item: ChecklistItem,
    canWrite: Boolean,
    me: String?,
    actions: TaskActions,
    /** The level whose Fail waits for its note, on this item (the web swaps the states for the note). */
    failLevel: String?,
    onAskRemove: (String) -> Unit,
    onAskFail: (List<String>?) -> Unit,
) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).testTag(ProjectTags.checklistItem(item.id))) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (Checklists.isPlain(checklist)) {
                Checkbox(
                    checked = item.checked,
                    onCheckedChange = if (canWrite) ({ actions.onSetState(item.id, null, if (it) ChecklistState.SUCCESS else ChecklistState.NOT_DONE, null) {} }) else null,
                    modifier = Modifier.testTag(ProjectTags.checklistCell(item.id, "plain")),
                )
            }
            Text(item.title, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
            if (canWrite) {
                IconButton(onClick = { onAskRemove(item.id) }, modifier = Modifier.testTag(ProjectTags.checklistRemove(item.id))) {
                    Icon(P3Icons.Delete, contentDescription = stringResource(R.string.projects_checklist_detail_remove))
                }
            }
        }
        if (!Checklists.isPlain(checklist)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Checklists.cells(checklist, item).forEach { cell ->
                    StateChip(item.id, cell.level.id, cell.level.name, cell.state, canWrite) { next ->
                        if (Checklists.needsNote(next)) onAskFail(listOf(item.id, cell.level.id)) else actions.onSetState(item.id, cell.level.id, next, null) {}
                    }
                }
            }
            Checklists.cells(checklist, item).mapNotNull { c -> c.attribution?.let { c.level.name to it } }.forEach { (level, a) ->
                val name = if (a.userId == me) stringResource(R.string.projects_checklist_detail_you) else stringResource(R.string.projects_checklist_detail_someone)
                val text = if (a.byAgent) stringResource(R.string.projects_checklist_detail_attributionAgent, name, dayText(a.at).orEmpty())
                else stringResource(R.string.projects_checklist_detail_attributionHuman, name, dayText(a.at).orEmpty())
                Text(stringResource(R.string.native_projects_levelValue, level, text), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
    if (failLevel != null) FailNote(item.id, failLevel, actions, onDone = { onAskFail(null) })
    HorizontalDivider()
}

/** Fail's note, in place of the states: posted to the task discussion with the state. */
@Composable
private fun FailNote(itemId: String, level: String, actions: TaskActions, onDone: () -> Unit) {
    var note by rememberSaveable(itemId, level) { mutableStateOf("") }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
            note,
            { note = it },
            label = { Text(stringResource(R.string.projects_checklist_detail_failNoteLabel)) },
            placeholder = { Text(stringResource(R.string.projects_checklist_detail_failNotePlaceholder)) },
            modifier = Modifier.fillMaxWidth().testTag("projects.task.checklist.failNote"),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = onDone, modifier = Modifier.testTag("projects.task.checklist.failCancel")) { Text(stringResource(R.string.projects_checklist_detail_cancel)) }
            TextButton(
                // The note stays open until the server took it: a refusal keeps what was typed.
                onClick = { actions.onSetState(itemId, level, ChecklistState.FAIL, note, onDone) },
                enabled = note.isNotBlank(),
                modifier = Modifier.testTag("projects.task.checklist.failSubmit"),
            ) { Text(stringResource(R.string.projects_checklist_detail_failSubmit)) }
        }
    }
}

@Composable
private fun StateChip(itemId: String, levelId: String, levelName: String, state: ChecklistState, canWrite: Boolean, onPick: (ChecklistState) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        FilterChip(
            selected = state != ChecklistState.NOT_DONE,
            onClick = { if (canWrite) open = true },
            label = { Text(stringResource(R.string.native_projects_levelValue, levelName, checklistStateText(state))) },
            modifier = Modifier.testTag(ProjectTags.checklistCell(itemId, levelId)),
        )
        LiaisonDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            ChecklistState.entries.filter { it != state }.forEach { s ->
                DropdownMenuItem(text = { Text(checklistStateText(s)) }, onClick = { open = false; onPick(s) }, modifier = Modifier.testTag("${ProjectTags.checklistCell(itemId, levelId)}.${s.wire}"))
            }
        }
    }
}

@Composable
private fun AddItem(actions: TaskActions) {
    var text by rememberSaveable { mutableStateOf("") }
    Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(text, { text = it }, placeholder = { Text(stringResource(R.string.projects_checklist_detail_addItem)) }, singleLine = true, modifier = Modifier.weight(1f).testTag(ProjectTags.CHECKLIST_ADD))
        // The text clears only once the item was saved: a refusal (offline) keeps it to send again.
        TextButton(onClick = { actions.onAddItem(text) { text = "" } }, enabled = text.isNotBlank(), modifier = Modifier.testTag("${ProjectTags.CHECKLIST_ADD}.submit")) {
            Text(stringResource(R.string.projects_checklist_detail_addItem))
        }
    }
}

/** "Could not load the checklist." with Retry: the checklist read failed, not an empty one. */
@Composable
private fun ChecklistLoadFailed(onRetry: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(ProjectTags.CHECKLIST_ERROR), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.projects_checklist_detail_loadFailed), modifier = Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant)
        TextButton(onClick = onRetry, modifier = Modifier.testTag("${ProjectTags.CHECKLIST_ERROR}.retry")) { Text(stringResource(R.string.native_kit_retry)) }
    }
}
