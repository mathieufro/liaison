// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.knowledge

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.liaison.core.contract.GetKnowledgeBacklinksDataBacklinksItemKind
import sh.liaison.core.contract.GetKnowledgeVersionData
import sh.liaison.core.contract.ListKnowledgeVersionsDataItem
import sh.liaison.core.contract.ListKnowledgeVersionsDataItemKind
import sh.liaison.core.knowledge.KnowledgeTree
import sh.liaison.core.knowledge.SaveState
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.shared.EditorSources
import sh.liaison.mobile.shared.MarkdownEditor
import sh.liaison.mobile.shared.MarkdownEditorState
import sh.liaison.mobile.shared.MarkdownLinks
import sh.liaison.mobile.shared.MarkdownView
import sh.liaison.mobile.shared.SharedIcons
import sh.liaison.mobile.shared.SuggestBar
import sh.liaison.mobile.shell.displayRelativeTime
import sh.liaison.mobile.ui.P3Icons
import sh.liaison.core.knowledge.ReadingBody

class DocumentActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onTitle: (String) -> Unit,
    val onVerify: () -> Unit,
    val onShare: () -> Unit,
    val onCopyLink: () -> Unit,
    val onMoveOpen: () -> Unit,
    val onMove: (String?) -> Unit,
    val onHistory: () -> Unit,
    val onTrash: () -> Unit,
    val onKeepMine: () -> Unit,
    val onTakeTheirs: () -> Unit,
    val onDismissRestored: () -> Unit,
    val onOpenBacklink: (kind: GetKnowledgeBacklinksDataBacklinksItemKind, id: String) -> Unit,
    val onOpenOriginal: (String) -> Unit,
)

/**
 * One page (charter app-tab:knowledge:document): title, meta (review state, Edited by,
 * references), the body in the native editor (or the reader when it cannot be edited), the
 * autosave status, the conflict banner and its "Choose what to keep" sheet, Page actions.
 */
