// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.knowledge

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.navigation.NavBackStackEntry
import sh.liaison.mobile.ui.ListDetail
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.navigation.NavDestination
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import java.io.FileInputStream
import java.nio.ByteBuffer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.contract.GetKnowledgeBacklinksDataBacklinksItemKind
import sh.liaison.core.knowledge.ImportFile
import sh.liaison.core.knowledge.KnowledgeChange
import sh.liaison.core.markdown.SuggestTrigger
import sh.liaison.core.sharing.ShareResource
import sh.liaison.core.sharing.SharingClient
import sh.liaison.mobile.R
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.designsystem.Toast
import sh.liaison.mobile.shared.EditorSources
import sh.liaison.mobile.shared.MarkdownLinks
import sh.liaison.mobile.shared.ShareSheet
import sh.liaison.mobile.shared.ShareSheetActions
import sh.liaison.mobile.shared.ShareSheetModel
import sh.liaison.mobile.shared.Suggestion
import sh.liaison.mobile.shell.AppSettingsRoute
import sh.liaison.mobile.shell.ThreadRoute

// Typed routes of the knowledge screens (under the Work tab; the synced sources add under You).

@Serializable data object KnowledgeHomeRoute

@Serializable data class KnowledgeDocumentRoute(val documentId: String)

@Serializable data class KnowledgeFolderRoute(val folderId: String)

@Serializable data class KnowledgeSourceRoute(val linkId: String)

@Serializable data object KnowledgeImportRoute

@Serializable data object KnowledgeTrashRoute

@Serializable data class KnowledgeHistoryRoute(val documentId: String)

@Serializable data class KnowledgeVersionRoute(val documentId: String, val versionId: String)

@Serializable data object KnowledgeAddSourceRoute

/** Whether [route] is one of the knowledge screens (they live under the Work tab, Add source under You). */
fun isKnowledgeRoute(route: Any?): Boolean =
    route is KnowledgeHomeRoute || route is KnowledgeDocumentRoute || route is KnowledgeFolderRoute || route is KnowledgeSourceRoute ||
        route is KnowledgeImportRoute || route is KnowledgeTrashRoute || route is KnowledgeHistoryRoute || route is KnowledgeVersionRoute

fun isKnowledgeDestination(d: NavDestination): Boolean =
    d.hasRoute(KnowledgeHomeRoute::class) || d.hasRoute(KnowledgeDocumentRoute::class) || d.hasRoute(KnowledgeFolderRoute::class) ||
        d.hasRoute(KnowledgeSourceRoute::class) || d.hasRoute(KnowledgeImportRoute::class) || d.hasRoute(KnowledgeTrashRoute::class) ||
        d.hasRoute(KnowledgeHistoryRoute::class) || d.hasRoute(KnowledgeVersionRoute::class)

/** Web paths (Copy link). */
fun documentPath(id: String) = "/knowledge/documents/$id"

fun folderPath(id: String) = "/knowledge/folders/$id"

fun sourcePath(id: String) = "/knowledge/sources/$id"

/**
 * The knowledge screens of one workspace: their shared dependencies, the realtime changes,
 * and the open pages' models (kept while their screen is on the back stack, so Page history
 * above a page shares its editor and autosave; at most [OPEN_PAGES]).
 */
class KnowledgeSession(val workspace: WorkspaceModel, val scope: CoroutineScope, private val offline: () -> Boolean) {
    val deps = KnowledgeDeps.of(workspace)
    private val pages = LinkedHashMap<String, DocumentModel>()
    private val listeners = LinkedHashSet<(KnowledgeChange) -> Unit>()

    /** The message on screen: kept here so a toast (Trash's Undo) outlives the screen that raised it. */
    val notice = kotlinx.coroutines.flow.MutableStateFlow<KnowledgeNotice?>(null)

    fun notify(n: KnowledgeNotice) {
        notice.value = n
    }

    fun page(id: String, untitled: () -> String): DocumentModel = pages.getOrPut(id) {
        DocumentModel(deps, id, scope, offline, untitled, { notify(it) }, outlive = scope).also { m ->
            m.start()
            while (pages.size > OPEN_PAGES) pages.remove(pages.keys.first())?.leave()
        }
    }

    /** The page's screen left the back stack: a last save, then the draft keeps the rest. */
    fun closePage(id: String) {
        pages.remove(id)?.leave()
    }

