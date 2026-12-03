// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.knowledge

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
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
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.liaison.core.contract.ListKnowledgeSyncedSourcesDataItem
import sh.liaison.core.knowledge.KnowledgeClient
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.shared.MarkdownLinks
import sh.liaison.mobile.shared.MarkdownView
import sh.liaison.mobile.shared.SharedIcons
import sh.liaison.mobile.shell.displayRelativeTime
import sh.liaison.mobile.ui.P3Icons

class FolderActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onOpenPage: (String) -> Unit,
    val onOpenFolder: (String) -> Unit,
    val onNewPage: () -> Unit,
    val onNewFolder: (String) -> Unit,
    val onWrite: () -> Unit,
    val onRename: (String) -> Unit,
    val onMoveOpen: () -> Unit,
    val onMove: (parentId: String?, personal: Boolean) -> Unit,
    val onDelete: () -> Unit,
    val onCopyLink: () -> Unit,
)

private enum class FolderSheet { NEW_FOLDER, RENAME, MOVE }

/**
 * One folder (charter app-tab:knowledge:folder): where it is, its own text (or Write about
 * this folder), what is inside (folders first), the folder menu. A synced folder refuses
 * rename, move and delete; Delete says no page is deleted.
 */
@Composable
fun KnowledgeFolderScreen(state: FolderState, offline: Boolean, links: MarkdownLinks, actions: FolderActions, showBack: Boolean = true) {
    var menu by remember { mutableStateOf(false) }
    var sheet by remember { mutableStateOf<FolderSheet?>(null) }
    var deleting by remember { mutableStateOf(false) }
    var moveAcross by remember { mutableStateOf<Boolean?>(null) }
    val data = state.folder.value
    val synced = data?.folder?.synced == true
    val canWrite = state.permissions.write && !synced
    KnowledgeScaffold(
        title = data?.folder?.name.orEmpty(),
        testTag = KnowledgeTags.FOLDER,
        offline = offline,
        stale = state.folder.stale,
        onBack = actions.onBack.takeIf { showBack },
        actions = {
            if (data != null) {
                Box {
                    IconButton(onClick = { menu = true }, modifier = Modifier.testTag(KnowledgeTags.FOLDER_ACTIONS)) {
                        Icon(P3Icons.More, contentDescription = stringResource(R.string.knowledge_actionsFor, data.folder.name))
                    }
                    LiaisonDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        if (canWrite) {
                            DropdownMenuItem(text = { Text(stringResource(R.string.knowledge_renameFolder)) }, onClick = { menu = false; sheet = FolderSheet.RENAME }, modifier = Modifier.testTag(KnowledgeTags.FOLDER_RENAME))
                            DropdownMenuItem(text = { Text(stringResource(R.string.knowledge_moveToEllipsis)) }, onClick = { menu = false; sheet = FolderSheet.MOVE; actions.onMoveOpen() }, modifier = Modifier.testTag(KnowledgeTags.FOLDER_MOVE))
                            DropdownMenuItem(text = { Text(stringResource(R.string.knowledge_deleteFolder)) }, onClick = { menu = false; deleting = true }, modifier = Modifier.testTag(KnowledgeTags.FOLDER_DELETE))
                        }
                        DropdownMenuItem(text = { Text(stringResource(R.string.knowledge_copyLink)) }, onClick = { menu = false; actions.onCopyLink() }, modifier = Modifier.testTag(KnowledgeTags.FOLDER_COPY_LINK))
                    }
                }
            }
        },
    ) {
        when {
            data == null && isNoAccess(state.folder.problem) -> EmptyState(stringResource(R.string.knowledge_folderPage_notFound), icon = KnowledgeIcons.Folder, actionLabel = stringResource(R.string.knowledge_noAccess_close), onAction = actions.onBack, testTag = KnowledgeTags.FOLDER_GONE)
            data == null && state.folder.problem != null -> ErrorState(loadProblemText(state.folder.problem, R.string.native_knowledge_folderFailed), onRetry = actions.onRetry, testTag = KnowledgeTags.FOLDER_FAILED)
            data == null -> SkeletonRows(KnowledgeTags.FOLDER + ".loading")
            else -> LazyColumn(Modifier.fillMaxSize()) {
                val tree = state.tree
                val path = tree?.path(data.folder.id).orEmpty().dropLast(1)
                if (path.isNotEmpty()) {
                    item(key = "path") {
                        Text(
                            path.joinToString(" / ") { it.name }, // native-i18n-ignore: path separator
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag(KnowledgeTags.FOLDER_PATH),
                        )
                    }
                }
                if (synced) {
                    item(key = "synced") {
                        Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth().padding(16.dp).testTag(KnowledgeTags.FOLDER_SYNCED)) {
                            Text(stringResource(R.string.knowledge_refusalSyncedFolder), modifier = Modifier.padding(12.dp))
                        }
                    }
                }
                item(key = "page") {
                    val page = data.page
                    Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                        when {
                            page != null && page.body.isNotBlank() -> Column(Modifier.fillMaxWidth().testTag(KnowledgeTags.FOLDER_PAGE)) {
                                MarkdownView(page.body, links)
                                if (page.canEdit) TextButton(onClick = { actions.onOpenPage(page.id) }, modifier = Modifier.testTag(KnowledgeTags.FOLDER_PAGE + ".edit")) { Text(stringResource(R.string.native_kit_edit)) }
                            }
                            page != null && page.canEdit -> TextButton(onClick = { actions.onOpenPage(page.id) }, modifier = Modifier.testTag(KnowledgeTags.FOLDER_WRITE)) { Text(stringResource(R.string.knowledge_folderPage_writeAbout)) }
                            page == null && data.canStartPage && canWrite -> TextButton(onClick = actions.onWrite, enabled = !state.busy, modifier = Modifier.testTag(KnowledgeTags.FOLDER_WRITE)) { Text(stringResource(R.string.knowledge_folderPage_writeAbout)) }
                        }
                        if (state.startFailed) {
                            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.testTag(KnowledgeTags.FOLDER_START_FAILED)) {
                                Text(stringResource(R.string.knowledge_folderPage_newPageFailed), modifier = Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                TextButton(onClick = actions.onWrite, modifier = Modifier.testTag(KnowledgeTags.FOLDER_START_FAILED + ".retry")) { Text(stringResource(R.string.knowledge_folderPage_startRetry)) }
                            }
                        }
                    }
                }
                item(key = "inside-h") {
                    Row(Modifier.fillMaxWidth().padding(end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.weight(1f)) { SectionHeader(stringResource(R.string.knowledge_folderPage_inside)) }
                    }
                }
                if (canWrite) {
                    item(key = "new") {
                        Row(Modifier.padding(horizontal = 8.dp)) {
                            TextButton(onClick = actions.onNewPage, enabled = !state.busy, modifier = Modifier.testTag(KnowledgeTags.FOLDER_NEW_PAGE)) { Text(stringResource(R.string.knowledge_newPageIn, data.folder.name)) }
                            TextButton(onClick = { sheet = FolderSheet.NEW_FOLDER }, enabled = !state.busy, modifier = Modifier.testTag(KnowledgeTags.FOLDER_NEW_FOLDER)) { Text(stringResource(R.string.knowledge_newFolder)) }
                        }
                    }
                }
                if (data.folders.isEmpty() && data.pages.isEmpty()) {
                    item(key = "empty") { Text(stringResource(R.string.knowledge_folderPage_nothingHere), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp).testTag(KnowledgeTags.FOLDER_EMPTY)) }
                }
                items(data.folders, key = { "f-${it.id}" }) { f ->
                    ListRow(f.name, leading = { Icon(KnowledgeIcons.Folder, contentDescription = null) }, onClick = { actions.onOpenFolder(f.id) }, testTag = KnowledgeTags.inside("folder", f.id))
                }
                items(data.pages, key = { "p-${it.id}" }) { p ->
                    ListRow(p.title.ifBlank { stringResource(R.string.knowledge_untitled) }, leading = { Icon(SharedIcons.Page, contentDescription = null) }, onClick = { actions.onOpenPage(p.id) }, testTag = KnowledgeTags.inside("page", p.id))
                }
                if (data.more) {
                    item(key = "more") { Text(stringResource(R.string.knowledge_folderPage_more), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp).testTag(KnowledgeTags.FOLDER_MORE)) }
                }
            }
        }
    }
    when (sheet) {
        FolderSheet.NEW_FOLDER -> NameSheet(stringResource(R.string.knowledge_newFolder), "", stringResource(R.string.kernel_common_create), onDismiss = { sheet = null }) { sheet = null; actions.onNewFolder(it) }
        FolderSheet.RENAME -> NameSheet(stringResource(R.string.knowledge_renameFolder), data?.folder?.name.orEmpty(), stringResource(R.string.kernel_common_save), onDismiss = { sheet = null }) { sheet = null; actions.onRename(it) }
        FolderSheet.MOVE -> MoveSheet(
            state.tree,
            excluding = data?.folder?.id,
            forFolder = true,
            onPick = { target ->
                sheet = null
                actions.onMove(target, false)
            },
            onDismiss = { sheet = null },
            onTop = { personal ->
                sheet = null
                val isPersonal = data?.folder?.ownerUserId != null
                if (personal != isPersonal) moveAcross = personal else actions.onMove(null, personal)
            },
        )
        null -> Unit
    }
    moveAcross?.let { personal ->
        LiaisonAlertDialog(
            onDismissRequest = { moveAcross = null },
            title = { Text(stringResource(R.string.knowledge_moveAcrossTitle)) },
            text = { Text(stringResource(if (personal) R.string.knowledge_moveFolderToPersonal else R.string.knowledge_moveFolderToShared)) },
            confirmButton = { TextButton(onClick = { moveAcross = null; actions.onMove(null, personal) }, modifier = Modifier.testTag(KnowledgeTags.MOVE_CONFIRM)) { Text(stringResource(R.string.knowledge_move)) } },
            dismissButton = { TextButton(onClick = { moveAcross = null }, modifier = Modifier.testTag(KnowledgeTags.CANCEL)) { Text(stringResource(R.string.kernel_common_cancel)) } },
        )
    }
    if (deleting && data != null) {
        val parent = data.folder.parentId?.let { state.tree?.folder(it)?.name }
        LiaisonAlertDialog(
            onDismissRequest = { deleting = false },
            title = { Text(stringResource(R.string.knowledge_confirmDeleteFolder, data.folder.name)) },
            text = { Text(if (parent != null) stringResource(R.string.knowledge_deleteFolderIntoParent, parent) else stringResource(R.string.knowledge_deleteFolderAtTop)) },
            confirmButton = { TextButton(onClick = { deleting = false; actions.onDelete() }, modifier = Modifier.testTag(KnowledgeTags.FOLDER_DELETE_CONFIRM)) { Text(stringResource(R.string.knowledge_deleteFolder)) } },
            dismissButton = { TextButton(onClick = { deleting = false }, modifier = Modifier.testTag(KnowledgeTags.CANCEL)) { Text(stringResource(R.string.kernel_common_cancel)) } },
        )
    }
}

