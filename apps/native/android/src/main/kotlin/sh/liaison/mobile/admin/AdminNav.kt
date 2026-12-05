// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.admin

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.navigation.NavDestination
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import sh.liaison.core.admin.AdminSection
import sh.liaison.core.admin.ExportDownload
import sh.liaison.core.admin.ImportSource
import sh.liaison.core.admin.ImportUploader
import sh.liaison.core.files.FileTransport
import sh.liaison.core.files.TransferAnswer
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.designsystem.Toast
import sh.liaison.mobile.threads.AttachmentFiles
import sh.liaison.mobile.threads.AttachmentStore
import sh.liaison.mobile.threads.DownloadedFile
import sh.liaison.mobile.threads.UrlConnectionTransport

// Typed routes of the admin screens (all under You).

/** You > Workspace: the admin sections the person's scopes open. */
@Serializable data object AdminIndexRoute

/** One admin section ([section] an [AdminSection] id), or one of its items ([itemId]: a person, role or template). */
@Serializable data class AdminRoute(val section: String, val itemId: String? = null)

@Serializable data object InviteRoute

@Serializable data object NewRoleRoute

@Serializable data object NewImportRoute

fun isAdminDestination(d: NavDestination): Boolean =
    d.hasRoute(AdminIndexRoute::class) || d.hasRoute(AdminRoute::class) || d.hasRoute(InviteRoute::class) || d.hasRoute(NewRoleRoute::class) || d.hasRoute(NewImportRoute::class)

fun isAdminRoute(route: Any?): Boolean = route == AdminIndexRoute || route is AdminRoute || route == InviteRoute || route == NewRoleRoute || route == NewImportRoute

/** The core's file transport over the app's HttpURLConnection one (no redirects followed: a bearer never leaves its origin). */
internal object AdminTransport : FileTransport {
    override suspend fun put(url: String, bytes: ByteArray, contentType: String, headers: Map<String, String>, onProgress: (Double) -> Unit): Int =
        UrlConnectionTransport.put(url, bytes, contentType, headers) { onProgress(it.toDouble()) }

    override suspend fun get(url: String, headers: Map<String, String>): TransferAnswer =
        UrlConnectionTransport.get(url, headers).let { (status, body) -> TransferAnswer(status, body) }
}

/** A picked document read a slice at a time through the content resolver (never all in memory). */
internal class UriImportSource(private val context: Context, private val uri: Uri, override val name: String, override val size: Long, override val mimeType: String) : ImportSource {
    override suspend fun read(offset: Long, length: Int): ByteArray = withContext(Dispatchers.IO) {
        context.contentResolver.openInputStream(uri)!!.use { input ->
            var skipped = 0L
            while (skipped < offset) {
                val n = input.skip(offset - skipped)
                if (n <= 0) break
                skipped += n
            }
            val out = ByteArray(length)
            var read = 0
            while (read < length) {
                val n = input.read(out, read, length - read)
                if (n < 0) break
                read += n
            }
            if (read == length) out else out.copyOf(read)
        }
    }

    companion object {
        fun of(context: Context, uri: Uri): UriImportSource? = runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (!c.moveToFirst()) return@use null
                val name = c.getString(0) ?: "import"
                val size = c.getLong(1)
                UriImportSource(context, uri, name, size, context.contentResolver.getType(uri) ?: "application/octet-stream")
            }
        }.getOrNull()
    }
}

/**
 * Streams an export archive to the person's file folder of this server (wiped at sign-out
 * and server switch) and hands it to the share sheet (S19). The link is fresh (fetched at the
 * press), the bearer goes only to the server's own origin, redirects are never followed.
 */
internal suspend fun deliverArchive(context: Context, server: String, userId: String, id: String, link: ExportDownload, headers: Map<String, String>): Boolean {
    val target = AttachmentStore.of(context).target(server, userId, "export-$id", "export-$id.zip")
    val ok = withContext(Dispatchers.IO) {
        runCatching {
            val conn = URL(link.url).openConnection() as HttpURLConnection
            try {
                conn.instanceFollowRedirects = false
                headers.forEach { (k, v) -> conn.setRequestProperty(k, v) }
                if (conn.responseCode !in 200..299) return@runCatching false
                target.parentFile?.mkdirs()
                conn.inputStream.use { input -> target.outputStream().use { input.copyTo(it) } }
                true
            } finally {
                conn.disconnect()
            }
        }.getOrDefault(false)
    }
    if (!ok) return false
    val uri = FileProvider.getUriForFile(context, AttachmentFiles.authority(context), target)
    val send = Intent(Intent.ACTION_SEND).setType("application/zip").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    context.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    return true
}

