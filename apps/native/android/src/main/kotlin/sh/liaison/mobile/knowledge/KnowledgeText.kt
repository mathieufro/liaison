// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.knowledge

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.liaison.core.knowledge.KnowledgeProblem
import sh.liaison.core.knowledge.SaveState
import sh.liaison.core.knowledge.SaverStatus
import sh.liaison.core.knowledge.SyncStatus
import sh.liaison.mobile.R

/** Test tags of the knowledge screens. */
object KnowledgeTags {
    const val WORK_ROW = "work.row.knowledge"

    const val HOME = "knowledge.home"
    const val HOME_FAILED = "knowledge.home.failed"
    const val HOME_EMPTY = "knowledge.home.empty"
    const val HOME_LOADING = "knowledge.home.loading"
    const val CREATE_FROM = "knowledge.home.createFrom"
    const val IMPORT = "knowledge.home.import"
    const val NEW_PAGE = "knowledge.home.newPage"
    const val NEW_MENU = "knowledge.home.newMenu"
    const val NEW_PERSONAL_FOLDER = "knowledge.home.newPersonalFolder"
    const val NEW_SHARED_FOLDER = "knowledge.home.newSharedFolder"
    const val SEARCH = "knowledge.home.search"
    const val REVIEW_CHIP = "knowledge.home.needsReview"
    const val TRASH_ROW = "knowledge.home.trash"
    const val SETTINGS_ROW = "knowledge.home.syncedSources"
    const val SEARCH_RESULTS = "knowledge.search.results"
    const val SEARCH_FAILED = "knowledge.search.failed"
    const val SEARCH_EMPTY = "knowledge.search.empty"
    const val SEARCH_MORE = "knowledge.search.more"
    fun folder(id: String) = "knowledge.tree.folder.$id"
    fun folderToggle(id: String) = "knowledge.tree.folder.$id.toggle"
    fun page(folderId: String, id: String) = "knowledge.tree.page.$folderId.$id"
    fun recent(id: String) = "knowledge.home.recent.$id"
    fun hit(source: String, id: String) = "knowledge.search.hit.$source.$id"
    fun trouble(source: String) = "knowledge.search.trouble.$source"

    const val NAME_SHEET = "knowledge.nameSheet"
    const val NAME_FIELD = "knowledge.nameSheet.field"
    const val NAME_SUBMIT = "knowledge.nameSheet.submit"
    const val NAME_CANCEL = "knowledge.nameSheet.cancel"

    const val DOC = "knowledge.document"
    const val DOC_FAILED = "knowledge.document.failed"
    const val DOC_NO_ACCESS = "knowledge.document.noAccess"
    const val DOC_CLOSE = "knowledge.document.close"
    const val DOC_TITLE = "knowledge.document.title"
    const val DOC_STATUS = "knowledge.document.status"
    const val DOC_META = "knowledge.document.meta"
    const val DOC_ACTIONS = "knowledge.document.actions"

    /** The page's text column (capped at the reading width on a tablet). */
    const val DOC_BODY = "knowledge.document.body"
    const val DOC_VERIFY = "knowledge.document.verify"
    const val DOC_SHARE = "knowledge.document.share"
    const val DOC_COPY_LINK = "knowledge.document.copyLink"
    const val DOC_MOVE = "knowledge.document.move"
    const val DOC_HISTORY = "knowledge.document.history"
    const val DOC_TRASH = "knowledge.document.trash"
    const val DOC_SYNCED = "knowledge.document.synced"
    const val DOC_OPEN_ORIGINAL = "knowledge.document.openOriginal"
    const val DOC_BANNER = "knowledge.document.banner"
    const val DOC_CHOOSE = "knowledge.document.choose"
    const val DOC_BACKLINKS = "knowledge.document.backlinks"
    fun backlink(id: String) = "knowledge.document.backlink.$id"
    const val CONFLICT_SHEET = "knowledge.conflict"
    const val KEEP_MINE = "knowledge.conflict.keepMine"
    const val TAKE_THEIRS = "knowledge.conflict.takeTheirs"
    const val SEE_BOTH = "knowledge.conflict.seeBoth"
    const val BOTH = "knowledge.conflict.both"
    const val BOTH_BACK = "knowledge.conflict.both.back"

