// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.knowledge

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import sh.liaison.core.api.ApiError
import sh.liaison.core.contract.GetKnowledgeBacklinksDataBacklinksItem
import sh.liaison.core.contract.GetKnowledgeDocumentData
import sh.liaison.core.contract.GetKnowledgeVersionData
import sh.liaison.core.contract.ListKnowledgeVersionsDataItem
import sh.liaison.core.knowledge.DraftOutcome
import sh.liaison.core.knowledge.KnowledgeChange
import sh.liaison.core.knowledge.KnowledgePermissions
import sh.liaison.core.knowledge.KnowledgeProblem
import sh.liaison.core.knowledge.KnowledgeTree
import sh.liaison.core.knowledge.PageSaver
import sh.liaison.core.knowledge.PageText
import sh.liaison.core.knowledge.SaveState
import sh.liaison.core.knowledge.SavedPage
import sh.liaison.core.knowledge.SaverStatus
import sh.liaison.core.markdown.InlineTokens
import sh.liaison.core.markdown.TokenKind
import sh.liaison.mobile.shared.MarkdownEditorState

/** Why the editor shows a banner above the text. */
enum class DocBanner {
    /** Someone saved while this person wrote: Choose what to keep. */
    CONFLICT,

    /** Unsaved text from earlier came back on an older page: Choose what to keep. */
    DRAFT_CONFLICT,

    /** Unsaved text from earlier came back and is being saved. */
    RESTORED,
}

data class DocumentState(
    val doc: Load<GetKnowledgeDocumentData> = Load(),
    val permissions: KnowledgePermissions = KnowledgePermissions.NONE,
    val title: String = "",
    /** Bumped whenever the editor's text is replaced (a remote save shown, a merge, Take theirs). */
    val editorVersion: Int = 0,
    val status: SaverStatus = SaverStatus(SaveState.IDLE),
    val banner: DocBanner? = null,
    val backlinks: Load<List<GetKnowledgeBacklinksDataBacklinksItem>> = Load(loading = false),
    val tree: KnowledgeTree? = null,
    /** Titles of the pages the body links to, as this reader may see them (absent: cannot open). */
    val pageTitles: Map<String, String> = emptyMap(),
    val versions: Load<List<ListKnowledgeVersionsDataItem>> = Load(loading = false),
    val version: Load<GetKnowledgeVersionData> = Load(loading = false),
    val busy: Boolean = false,
    /** The page left (trashed here): the screen goes back. */
    val gone: Boolean = false,
) {
    val synced: Boolean get() = doc.value?.syncedSourceId != null
    val canEdit: Boolean get() = doc.value?.canEdit == true && !synced
    val canTrash: Boolean get() = canEdit
}

/**
 * One page (web `KnowledgeDocumentView`): the cached copy first, then the server's; the
 * editor with the autosave ([PageSaver]: revision, conflicts, device drafts), Verify, Share,
 * Move, Page history and restore, backlinks, Move to trash with Undo. A 404 or 403 is "You
 * can't open this page", never an empty page.
 */