@Composable
fun KnowledgeDocumentScreen(
    state: DocumentState,
    editor: MarkdownEditorState,
    links: MarkdownLinks,
    sources: EditorSources?,
    editorName: (String?) -> String?,
    selfId: String?,
    offline: Boolean,
    actions: DocumentActions,
    showBack: Boolean = true,
) {
    var menu by remember { mutableStateOf(false) }
    var choosing by remember { mutableStateOf(false) }
    var both by remember { mutableStateOf(false) }
    var moving by remember { mutableStateOf(false) }
    var trashing by remember { mutableStateOf(false) }
    val doc = state.doc.value
    val theirs = state.status.theirs
    if (both && theirs != null) {
        BothTexts(PageTextPair(state.title, editor.markdown(), theirs.title, theirs.body), onBack = { both = false })
        return
    }
    KnowledgeScaffold(
        title = "",
        testTag = KnowledgeTags.DOC,
        offline = offline,
        stale = state.doc.stale,
        onBack = actions.onBack.takeIf { showBack },
        actions = {
            if (doc != null) {
                Box {
                    IconButton(onClick = { menu = true }, modifier = Modifier.testTag(KnowledgeTags.DOC_ACTIONS)) {
                        Icon(P3Icons.More, contentDescription = stringResource(R.string.knowledge_autosave_pageActions))
                    }
                    LiaisonDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        if (state.permissions.write && !state.synced) {
                            DropdownMenuItem(text = { Text(stringResource(R.string.knowledge_verify)) }, onClick = { menu = false; actions.onVerify() }, modifier = Modifier.testTag(KnowledgeTags.DOC_VERIFY))
                        }
                        DropdownMenuItem(text = { Text(stringResource(R.string.knowledge_share)) }, onClick = { menu = false; actions.onShare() }, modifier = Modifier.testTag(KnowledgeTags.DOC_SHARE))
                        DropdownMenuItem(text = { Text(stringResource(R.string.knowledge_copyLink)) }, onClick = { menu = false; actions.onCopyLink() }, modifier = Modifier.testTag(KnowledgeTags.DOC_COPY_LINK))
                        if (state.canEdit && state.permissions.write) {
                            DropdownMenuItem(text = { Text(stringResource(R.string.knowledge_moveToEllipsis)) }, onClick = { menu = false; moving = true; actions.onMoveOpen() }, modifier = Modifier.testTag(KnowledgeTags.DOC_MOVE))
                        }
                        DropdownMenuItem(text = { Text(stringResource(R.string.knowledge_autosave_history)) }, onClick = { menu = false; actions.onHistory() }, modifier = Modifier.testTag(KnowledgeTags.DOC_HISTORY))
                        if (state.canTrash) {
                            DropdownMenuItem(text = { Text(stringResource(R.string.knowledge_trash_moveToTrash)) }, onClick = { menu = false; trashing = true }, modifier = Modifier.testTag(KnowledgeTags.DOC_TRASH))
                        }
                    }
                }
            }
        },
    ) {
        when {
            doc == null && isNoAccess(state.doc.problem) -> NoAccess(actions.onBack, KnowledgeTags.DOC_NO_ACCESS)
            doc == null && state.doc.problem != null -> ErrorState(loadProblemText(state.doc.problem, R.string.native_knowledge_pageFailed), onRetry = actions.onRetry, testTag = KnowledgeTags.DOC_FAILED)
            doc == null -> SkeletonRows(KnowledgeTags.DOC + ".loading", rows = 8)
            else -> Column(Modifier.fillMaxSize().imePadding()) {
                // A tablet reads the page at the web's reading width, centred, not stretched over the pane.
                Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
                    Column(Modifier.widthIn(max = READING_WIDTH).fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(KnowledgeTags.DOC_BODY), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Title(state, actions.onTitle)
                        Meta(state, editorName, selfId)
                        if (state.synced) Synced(doc.syncedSourceApp, doc.externalPath, actions.onOpenOriginal)
                        Banner(state, editorName(state.status.theirs?.updatedBy), onChoose = { choosing = true }, onDismiss = actions.onDismissRestored)
                        if (state.canEdit) {
                            key(state.editorVersion) { MarkdownEditor(editor, links) }
                        } else {
                            // A synced or imported page's leading "# Title" is not shown under the same title.
                            MarkdownView(ReadingBody.of(state.title, doc.body), links)
                        }
                        Backlinks(state, actions.onOpenBacklink)
                    }
                }
                if (state.canEdit && sources != null) SuggestBar(editor, sources)
            }
        }
    }
    if (choosing && theirs != null) {
        ConflictSheet(
            name = editorName(theirs.updatedBy),
            onKeepMine = { choosing = false; actions.onKeepMine() },
            onTakeTheirs = { choosing = false; actions.onTakeTheirs() },
            onSeeBoth = { choosing = false; both = true },
            onDismiss = { choosing = false },
        )
    }
    if (moving) {
        MoveSheet(state.tree, excluding = null, forFolder = false, onPick = { target -> moving = false; actions.onMove(target) }, onDismiss = { moving = false })
    }
    if (trashing) {
        // Moving to Trash is undone from the toast: no confirm, as on the web.
        trashing = false
        actions.onTrash()
    }
}

@Composable
private fun key(k: Int, content: @Composable () -> Unit) = androidx.compose.runtime.key(k) { content() }

