// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.knowledge

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.Serializable
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.auth.TokenScopes
import sh.liaison.core.contract.CreateKnowledgeCollectionRequest
import sh.liaison.core.contract.CreateKnowledgeDocumentData
import sh.liaison.core.contract.CreateKnowledgeDocumentRequest
import sh.liaison.core.contract.CreateKnowledgeSyncedSourceRequest
import sh.liaison.core.contract.CreateKnowledgeDocumentRequestSensitivity
import sh.liaison.core.contract.GetKnowledgeBacklinksDataBacklinksItem
import sh.liaison.core.contract.GetKnowledgeDocumentData
import sh.liaison.core.contract.GetKnowledgeFolderPageData
import sh.liaison.core.contract.GetKnowledgeFolderPageDataPageDocumentScope
import sh.liaison.core.contract.GetKnowledgeFolderPageDataPagesItem
import sh.liaison.core.contract.GetKnowledgeHomeData
import sh.liaison.core.contract.GetKnowledgeSourceLinkData
import sh.liaison.core.contract.GetKnowledgeSourcePolicyData
import sh.liaison.core.contract.GetKnowledgeVersionData
import sh.liaison.core.contract.ListKnowledgeCollectionsDataItem
import sh.liaison.core.contract.ListKnowledgeSourceKindsDataItem
import sh.liaison.core.contract.ListKnowledgeSyncedSourcesDataItem
import sh.liaison.core.contract.ListKnowledgeTrashDataItem
import sh.liaison.core.contract.ListKnowledgeVersionsDataItem
import sh.liaison.core.contract.MoveKnowledgeDocumentRequest
import sh.liaison.core.contract.ResolveKnowledgePagesRequest
import sh.liaison.core.contract.RestoreKnowledgeVersionRequest
import sh.liaison.core.contract.SaveUnappliedKnowledgeVersionRequest
import sh.liaison.core.contract.SearchKnowledgeData
import sh.liaison.core.contract.SearchKnowledgeRequest
import sh.liaison.core.contract.StartKnowledgeFolderPageData
import sh.liaison.core.contract.StartKnowledgeFolderPageRequest
import sh.liaison.core.contract.UpdateKnowledgeCollectionRequest
import sh.liaison.core.contract.UpdateKnowledgeDocumentRequest
import sh.liaison.core.contract.VerifyKnowledgeDocumentRequest

/** What the signed-in person's scopes allow in Knowledge (a control without its scope is absent). */
data class KnowledgePermissions(
    val read: Boolean,
    val write: Boolean,
    /** Delete a page for good, org synced sources. */
    val admin: Boolean,
    /** Org synced sources. */
    val sourcesManage: Boolean,
    /** Import from Notion (run and read, as the web's `canImportNotion`). */
    val importRun: Boolean,
    val importUndo: Boolean,
) {
    /** "Shared with org" in the synced source form. */
    val orgSources: Boolean get() = sourcesManage || admin

    companion object {
        val NONE = KnowledgePermissions(false, false, false, false, false, false)

        fun of(scopes: List<String>): KnowledgePermissions {
            fun has(s: String) = TokenScopes.granted(s, scopes)
            return KnowledgePermissions(
                read = has("knowledge:documents:read"),
                write = has("knowledge:documents:write"),
                admin = has("knowledge:documents:admin"),
                sourcesManage = has("knowledge:sources:manage"),
                importRun = has("kernel:imports:run") && has("kernel:imports:read"),
                importUndo = has("kernel:imports:undo"),
            )
        }
    }
}

/** Why a knowledge read or write did not go through, as the screens word it. */
sealed interface KnowledgeProblem {
    /** 404 / 403: the page or folder is gone, or the sharing does not let this person in. */
    data object NoAccess : KnowledgeProblem

    data object Offline : KnowledgeProblem

    /** A refusal the web words with its own copy (`refusal*` keys: [reason] is the server's `details.reason`). */
    data class Refused(val reason: String) : KnowledgeProblem

    /** Another refusal: the server's own message, when it gave one. */
    data class Rejected(val message: String) : KnowledgeProblem

    data object Failed : KnowledgeProblem

