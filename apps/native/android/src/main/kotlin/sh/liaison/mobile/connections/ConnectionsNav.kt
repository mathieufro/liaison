// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.connections

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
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
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.navigation.NavDestination
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import sh.liaison.core.api.ApiError
import sh.liaison.core.connections.CachedRead
import sh.liaison.core.connections.ConnectionsCache
import sh.liaison.core.connections.ConnectionsClient
import sh.liaison.core.connections.ConnectionsSection
import sh.liaison.mobile.R
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.designsystem.Toast
import sh.liaison.mobile.platform.BrowserPages

// Typed routes of the connections and AI screens (all under You).

/** You > Connections and AI: the sections the person's scopes open. */
@Serializable data object ConnectionsIndexRoute

/**
 * One section ([section] a [ConnectionsSection] id), or one of its items ([itemId]: a computer,
 * a connector app, or `mcp:<id>` for an MCP server).
 */
@Serializable data class ConnectionsRoute(val section: String, val itemId: String? = null)

/** Add an MCP server: the person's own ([org] false) or the organization's. */
@Serializable data class McpAddRoute(val org: Boolean)

/** Connect an account of [app]'s [connection]. */
/** [org]: the account's ownership chosen by the page that opened the form (null: the form's default). */
/**
 * Edit credentials: [prefillFrom] is the connected account whose stored settings (never a secret)
 * fill the form, [prefillEmail] the mailbox's address (the settings read never sends the email back).
 */
@Serializable data class ConnectAccountRoute(
    val app: String,
    val connection: String,
    val org: Boolean? = null,
    val prefillFrom: String? = null,
    val prefillEmail: String? = null,
)

fun isConnectionsDestination(d: NavDestination): Boolean =
    d.hasRoute(ConnectionsIndexRoute::class) || d.hasRoute(ConnectionsRoute::class) || d.hasRoute(McpAddRoute::class) || d.hasRoute(ConnectAccountRoute::class)

fun isConnectionsRoute(route: Any?): Boolean = route == ConnectionsIndexRoute || route is ConnectionsRoute || route is McpAddRoute || route is ConnectAccountRoute

/** A read as a screen shows it: the value (fresh or cached), loading, failed (never shown as empty), stale. */
data class Load<T>(val value: T? = null, val loading: Boolean = true, val failed: Problem? = null, val stale: Boolean = false)

/** Why a read did not happen: the screen words each one. */
enum class Problem { OFFLINE, NO_ACCESS, GONE, FAILED }

fun problemOf(e: Throwable): Problem = when (e) {
    is ApiError.Offline -> Problem.OFFLINE
    is ApiError.Http -> when (e.status) {
        401, 403 -> Problem.NO_ACCESS
        404 -> Problem.GONE
        else -> Problem.FAILED
    }
    else -> Problem.FAILED
}

/** Something to tell the person once (a calm toast): a catalog string and its arguments, or the server's words. */
sealed interface Notice {
    data class Text(val res: Int, val args: List<Any> = emptyList()) : Notice

    data class Server(val message: String) : Notice
}

/** What the connections screens need of a workspace: the client, the cache, scopes, the browser, the error sink. */
class ConnectionsDeps(
    val client: ConnectionsClient,
    private val cacheOf: () -> ConnectionsCache?,
    val scopes: suspend () -> List<String>,
    val offline: () -> Boolean,
    val openBrowser: (String) -> Boolean,
    private val onError: (ApiError) -> Unit = {},
) {
    suspend fun <T> cached(read: (ConnectionsCache) -> CachedRead<T>?): CachedRead<T>? =
        withContext(Dispatchers.IO) { cacheOf()?.let { runCatching { read(it) }.getOrNull() } }

    suspend fun store(write: (ConnectionsCache) -> Unit) {
        withContext(Dispatchers.IO) { cacheOf()?.let { runCatching { write(it) } } }
    }

    fun handle(e: Throwable) {
        (e as? ApiError)?.let(onError)
    }

    companion object {
        fun of(workspace: WorkspaceModel, offline: () -> Boolean, context: Context): ConnectionsDeps = ConnectionsDeps(
            ConnectionsClient.forSession(workspace.connection.api),
            cacheOf = {
                val cache = workspace.connection.cache
                val scope = workspace.connection.sessionScope.value
                if (cache != null && scope != null) ConnectionsCache(cache, scope) else null
            },
            scopes = { workspace.connection.api.grantedScopes() },
            offline = offline,
            // The provider's page opens in the system browser (Custom Tabs), never a web view (D15).
            openBrowser = { url -> BrowserPages.open(context.applicationContext, url) },
            onError = workspace::handle,
        )
    }
}