// ---- source link -----------------------------------------------------------------------

class SourceLinkActions(val onBack: () -> Unit, val onRetry: () -> Unit, val onOpenOriginal: (String) -> Unit, val onCopyLink: () -> Unit, val onRemove: () -> Unit)

/** A remote document linked in (charter app-tab:knowledge:source_link): title, source, Open original, the remote-source note. */
@Composable
fun SourceLinkScreen(state: SourceLinkState, offline: Boolean, actions: SourceLinkActions, showBack: Boolean = true) {
    var removing by remember { mutableStateOf(false) }
    val link = state.link.value
    KnowledgeScaffold(link?.title.orEmpty(), KnowledgeTags.SOURCE, offline, state.link.stale, actions.onBack.takeIf { showBack }) {
        when {
            link == null && isNoAccess(state.link.problem) -> EmptyState(stringResource(R.string.knowledge_linkedSourceNotFound), icon = SharedIcons.Link, actionLabel = stringResource(R.string.knowledge_noAccess_close), onAction = actions.onBack, testTag = KnowledgeTags.SOURCE_GONE)
            link == null && state.link.problem != null -> ErrorState(loadProblemText(state.link.problem, R.string.native_knowledge_pageFailed), onRetry = actions.onRetry, testTag = KnowledgeTags.SOURCE_FAILED)
            link == null -> SkeletonRows(KnowledgeTags.SOURCE + ".loading")
            else -> Column(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(link.title.ifBlank { stringResource(R.string.knowledge_untitledParens) }, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.semantics { heading() })
                Text(
                    listOfNotNull(stringResource(R.string.knowledge_syncedFromApp, sourceAppText(link.source)), state.policy?.updatedAt?.let { displayRelativeTime(it) }).joinToString(" · "), // native-i18n-ignore: list separator
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(stringResource(R.string.knowledge_remoteSourceLiaisonAttachmentsAreNot), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                link.url?.takeIf { it.startsWith("https://") }?.let { url ->
                    PrimaryButton(stringResource(R.string.knowledge_openOriginal), { actions.onOpenOriginal(url) }, testTag = KnowledgeTags.SOURCE_OPEN)
                }
                Row {
                    TextButton(onClick = actions.onCopyLink, modifier = Modifier.testTag(KnowledgeTags.SOURCE_COPY)) { Text(stringResource(R.string.knowledge_copyLink)) }
                    if (state.canWrite) TextButton(onClick = { removing = true }, enabled = !state.busy, modifier = Modifier.testTag(KnowledgeTags.SOURCE_REMOVE)) { Text(stringResource(R.string.native_knowledge_removeLink)) }
                }
            }
        }
    }
    if (removing && link != null) {
        LiaisonAlertDialog(
            onDismissRequest = { removing = false },
            title = { Text(stringResource(R.string.native_knowledge_removeLinkConfirm, link.title)) },
            confirmButton = { TextButton(onClick = { removing = false; actions.onRemove() }, modifier = Modifier.testTag(KnowledgeTags.SOURCE_REMOVE_CONFIRM)) { Text(stringResource(R.string.kernel_common_remove)) } },
            dismissButton = { TextButton(onClick = { removing = false }, modifier = Modifier.testTag(KnowledgeTags.CANCEL)) { Text(stringResource(R.string.kernel_common_cancel)) } },
        )
    }
}

// ---- synced sources -----------------------------------------------------------------------

class SyncedSourcesActions(val onBack: () -> Unit, val onRetry: () -> Unit, val onAdd: () -> Unit, val onSync: (ListKnowledgeSyncedSourcesDataItem) -> Unit, val onRemove: (ListKnowledgeSyncedSourcesDataItem) -> Unit)

/**
 * The synced sources settings section (charter app-settings:knowledge:synced-sources, D25):
 * each source with its app, who it is shared with, last sync and status; Sync now and Remove
 * (one confirm naming it); Add source.
 */
@Composable
fun SyncedSourcesScreen(state: SyncedSourcesState, userId: String?, offline: Boolean, actions: SyncedSourcesActions) {
    var removing by remember { mutableStateOf<ListKnowledgeSyncedSourcesDataItem?>(null) }
    val rows = state.rows
    KnowledgeScaffold(stringResource(R.string.knowledge_settingsPage_syncedSources_title), KnowledgeTags.SOURCES, offline, rows.stale, actions.onBack) {
        val list = rows.value
        when {
            list == null && rows.problem != null -> ErrorState(stringResource(R.string.knowledge_failedToLoadSyncedSources), onRetry = actions.onRetry, testTag = KnowledgeTags.SOURCES_FAILED)
            list == null -> SkeletonRows(KnowledgeTags.SOURCES + ".loading")
            else -> LazyColumn(Modifier.fillMaxSize()) {
                item(key = "intro") { Text(stringResource(R.string.knowledge_settingsPage_syncedSources_description), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp)) }
                if (state.permissions.write) {
                    item(key = "add") { Box(Modifier.padding(horizontal = 16.dp)) { PrimaryButton(stringResource(R.string.knowledge_addSource), actions.onAdd, testTag = KnowledgeTags.SOURCES_ADD) } }
                }
                if (list.isEmpty()) item(key = "empty") { EmptyState(stringResource(R.string.knowledge_noSyncedSourcesYetAddOne), icon = KnowledgeIcons.Sync, testTag = KnowledgeTags.SOURCES_EMPTY) }
                items(list, key = { it.id }) { row ->
                    val mine = row.ownerUserId != null && row.ownerUserId == userId
                    val canAct = !offline && (mine || (row.ownerUserId == null && state.permissions.orgSources))
                    Column(Modifier.fillMaxWidth().testTag(KnowledgeTags.sourceRow(row.id))) {
                        ListRow(
                            title = row.displayName,
                            overline = sourceAppText(row.appName),
                            supporting = listOf(
                                stringResource(if (row.ownerUserId == null) R.string.knowledge_settingsPage_syncedSources_scopeValue_organization else R.string.knowledge_settingsPage_syncedSources_scopeValue_personal),
                                row.lastSyncAt?.let { displayRelativeTime(it) } ?: stringResource(R.string.knowledge_neverSynced),
                            ).joinToString(" · "), // native-i18n-ignore: list separator
                            meta = syncStatusText(KnowledgeClient.syncStatus(row)),
                            leading = { Icon(KnowledgeIcons.Sync, contentDescription = null) },
                        )
                        if (canAct) {
                            Row(Modifier.padding(start = 8.dp)) {
                                TextButton(onClick = { actions.onSync(row) }, enabled = row.id !in state.busy, modifier = Modifier.testTag(KnowledgeTags.sourceSync(row.id))) { Text(stringResource(R.string.knowledge_syncNow)) }
                                TextButton(onClick = { removing = row }, enabled = row.id !in state.busy, modifier = Modifier.testTag(KnowledgeTags.sourceRemove(row.id))) { Text(stringResource(R.string.kernel_common_remove)) }
                            }
                        }
                        HorizontalDivider()
                    }
                }
            }
        }
    }
    removing?.let { row ->
        LiaisonAlertDialog(
            onDismissRequest = { removing = null },
            title = { Text(stringResource(R.string.knowledge_confirmRemoveSync, row.displayName)) },
            confirmButton = { TextButton(onClick = { removing = null; actions.onRemove(row) }, modifier = Modifier.testTag(KnowledgeTags.SOURCE_REMOVE_SYNC_CONFIRM)) { Text(stringResource(R.string.kernel_common_remove)) } },
            dismissButton = { TextButton(onClick = { removing = null }, modifier = Modifier.testTag(KnowledgeTags.CANCEL)) { Text(stringResource(R.string.kernel_common_cancel)) } },
        )
    }
}