class DocumentModel(
    private val deps: KnowledgeDeps,
    val docId: String,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val untitled: () -> String,
    private val notify: (KnowledgeNotice) -> Unit,
    /** Where a last save runs after the screen closed (the workspace's scope), bounded in time. */
    private val outlive: CoroutineScope = scope,
) {
    private val _state = MutableStateFlow(DocumentState())
    val state: StateFlow<DocumentState> = _state.asStateFlow()

    /** The editor's state (the screen draws it); replaced with [DocumentState.editorVersion]. */
    var editor: MarkdownEditorState = MarkdownEditorState("")
        private set
    private var saver: PageSaver? = null
    private var statusJob: Job? = null
    private var touched = false

    private fun text() = PageText(_state.value.title, editor.markdown())

    fun start() {
        scope.launch {
            deps.cached { it.document(docId) }?.let { c ->
                if (_state.value.doc.value == null) show(c.value, stale = c.stale, loading = true)
            }
            _state.update { it.copy(permissions = deps.permissions()) }
            load()
        }
    }

    fun retry() {
        _state.update { it.copy(doc = it.doc.copy(loading = true, problem = null)) }
        scope.launch { load() }
    }

    private suspend fun load() {
        try {
            val doc = deps.client.document(docId)
            show(doc, stale = false, loading = false)
            deps.store { it.putDocument(doc) }
            loadExtras(doc)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            deps.handle(e)
            val p = e.problem()
            if (p == KnowledgeProblem.NoAccess) {
                // The sharing changed or the page is gone: its copy and its editor go.
                deps.store { it.forgetDocument(docId) }
                saver?.close()
                saver = null
                _state.update { it.copy(doc = Load(null, loading = false, problem = p)) }
            } else {
                _state.update { s -> s.copy(doc = s.doc.copy(loading = false, stale = s.doc.value != null, problem = if (s.doc.value == null) p else null)) }
            }
        }
    }

    /** Shows [doc]: a first read builds the editor and its saver; a later one replaces the text only when nothing is unsaved. */
    private fun show(doc: GetKnowledgeDocumentData, stale: Boolean, loading: Boolean) {
        val current = saver
        val fresh = SavedPage(doc.id, doc.title, doc.body, doc.revision, doc.updatedAt, doc.updatedBy)
        if (current == null) {
            editor = MarkdownEditorState(doc.body)
            _state.update { it.copy(doc = Load(doc, loading = loading, stale = stale), title = doc.title, editorVersion = it.editorVersion + 1) }
            if (doc.canEdit && doc.syncedSourceId == null) startSaver(fresh)
            return
        }
        _state.update { it.copy(doc = Load(doc, loading = loading, stale = stale)) }
        if (current.adoptRemote(fresh)) replaceText(PageText(doc.title, doc.body))
    }

    private fun startSaver(base: SavedPage) {
        val s = PageSaver(
            docId = docId,
            base = base,
            read = ::text,
            api = deps.client.saveApi,
            scope = scope,
            drafts = deps.drafts,
            untitled = untitled,
            now = { System.currentTimeMillis() },
            onSaved = { row -> _state.update { st -> st.copy(doc = st.doc.copy(value = st.doc.value?.copy(revision = row.revision, updatedAt = row.updatedAt ?: st.doc.value.updatedAt, updatedBy = row.updatedBy))) } },
            onTitleAdopted = { title -> _state.update { it.copy(title = title) } },
            onMerged = { merged, _ ->
                replaceText(merged)
                notify(KnowledgeNotice.Merged)
                true
            },
        )
        saver = s
        statusJob?.cancel()
        statusJob = scope.launch {
            s.status.collect { st ->
                _state.update { it.copy(status = st, banner = if (st.state == SaveState.CONFLICT) (it.banner.takeIf { b -> b == DocBanner.DRAFT_CONFLICT } ?: DocBanner.CONFLICT) else it.banner.takeIf { b -> b == DocBanner.RESTORED }) }
            }
        }
        // Unsaved text of an earlier visit (an app kill, a failed save): back in the editor.
        val draft = deps.drafts?.get(docId)
        when (val outcome = DraftOutcome.of(draft, base)) {
            DraftOutcome.None -> if (draft != null) deps.drafts?.remove(docId)
            is DraftOutcome.Restore -> {
                replaceText(PageText(outcome.draft.title, outcome.draft.body))
                _state.update { it.copy(banner = DocBanner.RESTORED) }
                notify(KnowledgeNotice.RestoredDraft)
                s.restored()
            }
            is DraftOutcome.Conflict -> {
                replaceText(PageText(outcome.draft.title, outcome.draft.body))
                _state.update { it.copy(banner = DocBanner.DRAFT_CONFLICT) }
                s.markConflict(base)
            }
        }
    }

    private fun replaceText(t: PageText) {
        editor = MarkdownEditorState(t.body)
        _state.update { it.copy(title = t.title, editorVersion = it.editorVersion + 1) }
    }

    private suspend fun loadExtras(doc: GetKnowledgeDocumentData) {
        runCatching { deps.client.backlinks(docId) }
            .onSuccess { b -> _state.update { it.copy(backlinks = Load(b, loading = false)) } }
            .onFailure { e -> if (e is CancellationException) throw e else _state.update { it.copy(backlinks = Load(null, loading = false, problem = e.problem())) } }
        val linked = InlineTokens.find(doc.body).filter { it.kind == TokenKind.PAGE_LINK }.map { it.ref }
        if (linked.isNotEmpty()) {
            runCatching { deps.client.resolvePages(linked) }.getOrNull()?.let { pages -> _state.update { it.copy(pageTitles = pages.associate { p -> p.id to p.title }) } }
        }
    }

    // ---- editing ---------------------------------------------------------------------------

    fun setTitle(title: String) {
        _state.update { it.copy(title = title) }
        edited()
    }

    /** The editor's text changed (the screen watches it). */
    fun edited() {
        touched = true
        saver?.edit()
    }

    fun online() = saver?.online()

    /** "Keep mine": this text becomes the page; theirs stays in Page history. */
    fun keepMine() {
        val theirs = _state.value.status.theirs ?: return
        val s = saver ?: return
        scope.launch {
            val st = s.keepMine(theirs.revision)
            if (st.state == SaveState.SAVED) {
                _state.update { it.copy(banner = null) }
                notify(KnowledgeNotice.KeptMine)
            }
        }
    }

    /** "Take theirs": this text goes to Page history first, then the page shows theirs. */
    fun takeTheirs() {
        val theirs = _state.value.status.theirs ?: return
        val s = saver ?: return
        scope.launch {
            if (s.takeTheirs(theirs)) {
                replaceText(theirs.text)
                _state.update { it.copy(banner = null) }
                notify(KnowledgeNotice.TookTheirs)
            } else {
                notify(KnowledgeNotice.NotStored)
            }
        }
    }

    fun dismissRestored() = _state.update { it.copy(banner = it.banner.takeIf { b -> b != DocBanner.RESTORED }) }

    /**
     * The screen closes: a last save while it can still answer (bounded), then unsaved text
     * stays as a draft on the device. A fresh page left empty goes away (web discard-untouched).
     */
    fun leave() {
        val s = saver ?: return
        saver = null
        val freshEmpty = !touched && _state.value.doc.value?.let { it.body.isEmpty() && it.revision <= 1L } == true
        outlive.launch {
            if (s.hasUnsaved && !offline()) withTimeoutOrNull(LEAVE_SAVE_MS) { s.flush() }
            s.close()
            if (freshEmpty) deps.client.discardUntouched(docId)
        }
    }

    // ---- page actions ------------------------------------------------------------------------

    private fun write(fallback: KnowledgeNotice, block: suspend () -> Unit) {
        if (offline()) return notify(KnowledgeNotice.Offline)
        if (_state.value.busy) return
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                notify(noticeOf(e, fallback))
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    fun verify() {
        val doc = _state.value.doc.value ?: return
        write(KnowledgeNotice.VerifyFailed) {
            deps.client.verify(docId, saver?.revision ?: doc.revision)
            notify(KnowledgeNotice.Verified)
            load()
        }
    }

    fun loadTree() {
        scope.launch { runCatching { deps.client.tree() }.getOrNull()?.let { t -> _state.update { it.copy(tree = KnowledgeTree(t, deps.userId())) } } }
    }

    /** Move the page into [to] (null: out of every folder), from the folder it is in now. */
    fun move(to: String?) {
        val from = _state.value.tree?.placesOf(docId)?.firstOrNull()?.id
        if (from == to) return
        write(KnowledgeNotice.FolderFailed) {
            deps.client.movePage(docId, from, to)
            notify(KnowledgeNotice.Moved)
            loadTree()
        }
    }

    /** Move to trash: the screen goes back, the toast offers Undo. */
    fun trash() {
        val doc = _state.value.doc.value ?: return
        if (saver?.hasUnsaved == true) return notify(KnowledgeNotice.Refused("unsaved"))
        write(KnowledgeNotice.TrashFailed) {
            deps.client.trashPage(docId)
            saver?.close()
            saver = null
            deps.store { it.forgetDocument(docId) }
            val title = _state.value.title.ifBlank { doc.title }
            notify(KnowledgeNotice.Trashed(title) { undoTrash(title) })
            _state.update { it.copy(gone = true) }
        }
    }

    private fun undoTrash(title: String) {
        outlive.launch {
            try {
                deps.client.restorePage(docId)
                notify(KnowledgeNotice.Restored(title))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                notify(if (e is ApiError.Offline) KnowledgeNotice.Offline else KnowledgeNotice.TrashFailed)
            }
        }
    }

    // ---- history -----------------------------------------------------------------------------

    fun loadVersions() {
        _state.update { it.copy(versions = Load()) }
        scope.launch {
            try {
                val v = deps.client.versions(docId)
                _state.update { it.copy(versions = Load(v, loading = false)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(versions = Load(null, loading = false, problem = e.problem())) }
            }
        }
    }

    fun openVersion(vid: String) {
        _state.update { it.copy(version = Load()) }
        scope.launch {
            try {
                val v = deps.client.version(docId, vid)
                _state.update { it.copy(version = Load(v, loading = false)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(version = Load(null, loading = false, problem = e.problem())) }
            }
        }
    }

    /** Restore [vid] over the page as it is now: a new version; the replaced text stays in history. */
    fun restoreVersion(vid: String, onDone: () -> Unit) {
        val doc = _state.value.doc.value ?: return
        write(KnowledgeNotice.VersionRestoreFailed) {
            // Unsaved text first goes to history, so the restore never drops it.
            saver?.let { if (it.hasUnsaved && !it.keepAside()) return@write notify(KnowledgeNotice.NotStored) }
            val row = deps.client.restoreVersion(docId, vid, saver?.revision ?: doc.revision)
            val restored = SavedPage(row.id, row.title, row.body, row.revision, row.updatedAt, row.updatedBy)
            saver?.adoptRemote(restored)
            replaceText(restored.text)
            _state.update { it.copy(doc = it.doc.copy(value = it.doc.value?.copy(title = row.title, body = row.body, revision = row.revision))) }
            notify(KnowledgeNotice.VersionRestored)
            onDone()
        }
    }

    fun onChange(change: KnowledgeChange) {
        if (change.concernsDocument(docId) && saver?.hasUnsaved != true) scope.launch { load() }
    }

    companion object {
        const val LEAVE_SAVE_MS: Long = 10_000
    }
}