@Composable
private fun Title(state: DocumentState, onTitle: (String) -> Unit) {
    val untitled = stringResource(R.string.knowledge_untitled)
    if (state.canEdit) {
        val label = stringResource(R.string.knowledge_autosave_titleLabel)
        BasicTextField(
            value = state.title,
            onValueChange = onTitle,
            textStyle = MaterialTheme.typography.headlineSmall.copy(color = MaterialTheme.colorScheme.onSurface),
            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
            modifier = Modifier.fillMaxWidth().testTag(KnowledgeTags.DOC_TITLE).semantics { contentDescription = label; heading() },
            decorationBox = { inner ->
                Box {
                    if (state.title.isEmpty()) Text(untitled, style = MaterialTheme.typography.headlineSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    inner()
                }
            },
        )
    } else {
        Text(state.title.ifBlank { untitled }, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.testTag(KnowledgeTags.DOC_TITLE).semantics { heading() })
    }
}

@Composable
private fun Meta(state: DocumentState, editorName: (String?) -> String?, selfId: String?) {
    val doc = state.doc.value ?: return
    val parts = buildList {
        reviewText(doc.reviewStatus)?.let(::add)
        val who = editorName(doc.updatedBy)
        val whenText = displayRelativeTime(doc.updatedAt)
        add(
            when {
                doc.updatedBy != null && doc.updatedBy == selfId -> stringResource(R.string.knowledge_autosave_editedByYou, whenText)
                who == null -> stringResource(R.string.knowledge_autosave_edited, whenText)
                else -> stringResource(R.string.knowledge_autosave_editedBy, who, whenText)
            },
        )
        state.backlinks.value?.size?.takeIf { it > 0 }?.let { add(referencesText(it)) }
    }
    Text(parts.joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag(KnowledgeTags.DOC_META)) // native-i18n-ignore: list separator
    statusText(state.status)?.let {
        Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag(KnowledgeTags.DOC_STATUS))
    }
}

@Composable
private fun Synced(app: String?, external: String?, onOpenOriginal: (String) -> Unit) {
    Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth().testTag(KnowledgeTags.DOC_SYNCED)) {
        Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(KnowledgeIcons.Sync, contentDescription = null)
            Text(
                if (app != null) stringResource(R.string.knowledge_syncedFromApp, sourceAppText(app)) else stringResource(R.string.knowledge_syncedFromExternalSource),
                modifier = Modifier.weight(1f).padding(horizontal = 8.dp),
            )
            if (external != null && external.startsWith("https://")) {
                TextButton(onClick = { onOpenOriginal(external) }, modifier = Modifier.testTag(KnowledgeTags.DOC_OPEN_ORIGINAL)) { Text(stringResource(R.string.knowledge_openOriginal)) }
            }
        }
    }
}

@Composable
private fun Banner(state: DocumentState, theirName: String?, onChoose: () -> Unit, onDismiss: () -> Unit) {
    val banner = state.banner ?: return
    val text = when (banner) {
        DocBanner.CONFLICT -> stringResource(R.string.knowledge_autosave_conflictBanner, theirName ?: stringResource(R.string.knowledge_autosave_someone))
        DocBanner.DRAFT_CONFLICT -> stringResource(R.string.knowledge_autosave_draftConflictBanner)
        DocBanner.RESTORED -> stringResource(R.string.knowledge_autosave_restoredDraft)
    }
    Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth().testTag(KnowledgeTags.DOC_BANNER)) {
        Column(Modifier.padding(12.dp)) {
            Text(text, color = MaterialTheme.colorScheme.onSecondaryContainer)
            if (banner != DocBanner.RESTORED && state.status.state == SaveState.CONFLICT) {
                TextButton(onClick = onChoose, modifier = Modifier.testTag(KnowledgeTags.DOC_CHOOSE)) { Text(stringResource(R.string.knowledge_autosave_chooseWhatToKeep)) }
            } else if (banner == DocBanner.RESTORED) {
                TextButton(onClick = onDismiss, modifier = Modifier.testTag(KnowledgeTags.DOC_BANNER + ".dismiss")) { Text(stringResource(R.string.native_kit_dismiss)) }
            }
        }
    }
}