/** A calm toast host: [content] gets `notify`; each notice shows once for a few seconds. */
@Composable
internal fun Noticed(content: @Composable ((Notice) -> Unit) -> Unit) {
    val resources = androidx.compose.ui.platform.LocalResources.current
    var shown by remember { mutableStateOf<String?>(null) }
    val notify: (Notice) -> Unit = remember(resources) {
        { n ->
            shown = when (n) {
                is Notice.Server -> n.message
                is Notice.Text -> resources.getString(n.res, *n.args.toTypedArray())
            }
        }
    }
    Box(Modifier.fillMaxSize()) {
        content(notify)
        shown?.let { text ->
            LaunchedEffect(text) {
                delay(4_000)
                shown = null
            }
            Toast(text, Modifier.align(Alignment.BottomCenter).padding(16.dp), onDismiss = { shown = null })
        }
    }
}

/**
 * The admin screens for [workspace]. [openUrl] opens an address in the system browser
 * (release notes, Edit on desktop or web); [openPath] routes a web path of this workspace.
 */
fun NavGraphBuilder.adminGraph(
    nav: NavController,
    workspace: WorkspaceModel,
    offline: () -> Boolean,
    openUrl: (String) -> Unit,
    openPath: (String) -> Unit,
) {
    fun deps() = AdminDeps.of(workspace, offline)
    composable<AdminIndexRoute> {
        val d = remember(workspace) { deps() }
        var sections by remember { mutableStateOf(emptyList<AdminSection>()) }
        LaunchedEffect(d) { sections = AdminSection.visible(runCatching { d.scopes() }.getOrDefault(emptyList())) }
        AdminIndexScreen(sections, offline(), { nav.popBackStack() }) { nav.navigate(AdminRoute(it.id)) }
    }
    composable<InviteRoute> {
        val scope = rememberCoroutineScope()
        Noticed { notify ->
            val model = remember(workspace) { InviteModel(deps(), scope, notify) }
            LaunchedEffect(model) { model.start() }
            val state by model.state.collectAsStateWithLifecycle()
            InviteScreen(state, offline(), { nav.popBackStack() }, model::edit, { model.send { nav.popBackStack() } }, { id -> nav.navigate(AdminRoute(AdminSection.USERS.id, id)) }, model::start)
        }
    }
    composable<NewRoleRoute> {
        val scope = rememberCoroutineScope()
        Noticed { notify ->
            val model = remember(workspace) { NewRoleModel(deps(), scope, notify) }
            val state by model.state.collectAsStateWithLifecycle()
            NewRoleScreen(state, offline(), { nav.popBackStack() }, model::edit) {
                model.create { id -> nav.navigate(AdminRoute(AdminSection.ROLES.id, id)) { popUpTo<NewRoleRoute> { inclusive = true } } }
            }
        }
    }
    composable<NewImportRoute> {
        val scope = rememberCoroutineScope()
        val context = LocalContext.current
        Noticed { notify ->
            val model = remember(workspace) { NewImportModel(deps(), ImportUploader(workspace.connection.api, AdminTransport), scope, notify) }
            LaunchedEffect(model) { model.start() }
            val state by model.state.collectAsStateWithLifecycle()
            val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
                uri ?: return@rememberLauncherForActivityResult
                UriImportSource.of(context, uri)?.let(model::upload)
            }
            NewImportScreen(
                state, offline(),
                NewImportActions(
                    onBack = { nav.popBackStack() },
                    onRetry = { model.start() },
                    onPickFile = { picker.launch(arrayOf("*/*")) },
                    onTransform = model::pickTransform,
                    onEdit = model::edit,
                    onPreview = model::preview,
                    onStart = { model.startImport { nav.popBackStack() } },
                ),
            )
        }
    }
    composable<AdminRoute> { e ->
        val route = e.toRoute<AdminRoute>()
        when (AdminSection.ofId(route.section)) {
            AdminSection.USERS -> if (route.itemId == null) PeopleHost(nav, workspace, ::deps) else PersonHost(nav, workspace, ::deps, route.itemId)
            AdminSection.ROLES -> if (route.itemId == null) RolesHost(nav, ::deps) else RoleHost(nav, ::deps, route.itemId)
            AdminSection.ORG -> OrgHost(nav, workspace, ::deps)
            AdminSection.USAGE -> UsageHost(nav, ::deps, openPath)
            AdminSection.SYSTEM -> SystemHost(nav, ::deps, openUrl)
            AdminSection.DOCUMENTS -> if (route.itemId == null) TemplatesHost(nav, ::deps) else TemplateHost(nav, workspace, ::deps, route.itemId, openUrl)
            null -> AdminIndexScreen(emptyList(), offline(), { nav.popBackStack() }) {}
        }
    }
}