    const val MOVE_SHEET = "knowledge.move"
    const val MOVE_FIND = "knowledge.move.find"
    const val MOVE_NONE = "knowledge.move.none"
    const val MOVE_PERSONAL_TOP = "knowledge.move.personalTop"
    const val MOVE_SHARED_TOP = "knowledge.move.sharedTop"
    fun moveTarget(id: String) = "knowledge.move.target.$id"
    const val MOVE_CONFIRM = "knowledge.move.confirm"

    const val HISTORY = "knowledge.history"
    const val HISTORY_FAILED = "knowledge.history.failed"
    const val HISTORY_EMPTY = "knowledge.history.empty"
    fun version(id: String) = "knowledge.history.version.$id"
    const val VERSION = "knowledge.version"
    const val VERSION_RESTORE = "knowledge.version.restore"
    const val VERSION_CONFIRM = "knowledge.version.restore.confirm"

    const val TRASH = "knowledge.trash"
    const val TRASH_FAILED = "knowledge.trash.failed"
    const val TRASH_EMPTY = "knowledge.trash.empty"
    fun trashRow(id: String) = "knowledge.trash.row.$id"
    fun trashRestore(id: String) = "knowledge.trash.row.$id.restore"
    fun trashDelete(id: String) = "knowledge.trash.row.$id.delete"
    const val TRASH_DELETE_CONFIRM = "knowledge.trash.delete.confirm"

    const val FOLDER = "knowledge.folder"
    const val FOLDER_FAILED = "knowledge.folder.failed"
    const val FOLDER_GONE = "knowledge.folder.gone"
    const val FOLDER_EMPTY = "knowledge.folder.empty"
    const val FOLDER_MORE = "knowledge.folder.more"
    const val FOLDER_PATH = "knowledge.folder.path"
    const val FOLDER_ACTIONS = "knowledge.folder.actions"
    const val FOLDER_NEW_PAGE = "knowledge.folder.newPage"
    const val FOLDER_NEW_FOLDER = "knowledge.folder.newFolder"
    const val FOLDER_WRITE = "knowledge.folder.write"
    const val FOLDER_PAGE = "knowledge.folder.page"
    const val FOLDER_RENAME = "knowledge.folder.rename"
    const val FOLDER_MOVE = "knowledge.folder.move"
    const val FOLDER_DELETE = "knowledge.folder.delete"
    const val FOLDER_DELETE_CONFIRM = "knowledge.folder.delete.confirm"
    const val FOLDER_COPY_LINK = "knowledge.folder.copyLink"
    const val FOLDER_SYNCED = "knowledge.folder.synced"
    const val FOLDER_START_FAILED = "knowledge.folder.startFailed"
    fun inside(kind: String, id: String) = "knowledge.folder.inside.$kind.$id"

    const val SOURCE = "knowledge.source"
    const val SOURCE_FAILED = "knowledge.source.failed"
    const val SOURCE_GONE = "knowledge.source.gone"
    const val SOURCE_OPEN = "knowledge.source.open"
    const val SOURCE_COPY = "knowledge.source.copyLink"
    const val SOURCE_REMOVE = "knowledge.source.remove"
    const val SOURCE_REMOVE_CONFIRM = "knowledge.source.remove.confirm"

    const val IMPORT_SCREEN = "knowledge.import"
    const val IMPORT_NO_SCOPE = "knowledge.import.noScope"
    const val IMPORT_STEPS = "knowledge.import.steps"
    const val IMPORT_CHOOSE = "knowledge.import.choose"
    const val IMPORT_PROGRESS = "knowledge.import.progress"
    const val IMPORT_REFUSAL = "knowledge.import.refusal"
    const val IMPORT_PREVIEW = "knowledge.import.preview"
    fun importAccess(key: String) = "knowledge.import.access.$key"
    const val IMPORT_START = "knowledge.import.start"
    const val IMPORT_ANOTHER_FILE = "knowledge.import.chooseAnother"
    const val IMPORT_RUN = "knowledge.import.run"
    const val IMPORT_REPORT = "knowledge.import.report"
    const val IMPORT_UNDO = "knowledge.import.undo"
    const val IMPORT_UNDO_CONFIRM = "knowledge.import.undo.confirm"
    const val IMPORT_UNDO_CANCEL = "knowledge.import.undo.cancel"
    const val IMPORT_OPEN_KNOWLEDGE = "knowledge.import.openKnowledge"
    const val IMPORT_AGAIN = "knowledge.import.another"
    const val IMPORT_COPY = "knowledge.import.copy"