@Composable
private fun Backlinks(state: DocumentState, onOpen: (GetKnowledgeBacklinksDataBacklinksItemKind, String) -> Unit) {
    val list = state.backlinks.value ?: return
    if (list.isEmpty()) return
    Column(Modifier.fillMaxWidth().testTag(KnowledgeTags.DOC_BACKLINKS)) {
        HorizontalDivider(Modifier.padding(vertical = 8.dp))
        Text(stringResource(R.string.knowledge_links_linkedFrom), style = MaterialTheme.typography.titleSmall, modifier = Modifier.semantics { heading() })
        for (b in list) {
            ListRow(
                title = b.title.ifBlank { stringResource(if (b.kind == GetKnowledgeBacklinksDataBacklinksItemKind.THREAD) R.string.knowledge_links_untitledThread else R.string.knowledge_untitled) },
                overline = if (b.kind == GetKnowledgeBacklinksDataBacklinksItemKind.THREAD) stringResource(R.string.knowledge_links_conversations) else null,
                leading = { Icon(if (b.kind == GetKnowledgeBacklinksDataBacklinksItemKind.THREAD) SharedIcons.Group else SharedIcons.Page, contentDescription = null) },
                onClick = { onOpen(b.kind, b.entityId) },
                testTag = KnowledgeTags.backlink(b.entityId),
            )
        }
    }
}

/** "Choose what to keep" (web `ConflictDialog`): a sheet with Keep mine, Take theirs, See both. */
@Composable
fun ConflictSheet(name: String?, onKeepMine: () -> Unit, onTakeTheirs: () -> Unit, onSeeBoth: () -> Unit, onDismiss: () -> Unit) {
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(KnowledgeTags.CONFLICT_SHEET)) {
        ConflictChoices(name, onKeepMine, onTakeTheirs, onSeeBoth)
    }
}

@Composable
fun ConflictChoices(name: String?, onKeepMine: () -> Unit, onTakeTheirs: () -> Unit, onSeeBoth: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(
            if (name != null) stringResource(R.string.knowledge_autosave_conflictTitle, name) else stringResource(R.string.knowledge_autosave_conflictTitle, stringResource(R.string.knowledge_autosave_someone)),
            style = MaterialTheme.typography.titleLarge,
            modifier = Modifier.semantics { heading() },
        )
        Text(stringResource(R.string.knowledge_autosave_conflictBody), color = MaterialTheme.colorScheme.onSurfaceVariant)
        ListRow(stringResource(R.string.knowledge_autosave_keepMine), supporting = stringResource(R.string.knowledge_autosave_keepMineHint), onClick = onKeepMine, testTag = KnowledgeTags.KEEP_MINE)
        ListRow(stringResource(R.string.knowledge_autosave_takeTheirs), supporting = stringResource(R.string.knowledge_autosave_takeTheirsHint), onClick = onTakeTheirs, testTag = KnowledgeTags.TAKE_THEIRS)
        ListRow(stringResource(R.string.knowledge_autosave_seeBoth), supporting = stringResource(R.string.knowledge_autosave_seeBothHint), onClick = onSeeBoth, testTag = KnowledgeTags.SEE_BOTH)
    }
}

data class PageTextPair(val myTitle: String, val myBody: String, val theirTitle: String, val theirBody: String)

/** "See both": the two texts one after the other, the lines that differ marked. */
@Composable
fun BothTexts(texts: PageTextPair, onBack: () -> Unit) {
    KnowledgeScaffold(stringResource(R.string.knowledge_autosave_bothTitle), KnowledgeTags.BOTH, offline = false, stale = false, onBack = onBack) {
        val mine = texts.myBody.split("\n")
        val theirs = texts.theirBody.split("\n")
        val mineSet = mine.toSet()
        val theirSet = theirs.toSet()
        LazyColumn(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
            item(key = "intro") { Text(stringResource(R.string.knowledge_autosave_bothBody), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(vertical = 8.dp)) }
            item(key = "yours-h") { SectionHeader(stringResource(R.string.knowledge_autosave_yours)) }
            item(key = "yours-t") { Text(texts.myTitle, style = MaterialTheme.typography.titleMedium) }
            items(mine.withIndex().toList(), key = { "m-${it.index}" }) { (_, line) -> DiffLine(line, line !in theirSet) }
            item(key = "theirs-h") { SectionHeader(stringResource(R.string.knowledge_autosave_theirs)) }
            item(key = "theirs-t") { Text(texts.theirTitle, style = MaterialTheme.typography.titleMedium) }
            items(theirs.withIndex().toList(), key = { "t-${it.index}" }) { (_, line) -> DiffLine(line, line !in mineSet) }
        }
    }
}