    fun listen(l: (KnowledgeChange) -> Unit): () -> Unit {
        listeners += l
        return { listeners -= l }
    }

    fun onChange(change: KnowledgeChange) {
        listeners.toList().forEach { it(change) }
        pages.values.toList().forEach { it.onChange(change) }
    }

    fun onlineAgain() = pages.values.forEach { it.online() }

    companion object {
        const val OPEN_PAGES: Int = 3
    }
}

@Composable
fun rememberKnowledgeSession(workspace: WorkspaceModel, offline: () -> Boolean): KnowledgeSession {
    val scope = rememberCoroutineScope()
    val session = remember(workspace) { KnowledgeSession(workspace, scope, offline) }
    val rt by workspace.realtime.collectAsStateWithLifecycle()
    LaunchedEffect(rt) { rt?.events?.collect { e -> KnowledgeChange.of(e)?.let(session::onChange) } }
    return session
}

/** Feeds [onChange] the knowledge changes while the screen is on. */
@Composable
private fun Changes(session: KnowledgeSession, onChange: (KnowledgeChange) -> Unit) {
    val handler by rememberUpdatedState(onChange)
    DisposableEffect(session) {
        val stop = session.listen { handler(it) }
        onDispose { stop() }
    }
}

/** A screen with its one-line messages below it (a toast with Undo when the change has one). */
@Composable
private fun Noticed(session: KnowledgeSession, content: @Composable () -> Unit) {
    val notice by session.notice.collectAsStateWithLifecycle()
    Box(Modifier.fillMaxSize()) {
        content()
        notice?.let { n ->
            LaunchedEffect(n) {
                delay(if (n.undo() != null) 8_000 else 4_000)
                session.notice.compareAndSet(n, null)
            }
            val undo = n.undo()
            Toast(
                message = noticeText(n),
                actionLabel = undo?.let { stringResource(R.string.knowledge_trash_undo) },
                onAction = undo?.let { u -> { session.notice.value = null; u() } },
                onDismiss = { session.notice.value = null },
                modifier = Modifier.align(Alignment.BottomCenter).padding(16.dp).testTag(KnowledgeTags.NOTICE),
            )
        }
    }
}

internal fun copyText(context: Context, text: String) {
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
    clipboard.setPrimaryClip(ClipData.newPlainText(text, text))
}

/** Links inside a page body: pages open here, mentions and conversations in their screens, web links in the browser. */
private fun linksFor(nav: NavController, titles: Map<String, String>, openUrl: (String) -> Unit) = MarkdownLinks(
    pageTitle = { titles[it] },
    onOpenPage = { nav.navigate(KnowledgeDocumentRoute(it)) },
    onOpenMention = { ref -> if (ref.startsWith("thread:")) nav.navigate(ThreadRoute(ref.removePrefix("thread:"))) },
    onOpenLink = { url -> if (url.startsWith("https://") || url.startsWith("http://")) openUrl(url) },
)

