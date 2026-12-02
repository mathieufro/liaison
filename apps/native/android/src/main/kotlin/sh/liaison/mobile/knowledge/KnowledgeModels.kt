// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.knowledge

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.contract.GetKnowledgeFolderPageData
import sh.liaison.core.contract.GetKnowledgeSourceLinkData
import sh.liaison.core.contract.GetKnowledgeSourcePolicyData
import sh.liaison.core.contract.ListKnowledgeSourceKindsDataItem
import sh.liaison.core.contract.ListKnowledgeSyncedSourcesDataItem
import sh.liaison.core.contract.ListKnowledgeTrashDataItem
import sh.liaison.core.files.FileTransport
import sh.liaison.core.files.TransferAnswer
import sh.liaison.core.knowledge.KnowledgeCache
import sh.liaison.core.knowledge.KnowledgeChange
import sh.liaison.core.knowledge.KnowledgeClient
import sh.liaison.core.knowledge.KnowledgeHomeSnapshot
import sh.liaison.core.knowledge.KnowledgePermissions
import sh.liaison.core.knowledge.KnowledgeProblem
import sh.liaison.core.knowledge.KnowledgeSearch
import sh.liaison.core.knowledge.KnowledgeTree
import sh.liaison.core.knowledge.SyncedSourceForm
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.threads.UrlConnectionTransport

/** A screen's read: what it shows, whether that is a stale copy, and why it may be missing (never an empty state). */
data class Load<T>(
    val value: T? = null,
    val loading: Boolean = true,
    val stale: Boolean = false,
    val problem: KnowledgeProblem? = null,
)

/** A one-line message under a knowledge screen (a toast), sometimes with Undo. */
sealed interface KnowledgeNotice {
    data object Offline : KnowledgeNotice
    data object LinkCopied : KnowledgeNotice
    data object Verified : KnowledgeNotice
    data object VerifyFailed : KnowledgeNotice
    data object CreateFailed : KnowledgeNotice
    data object FolderFailed : KnowledgeNotice
    data class Refused(val reason: String) : KnowledgeNotice
    data class Trashed(val title: String, val undo: (() -> Unit)?) : KnowledgeNotice
    data class Restored(val title: String) : KnowledgeNotice
    data class Deleted(val title: String) : KnowledgeNotice
    data object TrashFailed : KnowledgeNotice
    data object OnlyAdmins : KnowledgeNotice
    data object Merged : KnowledgeNotice
    data object KeptMine : KnowledgeNotice
    data object TookTheirs : KnowledgeNotice
    data object NotStored : KnowledgeNotice
    data object RestoredDraft : KnowledgeNotice
    data object VersionRestored : KnowledgeNotice
    data object VersionRestoreFailed : KnowledgeNotice
    data object Moved : KnowledgeNotice
    data object SyncEnqueued : KnowledgeNotice
    data object SyncFailed : KnowledgeNotice
    data object SourceRemoved : KnowledgeNotice
    data object RemoveFailed : KnowledgeNotice
    data object SourceCreated : KnowledgeNotice

    fun undo(): (() -> Unit)? = (this as? Trashed)?.undo
}

/** Core's [sh.liaison.core.files.FileTransport] on the app's URLConnection transport (bytes only, never a redirect). */
object CoreFileTransport : FileTransport {
    override suspend fun put(url: String, bytes: ByteArray, contentType: String, headers: Map<String, String>, onProgress: (Double) -> Unit): Int =
        UrlConnectionTransport.put(url, bytes, contentType, headers) { onProgress(it.toDouble()) }

    override suspend fun get(url: String, headers: Map<String, String>): TransferAnswer =
        UrlConnectionTransport.get(url, headers).let { (status, body) -> TransferAnswer(status, body) }
}

/**
 * What every knowledge screen of one workspace shares: the client, the offline copies of the
 * signed-in person, the realtime changes and the error handler.
 */
