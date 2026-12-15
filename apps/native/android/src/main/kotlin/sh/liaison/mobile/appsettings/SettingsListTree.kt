// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.appsettings

import android.text.format.DateUtils
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import java.text.NumberFormat
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import sh.liaison.core.appsettings.FieldState
import sh.liaison.core.appsettings.FieldStatus
import sh.liaison.core.appsettings.ListCell
import sh.liaison.core.appsettings.ListCells
import sh.liaison.core.appsettings.ListReveal
import sh.liaison.core.appsettings.ListRowForm
import sh.liaison.core.appsettings.SettingsBlock
import sh.liaison.core.appsettings.SettingsFieldType
import sh.liaison.core.appsettings.SettingsValues
import sh.liaison.core.appsettings.ToolOutcome
import sh.liaison.core.appsettings.TreeChange
import sh.liaison.core.appsettings.TreeEditor
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.LiaisonOutlinedCard

/** What a list or tree action said last: done, waiting for approval, or refused with why. */
private sealed interface Notice {
    data object Done : Notice
    data object Pending : Notice
    data class Failed(val out: ToolOutcome.Failed) : Notice

    /** A create succeeded, but its answer carried no secret: it can never be shown. */
    data object RevealLost : Notice
}

@Composable
private fun NoticeLine(notice: Notice?) {
    val text = when (notice) {
        null -> return
        Notice.Done -> stringResource(R.string.kernel_settingsPage_actionDone)
        Notice.Pending -> stringResource(R.string.native_appSettings_pending)
        Notice.RevealLost -> stringResource(R.string.native_appSettings_revealLost)
        is Notice.Failed -> outcomeMessage(notice.out)
    }
    Text(
        text,
        style = MaterialTheme.typography.labelMedium,
        color = if (notice is Notice.Failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = 16.dp),
    )
}

/**
 * A `list` block (API keys, company days off), as the web's ListBlock: its rows, Add and Edit
 * (a sheet with the create fields' own typed controls), Archive marked on its row, all STAGED
 * behind one Save / Discard bar; Save runs archives, then updates, then creates, one call each.
 * A refused one stays staged with the server's words; a create answer's secret is shown once
 * ([SettingsBlock.ListBlock.revealOnCreate]), or said lost when the answer carries none.
 */