/** The knowledge screens, for [session]. [openUrl]: a web page in the system browser (never a web view with the session). */
fun NavGraphBuilder.knowledgeGraph(nav: NavController, session: () -> KnowledgeSession, offline: () -> Boolean, openUrl: (String) -> Unit) {
    composable<KnowledgeHomeRoute> { KnowledgePane(nav, session(), offline, openUrl, selected = null) }
    composable<KnowledgeDocumentRoute> { e -> KnowledgePane(nav, session(), offline, openUrl, selected = KnowledgeItem.Page(e.toRoute<KnowledgeDocumentRoute>().documentId, e)) }
    composable<KnowledgeHistoryRoute> { e ->
        val route = e.toRoute<KnowledgeHistoryRoute>()
        val s = session()
        val untitled = stringResource(R.string.knowledge_untitled)
        val model = remember(route.documentId) { s.page(route.documentId) { untitled } }
        LaunchedEffect(model) { model.loadVersions() }
        val state by model.state.collectAsStateWithLifecycle()
        val members = rememberMemberNames(s)
        Noticed(s) {
            HistoryScreen(state, offline(), onBack = { nav.popBackStack() }, onRetry = model::loadVersions, onOpen = { nav.navigate(KnowledgeVersionRoute(route.documentId, it)) }, editorName = { id -> id?.let { members[it] } })
        }
    }
    composable<KnowledgeVersionRoute> { e ->
        val route = e.toRoute<KnowledgeVersionRoute>()
        val s = session()
        val untitled = stringResource(R.string.knowledge_untitled)
        val model = remember(route.documentId) { s.page(route.documentId) { untitled } }
        LaunchedEffect(route.versionId) { model.openVersion(route.versionId) }
        val state by model.state.collectAsStateWithLifecycle()
        Noticed(s) {
            VersionScreen(state, canRestore = state.canEdit, offline = offline(), links = linksFor(nav, state.pageTitles, openUrl), onBack = { nav.popBackStack() }) {
                model.restoreVersion(route.versionId) { nav.popBackStack<KnowledgeDocumentRoute>(inclusive = false) }
            }
        }
    }
    composable<KnowledgeFolderRoute> { e -> KnowledgePane(nav, session(), offline, openUrl, selected = KnowledgeItem.Folder(e.toRoute<KnowledgeFolderRoute>().folderId)) }
    composable<KnowledgeSourceRoute> { e -> KnowledgePane(nav, session(), offline, openUrl, selected = KnowledgeItem.Source(e.toRoute<KnowledgeSourceRoute>().linkId)) }
    composable<KnowledgeTrashRoute> {
        val s = session()
        val scope = rememberCoroutineScope()
        val model = remember(s) { TrashModel(s.deps, scope, offline) }
        LaunchedEffect(model) { model.load() }
        val state by model.state.collectAsStateWithLifecycle()
        Noticed(s) {
            TrashScreen(state, offline(), TrashActions(onBack = { nav.popBackStack() }, onRetry = model::load, onOpen = { nav.navigate(KnowledgeDocumentRoute(it)) }, onRestore = { model.restore(it, s::notify) }, onDelete = { model.deleteForGood(it, s::notify) }))
        }
    }
    composable<KnowledgeImportRoute> {
        val s = session()
        val scope = rememberCoroutineScope()
        val context = LocalContext.current
        val model = remember(s) { ImportModel(s.deps, scope, offline, s::notify) }
        LaunchedEffect(model) { model.start() }
        val state by model.state.collectAsStateWithLifecycle()
        val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> uri?.let { model.choose(UriImportFile.of(context, it)) } }
        Noticed(s) {
            KnowledgeImportScreen(
                state,
                offline(),
                ImportActions(
                    onBack = { nav.popBackStack() },
                    onChoose = { pick.launch(arrayOf("application/zip", "application/x-zip-compressed", "application/octet-stream", "*/*")) },
                    onChooseAnother = model::chooseAnother,
                    onAccess = model::setAccess,
                    onStart = model::startImport,
                    onUndo = model::undo,
                    onOpenKnowledge = { if (!nav.popBackStack<KnowledgeHomeRoute>(inclusive = false)) nav.navigate(KnowledgeHomeRoute) },
                    onAnother = model::another,
                    onCopy = { copyText(context, it) },
                ),
            )
        }
    }
    composable<KnowledgeAddSourceRoute> {
        val s = session()
        val scope = rememberCoroutineScope()
        val model = remember(s) { AddSourceModel(s.deps, scope, offline) }
        LaunchedEffect(model) { model.start() }
        val state by model.state.collectAsStateWithLifecycle()
        LaunchedEffect(state.created) { if (state.created) nav.popBackStack() }
        val offlineText = stringResource(R.string.native_share_offline)
        Noticed(s) {
            AddSourceScreen(state, offline(), AddSourceActions(onBack = { nav.popBackStack() }, onEdit = model::edit, onSubmit = { model.submit(s::notify, offlineText) }))
        }
    }
}

/** What the knowledge pane has open beside its home: a page, a folder or a linked source. */
private sealed interface KnowledgeItem {
    val key: String

    /** [entry]: the page's back stack entry, whose end closes the page (a last save). */
    data class Page(val id: String, val entry: NavBackStackEntry) : KnowledgeItem {
        override val key get() = "page:$id"
    }

    data class Folder(val id: String) : KnowledgeItem {
        override val key get() = "folder:$id"
    }

    data class Source(val id: String) : KnowledgeItem {
        override val key get() = "source:$id"
    }
}

/**
 * Knowledge's home (its folders and pages) and what it opened: side by side on wide windows,
 * as the web's sidebar beside the page, one at a time on phones, where the routes stack as
 * before. One message line for the pane (the session's notice).
 */