    companion object {
        /** The folder and move refusals the web maps to its copy (`refusal.ts`). */
        val REASONS: Set<String> = setOf(
            "folder_scope", "synced_folder", "holds_synced_folder", "synced_marker", "not_your_folder",
            "subfolder_section", "holds_others", "folder_cycle", "name_required", "page_not_in_folder",
        )

        fun of(e: Throwable): KnowledgeProblem = when (e) {
            is ApiError.Offline -> Offline
            is ApiError.Http -> {
                val reason = e.details["reason"]
                when {
                    reason != null && reason in REASONS -> Refused(reason)
                    e.status == 404 || e.status == 403 -> NoAccess
                    e.status in 400..499 && e.status != 409 && e.status != 429 -> Rejected(e.serverMessage)
                    else -> Failed
                }
            }
            else -> Failed
        }

        fun isNoAccess(e: Throwable): Boolean = e is ApiError.Http && (e.status == 404 || e.status == 403)
    }
}

/** The home as last read: the lists and the tree (also the offline copy). */
@Serializable
data class KnowledgeHomeSnapshot(val home: GetKnowledgeHomeData, val tree: List<TreeFolder>)

/** A synced source's state for the settings list (manifest column "Status"). */
enum class SyncStatus { WAITING, SYNCING, UP_TO_DATE, FAILED }

/**
 * Knowledge over the contract routes (`/api/knowledge/...`, web `knowledge-api.ts`): typed
 * calls only, creates keyed (the screen's [sh.liaison.core.api.RequestKeys] key per intent),
 * set-style writes resendable as they are. Per-page access is the server's (RLS, sharing):
 * a 404 or 403 is [KnowledgeProblem.NoAccess], never an empty page.
 */
class KnowledgeClient(val api: LiaisonApi) {
    suspend fun permissions(): KnowledgePermissions = KnowledgePermissions.of(TokenScopes.of(api.auth.currentAccessToken()))

    // ---- home, tree, lists ----------------------------------------------------------------

    suspend fun home(): GetKnowledgeHomeData = api.getKnowledgeHome()

    suspend fun tree(): List<TreeFolder> = api.getKnowledgeTree().map(KnowledgeTree::node)

    suspend fun homeSnapshot(): KnowledgeHomeSnapshot = KnowledgeHomeSnapshot(home(), tree())

    suspend fun trash(): List<ListKnowledgeTrashDataItem> = api.listKnowledgeTrash()

    suspend fun search(request: SearchKnowledgeRequest): SearchKnowledgeData = api.searchKnowledge(request)

    // ---- pages ---------------------------------------------------------------------------

    suspend fun document(id: String): GetKnowledgeDocumentData = api.getKnowledgeDocument(id).data

    /** A new page (keyed): personal at the top, or organization pages filed in [collectionId]. */
    suspend fun createPage(title: String, key: String, collectionId: String? = null, personal: Boolean = collectionId == null): CreateKnowledgeDocumentData =
        api.createKnowledgeDocument(
            CreateKnowledgeDocumentRequest(
                title = title,
                body = "",
                documentScope = if (personal) GetKnowledgeFolderPageDataPageDocumentScope.PERSONAL else GetKnowledgeFolderPageDataPageDocumentScope.ORGANIZATION,
                collectionIds = collectionId?.let { listOf(it) },
            ),
            idempotencyKey = key,
        )

    /** Rename (set-style, carries the revision: a 409 means someone saved meanwhile). */
    suspend fun rename(id: String, title: String, revision: Long): CreateKnowledgeDocumentData =
        api.updateKnowledgeDocument(id, UpdateKnowledgeDocumentRequest(revision = revision, title = title))

    /** Verify the page as read at [revision] (set-style). */
    suspend fun verify(id: String, revision: Long) {
        api.verifyKnowledgeDocument(id, VerifyKnowledgeDocumentRequest(revision))
    }

    suspend fun backlinks(id: String): List<GetKnowledgeBacklinksDataBacklinksItem> = api.getKnowledgeBacklinks(id).backlinks

    /** Pages for a `[[` link, matching [q]. */
    suspend fun pickPages(q: String): List<GetKnowledgeFolderPageDataPagesItem> = api.pickKnowledgePages(q)

    /** Titles of linked pages as this reader may see them (a page they cannot open is left out). */
    suspend fun resolvePages(ids: List<String>): List<GetKnowledgeFolderPageDataPagesItem> =
        if (ids.isEmpty()) emptyList() else api.resolveKnowledgePages(ResolveKnowledgePagesRequest(ids.distinct().take(MAX_RESOLVE)))

    /** Move a page from [from] (null: from no folder) to [to] (null: out of every folder). Resend-safe. */
    suspend fun movePage(id: String, from: String?, to: String?) {
        api.moveKnowledgeDocument(id, MoveKnowledgeDocumentRequest(fromCollectionId = from, toCollectionId = to))
    }

    // ---- history -------------------------------------------------------------------------