@Composable
fun ListBlockView(sectionId: String, block: SettingsBlock.ListBlock, backend: SettingsBackend, enabled: Boolean) {
    val scope = rememberCoroutineScope()
    var reload by remember { mutableIntStateOf(0) }
    var rows by remember { mutableStateOf<List<JsonObject>?>(null) }
    var loadFailed by remember { mutableStateOf<ToolOutcome.Failed?>(null) }
    var notice by remember { mutableStateOf<Notice?>(null) }
    var form by remember { mutableStateOf<ListRowForm?>(null) }
    var creates by remember { mutableStateOf<List<StagedRow>>(emptyList()) }
    var edits by remember { mutableStateOf<Map<String, StagedRow>>(emptyMap()) }
    var removals by remember { mutableStateOf<Map<String, String?>>(emptyMap()) }
    var secrets by remember { mutableStateOf<List<String>>(emptyList()) }
    var saving by remember { mutableStateOf(false) }
    var nextKey by remember { mutableIntStateOf(0) }
    val changeCount = creates.size + edits.size + removals.size
    StagedEdits.Report("list-$sectionId", changeCount > 0)
    LaunchedEffect(reload) {
        when (val out = backend.run(block.ops.list)) {
            is ToolOutcome.Ok -> {
                rows = SettingsValues.rowsOf(out.data)
                loadFailed = null
            }
            is ToolOutcome.Failed -> loadFailed = out
            is ToolOutcome.Pending -> loadFailed = ToolOutcome.Failed(202, "pending", "")
        }
    }
    fun save() {
        if (saving || changeCount == 0) return
        saving = true
        notice = null
        scope.launch {
            var changed = false
            var parked = false
            var lost = false
            var failed: ToolOutcome.Failed? = null
            block.ops.archive?.let { tool ->
                for (id in removals.keys.sorted()) {
                    when (val out = backend.run(tool, buildJsonObject { put("id", JsonPrimitive(id)) }, write = true)) {
                        is ToolOutcome.Failed -> {
                            failed = failed ?: out
                            removals = removals + (id to out.message)
                        }
                        else -> {
                            if (out is ToolOutcome.Pending) parked = true
                            removals = removals - id
                            changed = true
                        }
                    }
                }
            }
            block.ops.update?.let { tool ->
                for ((id, staged) in edits.toSortedMap()) {
                    when (val out = backend.run(tool, staged.params, write = true)) {
                        is ToolOutcome.Failed -> {
                            failed = failed ?: out
                            edits = edits + (id to staged.copy(error = out))
                        }
                        else -> {
                            if (out is ToolOutcome.Pending) parked = true
                            edits = edits - id
                            changed = true
                        }
                    }
                }
            }
            block.ops.create?.let { tool ->
                for (staged in creates) {
                    when (val out = backend.run(tool, staged.params, write = true)) {
                        is ToolOutcome.Failed -> {
                            failed = failed ?: out
                            creates = creates.map { if (it.key == staged.key) it.copy(error = out) else it }
                        }
                        is ToolOutcome.Pending -> {
                            parked = true
                            creates = creates.filterNot { it.key == staged.key }
                        }
                        is ToolOutcome.Ok -> {
                            when (val reveal = ListReveal.of(block, out.data)) {
                                is ListReveal.Secret -> secrets = secrets + reveal.text
                                ListReveal.Lost -> lost = true
                                ListReveal.None -> Unit
                            }
                            creates = creates.filterNot { it.key == staged.key }
                            changed = true
                        }
                    }
                }
            }
            notice = when {
                failed != null -> Notice.Failed(failed!!)
                lost -> Notice.RevealLost
                parked -> Notice.Pending
                changed -> Notice.Done
                else -> null
            }
            if (changed) reload++
            saving = false
        }
    }
    val nameOf = { row: JsonObject -> ListCells.plain(row[block.columns.first().key]) }
    Column(Modifier.fillMaxWidth().testTag(SettingsTags.list(sectionId)), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        block.title?.let { Text(settingsText(it), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(horizontal = 16.dp)) }
        val failed = loadFailed
        val list = rows
        when {
            failed != null -> Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.kernel_settingsPage_listFailed), modifier = Modifier.weight(1f), color = MaterialTheme.colorScheme.error)
                TextButton(onClick = { reload++ }, modifier = Modifier.testTag("settings-list-retry-$sectionId")) { Text(stringResource(R.string.kernel_settingsPage_retry)) }
            }
            list == null -> Unit
            list.isEmpty() && creates.isEmpty() -> Text(
                stringResource(R.string.kernel_settingsPage_empty),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp),
            )
            else -> for (row in list) {
                val id = SettingsValues.rowId(row) ?: continue
                val removed = id in removals
                val edit = edits[id]
                LiaisonOutlinedCard(Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag(SettingsTags.listRow(id))) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        when {
                            removed -> StagedBadge(stringResource(R.string.kernel_settingsPage_stagedRemoval), "settings-list-staged-removal-$id")
                            edit != null -> StagedBadge(stringResource(R.string.kernel_settingsPage_stagedEdited), "settings-list-staged-edit-$id")
                        }
                        for (c in block.columns) {
                            Text(settingsText(c.label), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            CellText(ListCells.cell(c, edit?.params?.let { JsonObject(row + it) } ?: row))
                        }
                        (removals[id] ?: edit?.error?.let { outcomeMessage(it) })?.let {
                            Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                        }
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            if (removed || edit != null) {
                                TextButton(
                                    onClick = {
                                        removals = removals - id
                                        edits = edits - id
                                    },
                                    enabled = enabled && !saving,
                                    modifier = Modifier.testTag("settings-list-undo-$id"),
                                ) { Text(stringResource(R.string.kernel_settingsPage_undo)) }
                            }
                            val update = block.ops.update
                            if (!removed && update != null && backend.hasTool(update)) {
                                TextButton(
                                    onClick = { form = edit?.form ?: ListRowForm.edit(block.createFields, row) },
                                    enabled = enabled && !saving,
                                    modifier = Modifier.testTag("settings-list-edit-$id"),
                                ) { Text(stringResource(R.string.kernel_settingsPage_edit)) }
                            }
                            for (a in block.ops.rowActions) {
                                if (removed || !backend.hasTool(a.tool)) continue
                                // A row action runs at once (web: not part of the staged edits).
                                TextButton(
                                    onClick = {
                                        scope.launch {
                                            notice = when (val out = backend.run(a.tool, buildJsonObject { put("id", JsonPrimitive(id)) }, write = true)) {
                                                is ToolOutcome.Ok -> {
                                                    reload++
                                                    Notice.Done
                                                }
                                                is ToolOutcome.Pending -> Notice.Pending
                                                is ToolOutcome.Failed -> Notice.Failed(out)
                                            }
                                        }
                                    },
                                    enabled = enabled && !saving,
                                    modifier = Modifier.testTag("settings-list-action-${a.tool}-$id"),
                                ) { Text(settingsText(a.label)) }
                            }
                            val archive = block.ops.archive
                            if (!removed && archive != null && backend.hasTool(archive)) {
                                TextButton(
                                    onClick = {
                                        // A row to remove is not also updated (web toggleArchive).
                                        edits = edits - id
                                        removals = removals + (id to null)
                                    },
                                    enabled = enabled && !saving,
                                    modifier = Modifier.testTag(SettingsTags.listArchive(id)),
                                ) {
                                    Text(block.archiveLabel?.let { settingsText(it) } ?: stringResource(R.string.kernel_settingsPage_archive), color = MaterialTheme.colorScheme.error)
                                }
                            }
                        }
                    }
                }
            }
        }
        for (staged in creates) {
            LiaisonOutlinedCard(Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag("settings-list-staged-${staged.key}")) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    StagedBadge(stringResource(R.string.kernel_settingsPage_stagedNew), "settings-list-staged-new-${staged.key}")
                    Text(staged.params.values.firstOrNull()?.let { ListCells.plain(it) }.orEmpty())
                    staged.error?.let { Text(outcomeMessage(it), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                    TextButton(
                        onClick = { creates = creates.filterNot { it.key == staged.key } },
                        enabled = !saving,
                        modifier = Modifier.testTag("settings-list-undo-new-${staged.key}"),
                    ) { Text(stringResource(R.string.kernel_settingsPage_undo)) }
                }
            }
        }
        val create = block.ops.create
        if (create != null && backend.hasTool(create)) {
            OutlinedButton(
                onClick = { form = ListRowForm.create(block.createFields) },
                enabled = enabled && !saving,
                modifier = Modifier.padding(horizontal = 16.dp).testTag(SettingsTags.listAdd(sectionId)),
            ) { Text(stringResource(R.string.kernel_settingsPage_add)) }
        }
        if (changeCount > 0) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    if (changeCount == 1) stringResource(R.string.kernel_settingsPage_unsavedOne) else stringResource(R.string.kernel_settingsPage_unsaved, changeCount),
                    modifier = Modifier.weight(1f),
                )
                TextButton(
                    onClick = {
                        creates = emptyList()
                        edits = emptyMap()
                        removals = emptyMap()
                    },
                    enabled = !saving,
                    modifier = Modifier.testTag("settings-list-discard-$sectionId"),
                ) { Text(stringResource(R.string.kernel_settingsPage_discard)) }
                PrimaryButton(
                    text = stringResource(if (saving) R.string.kernel_settingsPage_saving else R.string.kernel_settingsPage_save),
                    onClick = ::save,
                    enabled = enabled && !saving,
                    testTag = "settings-list-save-$sectionId",
                )
            }
        }
        NoticeLine(notice)
    }
    form?.let { current ->
        RowFormSheet(
            form = current,
            backend = backend,
            onChange = { form = it },
            onDismiss = { form = null },
        ) {
            val params = current.params() ?: return@RowFormSheet
            val row = current.row
            if (row == null) {
                creates = creates + StagedRow("n${nextKey++}", params, current, null)
            } else {
                val id = SettingsValues.rowId(row)!!
                edits = if (current.changesNothing) edits - id else edits + (id to StagedRow(id, params, current, null))
            }
            form = null
        }
    }
    secrets.firstOrNull()?.let { RevealOnceDialog(it) { secrets = secrets.drop(1) } }
}