    const val SOURCES = "knowledge.syncedSources"
    const val SOURCES_FAILED = "knowledge.syncedSources.failed"
    const val SOURCES_EMPTY = "knowledge.syncedSources.empty"
    const val SOURCES_ADD = "knowledge.syncedSources.add"
    fun sourceRow(id: String) = "knowledge.syncedSources.row.$id"
    fun sourceSync(id: String) = "knowledge.syncedSources.row.$id.sync"
    fun sourceRemove(id: String) = "knowledge.syncedSources.row.$id.remove"
    const val SOURCE_REMOVE_SYNC_CONFIRM = "knowledge.syncedSources.remove.confirm"

    const val ADD = "knowledge.addSource"
    const val ADD_FOLDER = "knowledge.addSource.folderId"
    const val ADD_NAME = "knowledge.addSource.name"
    const val ADD_INTERVAL = "knowledge.addSource.interval"
    const val ADD_PERSONAL = "knowledge.addSource.personal"
    const val ADD_SHARED = "knowledge.addSource.shared"
    const val ADD_NO_ORG = "knowledge.addSource.noOrgScope"
    fun addSensitivity(key: String) = "knowledge.addSource.sensitivity.$key"
    const val ADD_SUBMIT = "knowledge.addSource.submit"
    const val ADD_ERROR = "knowledge.addSource.error"
    const val ADD_NO_KINDS = "knowledge.addSource.noKinds"

    const val NOTICE = "knowledge.notice"
    const val CANCEL = "knowledge.dialog.cancel"
}

/** The knowledge screens' glyphs (Material Icons path data, Apache 2.0). */
object KnowledgeIcons {
    val Folder = icon("Folder", "M10,4H4c-1.1,0 -1.99,0.9 -1.99,2L2,18c0,1.1 0.9,2 2,2h16c1.1,0 2,-0.9 2,-2V8c0,-1.1 -0.9,-2 -2,-2h-8l-2,-2z")
    val FolderOpen = icon("FolderOpen", "M20,6h-8l-2,-2L4,4c-1.1,0 -1.99,0.9 -1.99,2L2,18c0,1.1 0.9,2 2,2h16c1.1,0 2,-0.9 2,-2L22,8c0,-1.1 -0.9,-2 -2,-2zM20,18L4,18L4,8h16v10z")
    val Sync = icon("Sync", "M12,4L12,1L8,5l4,4L12,6c3.31,0 6,2.69 6,6 0,1.01 -0.25,1.97 -0.7,2.8l1.46,1.46C19.54,15.03 20,13.57 20,12c0,-4.42 -3.58,-8 -8,-8zM12,18c-3.31,0 -6,-2.69 -6,-6 0,-1.01 0.25,-1.97 0.7,-2.8L5.24,7.74C4.46,8.97 4,10.43 4,12c0,4.42 3.58,8 8,8v3l4,-4 -4,-4v3z")
    val Upload = icon("Upload", "M5,20h14v-2H5V20zM5,10h4v6h6v-6h4l-7,-7L5,10z")
    val Verified = icon("Verified", "M9,16.17L4.83,12l-1.42,1.41L9,19 21,7l-1.41,-1.41z")
    val ChevronDown = icon("ExpandMore", "M16.59,8.59L12,13.17 7.41,8.59 6,10l6,6 6,-6z")
    val ChevronRight = icon("ChevronRight", "M10,6L8.59,7.41 13.17,12l-4.58,4.59L10,18l6,-6z")
    val Restore = icon("Restore", "M13,3c-4.97,0 -9,4.03 -9,9L1,12l3.89,3.89 0.07,0.14L9,12L6,12c0,-3.87 3.13,-7 7,-7s7,3.13 7,7 -3.13,7 -7,7c-1.93,0 -3.68,-0.79 -4.94,-2.06l-1.42,1.42C8.27,19.99 10.51,21 13,21c4.97,0 9,-4.03 9,-9s-4.03,-9 -9,-9z")
    val OpenInNew = icon("OpenInNew", "M19,19H5V5h7V3H5c-1.11,0 -2,0.9 -2,2v14c0,1.1 0.89,2 2,2h14c1.1,0 2,-0.9 2,-2v-7h-2v7zM14,3v2h3.59l-9.83,9.83 1.41,1.41L19,6.41V10h2V3h-7z")