@Composable
private fun PeopleHost(nav: NavController, workspace: WorkspaceModel, deps: () -> AdminDeps) {
    val scope = rememberCoroutineScope()
    val d = remember(workspace) { deps() }
    val model = remember(workspace) { PeopleModel(d, scope) }
    LaunchedEffect(model) { model.start() }
    val state by model.state.collectAsStateWithLifecycle()
    PeopleScreen(
        state, d.offline(),
        PeopleActions(
            onBack = { nav.popBackStack() },
            onRetry = model::reload,
            onView = model::setView,
            onQuery = model::setQuery,
            onLoadMore = model::loadMore,
            onOpen = { nav.navigate(AdminRoute(AdminSection.USERS.id, it)) },
            onInvite = { nav.navigate(InviteRoute) },
        ),
    )
}

@Composable
private fun PersonHost(nav: NavController, workspace: WorkspaceModel, deps: () -> AdminDeps, userId: String) {
    val scope = rememberCoroutineScope()
    Noticed { notify ->
        val d = remember(workspace) { deps() }
        val model = remember(userId) { PersonModel(d, userId, scope, notify) }
        // The people the deactivation's question and the link offer: the active members, read to the end.
        val people = remember(userId) { PeopleModel(d, scope) }
        LaunchedEffect(model) {
            model.start()
            people.start()
            runCatching { d.client.orgApps() }.onSuccess(model::setApps)
        }
        val state by model.state.collectAsStateWithLifecycle()
        val peopleState by people.state.collectAsStateWithLifecycle()
        LaunchedEffect(peopleState.page.value?.hasMore, state.accountsQuestion, state.merge) {
            if ((state.accountsQuestion != null || state.merge != null) && peopleState.page.value?.hasMore == true) people.loadMore()
        }
        PersonScreen(
            state, peopleState.page.value?.rows.orEmpty(), d.offline(),
            PersonActions(
                onBack = { nav.popBackStack() },
                onRetry = model::reload,
                onRename = model::rename,
                onRole = model::setRole,
                onScope = model::setScope,
                onDimension = model::setDimension,
                onHidden = model::setHidden,
                onDeactivate = model::deactivate,
                onDismissQuestion = model::dismissQuestion,
                onReactivate = model::reactivate,
                onStartMerge = model::startMerge,
                onMergeTarget = model::pickMergeTarget,
                onConfirmMerge = { model.confirmMerge { nav.popBackStack() } },
                onCancelMerge = model::cancelMerge,
            ),
        )
    }
}

@Composable
private fun RolesHost(nav: NavController, deps: () -> AdminDeps) {
    val scope = rememberCoroutineScope()
    val d = remember { deps() }
    val model = remember { RolesModel(d, scope) }
    LaunchedEffect(model) { model.start() }
    val state by model.state.collectAsStateWithLifecycle()
    RolesScreen(state, d.offline(), { nav.popBackStack() }, { model.start() }, { nav.navigate(AdminRoute(AdminSection.ROLES.id, it)) }, { nav.navigate(NewRoleRoute) })
}

@Composable
private fun RoleHost(nav: NavController, deps: () -> AdminDeps, roleId: String) {
    val scope = rememberCoroutineScope()
    Noticed { notify ->
        val d = remember { deps() }
        val model = remember(roleId) { RoleModel(d, roleId, scope, notify) }
        LaunchedEffect(model) { model.start() }
        val state by model.state.collectAsStateWithLifecycle()
        RoleScreen(
            state, d.offline(),
            RoleActions(
                onBack = { nav.popBackStack() },
                onRetry = model::start,
                onQuery = model::setQuery,
                onScope = model::setScope,
                onDimension = model::setDimension,
                onRemoveMember = model::removeMember,
                onOpenMember = { nav.navigate(AdminRoute(AdminSection.USERS.id, it)) },
                onDelete = { model.delete { nav.popBackStack() } },
            ),
        )
    }
}