/** A staged create or edit: its params, the form it came from (to edit again), and why Save refused it. */
private data class StagedRow(val key: String, val params: JsonObject, val form: ListRowForm, val error: ToolOutcome.Failed?)

@Composable
private fun StagedBadge(text: String, testTag: String) {
    Text(
        text,
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSecondaryContainer,
        modifier = Modifier.background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(8.dp)).padding(horizontal = 8.dp, vertical = 2.dp).testTag(testTag),
    )
}

@Composable
private fun CellText(cell: ListCell) {
    when (cell) {
        is ListCell.Text -> Text(cell.text.ifEmpty { "–" })
        is ListCell.Time -> Text(
            cell.epochMillis?.let { DateUtils.getRelativeTimeSpanString(it).toString() } ?: stringResource(R.string.kernel_settingsPage_never),
        )
        is ListCell.Percent -> Text(NumberFormat.getPercentInstance().apply { maximumFractionDigits = 2 }.format(cell.fraction))
        is ListCell.Status -> Column {
            Text(
                cell.label,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSecondaryContainer,
                modifier = Modifier.background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(8.dp)).padding(horizontal = 8.dp, vertical = 2.dp),
            )
            cell.error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
        }
    }
}

/**
 * The create (or edit) form of a list row, in a full-height sheet: each create field with its
 * own typed control (a switch, a date on the calendar, a number, a choice), never a text box
 * for a boolean or a date. Nothing is sent from here: Done stages the row for the block's Save.
 */