    private fun icon(name: String, pathData: String): ImageVector =
        ImageVector.Builder(name = name, defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
            .addPath(pathData = addPathNodes(pathData), fill = SolidColor(Color.Black))
            .build()
}

/** A notice's words. */
@Composable
fun noticeText(n: KnowledgeNotice): String = when (n) {
    KnowledgeNotice.Offline -> stringResource(R.string.native_share_offline)
    KnowledgeNotice.LinkCopied -> stringResource(R.string.knowledge_linkCopied)
    KnowledgeNotice.Verified -> stringResource(R.string.knowledge_autosave_reviewVerified)
    KnowledgeNotice.VerifyFailed -> stringResource(R.string.knowledge_verifyFailed)
    KnowledgeNotice.CreateFailed -> stringResource(R.string.knowledge_couldNotCreatePage)
    KnowledgeNotice.FolderFailed -> stringResource(R.string.knowledge_couldNotChangeFolder)
    is KnowledgeNotice.Refused -> refusalText(n.reason)
    is KnowledgeNotice.Trashed -> stringResource(R.string.knowledge_trash_movedToast, n.title)
    is KnowledgeNotice.Restored -> stringResource(R.string.knowledge_trash_restoredToast, n.title)
    is KnowledgeNotice.Deleted -> stringResource(R.string.knowledge_trash_deletedToast, n.title)
    KnowledgeNotice.TrashFailed -> stringResource(R.string.knowledge_trash_failed)
    KnowledgeNotice.OnlyAdmins -> stringResource(R.string.knowledge_trash_onlyAdmins)
    KnowledgeNotice.Merged -> stringResource(R.string.knowledge_autosave_mergedToast)
    KnowledgeNotice.KeptMine -> stringResource(R.string.knowledge_autosave_keptMineToast)
    KnowledgeNotice.TookTheirs -> stringResource(R.string.knowledge_autosave_tookTheirsToast)
    KnowledgeNotice.NotStored -> stringResource(R.string.native_knowledge_notStored)
    KnowledgeNotice.RestoredDraft -> stringResource(R.string.knowledge_autosave_restoredDraft)
    KnowledgeNotice.VersionRestored -> stringResource(R.string.knowledge_autosave_restoredToast)
    KnowledgeNotice.VersionRestoreFailed -> stringResource(R.string.knowledge_autosave_restoreFailed)
    KnowledgeNotice.Moved -> stringResource(R.string.native_knowledge_moved)
    KnowledgeNotice.SyncEnqueued -> stringResource(R.string.knowledge_syncEnqueued)
    KnowledgeNotice.SyncFailed -> stringResource(R.string.knowledge_syncFailed)
    KnowledgeNotice.SourceRemoved -> stringResource(R.string.knowledge_syncedSourceRemoved)
    KnowledgeNotice.RemoveFailed -> stringResource(R.string.knowledge_failedToRemove)
    KnowledgeNotice.SourceCreated -> stringResource(R.string.knowledge_syncedSourceCreated)
}

/** A folder or move refusal (web `refusal.ts`), or the trash's "save first" refusal. */
@Composable
fun refusalText(reason: String): String = when (reason) {
    "folder_scope" -> stringResource(R.string.knowledge_refusalFolderScope)
    "synced_folder" -> stringResource(R.string.knowledge_refusalSyncedFolder)
    "holds_synced_folder" -> stringResource(R.string.knowledge_refusalHoldsSyncedFolder)
    "synced_marker" -> stringResource(R.string.knowledge_refusalSyncedMarker)
    "not_your_folder" -> stringResource(R.string.knowledge_refusalNotYourFolder)
    "subfolder_section" -> stringResource(R.string.knowledge_refusalSubfolderSection)
    "holds_others" -> stringResource(R.string.knowledge_refusalHoldsOthers)
    "folder_cycle" -> stringResource(R.string.knowledge_refusalFolderCycle)
    "name_required" -> stringResource(R.string.knowledge_refusalNameRequired)
    "page_not_in_folder" -> stringResource(R.string.knowledge_refusalPageNotInFolder)
    "unsaved" -> stringResource(R.string.knowledge_trash_unsavedRefused)
    else -> stringResource(R.string.knowledge_cannotDoThisOnPage)
}

/** The autosave status line (web `SaveStatus`): Saving… / Saved / Not saved: {reason}. */
@Composable
fun statusText(s: SaverStatus): String? = when (s.state) {
    SaveState.IDLE -> null
    SaveState.DIRTY, SaveState.SAVING -> stringResource(R.string.knowledge_saving)
    SaveState.SAVED -> stringResource(R.string.knowledge_autosave_saved)
    else -> stringResource(R.string.knowledge_autosave_notSaved, reasonText(s))
}

@Composable
private fun reasonText(s: SaverStatus): String = when (s.state) {
    SaveState.OFFLINE -> stringResource(R.string.native_knowledge_reasonOffline)
    SaveState.ERROR -> stringResource(R.string.knowledge_autosave_reasonError)
    SaveState.TOO_LARGE -> stringResource(R.string.knowledge_autosave_reasonTooLarge, "%,d".format(s.size ?: 0))
    SaveState.TITLE_TOO_LONG -> stringResource(R.string.knowledge_autosave_reasonTitleTooLong, (s.size ?: 0).toString())
    SaveState.NO_ACCESS -> stringResource(R.string.knowledge_autosave_reasonNoAccess)
    SaveState.CONFLICT -> stringResource(R.string.knowledge_autosave_reasonConflict)
    SaveState.REJECTED -> s.message?.takeIf { it.isNotBlank() }?.let { stringResource(R.string.knowledge_autosave_reasonRejected, it) }
        ?: stringResource(R.string.knowledge_autosave_reasonRejectedPlain)
    else -> ""
}

/** A load failure that is not "no access" (a failure is never an empty screen). */
@Composable
fun loadProblemText(p: KnowledgeProblem?, failed: Int): String = when (p) {
    KnowledgeProblem.Offline -> stringResource(R.string.native_knowledge_offlineNothingSaved)
    else -> stringResource(failed)
}

@Composable
fun syncStatusText(s: SyncStatus): String = when (s) {
    SyncStatus.WAITING -> stringResource(R.string.knowledge_settingsPage_syncedSources_statusValue_idle)
    SyncStatus.SYNCING -> stringResource(R.string.knowledge_settingsPage_syncedSources_statusValue_running)
    SyncStatus.UP_TO_DATE -> stringResource(R.string.knowledge_settingsPage_syncedSources_statusValue_ok)
    SyncStatus.FAILED -> stringResource(R.string.knowledge_settingsPage_syncedSources_statusValue_error)
}

@Composable
fun sourceAppText(app: String): String = when (app) {
    "google-drive" -> stringResource(R.string.knowledge_settingsPage_syncedSources_app_googleDrive)
    "gitlab" -> stringResource(R.string.knowledge_settingsPage_syncedSources_app_gitlab)
    "database" -> stringResource(R.string.knowledge_settingsPage_syncedSources_app_database)
    else -> app
}

@Composable
fun referencesText(count: Int): String = pluralStringResource(R.plurals.native_knowledge_references, count, count)

/** Skeleton rows in the final layout while a list loads (never a spinner page). */
@Composable
fun SkeletonRows(testTag: String, rows: Int = 6) {
    val label = stringResource(R.string.native_knowledge_loading)
    Column(
        Modifier.fillMaxWidth().padding(16.dp).testTag(testTag).semantics { contentDescription = label },
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        repeat(rows) { i ->
            Box(
                Modifier.fillMaxWidth(if (i % 3 == 2) 0.55f else 0.85f).height(18.dp)
                    .background(MaterialTheme.colorScheme.surfaceContainerHighest, RoundedCornerShape(6.dp)),
            )
        }
    }
}