    suspend fun versions(id: String): List<ListKnowledgeVersionsDataItem> = api.listKnowledgeVersions(id)

    suspend fun version(id: String, vid: String): GetKnowledgeVersionData = api.getKnowledgeVersion(id, vid)

    /** Restore a version over the page at [revision]: a new version, the replaced text kept in history. */
    suspend fun restoreVersion(id: String, vid: String, revision: Long): CreateKnowledgeDocumentData =
        api.restoreKnowledgeVersion(id, vid, RestoreKnowledgeVersionRequest(revision))

    // ---- trash ---------------------------------------------------------------------------

    suspend fun trashPage(id: String) {
        api.trashKnowledgeDocument(id)
    }

    suspend fun restorePage(id: String) {
        api.restoreKnowledgeDocument(id)
    }

    /** Delete for good (admin, from Trash): a 404 on a resend means it is already gone. */
    suspend fun deleteForGood(id: String) {
        try {
            api.deleteKnowledgeDocument(id)
        } catch (e: ApiError.Http) {
            if (e.status != 404) throw e
        }
    }

    /** A fresh page left empty goes away when it is closed (web `discard-untouched`). */
    suspend fun discardUntouched(id: String) {
        runCatching { api.discardUntouchedKnowledgeDocument(id) }.exceptionOrNull()?.let { if (it is CancellationException) throw it }
    }

    // ---- folders -------------------------------------------------------------------------

    suspend fun folderPage(id: String): GetKnowledgeFolderPageData = api.getKnowledgeFolderPage(id)

    /** A new folder (keyed): personal (owned by [ownerUserId]) or shared, at the top or inside [parentId]. */
    suspend fun createFolder(name: String, key: String, parentId: String? = null, ownerUserId: String? = null): ListKnowledgeCollectionsDataItem =
        api.createKnowledgeCollection(
            CreateKnowledgeCollectionRequest(name = name.trim(), parentCollectionId = parentId, ownerUserId = ownerUserId),
            idempotencyKey = key,
        )

    suspend fun renameFolder(id: String, name: String): ListKnowledgeCollectionsDataItem =
        api.updateKnowledgeCollection(id, UpdateKnowledgeCollectionRequest(name = name.trim()))

    /**
     * Move a folder: into [parentId], or to the top of Personal ([personalOwner] = the
     * person) or of Shared ([personalOwner] null, [parentId] null). Set-style.
     */
    suspend fun moveFolder(id: String, parentId: String?, personalOwner: String?): ListKnowledgeCollectionsDataItem =
        api.updateKnowledgeCollection(id, UpdateKnowledgeCollectionRequest(parentCollectionId = parentId, ownerUserId = personalOwner))

    /** Delete a folder (archive: its pages stay); a 404 on a resend means it is done. */
    suspend fun deleteFolder(id: String) {
        try {
            api.archiveKnowledgeCollection(id)
        } catch (e: ApiError.Http) {
            if (e.status != 404) throw e
        }
    }

    /** The folder's own page from its first text ("Write about this folder"). */
    suspend fun startFolderPage(id: String, body: String?): StartKnowledgeFolderPageData =
        api.startKnowledgeFolderPage(id, StartKnowledgeFolderPageRequest(body))

    // ---- source links --------------------------------------------------------------------

    suspend fun sourceLink(id: String): GetKnowledgeSourceLinkData = api.getKnowledgeSourceLink(id)

    suspend fun sourcePolicy(source: String): GetKnowledgeSourcePolicyData = api.getKnowledgeSourcePolicy(source)

    /** Remove a link (archive); a 404 on a resend means it is done. */
    suspend fun removeSourceLink(id: String) {
        try {
            api.archiveKnowledgeSourceLink(id)
        } catch (e: ApiError.Http) {
            if (e.status != 404) throw e
        }
    }

    // ---- synced sources (D25: the knowledge REST, not /api/app-tools) ---------------------

    suspend fun syncedSources(): List<ListKnowledgeSyncedSourcesDataItem> = api.listKnowledgeSyncedSources()

    suspend fun sourceKinds(): List<ListKnowledgeSourceKindsDataItem> = api.listKnowledgeSourceKinds()

    suspend fun addSyncedSource(form: SyncedSourceForm, key: String): ListKnowledgeSyncedSourcesDataItem =
        api.createKnowledgeSyncedSource(
            CreateKnowledgeSyncedSourceRequest(
                appName = form.appName,
                displayName = form.displayName.trim(),
                folderRef = form.folderId.trim(),
                scope = if (form.shared) GetKnowledgeFolderPageDataPageDocumentScope.ORGANIZATION else GetKnowledgeFolderPageDataPageDocumentScope.PERSONAL,
                syncIntervalSeconds = maxOf(60L, form.intervalMinutes.toLong() * 60),
                // As the web: a sensitivity only for a source shared with the organization.
                defaultSensitivity = form.sensitivity.takeIf { form.shared },
            ),
            idempotencyKey = key,
        ).data