@Composable
private fun RowFormSheet(form: ListRowForm, backend: SettingsBackend, onChange: (ListRowForm) -> Unit, onDismiss: () -> Unit, onDone: () -> Unit) {
    var tried by remember { mutableStateOf(false) }
    LiaisonBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            CompositionLocalProvider(LocalFieldForm provides FieldForm(live = true, tagPrefix = "settings-list-field-")) {
                for (f in form.fields) {
                    FieldBlockView(
                        field = f,
                        value = form.value(f),
                        state = FieldState.IDLE,
                        readError = null,
                        enabled = true,
                        backend = backend,
                        onCommit = { onChange(form.with(f, it)) },
                        onRetry = {},
                    )
                    // A text or number box says its own problem as it is typed; the others after Done.
                    val ownLine = f.type in setOf(SettingsFieldType.TEXT, SettingsFieldType.TEXTAREA, SettingsFieldType.URL, SettingsFieldType.EMAIL, SettingsFieldType.NUMBER, SettingsFieldType.DURATION)
                    val problem = if (tried && !ownLine) problemText(f, form.problem(f)) else null
                    problem?.let {
                        Text(
                            it,
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(horizontal = 16.dp).testTag("settings-list-problem-${f.key}"),
                        )
                    }
                }
            }
            Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = onDismiss, modifier = Modifier.testTag("settings-list-cancel")) { Text(stringResource(R.string.kernel_settingsPage_cancel)) }
                PrimaryButton(
                    text = stringResource(if (form.row == null) R.string.kernel_settingsPage_add else R.string.kernel_settingsPage_done),
                    onClick = {
                        tried = true
                        if (form.params() != null) onDone()
                    },
                    testTag = "settings-list-submit",
                )
            }
        }
    }
}

/**
 * A `tree` block (categories, labels): rows indented by depth, each with Rename, Add
 * inside, Move up, Move down, Move to… and Archive; New item at the top level; the staged
 * changes saved together on the version the tree was loaded at (web TreeBlock).
 */