/** Reads [fresh] into [into], showing [cached] first; a failure is never an empty state (checklist 10). */
internal suspend fun <T> loadInto(
    deps: ConnectionsDeps,
    into: MutableStateFlow<Load<T>>,
    cached: (suspend () -> CachedRead<T>?)?,
    store: (suspend (T) -> Unit)?,
    fresh: suspend () -> T,
) {
    val old = cached?.invoke()
    into.update { Load(it.value ?: old?.value, loading = true, stale = old?.stale ?: false) }
    try {
        val v = fresh()
        into.value = Load(v, loading = false)
        store?.invoke(v)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Throwable) {
        deps.handle(e)
        into.update { Load(it.value, loading = false, failed = problemOf(e), stale = it.value != null) }
    }
}

/** Runs a write: refused at once offline (S17), one at a time with [busy]; a failure becomes a notice. */
internal fun CoroutineScope.write(deps: ConnectionsDeps, notify: (Notice) -> Unit, busy: MutableStateFlow<Boolean>? = null, block: suspend () -> Unit) {
    if (deps.offline()) {
        notify(Notice.Text(R.string.native_connections_offlineWrite))
        return
    }
    if (busy?.value == true) return
    busy?.value = true
    launch {
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError.Http) {
            deps.handle(e)
            notify(if (e.status == 403) Notice.Text(R.string.native_connections_noRight) else Notice.Server(e.serverMessage))
        } catch (e: Throwable) {
            deps.handle(e)
            notify(Notice.Text(if (e is ApiError.Offline) R.string.native_connections_offlineWrite else R.string.native_connections_writeFailed))
        } finally {
            busy?.value = false
        }
    }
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

/** Copies [text] (a snippet, a redirect URL: never a secret) to the clipboard. */
internal fun copyText(context: Context, text: String) {
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
    clipboard.setPrimaryClip(ClipData.newPlainText("Liaison", text))
}

/**
 * The connections and AI screens for [workspace]. [openUrl] opens an address in the system
 * browser (Edit on desktop or web); [openSessions] opens the person's sessions.
 */