@Composable
private fun KnowledgePane(nav: NavController, s: KnowledgeSession, offline: () -> Boolean, openUrl: (String) -> Unit, selected: KnowledgeItem?) {
    // A row of the home replaces what is open beside it rather than stacking items.
    val open: (Any) -> Unit = { route -> nav.navigate(route) { if (selected != null) popUpTo<KnowledgeHomeRoute>() } }
    Noticed(s) {
        ListDetail(
            selected = selected?.key,
            list = { KnowledgeHomeHost(nav, s, offline, openUrl, open) },
            detail = { listBeside ->
                key(selected?.key) {
                    when (val item = selected!!) {
                        is KnowledgeItem.Page -> KnowledgeDocumentHost(nav, s, item.id, item.entry, offline, openUrl, showBack = !listBeside)
                        is KnowledgeItem.Folder -> KnowledgeFolderHost(nav, s, item.id, offline, openUrl, showBack = !listBeside)
                        is KnowledgeItem.Source -> KnowledgeSourceHost(nav, s, item.id, offline, openUrl, showBack = !listBeside)
                    }
                }
            },
        )
    }
}

@Composable
private fun KnowledgeHomeHost(nav: NavController, s: KnowledgeSession, offline: () -> Boolean, openUrl: (String) -> Unit, open: (Any) -> Unit) {
    val scope = rememberCoroutineScope()
    val model = remember(s) { KnowledgeHomeModel(s.deps, scope, offline) }
    LaunchedEffect(model) { model.start() }
    Changes(s, model::onChange)
    val state by model.state.collectAsStateWithLifecycle()
    val search by model.search.state.collectAsStateWithLifecycle()
    val keys = remember { RequestKeys() }
    val untitled = stringResource(R.string.knowledge_untitled)
    KnowledgeHomeScreen(
        state,
        search,
        s.deps.userId(),
        offline(),
        KnowledgeHomeActions(
            onBack = { nav.popBackStack() },
            onRetry = model::retry,
            onOpenPage = { open(KnowledgeDocumentRoute(it)) },
            onOpenFolder = { open(KnowledgeFolderRoute(it)) },
            onOpenSourceLink = { open(KnowledgeSourceRoute(it)) },
            onOpenRemote = openUrl,
            onToggle = model::toggle,
            onReviewOnly = model::setReviewOnly,
            onNewPage = { model.newPage(untitled, { open(KnowledgeDocumentRoute(it)) }, s::notify) },
            onNewFolder = { name, shared -> model.newFolder(name, shared, { open(KnowledgeFolderRoute(it)) }, s::notify) },
            onCreateFrom = {
                if (offline()) {
                    s.notify(KnowledgeNotice.Offline)
                } else {
                    val key = keys.key("createFrom")
                    scope.launch {
                        val me = s.deps.userId() ?: return@launch
                        val thread = runCatching { s.deps.client.discussCreateFrom(me, key) }.onFailure { s.deps.handle(it) }.getOrNull()
                        if (thread != null) {
                            keys.answered("createFrom")
                            nav.navigate(ThreadRoute(thread))
                        } else {
                            s.notify(KnowledgeNotice.CreateFailed)
                        }
                    }
                }
            },
            onImport = { nav.navigate(KnowledgeImportRoute) },
            onTrash = { nav.navigate(KnowledgeTrashRoute) },
            onSyncedSources = { nav.navigate(AppSettingsRoute("knowledge", "synced-sources")) },
            onSearch = model.search::query,
            onLoadMore = model.search::loadMore,
            onRetrySearch = model.search::retry,
            onRetrySource = model.search::retrySource,
        ),
    )
}