@Composable
fun TreeBlockView(sectionId: String, block: SettingsBlock.Tree, backend: SettingsBackend, enabled: Boolean) {
    val scope = rememberCoroutineScope()
    var reload by remember { mutableIntStateOf(0) }
    var editor by remember { mutableStateOf<TreeEditor?>(null) }
    var loadFailed by remember { mutableStateOf(false) }
    var save by remember { mutableStateOf(FieldState.IDLE) }
    var conflict by remember { mutableStateOf(false) }
    var naming by remember { mutableStateOf<Pair<String?, String?>?>(null) } // (key to rename, parent for new)
    var moving by remember { mutableStateOf<String?>(null) }
    var tooDeep by remember { mutableStateOf(false) }
    StagedEdits.Report("tree-$sectionId", editor?.isDirty == true)
    LaunchedEffect(reload) {
        when (val out = backend.run(block.ops.list)) {
            is ToolOutcome.Ok -> {
                editor = TreeEditor.load(out.data, block.maxDepth)
                loadFailed = false
                conflict = false
            }
            else -> loadFailed = true
        }
    }
    val e = editor
    Column(Modifier.fillMaxWidth().testTag(SettingsTags.tree(sectionId)), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        when {
            loadFailed -> Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.kernel_settingsPage_listFailed), modifier = Modifier.weight(1f), color = MaterialTheme.colorScheme.error)
                TextButton(onClick = { reload++ }, modifier = Modifier.testTag("settings-tree-retry-$sectionId")) { Text(stringResource(R.string.kernel_settingsPage_retry)) }
            }
            e == null -> Unit
            else -> {
                if (e.rows.isEmpty()) {
                    Text(stringResource(R.string.kernel_settingsPage_empty), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 16.dp))
                }
                for (row in e.rows) {
                    var menu by remember(row.node.key) { mutableStateOf(false) }
                    Row(
                        Modifier.fillMaxWidth().padding(start = (16 + (row.depth - 1) * 20).dp, end = 4.dp).testTag(SettingsTags.treeRow(row.node.key)),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(row.node.name, style = MaterialTheme.typography.bodyLarge)
                            when (row.change) {
                                TreeChange.NEW -> Text(stringResource(R.string.kernel_settingsPage_stagedNew), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                                TreeChange.EDITED -> Text(stringResource(R.string.kernel_settingsPage_stagedEdited), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                                TreeChange.NONE -> Unit
                            }
                        }
                        IconButton(onClick = { menu = true }, enabled = enabled, modifier = Modifier.testTag(SettingsTags.treeMenu(row.node.key))) {
                            Icon(sh.liaison.mobile.threads.ThreadIcons.MoreVert, contentDescription = stringResource(R.string.kernel_settingsPage_moreActions))
                        }
                        LiaisonDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            DropdownMenuItem(text = { Text(stringResource(R.string.kernel_settingsPage_rename)) }, onClick = {
                                menu = false
                                naming = row.node.key to null
                            }, modifier = Modifier.testTag("settings-tree-rename-${row.node.key}"))
                            DropdownMenuItem(text = { Text(stringResource(R.string.kernel_settingsPage_addInside)) }, onClick = {
                                menu = false
                                if (row.depth + 1 > block.maxDepth) tooDeep = true else naming = null to row.node.key
                            }, modifier = Modifier.testTag("settings-tree-add-inside-${row.node.key}"))
                            DropdownMenuItem(text = { Text(stringResource(R.string.kernel_settingsPage_moveUp)) }, enabled = row.index > 0, onClick = {
                                menu = false
                                editor = e.shift(row.node.key, -1) ?: e
                            }, modifier = Modifier.testTag("settings-tree-up-${row.node.key}"))
                            DropdownMenuItem(text = { Text(stringResource(R.string.kernel_settingsPage_moveDown)) }, enabled = row.index < row.siblingCount - 1, onClick = {
                                menu = false
                                editor = e.shift(row.node.key, 1) ?: e
                            }, modifier = Modifier.testTag("settings-tree-down-${row.node.key}"))
                            DropdownMenuItem(text = { Text(stringResource(R.string.kernel_settingsPage_moveTo)) }, enabled = e.moveTargets(row.node.key).isNotEmpty(), onClick = {
                                menu = false
                                moving = row.node.key
                            }, modifier = Modifier.testTag("settings-tree-move-${row.node.key}"))
                            DropdownMenuItem(text = { Text(stringResource(R.string.kernel_settingsPage_archive), color = MaterialTheme.colorScheme.error) }, onClick = {
                                menu = false
                                editor = e.archive(row.node.key) ?: e
                            }, modifier = Modifier.testTag("settings-tree-archive-${row.node.key}"))
                        }
                    }
                }
                if (e.archived.any { it.id != null }) {
                    Column(Modifier.padding(horizontal = 16.dp)) {
                        Text(stringResource(R.string.kernel_settingsPage_stagedRemoval), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        for (n in e.archived.filter { it.id != null }) Text(n.name, style = MaterialTheme.typography.bodySmall)
                    }
                }
                OutlinedButton(
                    onClick = { naming = null to null },
                    enabled = enabled,
                    modifier = Modifier.padding(horizontal = 16.dp).testTag(SettingsTags.TREE_NEW),
                ) { Text(stringResource(R.string.kernel_settingsPage_newItem)) }
                if (conflict) {
                    Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(stringResource(R.string.kernel_settingsPage_conflict), modifier = Modifier.weight(1f), color = MaterialTheme.colorScheme.error)
                        TextButton(onClick = { reload++ }, modifier = Modifier.testTag("settings-tree-reload")) { Text(stringResource(R.string.kernel_settingsPage_reload)) }
                    }
                }
                if (e.isDirty) {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(
                            if (e.changeCount == 1) stringResource(R.string.kernel_settingsPage_unsavedOne) else stringResource(R.string.kernel_settingsPage_unsaved, e.changeCount),
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(onClick = { reload++ }, modifier = Modifier.testTag(SettingsTags.TREE_DISCARD)) { Text(stringResource(R.string.kernel_settingsPage_discard)) }
                        PrimaryButton(
                            text = stringResource(if (save.status == FieldStatus.SAVING) R.string.kernel_settingsPage_saving else R.string.kernel_settingsPage_save),
                            onClick = {
                                save = FieldState(FieldStatus.SAVING, null, null)
                                scope.launch {
                                    save = when (val out = backend.run(block.ops.reorder, e.reorderParams(), write = true)) {
                                        is ToolOutcome.Ok -> {
                                            reload++
                                            FieldState(FieldStatus.SAVED, null, null)
                                        }
                                        is ToolOutcome.Pending -> FieldState(FieldStatus.PENDING, null, null)
                                        is ToolOutcome.Failed -> {
                                            if (out.status == 409 || out.code in TreeEditor.CONFLICT_CODES) conflict = true
                                            FieldState(FieldStatus.FAILED, null, out.message)
                                        }
                                    }
                                }
                            },
                            enabled = enabled && save.status != FieldStatus.SAVING,
                            testTag = SettingsTags.TREE_SAVE,
                        )
                    }
                }
                FieldStatusLine("tree-$sectionId", save, null) { }
            }
        }
    }
    naming?.let { (renameKey, parentKey) ->
        val initial = renameKey?.let { k -> e?.rows?.firstOrNull { it.node.key == k }?.node?.name }.orEmpty()
        NameDialog(initial = initial, onDismiss = { naming = null }) { name ->
            naming = null
            val cur = editor ?: return@NameDialog
            editor = if (renameKey != null) cur.rename(renameKey, name) ?: cur else cur.add(parentKey, name) ?: cur
        }
    }
    moving?.let { key ->
        val cur = editor
        LiaisonAlertDialog(
            onDismissRequest = { moving = null },
            title = { Text(stringResource(R.string.kernel_settingsPage_moveTo)) },
            text = {
                Column {
                    for (t in cur?.moveTargets(key).orEmpty()) {
                        TextButton(onClick = {
                            moving = null
                            editor = cur?.moveTo(key, t.parentKey) ?: cur
                        }, modifier = Modifier.testTag("settings-tree-target-${t.parentKey ?: "top"}")) {
                            Text(if (t.parentKey == null) stringResource(R.string.kernel_settingsPage_topLevel) else t.path.joinToString(" / "))
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { moving = null }, modifier = Modifier.testTag("settings-tree-move-cancel")) { Text(stringResource(R.string.kernel_settingsPage_cancel)) } },
        )
    }
    if (tooDeep) {
        LiaisonAlertDialog(
            onDismissRequest = { tooDeep = false },
            text = { Text(stringResource(R.string.kernel_settingsPage_tooDeep, block.maxDepth)) },
            confirmButton = { TextButton(onClick = { tooDeep = false }, modifier = Modifier.testTag("settings-tree-too-deep-ok")) { Text(stringResource(R.string.kernel_settingsPage_done)) } },
        )
    }
}

/** A name, typed once (a trivial input, so a dialog). */
@Composable
private fun NameDialog(initial: String, onDismiss: () -> Unit, onDone: (String) -> Unit) {
    var name by remember { mutableStateOf(initial) }
    LiaisonAlertDialog(
        onDismissRequest = onDismiss,
        text = {
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                singleLine = true,
                label = { Text(stringResource(R.string.kernel_settingsPage_newDateLabel)) },
                modifier = Modifier.fillMaxWidth().testTag("settings-tree-name"),
            )
        },
        confirmButton = {
            TextButton(onClick = { onDone(name) }, enabled = name.isNotBlank(), modifier = Modifier.testTag("settings-tree-name-done")) {
                Text(stringResource(R.string.kernel_settingsPage_done))
            }
        },
        dismissButton = { TextButton(onClick = onDismiss, modifier = Modifier.testTag("settings-tree-name-cancel")) { Text(stringResource(R.string.kernel_settingsPage_cancel)) } },
    )
}
