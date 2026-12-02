// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.knowledge

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.builtins.ListSerializer
import platform.Foundation.NSDate
import platform.Foundation.NSFileHandle
import platform.Foundation.closeFile
import platform.Foundation.fileHandleForReadingAtPath
import platform.Foundation.readDataOfLength
import platform.Foundation.seekToFileOffset
import platform.Foundation.timeIntervalSince1970
import sh.liaison.core.api.ApiError
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetKnowledgeDocumentData
import sh.liaison.core.contract.GetKnowledgeFolderPageData
import sh.liaison.core.contract.GetKnowledgeHomeData
import sh.liaison.core.contract.GetKnowledgeTreeDataItem
import sh.liaison.core.contract.ListKnowledgeSyncedSourcesDataItem
import sh.liaison.core.contract.ListKnowledgeTrashDataItem
import sh.liaison.core.contract.ListKnowledgeVersionsDataItem
import sh.liaison.core.contract.GetKnowledgeVersionData
import sh.liaison.core.contract.GetKnowledgeBacklinksDataBacklinksItem
import sh.liaison.core.contract.GetKnowledgeSourceLinkData
import sh.liaison.core.contract.PreviewImportData
import sh.liaison.core.contract.SearchKnowledgeData
import sh.liaison.core.contract.SearchKnowledgeRequest
import sh.liaison.core.files.SwiftBytes

/**
 * For Swift: the page autosave ([PageSaver]) on the main thread. Swift cannot build a
 * Kotlin `CoroutineScope`, so this holds it; [watch] hands every status to Swift. The rules
 * are the core's (revision, 409 read-back, merge, conflict, device drafts): this only runs
 * them. [leave] is the page closing: a last save while it can still answer (bounded), the
 * rest kept as a draft, then the scope goes.
 */
class PageSaverHost(
    docId: String,
    base: SavedPage,
    read: () -> PageText,
    api: PageSaveApi,
    drafts: PageDrafts?,
    untitled: () -> String,
    onSaved: (SavedPage) -> Unit,
    onTitleAdopted: (String) -> Unit,
    onMerged: (merged: PageText, theirs: SavedPage) -> Boolean,
) {
    private val scope: CoroutineScope = MainScope()
    private var watching: Job? = null

    val saver: PageSaver = PageSaver(
        docId = docId,
        base = base,
        read = read,
        api = api,
        scope = scope,
        drafts = drafts,
        untitled = untitled,
        now = { (NSDate().timeIntervalSince1970 * 1000).toLong() },
        onSaved = onSaved,
        onTitleAdopted = onTitleAdopted,
        onMerged = onMerged,
    )

    fun watch(onChange: (SaverStatus) -> Unit) {
        watching?.cancel()
        watching = scope.launch { saver.status.collect { onChange(it) } }
    }

    fun keepMine(theirRevision: Long, done: (SaverStatus) -> Unit) {
        scope.launch { done(saver.keepMine(theirRevision)) }
    }

    fun takeTheirs(theirs: SavedPage, done: (Boolean) -> Unit) {
        scope.launch { done(saver.takeTheirs(theirs)) }
    }

    fun keepAside(done: (Boolean) -> Unit) {
        scope.launch { done(saver.keepAside()) }
    }

    /** The page closes: a last save (unless [offline]), within [timeoutMillis], then the draft keeps the rest. */
    fun leave(offline: Boolean, timeoutMillis: Long, done: () -> Unit) {
        watching?.cancel()
        scope.launch {
            if (saver.hasUnsaved && !offline) withTimeoutOrNull(timeoutMillis) { saver.flush() }
            saver.close()
            done()
            scope.cancel()
        }
    }

    /** Drops the saver at once (the page went away: no access, trashed); unsaved text stays a draft unless [discard]. */
    fun close(discard: Boolean) {
        saver.close(discard)
        scope.cancel()
    }
}

/**
 * For Swift: a [PageSaveApi] answered by callbacks (the UI tests' stand-in server). Each
 * `done` is called once, with the stored page or the error the server gave (an [ApiError]).
 */