fun NavGraphBuilder.connectionsGraph(
    nav: NavController,
    workspace: WorkspaceModel,
    offline: () -> Boolean,
    openUrl: (String) -> Unit,
    openSessions: () -> Unit,
    openAppSettings: (String) -> Unit,
) {
    composable<ConnectionsIndexRoute> {
        val context = LocalContext.current
        val d = remember(workspace) { ConnectionsDeps.of(workspace, offline, context) }
        var sections by remember { mutableStateOf(emptyList<ConnectionsSection>()) }
        LaunchedEffect(d) {
            val scopes = runCatching { d.scopes() }.getOrDefault(emptyList())
            sections = ConnectionsSection.visible(scopes, hasConnectorCards = false)
            val cards = runCatching { d.client.connectors() }.getOrNull() ?: d.cached { it.connectors() }?.value.orEmpty()
            sections = ConnectionsSection.visible(scopes, hasConnectorCards = cards.isNotEmpty())
        }
        ConnectionsIndexScreen(sections, offline(), { nav.popBackStack() }) { nav.navigate(ConnectionsRoute(it.id)) }
    }
    composable<McpAddRoute> { e ->
        val route = e.toRoute<McpAddRoute>()
        val context = LocalContext.current
        val scope = rememberCoroutineScope()
        Noticed { notify ->
            val model = remember(workspace) { McpAddModel(ConnectionsDeps.of(workspace, offline, context), route.org, scope, notify) }
            val state by model.state.collectAsStateWithLifecycle()
            val completed by model.completed.collectAsStateWithLifecycle()
            LaunchedEffect(completed) { completed?.let(model::onCompleted) }
            McpAddScreen(
                state, offline(),
                McpAddActions(
                    onBack = { model.abandon(); nav.popBackStack() },
                    onEdit = model::edit,
                    onCheck = model::check,
                    onConnect = model::connect,
                    onCheckSignedIn = model::checkSignedIn,
                    onReopen = model::reopen,
                    onCopy = { copyText(context, it); notify(Notice.Text(R.string.kernel_mcpUi_copied)) },
                    onPolicy = model::setPolicy,
                    onSecret = model::secret,
                    onDone = {
                        model.finish { id ->
                            nav.navigate(ConnectionsRoute(if (route.org) ConnectionsSection.CONNECTORS.id else ConnectionsSection.CONNECTED_TOOLS.id, "mcp:$id")) {
                                popUpTo<McpAddRoute> { inclusive = true }
                            }
                        }
                    },
                ),
            )
        }
    }
    composable<ConnectAccountRoute> { e ->
        val route = e.toRoute<ConnectAccountRoute>()
        val context = LocalContext.current
        val scope = rememberCoroutineScope()
        Noticed { notify ->
            val model = remember(workspace, route) { ConnectFormModel(
                    ConnectionsDeps.of(workspace, offline, context), route.app, route.connection, scope, notify, route.org,
                    prefill = if (route.prefillFrom == null && route.prefillEmail == null) null else {
                        {
                            val stored = route.prefillFrom?.let { sh.liaison.core.mail.MailAccountsClient(workspace.connection.api).credentialSettings(it) }
                            sh.liaison.core.mail.MailAccountsSettings.credentialsPrefill(stored.orEmpty(), route.prefillEmail)
                        }
                    },
                )
            }
            LaunchedEffect(model) { model.start() }
            val state by model.state.collectAsStateWithLifecycle()
            val completed by model.completed.collectAsStateWithLifecycle()
            LaunchedEffect(completed) { completed?.let { model.onCompleted(it) { nav.popBackStack() } } }
            ConnectFormScreen(state, offline(), ConnectFormActions(
                onBack = { nav.popBackStack() },
                onRetry = model::start,
                onEdit = model::edit,
                onSecret = model::secret,
                onSubmit = { model.submit { nav.popBackStack() } },
            ))
        }
    }
    composable<ConnectionsRoute> { e ->
        val route = e.toRoute<ConnectionsRoute>()
        val item = route.itemId
        when (ConnectionsSection.ofId(route.section)) {
            ConnectionsSection.COMPUTERS -> ComputersHost(nav, workspace, offline, item, openSessions)
            ConnectionsSection.CONNECTED_TOOLS ->
                if (item?.startsWith("mcp:") == true) McpServerHost(nav, workspace, offline, item.removePrefix("mcp:"), openUrl)
                else ConnectedToolsHost(nav, workspace, offline)
            ConnectionsSection.CONNECTORS -> when {
                item?.startsWith("mcp:") == true -> McpServerHost(nav, workspace, offline, item.removePrefix("mcp:"), openUrl)
                item != null -> ConnectorHost(nav, workspace, offline, item, openAppSettings)
                else -> ConnectorsHost(nav, workspace, offline)
            }
            ConnectionsSection.AI_MODELS -> AiModelsHost(nav, workspace, offline, openUrl)
            ConnectionsSection.AGENT_BEHAVIOR -> AgentBehaviorHost(nav, workspace, offline)
            null -> ConnectionsIndexScreen(emptyList(), offline(), { nav.popBackStack() }) {}
        }
    }
}