@Composable
private fun KnowledgeDocumentHost(nav: NavController, s: KnowledgeSession, documentId: String, entry: NavBackStackEntry, offline: () -> Boolean, openUrl: (String) -> Unit, showBack: Boolean) {
    val context = LocalContext.current
    val untitled = stringResource(R.string.knowledge_untitled)
    val model = remember(documentId) { s.page(documentId) { untitled } }
    // The page leaves the back stack: a last save, then its draft keeps the rest.
    DisposableEffect(entry) {
        val observer = LifecycleEventObserver { _, ev -> if (ev == Lifecycle.Event.ON_DESTROY) s.closePage(documentId) }
        entry.lifecycle.addObserver(observer)
        onDispose { entry.lifecycle.removeObserver(observer) }
    }
    val state by model.state.collectAsStateWithLifecycle()
    // Every edit of the body (blocks or source) reaches the autosave.
    LaunchedEffect(state.editorVersion) {
        val editor = model.editor
        snapshotFlow { editor.markdown() }.distinctUntilChanged().drop(1).collect { model.edited() }
    }
    var sharing by remember { mutableStateOf(false) }
    val members = rememberMemberNames(s)
    val origin = s.deps.origin
    KnowledgeDocumentScreen(
        state = state,
        editor = model.editor,
        links = linksFor(nav, state.pageTitles, openUrl),
        sources = remember(s) { editorSources(s) },
        editorName = { id -> id?.let { members[it] } },
        selfId = s.deps.userId(),
        offline = offline(),
        actions = DocumentActions(
            onBack = { nav.popBackStack() },
            onRetry = model::retry,
            onTitle = model::setTitle,
            onVerify = model::verify,
            onShare = { sharing = true },
            onCopyLink = {
                copyText(context, origin + documentPath(documentId))
                s.notify(KnowledgeNotice.LinkCopied)
            },
            onMoveOpen = model::loadTree,
            onMove = model::move,
            onHistory = { nav.navigate(KnowledgeHistoryRoute(documentId)) },
            onTrash = model::trash,
            onKeepMine = model::keepMine,
            onTakeTheirs = model::takeTheirs,
            onDismissRestored = model::dismissRestored,
            onOpenBacklink = { kind, id -> if (kind == GetKnowledgeBacklinksDataBacklinksItemKind.THREAD) nav.navigate(ThreadRoute(id)) else nav.navigate(KnowledgeDocumentRoute(id)) },
            onOpenOriginal = openUrl,
        ),
    )

    LaunchedEffect(state.gone) { if (state.gone) nav.popBackStack() }
    if (sharing) {
        val scope = rememberCoroutineScope()
        val share = remember(documentId) { ShareSheetModel(SharingClient(s.deps.client.api), ShareResource.KNOWLEDGE_DOCUMENT, documentId, scope) }
        LaunchedEffect(share) { share.load() }
        val shareState by share.state.collectAsStateWithLifecycle()
        LaunchedEffect(shareState.saved) { if (shareState.saved) sharing = false }
        ShareSheet(
            stringResource(R.string.native_knowledge_shareTitle, state.title.ifBlank { untitled }),
            share.options,
            shareState,
            offline(),
            s.deps.userId(),
            ShareSheetActions(
                onEdit = share::edit,
                onDone = { share.save(offline()) },
                onCancel = { sharing = false },
                onRetry = share::load,
                onCopyLink = {
                    copyText(context, origin + documentPath(documentId))
                    s.notify(KnowledgeNotice.LinkCopied)
                },
            ),
        )
    }
}

@Composable
private fun KnowledgeFolderHost(nav: NavController, s: KnowledgeSession, folderId: String, offline: () -> Boolean, openUrl: (String) -> Unit, showBack: Boolean) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val model = remember(folderId) { FolderModel(s.deps, folderId, scope, offline) }
    LaunchedEffect(model) {
        model.start()
        model.loadTree()
    }
    Changes(s, model::onChange)
    val state by model.state.collectAsStateWithLifecycle()
    val untitled = stringResource(R.string.knowledge_untitled)
    LaunchedEffect(state.deleted) { if (state.deleted) nav.popBackStack() }
    KnowledgeFolderScreen(
        state,
        offline(),
        linksFor(nav, emptyMap(), openUrl),
        FolderActions(
            onBack = { nav.popBackStack() },
            onRetry = model::retry,
            onOpenPage = { nav.navigate(KnowledgeDocumentRoute(it)) },
            onOpenFolder = { nav.navigate(KnowledgeFolderRoute(it)) },
            onNewPage = { model.newPage(untitled, { nav.navigate(KnowledgeDocumentRoute(it)) }, s::notify) },
            onNewFolder = { model.newFolder(it, { id -> nav.navigate(KnowledgeFolderRoute(id)) }, s::notify) },
            onWrite = { model.startPage({ nav.navigate(KnowledgeDocumentRoute(it)) }, s::notify) },
            onRename = { model.rename(it, s::notify) },
            onMoveOpen = model::loadTree,
            onMove = { parent, personal -> model.move(parent, personal, s::notify) },
            onDelete = { model.delete(s::notify) },
            onCopyLink = {
                copyText(context, s.deps.origin + folderPath(folderId))
                s.notify(KnowledgeNotice.LinkCopied)
            },
        ),
    )
}