class CallbackPageSaveApi(
    private val saveText: (docId: String, text: PageText, revision: Long, session: String, fresh: Boolean, done: (SavedPage?, Throwable?) -> Unit) -> Unit,
    private val readPage: (docId: String, done: (SavedPage?, Throwable?) -> Unit) -> Unit,
    private val keepText: (docId: String, text: PageText, baseRevision: Long, session: String, done: (Throwable?) -> Unit) -> Unit,
) : PageSaveApi {
    override suspend fun save(docId: String, text: PageText, revision: Long, session: String, fresh: Boolean): SavedPage {
        val answer = CompletableDeferred<Pair<SavedPage?, Throwable?>>()
        saveText(docId, text, revision, session, fresh) { page, error -> answer.complete(page to error) }
        val (page, error) = answer.await()
        return page ?: throw (error ?: ApiError.Offline(null, null))
    }

    override suspend fun read(docId: String): SavedPage {
        val answer = CompletableDeferred<Pair<SavedPage?, Throwable?>>()
        readPage(docId) { page, error -> answer.complete(page to error) }
        val (page, error) = answer.await()
        return page ?: throw (error ?: ApiError.Offline(null, null))
    }

    override suspend fun keepAside(docId: String, text: PageText, baseRevision: Long, session: String) {
        val answer = CompletableDeferred<Throwable?>()
        keepText(docId, text, baseRevision, session) { answer.complete(it) }
        answer.await()?.let { throw it }
    }
}

/**
 * For Swift: Knowledge search ([KnowledgeSearch]: debounce, latest wins, cursor paging) on the
 * main thread, its state handed to Swift by [watch]. [forClient] searches the server; the
 * callback form answers from a stand-in.
 */
class KnowledgeSearchHost(search: suspend (SearchKnowledgeRequest) -> SearchKnowledgeData) {
    private val scope: CoroutineScope = MainScope()
    private var watching: Job? = null

    val search: KnowledgeSearch = KnowledgeSearch(search, scope)

    fun watch(onChange: (SearchState) -> Unit) {
        watching?.cancel()
        watching = scope.launch { search.state.collect { onChange(it) } }
    }

    fun close() {
        scope.cancel()
    }

    companion object {
        fun forClient(client: KnowledgeClient): KnowledgeSearchHost = KnowledgeSearchHost { client.search(it) }

        fun withCallback(answer: (SearchKnowledgeRequest, done: (SearchKnowledgeData?, Throwable?) -> Unit) -> Unit): KnowledgeSearchHost =
            KnowledgeSearchHost { request ->
                val reply = CompletableDeferred<Pair<SearchKnowledgeData?, Throwable?>>()
                answer(request) { data, error -> reply.complete(data to error) }
                val (data, error) = reply.await()
                data ?: throw (error ?: ApiError.Offline(null, null))
            }
    }
}

/**
 * For Swift: a picked file read by parts at an offset ([ImportFile]): the zip is never read
 * whole into memory, never unzipped. [path] is a file the app copied into its own sandbox.
 */
class PathImportFile(
    private val path: String,
    override val name: String,
    override val size: Long,
    override val mimeType: String,
) : ImportFile {
    override suspend fun read(offset: Long, length: Int): ByteArray {
        val handle = NSFileHandle.fileHandleForReadingAtPath(path) ?: throw ApiError.Offline(null, null)
        try {
            handle.seekToFileOffset(offset.toULong())
            val data = handle.readDataOfLength(length.toULong())
            return SwiftBytes.of(data)
        } finally {
            handle.closeFile()
        }
    }
}

/** For Swift: [NotionImport]'s upload with plain callbacks (SKIE maps the other calls to async). */
object SwiftNotionImport {
    /** Uploads [file]; [done] gets the file id, or the refusal and whether choosing the file again continues it. Returns a cancel. */
    fun upload(
        notion: NotionImport,
        file: ImportFile,
        resumeId: String?,
        onUpload: (String) -> Unit,
        onProgress: (Double) -> Unit,
        done: (fileId: String?, refusal: NotionRefusal?, resumable: Boolean, error: Throwable?) -> Unit,
    ): () -> Unit {
        val job = MainScope().launch { run(notion, file, resumeId, onUpload, onProgress, done) }
        return { job.cancel() }
    }