@Composable
private fun DiffLine(line: String, marked: Boolean) {
    if (marked) {
        Surface(color = MaterialTheme.colorScheme.tertiaryContainer, modifier = Modifier.fillMaxWidth()) {
            Text(line, color = MaterialTheme.colorScheme.onTertiaryContainer, modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp))
        }
    } else {
        Text(line, modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp))
    }
}

/**
 * Move to… (web `KnowledgeMoveDialog`): "Find a folder", the folders a move may go to with
 * where they are. A page may also leave every folder; a folder may go to the top of
 * Personal or of Shared. Each choice is one tap; a move across Personal / Shared confirms first.
 */
@Composable
fun MoveSheet(tree: KnowledgeTree?, excluding: String?, forFolder: Boolean, onPick: (String?) -> Unit, onDismiss: () -> Unit, onTop: ((personal: Boolean) -> Unit)? = null) {
    var query by rememberSaveable { mutableStateOf("") }
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(KnowledgeTags.MOVE_SHEET)) {
        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.knowledge_moveToEllipsis), style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
            if (!forFolder) Text(stringResource(R.string.knowledge_moveKeepsPageSharing), color = MaterialTheme.colorScheme.onSurfaceVariant)
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                label = { Text(stringResource(R.string.knowledge_findAFolder)) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().testTag(KnowledgeTags.MOVE_FIND),
            )
            if (tree == null) {
                SkeletonRows(KnowledgeTags.MOVE_SHEET + ".loading", rows = 3)
                return@Column
            }
            val targets = tree.moveTargets(query, excluding)
            LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false)) {
                if (forFolder && onTop != null && query.isBlank()) {
                    item(key = "ptop") { ListRow(stringResource(R.string.knowledge_personalTopLevel), onClick = { onTop(true) }, testTag = KnowledgeTags.MOVE_PERSONAL_TOP) }
                    item(key = "stop") { ListRow(stringResource(R.string.knowledge_sharedTopLevel), onClick = { onTop(false) }, testTag = KnowledgeTags.MOVE_SHARED_TOP) }
                } else if (!forFolder && query.isBlank()) {
                    item(key = "none") { ListRow(stringResource(R.string.native_knowledge_noFolder), onClick = { onPick(null) }, testTag = KnowledgeTags.MOVE_NONE) }
                }
                if (targets.isEmpty()) item(key = "nomatch") { Text(stringResource(R.string.knowledge_noFolderWithThatName), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(8.dp)) }
                items(targets, key = { it.id }) { t ->
                    ListRow(
                        title = t.name,
                        supporting = (listOf(stringResource(if (t.personal) R.string.knowledge_personal else R.string.knowledge_sharedWithOrg)) + t.path).joinToString(" / "), // native-i18n-ignore: path separator
                        leading = { Icon(KnowledgeIcons.Folder, contentDescription = null) },
                        onClick = { onPick(t.id) },
                        testTag = KnowledgeTags.moveTarget(t.id),
                    )
                }
            }
        }
    }
}

// ---- history ---------------------------------------------------------------------------

/** Page history (web `PageHistory`): the versions, newest first; one opens its text with Restore. */
@Composable
fun HistoryScreen(state: DocumentState, offline: Boolean, onBack: () -> Unit, onRetry: () -> Unit, onOpen: (String) -> Unit, editorName: (String?) -> String?) {
    val v = state.versions
    KnowledgeScaffold(stringResource(R.string.knowledge_autosave_history), KnowledgeTags.HISTORY, offline, false, onBack) {
        val list = v.value
        when {
            list == null && v.problem != null -> ErrorState(stringResource(R.string.knowledge_autosave_historyLoadFailed), onRetry = onRetry, testTag = KnowledgeTags.HISTORY_FAILED)
            list == null -> SkeletonRows(KnowledgeTags.HISTORY + ".loading")
            list.isEmpty() -> EmptyState(stringResource(R.string.knowledge_autosave_historyEmpty), icon = KnowledgeIcons.Restore, testTag = KnowledgeTags.HISTORY_EMPTY)
            else -> LazyColumn(Modifier.fillMaxSize()) {
                items(list, key = { it.id }) { row -> VersionRow(row, editorName, onOpen) }
            }
        }
    }
}