@Composable
private fun KnowledgeSourceHost(nav: NavController, s: KnowledgeSession, linkId: String, offline: () -> Boolean, openUrl: (String) -> Unit, showBack: Boolean) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val model = remember(linkId) { SourceLinkModel(s.deps, linkId, scope, offline) }
    LaunchedEffect(model) { model.load() }
    val state by model.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.removed) { if (state.removed) nav.popBackStack() }
    SourceLinkScreen(
        state,
        offline(),
        SourceLinkActions(
            onBack = { nav.popBackStack() },
            onRetry = model::load,
            onOpenOriginal = openUrl,
            onCopyLink = {
                copyText(context, s.deps.origin + sourcePath(linkId))
                s.notify(KnowledgeNotice.LinkCopied)
            },
            onRemove = { model.remove(s::notify) },
        ),
    )
}

/** The synced sources settings section (drawn natively from the knowledge REST, D25). */
@Composable
fun SyncedSourcesHost(session: KnowledgeSession, nav: NavController, offline: () -> Boolean) {
    val scope = rememberCoroutineScope()
    val model = remember(session) { SyncedSourcesModel(session.deps, scope, offline) }
    LaunchedEffect(model) { model.start() }
    Changes(session, model::onChange)
    val state by model.state.collectAsStateWithLifecycle()
    Noticed(session) {
        SyncedSourcesScreen(
            state,
            session.deps.userId(),
            offline(),
            SyncedSourcesActions(
                onBack = { nav.popBackStack() },
                onRetry = model::retry,
                onAdd = { nav.navigate(KnowledgeAddSourceRoute) },
                onSync = { model.syncNow(it, session::notify) },
                onRemove = { model.remove(it, session::notify) },
            ),
        )
    }
}

/** Who edited what: member names by id (the knowledge members list), for "Edited by {name}". */
@Composable
private fun rememberMemberNames(s: KnowledgeSession): Map<String, String> {
    var names by remember { mutableStateOf(emptyMap<String, String>()) }
    LaunchedEffect(s) { runCatching { s.deps.client.api.listKnowledgeShareMembers() }.getOrNull()?.let { m -> names = m.associate { it.userId to it.name } } }
    return names
}

/** Where the editor's `@` and `[[` lists find people, agents and pages. */
private fun editorSources(s: KnowledgeSession) = EditorSources(
    search = { trigger, q ->
        val pages = runCatching { s.deps.client.pickPages(q) }.getOrDefault(emptyList()).take(8).map { Suggestion(Suggestion.Kind.PAGE, it.id, it.title) }
        if (trigger == SuggestTrigger.AT) {
            val people = runCatching { s.deps.client.api.searchMentions(q, limit = 8).data }.getOrDefault(emptyList())
                .filter { it.type == "user" || it.type == "agent" }
                .map { Suggestion(Suggestion.Kind.PERSON, "${it.type}:${it.id}", it.label, it.secondaryLabel) }
            people + pages
        } else {
            pages
        }
    },
)

/** A picked file read by parts at an offset (the zip is never read whole into memory, never unzipped). */
class UriImportFile(private val context: Context, private val uri: Uri, override val name: String, override val size: Long, override val mimeType: String) : ImportFile {
    override suspend fun read(offset: Long, length: Int): ByteArray = withContext(Dispatchers.IO) {
        context.contentResolver.openFileDescriptor(uri, "r")!!.use { pfd ->
            FileInputStream(pfd.fileDescriptor).channel.use { ch ->
                val buf = ByteBuffer.allocate(length)
                var at = offset
                while (buf.hasRemaining()) {
                    val n = ch.read(buf, at)
                    if (n <= 0) break
                    at += n
                }
                buf.array().copyOf(buf.position())
            }
        }
    }

    companion object {
        fun of(context: Context, uri: Uri): UriImportFile {
            var name = uri.lastPathSegment ?: "export.zip"
            var size = 0L
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    c.getString(0)?.let { name = it }
                    if (!c.isNull(1)) size = c.getLong(1)
                }
            }
            return UriImportFile(context, uri, name, size, context.contentResolver.getType(uri) ?: "application/zip")
        }
    }
}
