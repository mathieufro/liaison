// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.knowledge

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import sh.liaison.mobile.designsystem.LiaisonCard
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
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
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import sh.liaison.core.contract.CreateKnowledgeDocumentRequestSensitivity
import sh.liaison.core.knowledge.ImportAccess
import sh.liaison.core.knowledge.LossGroup
import sh.liaison.core.knowledge.LossItem
import sh.liaison.core.knowledge.LossSummary
import sh.liaison.core.knowledge.NotionRefusal
import sh.liaison.core.knowledge.SyncedSourceForm
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SectionHeader

class ImportActions(
    val onBack: () -> Unit,
    val onChoose: () -> Unit,
    val onChooseAnother: () -> Unit,
    val onAccess: (ImportAccess) -> Unit,
    val onStart: () -> Unit,
    val onUndo: () -> Unit,
    val onOpenKnowledge: () -> Unit,
    val onAnother: () -> Unit,
    val onCopy: (String) -> Unit,
)

/**
 * Import from Notion (charter app-tab:knowledge:import): Upload, Preview, Import, Report,
 * one step at a time with its indicator. Nothing is created before the preview is confirmed.
 */
@Composable
fun KnowledgeImportScreen(state: ImportState, offline: Boolean, actions: ImportActions) {
    KnowledgeScaffold(stringResource(R.string.knowledge_notionImport_title), KnowledgeTags.IMPORT_SCREEN, offline, false, actions.onBack) {
        when {
            !state.ready -> SkeletonRows(KnowledgeTags.IMPORT_SCREEN + ".loading", rows = 4)
            !state.permissions.importRun -> ErrorState(stringResource(R.string.knowledge_notionImport_noScope), testTag = KnowledgeTags.IMPORT_NO_SCOPE)
            else -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Steps(state.step)
                when (state.step) {
                    ImportStep.UPLOAD -> UploadStep(state, actions)
                    ImportStep.PREVIEW -> PreviewStep(state, actions)
                    ImportStep.IMPORT, ImportStep.REPORT -> RunStep(state, actions)
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Steps(step: ImportStep) {
    val names = listOf(
        ImportStep.UPLOAD to R.string.knowledge_notionImport_stepUpload,
        ImportStep.PREVIEW to R.string.knowledge_notionImport_stepPreview,
        ImportStep.IMPORT to R.string.knowledge_notionImport_stepImport,
        ImportStep.REPORT to R.string.knowledge_notionImport_stepReport,
    )
    FlowRow(Modifier.testTag(KnowledgeTags.IMPORT_STEPS), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        for ((i, pair) in names.withIndex()) {
            val (s, res) = pair
            Text(
                stringResource(R.string.native_knowledge_step, (i + 1).toString(), stringResource(res)),
                style = if (s == step) MaterialTheme.typography.labelLarge else MaterialTheme.typography.labelMedium,
                color = if (s == step) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun UploadStep(state: ImportState, actions: ImportActions) {
    Text(stringResource(R.string.knowledge_notionImport_howTitle), style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
    Text(stringResource(R.string.knowledge_notionImport_how1))
    Text(stringResource(R.string.knowledge_notionImport_how2))
    Text(stringResource(R.string.knowledge_notionImport_how3))
    val progress = state.progress
    when {
        progress != null -> Column(Modifier.testTag(KnowledgeTags.IMPORT_PROGRESS)) {
            Text(stringResource(R.string.knowledge_notionImport_uploading, state.fileName.orEmpty(), (progress * 100).toInt().toString()))
            LinearProgressIndicator(progress = { progress.toFloat() }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
        }
        state.reading -> Text(stringResource(R.string.knowledge_notionImport_reading), modifier = Modifier.testTag(KnowledgeTags.IMPORT_PROGRESS))
        else -> PrimaryButton(stringResource(R.string.knowledge_notionImport_choose), actions.onChoose, testTag = KnowledgeTags.IMPORT_CHOOSE)
    }
    state.refusal?.let { Text(refusalText(it), color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag(KnowledgeTags.IMPORT_REFUSAL)) }
    if (state.uploadFailed) Text(stringResource(R.string.knowledge_notionImport_uploadFailed), color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag(KnowledgeTags.IMPORT_REFUSAL))
    Text(stringResource(R.string.knowledge_notionImport_nothingYet), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
fun refusalText(r: NotionRefusal): String = when (r) {
    NotionRefusal.PDF -> stringResource(R.string.knowledge_notionImport_refusal_pdf)
    NotionRefusal.HTML -> stringResource(R.string.knowledge_notionImport_refusal_html)
    NotionRefusal.NOT_ZIP -> stringResource(R.string.knowledge_notionImport_refusal_notZip)
    NotionRefusal.HTML_EXPORT -> stringResource(R.string.knowledge_notionImport_refusal_htmlExport)
    NotionRefusal.NO_PAGES -> stringResource(R.string.knowledge_notionImport_refusal_noPages)
    NotionRefusal.ENCRYPTED -> stringResource(R.string.knowledge_notionImport_refusal_encrypted)
    NotionRefusal.ZIP_BOMB -> stringResource(R.string.knowledge_notionImport_refusal_zipBomb)
    NotionRefusal.TOO_MANY_ENTRIES -> stringResource(R.string.knowledge_notionImport_refusal_tooManyEntries)
    NotionRefusal.UNSAFE_ENTRY -> stringResource(R.string.knowledge_notionImport_refusal_unsafeEntry)
    NotionRefusal.UNSUPPORTED_METHOD -> stringResource(R.string.knowledge_notionImport_refusal_unsupportedMethod)
    NotionRefusal.TOO_LARGE -> stringResource(R.string.knowledge_notionImport_refusal_tooLarge)
    NotionRefusal.NESTED_TOO_DEEP -> stringResource(R.string.knowledge_notionImport_refusal_nestedTooDeep)
    NotionRefusal.FORBIDDEN -> stringResource(R.string.knowledge_notionImport_refusal_forbidden)
    NotionRefusal.OTHER -> stringResource(R.string.knowledge_notionImport_refusal_other)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PreviewStep(state: ImportState, actions: ImportActions) {
    val p = state.preview ?: return
    Text(stringResource(R.string.knowledge_notionImport_previewIntro, state.fileName.orEmpty(), formatBytes(state.fileSize)), modifier = Modifier.testTag(KnowledgeTags.IMPORT_PREVIEW))
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Count(p.folders, stringResource(R.string.knowledge_notionImport_folders))
        Count(p.pages, stringResource(R.string.knowledge_notionImport_pages))
        Count(p.files, stringResource(R.string.knowledge_notionImport_files))
        Count(p.already, stringResource(R.string.knowledge_notionImport_alreadyThere))
    }
    SectionHeader(stringResource(R.string.knowledge_notionImport_willNotCome))
    Losses(p.losses, emptyText = stringResource(R.string.knowledge_notionImport_allComes))
    Text(stringResource(R.string.knowledge_notionImport_whoTitle), style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
    for ((access, label, help) in listOf(
        Triple(ImportAccess.PRIVATE, R.string.knowledge_notionImport_whoPrivate, R.string.knowledge_notionImport_whoPrivateHelp),
        Triple(ImportAccess.VIEW, R.string.knowledge_notionImport_whoView, R.string.knowledge_notionImport_whoViewHelp),
        Triple(ImportAccess.EDIT, R.string.knowledge_notionImport_whoEdit, R.string.knowledge_notionImport_whoEditHelp),
    )) {
        Row(
            Modifier.fillMaxWidth().selectable(state.access == access, enabled = !state.checking, role = Role.RadioButton) { actions.onAccess(access) }.testTag(KnowledgeTags.importAccess(access.wire)),
            verticalAlignment = Alignment.Top,
        ) {
            RadioButton(selected = state.access == access, onClick = null)
            Column(Modifier.padding(start = 8.dp)) {
                Text(stringResource(label))
                Text(stringResource(help), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
    if (state.checking) Text(stringResource(R.string.knowledge_notionImport_checking), color = MaterialTheme.colorScheme.onSurfaceVariant)
    if (p.tooManyRefused) Text(stringResource(R.string.knowledge_notionImport_tooManyRefused, ((p.errorRate * 1000).toInt() / 10.0).toString()), color = MaterialTheme.colorScheme.error)
    if (p.nothingNew) Text(stringResource(R.string.knowledge_notionImport_nothingNew))
    if (state.startFailed) Text(stringResource(R.string.knowledge_notionImport_startFailed), color = MaterialTheme.colorScheme.error)
    val count = p.pagesToCreate.toInt()
    if (!p.nothingNew && !p.tooManyRefused) {
        PrimaryButton(
            if (state.starting) stringResource(R.string.knowledge_notionImport_starting) else pluralStringResource(R.plurals.native_knowledge_importPages, count, count),
            actions.onStart,
            testTag = KnowledgeTags.IMPORT_START,
        )
    }
    TextButton(onClick = actions.onChooseAnother, modifier = Modifier.testTag(KnowledgeTags.IMPORT_ANOTHER_FILE)) { Text(stringResource(R.string.knowledge_notionImport_chooseAnother)) }
}

@Composable
private fun Count(n: Long, label: String) {
    LiaisonCard { Column(Modifier.padding(12.dp)) { Text(n.toString(), style = MaterialTheme.typography.titleLarge); Text(label, style = MaterialTheme.typography.bodySmall) } }
}

@Composable
private fun RunStep(state: ImportState, actions: ImportActions) {
    var confirm by remember { mutableStateOf(false) }
    val run = state.run ?: return
    val undone = state.undone
    Column(Modifier.fillMaxWidth().testTag(if (run.active) KnowledgeTags.IMPORT_RUN else KnowledgeTags.IMPORT_REPORT), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        when {
            undone != null || run.status == "undone" -> {
                val removed = (undone?.let { it.records ?: it.deleted } ?: 0L).toInt()
                Text(pluralStringResource(R.plurals.knowledge_notionImport_undoneTitle, removed, removed), style = MaterialTheme.typography.titleMedium)
                if (undone?.refused.isNullOrEmpty()) Text(stringResource(R.string.knowledge_notionImport_undoneAll))
            }
            run.active -> {
                val total = state.preview?.pagesToCreate?.takeIf { it > 0 }
                Text(
                    when {
                        run.status == "queued" -> stringResource(R.string.knowledge_notionImport_queued)
                        run.status == "undoing" -> stringResource(R.string.knowledge_notionImport_undoing)
                        total != null -> stringResource(R.string.knowledge_notionImport_running, run.done.toString(), total.toString())
                        else -> stringResource(R.string.knowledge_notionImport_runningNoTotal, run.done.toString())
                    },
                )
                LinearProgressIndicator(progress = { if (total != null) (run.done.toFloat() / total).coerceIn(0f, 1f) else 0f }, modifier = Modifier.fillMaxWidth())
                Text(stringResource(R.string.native_knowledge_leaveHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            else -> {
                Text(
                    stringResource(
                        when (run.status) {
                            "done" -> R.string.knowledge_notionImport_doneTitle
                            "failed" -> R.string.knowledge_notionImport_failedTitle
                            else -> R.string.knowledge_notionImport_cancelledTitle
                        },
                    ),
                    style = MaterialTheme.typography.titleMedium,
                )
                val created = run.created.values.sum()
                Text(pluralStringResource(R.plurals.native_knowledge_createdCount, created.toInt(), created.toInt()))
                if (run.losses.total == 0L) Text(stringResource(R.string.knowledge_notionImport_everythingCame))
                else Text(pluralStringResource(R.plurals.native_knowledge_lostCount, run.losses.total.toInt(), run.losses.total.toInt()))
                Losses(run.losses, emptyText = null)
                if (run.losses.listed > 0) {
                    val all = run.losses.groups.flatMap { it.second }.joinToString("\n") { it.where }
                    TextButton(onClick = { actions.onCopy(all) }, modifier = Modifier.testTag(KnowledgeTags.IMPORT_COPY)) { Text(stringResource(R.string.knowledge_notionImport_copy)) }
                }
                if (state.permissions.importUndo) {
                    OutlinedButton(onClick = { confirm = true }, enabled = !state.undoing, modifier = Modifier.testTag(KnowledgeTags.IMPORT_UNDO)) { Text(stringResource(R.string.knowledge_notionImport_undo)) }
                } else {
                    Text(stringResource(R.string.knowledge_notionImport_undoNoScope), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (state.undoFailed) Text(stringResource(R.string.knowledge_notionImport_undoFailed), color = MaterialTheme.colorScheme.error)
            }
        }
        if (!run.active) {
            Row {
                TextButton(onClick = actions.onOpenKnowledge, modifier = Modifier.testTag(KnowledgeTags.IMPORT_OPEN_KNOWLEDGE)) { Text(stringResource(R.string.knowledge_notionImport_openKnowledge)) }
                TextButton(onClick = actions.onAnother, modifier = Modifier.testTag(KnowledgeTags.IMPORT_AGAIN)) { Text(stringResource(R.string.knowledge_notionImport_another)) }
            }
        }
    }
    if (confirm) {
        LiaisonAlertDialog(
            onDismissRequest = { confirm = false },
            title = { Text(stringResource(R.string.knowledge_notionImport_undo)) },
            text = { Text(stringResource(R.string.knowledge_notionImport_undoConfirm)) },
            confirmButton = { TextButton(onClick = { confirm = false; actions.onUndo() }, modifier = Modifier.testTag(KnowledgeTags.IMPORT_UNDO_CONFIRM)) { Text(stringResource(R.string.knowledge_notionImport_undoConfirmAction)) } },
            dismissButton = { TextButton(onClick = { confirm = false }, modifier = Modifier.testTag(KnowledgeTags.IMPORT_UNDO_CANCEL)) { Text(stringResource(R.string.knowledge_notionImport_undoCancel)) } },
        )
    }
}

@Composable
private fun Losses(summary: LossSummary, emptyText: String?) {
    if (summary.total == 0L) {
        emptyText?.let { Text(it, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        return
    }
    for ((group, items) in summary.groups) {
        Text(groupText(group), style = MaterialTheme.typography.titleSmall)
        for (it in items.take(MAX_SHOWN)) Text(lossLine(it), style = MaterialTheme.typography.bodySmall)
        if (items.size > MAX_SHOWN) Text(stringResource(R.string.knowledge_notionImport_notListed, (items.size - MAX_SHOWN).toString()), style = MaterialTheme.typography.bodySmall)
    }
    if (summary.notListed > 0) Text(stringResource(R.string.knowledge_notionImport_notListed, summary.notListed.toString()), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

private const val MAX_SHOWN = 50

@Composable
private fun lossLine(item: LossItem): String = when {
    item.group == LossGroup.ROWS_PAST && item.count != null -> stringResource(R.string.knowledge_notionImport_rowsPastDetail, item.count.toString(), (item.max ?: 0L).toString()) + " · " + item.where // native-i18n-ignore: list separator
    item.detail != null -> item.where + " · " + item.detail // native-i18n-ignore: list separator
    else -> item.where
}

@Composable
private fun groupText(g: LossGroup): String = when (g) {
    LossGroup.ALREADY_IMPORTED -> stringResource(R.string.knowledge_notionImport_group_alreadyImported)
    LossGroup.IN_TRASH -> stringResource(R.string.knowledge_notionImport_group_inTrash)
    LossGroup.IMPORTED_DELETED -> stringResource(R.string.knowledge_notionImport_group_importedDeleted)
    LossGroup.IMPORTED_HIDDEN -> stringResource(R.string.knowledge_notionImport_group_importedHidden)
    LossGroup.WEB_IMAGE -> stringResource(R.string.knowledge_notionImport_group_webImage)
    LossGroup.EMBED -> stringResource(R.string.knowledge_notionImport_group_embed)
    LossGroup.DEAD_LINK -> stringResource(R.string.knowledge_notionImport_group_deadLink)
    LossGroup.FILE_MISSING -> stringResource(R.string.knowledge_notionImport_group_fileMissing)
    LossGroup.FILE_NOT_CARRIED -> stringResource(R.string.knowledge_notionImport_group_fileNotCarried)
    LossGroup.PAGE_TOO_LARGE -> stringResource(R.string.knowledge_notionImport_group_pageTooLarge)
    LossGroup.STORAGE_FULL -> stringResource(R.string.knowledge_notionImport_group_storageFull)
    LossGroup.ROWS_PAST -> stringResource(R.string.knowledge_notionImport_group_rowsPast)
    LossGroup.DATABASE_ROWS -> stringResource(R.string.knowledge_notionImport_group_databaseRows)
    LossGroup.RELATION_COLUMN -> stringResource(R.string.knowledge_notionImport_group_relationColumn)
    LossGroup.UNKNOWN_BLOCK -> stringResource(R.string.knowledge_notionImport_group_unknownBlock)
    LossGroup.FAILED -> stringResource(R.string.knowledge_notionImport_group_failed)
    LossGroup.OTHER -> stringResource(R.string.knowledge_notionImport_group_other)
}

internal fun formatBytes(n: Long): String = when {
    n >= 1L shl 30 -> "%.1f GB".format(n / (1L shl 30).toDouble()) // native-i18n-ignore: unit
    n >= 1L shl 20 -> "%.1f MB".format(n / (1L shl 20).toDouble()) // native-i18n-ignore: unit
    n >= 1L shl 10 -> "%.0f KB".format(n / (1L shl 10).toDouble()) // native-i18n-ignore: unit
    else -> "$n B" // native-i18n-ignore: unit
}

// ---- add synced source ---------------------------------------------------------------------

class AddSourceActions(val onBack: () -> Unit, val onEdit: ((SyncedSourceForm) -> SyncedSourceForm) -> Unit, val onSubmit: () -> Unit)

/**
 * Add a synced source (charter app-tab:knowledge:synced-source-add): Drive folder id with how
 * to find it, display name, interval, scope (Shared with org only with the scope, else the
 * line saying why), sensitivity for a shared one; Add source, busy while it is sent.
 */
@Composable
fun AddSourceScreen(state: AddSourceState, offline: Boolean, actions: AddSourceActions) {
    val form = state.form
    KnowledgeScaffold(stringResource(R.string.knowledge_addSyncedSource), KnowledgeTags.ADD, offline, false, actions.onBack) {
        Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(R.string.knowledge_mountAnExternalFolderSoIts), color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (state.kinds.value?.isEmpty() == true) Text(stringResource(R.string.native_knowledge_noSourceKinds), modifier = Modifier.testTag(KnowledgeTags.ADD_NO_KINDS))
            val problem = form.problem.takeIf { state.showProblem }
            OutlinedTextField(
                value = form.folderId,
                onValueChange = { v -> actions.onEdit { it.copy(folderId = v) } },
                label = { Text(stringResource(R.string.knowledge_driveFolderId)) },
                supportingText = { Text(stringResource(if (problem == SyncedSourceForm.FormProblem.FOLDER_ID) R.string.native_knowledge_folderIdInvalid else R.string.native_knowledge_folderIdHelp)) },
                isError = problem == SyncedSourceForm.FormProblem.FOLDER_ID,
                singleLine = true,
                modifier = Modifier.fillMaxWidth().testTag(KnowledgeTags.ADD_FOLDER),
            )
            OutlinedTextField(
                value = form.displayName,
                onValueChange = { v -> actions.onEdit { it.copy(displayName = v) } },
                label = { Text(stringResource(R.string.knowledge_displayName)) },
                isError = problem == SyncedSourceForm.FormProblem.NAME,
                singleLine = true,
                modifier = Modifier.fillMaxWidth().testTag(KnowledgeTags.ADD_NAME),
            )
            OutlinedTextField(
                value = form.intervalMinutes.toString(),
                onValueChange = { v -> v.filter(Char::isDigit).take(6).toIntOrNull()?.let { n -> actions.onEdit { it.copy(intervalMinutes = n) } } },
                label = { Text(stringResource(R.string.knowledge_syncIntervalMinutes)) },
                supportingText = { Text(stringResource(R.string.knowledge_effectiveMinimumIs2MinutesThe)) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                singleLine = true,
                modifier = Modifier.fillMaxWidth().testTag(KnowledgeTags.ADD_INTERVAL),
            )
            Text(stringResource(R.string.knowledge_scope), style = MaterialTheme.typography.titleSmall)
            Choice(!form.shared, stringResource(R.string.knowledge_personal), KnowledgeTags.ADD_PERSONAL) { actions.onEdit { it.copy(shared = false) } }
            if (state.permissions.orgSources) {
                Choice(form.shared, stringResource(R.string.knowledge_sharedWithOrg), KnowledgeTags.ADD_SHARED) { actions.onEdit { it.copy(shared = true) } }
            } else {
                Text(stringResource(R.string.knowledge_youDonTHaveKnowledgeSources), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag(KnowledgeTags.ADD_NO_ORG))
            }
            if (form.shared) {
                Text(stringResource(R.string.knowledge_sensitivity), style = MaterialTheme.typography.titleSmall)
                for ((s, label) in listOf(
                    CreateKnowledgeDocumentRequestSensitivity.PUBLIC to R.string.knowledge_public,
                    CreateKnowledgeDocumentRequestSensitivity.INTERNAL to R.string.knowledge_internal,
                    CreateKnowledgeDocumentRequestSensitivity.CONFIDENTIAL to R.string.knowledge_confidential,
                    CreateKnowledgeDocumentRequestSensitivity.RESTRICTED to R.string.knowledge_restricted,
                )) {
                    Choice(form.sensitivity == s, stringResource(label), KnowledgeTags.addSensitivity(s.wire)) { actions.onEdit { it.copy(sensitivity = s) } }
                }
            }
            state.error?.let { Text(it.ifBlank { stringResource(R.string.knowledge_saveFailed) }, color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag(KnowledgeTags.ADD_ERROR)) }
            PrimaryButton(
                stringResource(if (state.submitting) R.string.knowledge_adding else R.string.knowledge_addSource2),
                { if (!state.submitting) actions.onSubmit() },
                testTag = KnowledgeTags.ADD_SUBMIT,
            )
        }
    }
}

@Composable
private fun Choice(selected: Boolean, label: String, tag: String, onSelect: () -> Unit) {
    Row(Modifier.fillMaxWidth().selectable(selected, role = Role.RadioButton, onClick = onSelect).testTag(tag), verticalAlignment = Alignment.CenterVertically) {
        RadioButton(selected = selected, onClick = null)
        Text(label, modifier = Modifier.padding(start = 8.dp))
    }
}