@Composable
private fun OrgHost(nav: NavController, workspace: WorkspaceModel, deps: () -> AdminDeps) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    Noticed { notify ->
        val d = remember(workspace) { deps() }
        val model = remember(workspace) { OrgModel(d, scope, notify) }
        LaunchedEffect(model) { model.start() }
        // Back from New import: its run shows in the list.
        LaunchedEffect(nav.currentBackStackEntry) { model.refreshImports() }
        val state by model.state.collectAsStateWithLifecycle()
        OrgScreen(
            state, d.offline(),
            OrgActions(
                onBack = { nav.popBackStack() },
                onRetry = model::start,
                onEdit = model::edit,
                onSave = model::save,
                onStartExport = model::startExport,
                onDownload = { row ->
                    model.download(row) { link, headers ->
                        deliverArchive(context, workspace.server.origin, d.selfId().orEmpty(), row.id, link, headers)
                    }
                },
                onUndo = model::undo,
                onNewImport = { nav.navigate(NewImportRoute) },
            ),
        )
    }
}

@Composable
private fun UsageHost(nav: NavController, deps: () -> AdminDeps, openPath: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    val d = remember { deps() }
    val model = remember { UsageModel(d, scope) }
    LaunchedEffect(model) { model.start() }
    val state by model.state.collectAsStateWithLifecycle()
    UsageScreen(
        state, d.offline(), System.currentTimeMillis(),
        UsageActions(
            onBack = { nav.popBackStack() },
            onRetry = model::retry,
            onRange = model::setRange,
            onFilters = model::setFilters,
            onLoadMore = model::loadMore,
            onAiModels = { openPath("/settings/ai-models") },
        ),
    )
}

@Composable
private fun SystemHost(nav: NavController, deps: () -> AdminDeps, openUrl: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    Noticed { notify ->
        val d = remember { deps() }
        val model = remember { SystemModel(d, scope, notify) }
        LaunchedEffect(model) { model.start() }
        val state by model.state.collectAsStateWithLifecycle()
        SystemScreen(state, d.offline(), { nav.popBackStack() }, model::start, openUrl, model::setUpdateChecks)
    }
}

@Composable
private fun TemplatesHost(nav: NavController, deps: () -> AdminDeps) {
    val scope = rememberCoroutineScope()
    val d = remember { deps() }
    val model = remember { TemplatesModel(d, scope) }
    LaunchedEffect(model) { model.start() }
    val state by model.state.collectAsStateWithLifecycle()
    val recordTypes by model.recordTypes.collectAsStateWithLifecycle()
    TemplatesScreen(state, d.offline(), { nav.popBackStack() }, { model.start() }, recordTypes) { nav.navigate(AdminRoute(AdminSection.DOCUMENTS.id, it)) }
}

@Composable
private fun TemplateHost(nav: NavController, workspace: WorkspaceModel, deps: () -> AdminDeps, templateId: String, openUrl: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    Noticed { notify ->
        val d = remember(workspace) { deps() }
        val model = remember(templateId) { TemplateModel(d, templateId, scope, notify) }
        LaunchedEffect(model) { model.start() }
        val state by model.state.collectAsStateWithLifecycle()
        TemplateScreen(
            state, d.offline(),
            TemplateActions(
                onBack = { nav.popBackStack() },
                onRetry = { model.start() },
                onPreview = {
                    model.preview { name, bytes ->
                        // The PDF came in the answer: written to this server's file folder (wiped at sign-out), opened in the viewer.
                        val target = AttachmentStore.of(context).target(workspace.server.origin, d.selfId().orEmpty(), "preview-$templateId", name)
                        AttachmentFiles.open(context, target, DownloadedFile(name, "application/pdf", bytes))
                    }
                },
                onArchive = { model.archive { nav.popBackStack() } },
                onOpenWeb = { openUrl(workspace.server.origin + AdminSection.DOCUMENTS.path + "/" + templateId) },
                onEditRule = model::editRule,
                onChangeRule = model::changeRule,
                onSaveRule = model::saveRule,
                onCancelRule = model::cancelRule,
                onRuleEnabled = model::setRuleEnabled,
                onDeleteRule = model::deleteRule,
            ),
        )
    }
}