@Composable
private fun VersionRow(row: ListKnowledgeVersionsDataItem, editorName: (String?) -> String?, onOpen: (String) -> Unit) {
    val who = row.authorName ?: editorName(row.authorId)
    ListRow(
        title = row.title.ifBlank { stringResource(R.string.knowledge_untitled) },
        supporting = listOfNotNull(kindText(row.kind), who).joinToString(" · "), // native-i18n-ignore: list separator
        meta = displayRelativeTime(row.updatedAt),
        onClick = { onOpen(row.id) },
        testTag = KnowledgeTags.version(row.id),
    )
}

@Composable
private fun kindText(kind: ListKnowledgeVersionsDataItemKind): String? = when (kind) {
    ListKnowledgeVersionsDataItemKind.BASELINE -> stringResource(R.string.knowledge_autosave_kindBaseline)
    ListKnowledgeVersionsDataItemKind.IMPORT -> stringResource(R.string.knowledge_autosave_kindImport)
    ListKnowledgeVersionsDataItemKind.RESTORE -> stringResource(R.string.knowledge_autosave_kindRestore)
    ListKnowledgeVersionsDataItemKind.UNAPPLIED -> stringResource(R.string.knowledge_autosave_kindUnapplied)
    ListKnowledgeVersionsDataItemKind.AGENT -> stringResource(R.string.knowledge_autosave_kindAgent)
    else -> null
}

/** One version's text, with "Restore this version" (one confirm). */
@Composable
fun VersionScreen(state: DocumentState, canRestore: Boolean, offline: Boolean, links: MarkdownLinks, onBack: () -> Unit, onRestore: () -> Unit) {
    var confirm by remember { mutableStateOf(false) }
    val v = state.version
    KnowledgeScaffold(stringResource(R.string.knowledge_autosave_versions), KnowledgeTags.VERSION, offline, false, onBack) {
        val version: GetKnowledgeVersionData? = v.value
        when {
            version == null && v.problem != null -> ErrorState(stringResource(R.string.knowledge_autosave_historyLoadFailed), testTag = KnowledgeTags.HISTORY_FAILED)
            version == null -> SkeletonRows(KnowledgeTags.VERSION + ".loading")
            else -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(version.title.ifBlank { stringResource(R.string.knowledge_untitled) }, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.semantics { heading() })
                if (canRestore) PrimaryButton(stringResource(R.string.knowledge_autosave_restoreVersion), { confirm = true }, testTag = KnowledgeTags.VERSION_RESTORE)
                MarkdownView(version.body, links)
            }
        }
    }
    if (confirm) {
        LiaisonAlertDialog(
            onDismissRequest = { confirm = false },
            title = { Text(stringResource(R.string.knowledge_autosave_restoreConfirmTitle)) },
            text = { Text(stringResource(R.string.knowledge_autosave_restoreConfirmBody)) },
            confirmButton = { TextButton(onClick = { confirm = false; onRestore() }, modifier = Modifier.testTag(KnowledgeTags.VERSION_CONFIRM)) { Text(stringResource(R.string.knowledge_autosave_restore)) } },
            dismissButton = { TextButton(onClick = { confirm = false }, modifier = Modifier.testTag(KnowledgeTags.CANCEL)) { Text(stringResource(R.string.kernel_common_cancel)) } },
        )
    }
}

/** The widest a page's text runs on a tablet (the web's `max-w-2xl` column with its padding). */
internal val READING_WIDTH = 760.dp