class KnowledgeDeps(
    val client: KnowledgeClient,
    private val cacheOf: () -> KnowledgeCache?,
    val userId: () -> String?,
    val origin: String,
    private val onError: (ApiError) -> Unit = {},
    val transport: FileTransport = CoreFileTransport,
) {
    suspend fun <T> cached(read: (KnowledgeCache) -> T?): T? = withContext(Dispatchers.IO) { cacheOf()?.let { runCatching { read(it) }.getOrNull() } }

    suspend fun store(write: (KnowledgeCache) -> Unit) {
        withContext(Dispatchers.IO) { cacheOf()?.let { runCatching { write(it) } } }
    }

    /** The page drafts (null before sign-in or without a device cache). */
    val drafts get() = cacheOf()?.drafts

    fun handle(e: Throwable) {
        (e as? ApiError)?.let(onError)
    }

    suspend fun permissions(): KnowledgePermissions = runCatching { client.permissions() }.getOrDefault(KnowledgePermissions.NONE)

    companion object {
        fun of(workspace: WorkspaceModel): KnowledgeDeps = KnowledgeDeps(
            KnowledgeClient(workspace.connection.api),
            cacheOf = {
                val cache = workspace.connection.cache
                if (cache != null) KnowledgeCache(cache) { workspace.connection.sessionScope.value } else null
            },
            userId = { workspace.profile.value?.userId ?: workspace.connection.sessionScope.value?.userId },
            origin = workspace.server.origin,
            onError = workspace::handle,
        )
    }
}

/** Calls [load] once, a short moment after the last change event (several events, one read). */
class Refetch(private val scope: CoroutineScope, private val load: suspend () -> Unit) {
    private var job: Job? = null

    fun schedule() {
        job?.cancel()
        job = scope.launch {
            delay(400)
            load()
        }
    }

    fun now() {
        job?.cancel()
        job = scope.launch { load() }
    }
}

internal fun Throwable.problem(): KnowledgeProblem = KnowledgeProblem.of(this)

// ---- home ------------------------------------------------------------------------------

data class KnowledgeHomeState(
    val home: Load<KnowledgeHomeSnapshot> = Load(),
    val permissions: KnowledgePermissions = KnowledgePermissions.NONE,
    /** Folders shown open in the tree. */
    val open: Set<String> = emptySet(),
    val reviewOnly: Boolean = false,
    val creating: Boolean = false,
) {
    fun tree(userId: String?): KnowledgeTree? = home.value?.let { KnowledgeTree(it.tree, userId) }
}

/** The knowledge home (web `KnowledgeHome`): lists, tree, search, new page and folder. */
class KnowledgeHomeModel(private val deps: KnowledgeDeps, private val scope: CoroutineScope, private val offline: () -> Boolean) {
    private val _state = MutableStateFlow(KnowledgeHomeState())
    val state: StateFlow<KnowledgeHomeState> = _state.asStateFlow()
    private val keys = RequestKeys()
    private var seq = 0
    private val refetch = Refetch(scope) { load() }
    val search = KnowledgeSearch(deps.client::search, scope)

    fun start() {
        scope.launch {
            deps.cached { it.home() }?.let { c ->
                _state.update { s -> if (s.home.value == null) s.copy(home = Load(c.value, loading = true, stale = c.stale)) else s }
            }
            _state.update { it.copy(permissions = deps.permissions()) }
            load()
        }
    }

    fun onChange(change: KnowledgeChange) {
        if (change.concernsHome) refetch.schedule()
    }

    fun retry() = refetch.now()