    private suspend fun run(
        notion: NotionImport,
        file: ImportFile,
        resumeId: String?,
        onUpload: (String) -> Unit,
        onProgress: (Double) -> Unit,
        done: (fileId: String?, refusal: NotionRefusal?, resumable: Boolean, error: Throwable?) -> Unit,
    ) {
        try {
            val id = notion.upload(file, resumeId = resumeId, onUpload = onUpload, onProgress = onProgress)
            done(id, null, false, null)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val refusal = NotionImport.refusalOf(e)
            done(null, refusal, refusal == NotionRefusal.OTHER || e is ImportUploadInterrupted, e)
        }
    }
}

/**
 * For Swift: knowledge answers decoded from the server's JSON (the stand-in server of the
 * debug builds and the tests reads the contract's own shapes, never hand-built objects).
 */
object SwiftKnowledge {
    fun home(json: String): GetKnowledgeHomeData = ContractJson.decodeFromString(GetKnowledgeHomeData.serializer(), json)

    fun tree(json: String): List<TreeFolder> =
        ContractJson.decodeFromString(ListSerializer(GetKnowledgeTreeDataItem.serializer()), json).map(KnowledgeTree::node)

    fun document(json: String): GetKnowledgeDocumentData = ContractJson.decodeFromString(GetKnowledgeDocumentData.serializer(), json)

    fun folder(json: String): GetKnowledgeFolderPageData = ContractJson.decodeFromString(GetKnowledgeFolderPageData.serializer(), json)

    fun trash(json: String): List<ListKnowledgeTrashDataItem> = ContractJson.decodeFromString(ListSerializer(ListKnowledgeTrashDataItem.serializer()), json)

    fun syncedSources(json: String): List<ListKnowledgeSyncedSourcesDataItem> =
        ContractJson.decodeFromString(ListSerializer(ListKnowledgeSyncedSourcesDataItem.serializer()), json)

    fun versions(json: String): List<ListKnowledgeVersionsDataItem> = ContractJson.decodeFromString(ListSerializer(ListKnowledgeVersionsDataItem.serializer()), json)

    fun version(json: String): GetKnowledgeVersionData = ContractJson.decodeFromString(GetKnowledgeVersionData.serializer(), json)

    fun backlinks(json: String): List<GetKnowledgeBacklinksDataBacklinksItem> =
        ContractJson.decodeFromString(ListSerializer(GetKnowledgeBacklinksDataBacklinksItem.serializer()), json)

    fun sourceLink(json: String): GetKnowledgeSourceLinkData = ContractJson.decodeFromString(GetKnowledgeSourceLinkData.serializer(), json)

    fun search(json: String): SearchKnowledgeData = ContractJson.decodeFromString(SearchKnowledgeData.serializer(), json)

    fun preview(json: String): NotionPreview = NotionImport.previewOf(ContractJson.decodeFromString(PreviewImportData.serializer(), json))

    /** The saved page a document read stands for (the autosave's base). */
    fun saved(doc: GetKnowledgeDocumentData): SavedPage = SavedPage(doc.id, doc.title, doc.body, doc.revision, doc.updatedAt, doc.updatedBy)

    /** [doc] after a save landed (the meta line's revision, Edited by and when). */
    fun withSaved(doc: GetKnowledgeDocumentData, row: SavedPage): GetKnowledgeDocumentData =
        doc.copy(revision = row.revision, updatedAt = row.updatedAt ?: doc.updatedAt, updatedBy = row.updatedBy)

    /** [doc] after a version restore. */
    fun withText(doc: GetKnowledgeDocumentData, title: String, body: String, revision: Long): GetKnowledgeDocumentData =
        doc.copy(title = title, body = body, revision = revision)

    /** The "Add synced source" form with one field changed (Swift cannot call a data class's copy with named defaults). */
    fun form(
        form: SyncedSourceForm,
        folderId: String? = null,
        displayName: String? = null,
        intervalMinutes: Int? = null,
        shared: Boolean? = null,
        sensitivity: sh.liaison.core.contract.CreateKnowledgeDocumentRequestSensitivity? = null,
    ): SyncedSourceForm = form.copy(
        folderId = folderId ?: form.folderId,
        displayName = displayName ?: form.displayName,
        intervalMinutes = intervalMinutes ?: form.intervalMinutes,
        shared = shared ?: form.shared,
        sensitivity = sensitivity ?: form.sensitivity,
    )

    /** The run after an undo. */
    fun undone(run: ImportRunView): ImportRunView = run.copy(status = "undone")
}