    /** Sync now (keyed: a resend after a lost answer enqueues once). */
    suspend fun syncNow(id: String, key: String) {
        api.runKnowledgeSyncedSourceNow(id, idempotencyKey = key)
    }

    /** Remove a synced source (archive); a 404 on a resend means it is done. */
    suspend fun removeSyncedSource(id: String) {
        try {
            api.deleteKnowledgeSyncedSource(id)
        } catch (e: ApiError.Http) {
            if (e.status != 404) throw e
        }
    }

    // ---- Create knowledge from… ------------------------------------------------------------

    /**
     * "Create knowledge from…" (web `discussWithPersonalAgent`): the person's own agent's
     * conversation, with one message of theirs naming the subject, as the web sends it.
     * Returns the conversation id; null when the person has no personal agent.
     * [correlationId]: one per press, so a resend after a lost answer posts once.
     */
    suspend fun discussCreateFrom(userId: String, correlationId: String): String? {
        val agent = api.listAgents().firstOrNull { it.kind == "personal" && it.ownerUserId == userId } ?: return null
        val threadId = api.createAgentDm(sh.liaison.core.contract.CreateAgentDmRequest(agentId = agent.id)).id
        api.postThreadMessage(
            threadId,
            sh.liaison.core.contract.PostThreadMessageRequest(content = "I want to discuss $CREATE_FROM_TITLE: $HOME_LINK", correlationId = correlationId),
        )
        return threadId
    }

    /** The routes the page autosave uses. */
    val saveApi: PageSaveApi = object : PageSaveApi {
        override suspend fun save(docId: String, text: PageText, revision: Long, session: String, fresh: Boolean): SavedPage =
            api.updateKnowledgeDocument(
                docId,
                UpdateKnowledgeDocumentRequest(revision = revision, title = text.title, body = text.body),
                autosave = "1",
                session = session,
                fresh = if (fresh) "1" else null,
            ).let { SavedPage(it.id, it.title, it.body, it.revision, it.updatedAt, it.updatedBy) }

        override suspend fun read(docId: String): SavedPage =
            document(docId).let { SavedPage(it.id, it.title, it.body, it.revision, it.updatedAt, it.updatedBy) }

        override suspend fun keepAside(docId: String, text: PageText, baseRevision: Long, session: String) {
            api.saveUnappliedKnowledgeVersion(docId, SaveUnappliedKnowledgeVersionRequest(baseRevision = baseRevision, body = text.body, session = session, title = text.title))
        }
    }

    companion object {
        const val MAX_RESOLVE: Int = 200

        /** The subject the web's "Create knowledge from…" sends (its own constant, not localized). */
        const val CREATE_FROM_TITLE: String = "Create knowledge from…"
        const val HOME_LINK: String = "/knowledge"

        fun syncStatus(row: ListKnowledgeSyncedSourcesDataItem): SyncStatus = when (row.lastSyncStatus.wire) {
            "running" -> SyncStatus.SYNCING
            "ok" -> SyncStatus.UP_TO_DATE
            "error" -> SyncStatus.FAILED
            else -> SyncStatus.WAITING
        }
    }
}

/** The "Add synced source" form (web `SyncedSourceAdd`). */
data class SyncedSourceForm(
    val folderId: String = "",
    val displayName: String = "",
    val intervalMinutes: Int = 60,
    val shared: Boolean = false,
    val sensitivity: CreateKnowledgeDocumentRequestSensitivity = CreateKnowledgeDocumentRequestSensitivity.INTERNAL,
    val appName: String = "google-drive",
) {
    /** Which field is wrong, as the web checks it before sending (null: ready). */
    val problem: FormProblem?
        get() = when {
            !FOLDER_ID.matches(folderId.trim()) -> FormProblem.FOLDER_ID
            displayName.isBlank() -> FormProblem.NAME
            intervalMinutes < 1 -> FormProblem.INTERVAL
            else -> null
        }

    enum class FormProblem { FOLDER_ID, NAME, INTERVAL }

    companion object {
        /** A Drive folder id: letters, digits, `-` and `_`, 8 to 128 of them (the web's rule). */
        val FOLDER_ID = Regex("^[A-Za-z0-9_-]{8,128}$")
    }
}