    suspend fun load() {
        val mine = ++seq
        try {
            val snapshot = deps.client.homeSnapshot()
            if (mine != seq) return
            _state.update { it.copy(home = Load(snapshot, loading = false)) }
            deps.store { it.putHome(snapshot) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (mine != seq) return
            deps.handle(e)
            _state.update { s -> s.copy(home = s.home.copy(loading = false, stale = s.home.value != null, problem = if (s.home.value == null) e.problem() else null)) }
        }
    }

    fun toggle(folderId: String) = _state.update { s -> s.copy(open = if (folderId in s.open) s.open - folderId else s.open + folderId) }

    fun setReviewOnly(on: Boolean) = _state.update { it.copy(reviewOnly = on) }

    /** New page (personal, top level): opens in edit mode. Keyed: a resend after a lost answer creates one. */
    fun newPage(title: String, onDone: (String) -> Unit, notify: (KnowledgeNotice) -> Unit) {
        if (offline()) return notify(KnowledgeNotice.Offline)
        if (_state.value.creating) return
        _state.update { it.copy(creating = true) }
        val key = keys.key("page", title)
        scope.launch {
            try {
                val doc = deps.client.createPage(title, key)
                keys.answered("page")
                onDone(doc.id)
                refetch.schedule()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                keys.failed("page", e)
                deps.handle(e)
                notify(if (e is ApiError.Offline) KnowledgeNotice.Offline else KnowledgeNotice.CreateFailed)
            } finally {
                _state.update { it.copy(creating = false) }
            }
        }
    }

    /** New personal or shared top-level folder (keyed). */
    fun newFolder(name: String, shared: Boolean, onDone: (String) -> Unit, notify: (KnowledgeNotice) -> Unit) {
        if (offline()) return notify(KnowledgeNotice.Offline)
        if (name.isBlank()) return notify(KnowledgeNotice.Refused("name_required"))
        if (_state.value.creating) return
        _state.update { it.copy(creating = true) }
        val action = "folder:$shared"
        val key = keys.key(action, name.trim())
        scope.launch {
            try {
                val folder = deps.client.createFolder(name, key, ownerUserId = if (shared) null else deps.userId())
                keys.answered(action)
                refetch.now()
                onDone(folder.id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                keys.failed(action, e)
                deps.handle(e)
                notify(noticeOf(e, KnowledgeNotice.FolderFailed))
            } finally {
                _state.update { it.copy(creating = false) }
            }
        }
    }
}

internal fun noticeOf(e: Throwable, fallback: KnowledgeNotice): KnowledgeNotice = when (val p = e.problem()) {
    KnowledgeProblem.Offline -> KnowledgeNotice.Offline
    is KnowledgeProblem.Refused -> KnowledgeNotice.Refused(p.reason)
    else -> fallback
}

// ---- trash -----------------------------------------------------------------------------

data class TrashState(val rows: Load<List<ListKnowledgeTrashDataItem>> = Load(), val admin: Boolean = false, val busy: Set<String> = emptySet())

/** Trash (web `KnowledgeTrashView`): restore, and delete for good (administrators only). */
class TrashModel(private val deps: KnowledgeDeps, private val scope: CoroutineScope, private val offline: () -> Boolean) {
    private val _state = MutableStateFlow(TrashState())
    val state: StateFlow<TrashState> = _state.asStateFlow()

    fun load() {
        scope.launch {
            _state.update { it.copy(admin = deps.permissions().admin, rows = it.rows.copy(loading = true, problem = null)) }
            try {
                val rows = deps.client.trash()
                _state.update { it.copy(rows = Load(rows, loading = false)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                _state.update { it.copy(rows = Load(null, loading = false, problem = e.problem())) }
            }
        }
    }

    fun restore(row: ListKnowledgeTrashDataItem, notify: (KnowledgeNotice) -> Unit) = act(row, notify) {
        deps.client.restorePage(row.id)
        notify(KnowledgeNotice.Restored(row.title))
    }

    fun deleteForGood(row: ListKnowledgeTrashDataItem, notify: (KnowledgeNotice) -> Unit) {
        if (!_state.value.admin) return notify(KnowledgeNotice.OnlyAdmins)
        act(row, notify) {
            deps.client.deleteForGood(row.id)
            notify(KnowledgeNotice.Deleted(row.title))
        }
    }

    private fun act(row: ListKnowledgeTrashDataItem, notify: (KnowledgeNotice) -> Unit, block: suspend () -> Unit) {
        if (offline()) return notify(KnowledgeNotice.Offline)
        if (row.id in _state.value.busy) return
        _state.update { it.copy(busy = it.busy + row.id) }
        scope.launch {
            try {
                block()
                _state.update { s -> s.copy(rows = s.rows.copy(value = s.rows.value?.filterNot { it.id == row.id })) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                notify(if (e is ApiError.Offline) KnowledgeNotice.Offline else KnowledgeNotice.TrashFailed)
            } finally {
                _state.update { it.copy(busy = it.busy - row.id) }
            }
        }
    }
}

// ---- folder ----------------------------------------------------------------------------

data class FolderState(
    val folder: Load<GetKnowledgeFolderPageData> = Load(),
    val permissions: KnowledgePermissions = KnowledgePermissions.NONE,
    val tree: KnowledgeTree? = null,
    val busy: Boolean = false,
    /** The folder was deleted here: the screen goes back. */
    val deleted: Boolean = false,
    val startFailed: Boolean = false,
)

/** One folder (web `KnowledgeFolderView`): its page, what is inside, new page and folder, rename, move, delete. */
class FolderModel(private val deps: KnowledgeDeps, val folderId: String, private val scope: CoroutineScope, private val offline: () -> Boolean) {
    private val _state = MutableStateFlow(FolderState())
    val state: StateFlow<FolderState> = _state.asStateFlow()
    private val keys = RequestKeys()
    private val refetch = Refetch(scope) { load() }

    fun start() {
        scope.launch {
            deps.cached { it.folder(folderId) }?.let { c -> _state.update { s -> if (s.folder.value == null) s.copy(folder = Load(c.value, loading = true, stale = c.stale)) else s } }
            _state.update { it.copy(permissions = deps.permissions()) }
            load()
        }
    }

    fun onChange(change: KnowledgeChange) {
        if (change.concernsFolder(folderId)) refetch.schedule()
    }

    fun retry() = refetch.now()

    suspend fun load() {
        try {
            val page = deps.client.folderPage(folderId)
            _state.update { it.copy(folder = Load(page, loading = false)) }
            deps.store { it.putFolder(page) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            deps.handle(e)
            val p = e.problem()
            if (p == KnowledgeProblem.NoAccess) {
                deps.store { it.forgetFolder(folderId) }
                _state.update { it.copy(folder = Load(null, loading = false, problem = p)) }
            } else {
                _state.update { s -> s.copy(folder = s.folder.copy(loading = false, stale = s.folder.value != null, problem = if (s.folder.value == null) p else null)) }
            }
        }
    }

    /** The tree, for Move (folders this person can move into). */
    fun loadTree() {
        scope.launch { runCatching { deps.client.tree() }.getOrNull()?.let { t -> _state.update { it.copy(tree = KnowledgeTree(t, deps.userId())) } } }
    }

    private fun write(notify: (KnowledgeNotice) -> Unit, fallback: KnowledgeNotice, block: suspend () -> Unit) {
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

    fun newPage(title: String, onDone: (String) -> Unit, notify: (KnowledgeNotice) -> Unit) {
        val key = keys.key("page", title)
        write(notify, KnowledgeNotice.CreateFailed) {
            try {
                // A page filed in a folder is an organization page (a personal page belongs to no folder).
                val doc = deps.client.createPage(title, key, collectionId = folderId, personal = false)
                keys.answered("page")
                onDone(doc.id)
            } catch (e: Exception) {
                keys.failed("page", e)
                throw e
            }
        }
    }

    fun newFolder(name: String, onDone: (String) -> Unit, notify: (KnowledgeNotice) -> Unit) {
        if (name.isBlank()) return notify(KnowledgeNotice.Refused("name_required"))
        val key = keys.key("folder", name.trim())
        write(notify, KnowledgeNotice.FolderFailed) {
            try {
                val f = deps.client.createFolder(name, key, parentId = folderId)
                keys.answered("folder")
                load()
                onDone(f.id)
            } catch (e: Exception) {
                keys.failed("folder", e)
                throw e
            }
        }
    }

    fun rename(name: String, notify: (KnowledgeNotice) -> Unit) {
        if (name.isBlank()) return notify(KnowledgeNotice.Refused("name_required"))
        write(notify, KnowledgeNotice.FolderFailed) {
            deps.client.renameFolder(folderId, name)
            load()
        }
    }

    /** Move into [parentId], or to the top of Personal ([personal]) or Shared. */
    fun move(parentId: String?, personal: Boolean, notify: (KnowledgeNotice) -> Unit) = write(notify, KnowledgeNotice.FolderFailed) {
        deps.client.moveFolder(folderId, parentId, if (parentId == null && personal) deps.userId() else null)
        notify(KnowledgeNotice.Moved)
        load()
    }

    fun delete(notify: (KnowledgeNotice) -> Unit) = write(notify, KnowledgeNotice.FolderFailed) {
        deps.client.deleteFolder(folderId)
        _state.update { it.copy(deleted = true) }
    }

    /** "Write about this folder": its page is made from the first text, then opens like any page. */
    fun startPage(onDone: (String) -> Unit, notify: (KnowledgeNotice) -> Unit) {
        _state.update { it.copy(startFailed = false) }
        write(notify, KnowledgeNotice.CreateFailed) {
            try {
                val page = deps.client.startFolderPage(folderId, null)
                onDone(page.id)
            } catch (e: Exception) {
                _state.update { it.copy(startFailed = true) }
                throw e
            }
        }
    }
}

// ---- source link ---------------------------------------------------------------------------

data class SourceLinkState(
    val link: Load<GetKnowledgeSourceLinkData> = Load(),
    val policy: GetKnowledgeSourcePolicyData? = null,
    val canWrite: Boolean = false,
    val removed: Boolean = false,
    val busy: Boolean = false,
)

/** A remote document linked in (web `KnowledgeLinkedSourceView`): read, open the original, remove the link. */
class SourceLinkModel(private val deps: KnowledgeDeps, private val id: String, private val scope: CoroutineScope, private val offline: () -> Boolean) {
    private val _state = MutableStateFlow(SourceLinkState())
    val state: StateFlow<SourceLinkState> = _state.asStateFlow()

    fun load() {
        scope.launch {
            _state.update { it.copy(link = it.link.copy(loading = true, problem = null), canWrite = deps.permissions().write) }
            try {
                val link = deps.client.sourceLink(id)
                _state.update { it.copy(link = Load(link, loading = false)) }
                runCatching { deps.client.sourcePolicy(link.source) }.getOrNull()?.let { p -> _state.update { it.copy(policy = p) } }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                _state.update { it.copy(link = Load(null, loading = false, problem = e.problem())) }
            }
        }
    }

    fun remove(notify: (KnowledgeNotice) -> Unit) {
        if (offline()) return notify(KnowledgeNotice.Offline)
        if (_state.value.busy) return
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                deps.client.removeSourceLink(id)
                _state.update { it.copy(removed = true) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                notify(noticeOf(e, KnowledgeNotice.RemoveFailed))
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }
}

// ---- synced sources ------------------------------------------------------------------------

data class SyncedSourcesState(
    val rows: Load<List<ListKnowledgeSyncedSourcesDataItem>> = Load(),
    val permissions: KnowledgePermissions = KnowledgePermissions.NONE,
    val busy: Set<String> = emptySet(),
)

/** The synced sources settings section (D25: the knowledge REST): status, Sync now, Remove. */
class SyncedSourcesModel(private val deps: KnowledgeDeps, private val scope: CoroutineScope, private val offline: () -> Boolean) {
    private val _state = MutableStateFlow(SyncedSourcesState())
    val state: StateFlow<SyncedSourcesState> = _state.asStateFlow()
    private val keys = RequestKeys()
    private val refetch = Refetch(scope) { load() }

    fun start() {
        scope.launch {
            deps.cached { it.syncedSources() }?.let { c -> _state.update { s -> if (s.rows.value == null) s.copy(rows = Load(c.value, loading = true, stale = c.stale)) else s } }
            _state.update { it.copy(permissions = deps.permissions()) }
            load()
        }
    }

    fun onChange(change: KnowledgeChange) {
        if (change == KnowledgeChange.SyncedSource || change == KnowledgeChange.Resync) refetch.schedule()
    }

    fun retry() = refetch.now()

    suspend fun load() {
        try {
            val rows = deps.client.syncedSources()
            _state.update { it.copy(rows = Load(rows, loading = false)) }
            deps.store { it.putSyncedSources(rows) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            deps.handle(e)
            _state.update { s -> s.copy(rows = s.rows.copy(loading = false, stale = s.rows.value != null, problem = if (s.rows.value == null) e.problem() else null)) }
        }
    }

    fun syncNow(row: ListKnowledgeSyncedSourcesDataItem, notify: (KnowledgeNotice) -> Unit) {
        if (offline()) return notify(KnowledgeNotice.Offline)
        if (row.id in _state.value.busy) return
        val action = "sync:${row.id}"
        val key = keys.key(action)
        _state.update { it.copy(busy = it.busy + row.id) }
        scope.launch {
            try {
                deps.client.syncNow(row.id, key)
                keys.answered(action)
                notify(KnowledgeNotice.SyncEnqueued)
                refetch.schedule()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                keys.failed(action, e)
                deps.handle(e)
                notify(if (e is ApiError.Offline) KnowledgeNotice.Offline else KnowledgeNotice.SyncFailed)
            } finally {
                _state.update { it.copy(busy = it.busy - row.id) }
            }
        }
    }

    fun remove(row: ListKnowledgeSyncedSourcesDataItem, notify: (KnowledgeNotice) -> Unit) {
        if (offline()) return notify(KnowledgeNotice.Offline)
        if (row.id in _state.value.busy) return
        _state.update { it.copy(busy = it.busy + row.id) }
        scope.launch {
            try {
                deps.client.removeSyncedSource(row.id)
                _state.update { s -> s.copy(rows = s.rows.copy(value = s.rows.value?.filterNot { it.id == row.id })) }
                notify(KnowledgeNotice.SourceRemoved)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                notify(if (e is ApiError.Offline) KnowledgeNotice.Offline else KnowledgeNotice.RemoveFailed)
            } finally {
                _state.update { it.copy(busy = it.busy - row.id) }
            }
        }
    }
}

data class AddSourceState(
    val form: SyncedSourceForm = SyncedSourceForm(),
    val kinds: Load<List<ListKnowledgeSourceKindsDataItem>> = Load(),
    val permissions: KnowledgePermissions = KnowledgePermissions.NONE,
    val submitting: Boolean = false,
    /** The server's refusal, shown under the form. */
    val error: String? = null,
    /** The client-side check failed: the field shows why. */
    val showProblem: Boolean = false,
    val created: Boolean = false,
)

/** "Add synced source" (web `SyncedSourceAddTab`): the Drive folder id form, one keyed submit at a time. */
class AddSourceModel(private val deps: KnowledgeDeps, private val scope: CoroutineScope, private val offline: () -> Boolean) {
    private val _state = MutableStateFlow(AddSourceState())
    val state: StateFlow<AddSourceState> = _state.asStateFlow()
    private val keys = RequestKeys()

    fun start() {
        scope.launch {
            _state.update { it.copy(permissions = deps.permissions()) }
            try {
                val kinds = deps.client.sourceKinds()
                _state.update { it.copy(kinds = Load(kinds, loading = false)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The kinds only gate the empty note: a failure keeps the form usable.
                _state.update { it.copy(kinds = Load(null, loading = false, problem = e.problem())) }
            }
        }
    }

    fun edit(change: (SyncedSourceForm) -> SyncedSourceForm) = _state.update { it.copy(form = change(it.form), error = null) }

    fun submit(notify: (KnowledgeNotice) -> Unit, offlineText: String) {
        val s = _state.value
        if (s.submitting) return
        if (s.form.problem != null) return _state.update { it.copy(showProblem = true) }
        if (offline()) return _state.update { it.copy(error = offlineText) }
        val form = s.form.copy(shared = s.form.shared && s.permissions.orgSources)
        val key = keys.key("add", form.toString())
        _state.update { it.copy(submitting = true, error = null) }
        scope.launch {
            try {
                deps.client.addSyncedSource(form, key)
                keys.answered("add")
                notify(KnowledgeNotice.SourceCreated)
                _state.update { it.copy(created = true) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                keys.failed("add", e)
                deps.handle(e)
                _state.update { it.copy(error = (e as? ApiError.Http)?.serverMessage?.takeIf { m -> m.isNotBlank() } ?: if (e is ApiError.Offline) offlineText else "") }
            } finally {
                _state.update { it.copy(submitting = false) }
            }
        }
    }
}
