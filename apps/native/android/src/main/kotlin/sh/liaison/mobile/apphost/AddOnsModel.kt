// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import android.content.Context
import android.content.MutableContextWrapper
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import io.ktor.http.HttpHeaders
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import sh.liaison.core.api.ApiError
import sh.liaison.core.log.TraceId
import sh.liaison.core.apphost.AddOnBundles
import sh.liaison.core.apphost.AddOnDirectory
import sh.liaison.core.apphost.AddOnSlotCard
import sh.liaison.core.apphost.AddOnView
import sh.liaison.core.apphost.BundleCache
import sh.liaison.core.apphost.FrameApp
import sh.liaison.core.apphost.FrameHttpClient
import sh.liaison.core.apphost.FrameInit
import sh.liaison.core.apphost.LiaisonAppHostKernel
import sh.liaison.core.apphost.RealtimeEntityChanges
import sh.liaison.core.apphost.SessionFrameTokens
import sh.liaison.mobile.app.ListState
import sh.liaison.mobile.app.WorkspaceModel

/**
 * The add-ons of one workspace (T6.3): the person's add-on list (D27) as an [AddOnDirectory]
 * (links, detail views, slot cards, the Apps index), and everything a view needs to open in
 * the container: the frame client (access token only), the kernel half of the typed calls,
 * entity changes over the realtime socket, the hash-checked bundle cache and the web view pool.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class AddOnsModel(
    private val workspace: WorkspaceModel,
    private val scope: CoroutineScope,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val api get() = workspace.connection.api
    private val _directory = MutableStateFlow(ListState<AddOnDirectory>())

    /** The directory; `items` holds one element once loaded. */
    val directory: StateFlow<ListState<AddOnDirectory>> = _directory.asStateFlow()

    private var cache: BundleCache? = null
    private var pool: WebViewPool? = null
    private val userAgent: String by lazy { api.nativeHeaders(TraceId.next())[HttpHeaders.UserAgent].orEmpty() }
    private val http: FrameHttpClient by lazy { FrameHttpClient(api.server, SessionFrameTokens(api), userAgent) }
    private val kernel by lazy { LiaisonAppHostKernel(api) }
    private val changes by lazy { RealtimeEntityChanges(workspace.realtime.filterNotNull().flatMapLatest { it.events }, scope) }

    /** The loaded directory, or null. */
    val current: AddOnDirectory? get() = _directory.value.items?.firstOrNull()

    /** Reads the add-on list again (on open; a view whose bundle token is about to expire). */
    fun load() {
        if (inFlight) return
        inFlight = true
        scope.launch {
            _directory.update { it.copy(loading = true, failed = false) }
            try {
                val dir = AddOnDirectory.of(api.listAddonManifests())
                _directory.value = ListState(listOf(dir), loading = false)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _directory.update { it.copy(loading = false, failed = true) }
            } finally {
                inFlight = false
            }
        }
    }

    private var inFlight = false

    /** Loads the list unless it is loaded with bundle tokens good for a while yet. */
    fun ensureLoaded() {
        val dir = current
        if (dir == null || dir.addOns.any { a -> a.bundleUrl?.let { BundleCache.tokenExpiresSoon(it, clock()) } == true }) load()
    }

    /**
     * The cards of [slot]'s contributions for this person (empty when none, or the list failed),
     * labelled through [text] (the app's strings, [catalogString]).
     */
    suspend fun slotCards(slot: String, forTool: String? = null, text: (String) -> String? = { null }): List<AddOnSlotCard> {
        val dir = current ?: return emptyList()
        return try {
            dir.slotCards(api.listSlotPanels(slot, forTool), text)
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            emptyList()
        }
    }

    /** The view pool, made on first use (destroyed views never come back to it). */
    fun pool(context: Context): WebViewPool =
        pool ?: WebViewPool({ WebView(MutableContextWrapper(context.applicationContext)) }, { r -> Handler(Looper.getMainLooper()).post(r) }).also { pool = it }

    /**
     * Fills the pool at the main thread's first idle moment (the signed-in shell calls it once
     * it shows), so the first add-on view does not pay the web view's start, as iOS prewarms
     * when its shell appears. [close] drains what it made.
     */
    fun prewarmWhenIdle(context: Context) = pool(context).prewarmWhenIdle(Looper.getMainLooper().queue)

    /** A controller for [view], answering its frame's calls with [navigation]. */
    fun controller(context: Context, view: AddOnView, appearance: FrameAppearance, locale: String, navigation: AppHostNavigation): AppHostController {
        val dir = current
        val bundles = cache ?: AddOnBundles.cache(api.server, AppHostFiles.bundleRoot(context).path, clock).also { cache = it }
        val profile = workspace.profile.value
        val context0 = profile?.let { p ->
            buildJsonObject {
                put("orgId", p.orgId)
                put("orgName", "")
                put("locale", locale)
                put("user", buildJsonObject { put("id", p.userId); put("name", p.name); put("locale", locale) })
            }
        }
        val app = view.app.name
        return AppHostController(
            context = context,
            frame = FrameApp(app, view.app.externalHosts, api.server.origin) { path -> dir?.ownsTabPath(app, path) == true },
            init = FrameInit(view.exportName, view.props, locale, appearance.theme, appearance.fontScale, AppHostWebView.ORIGIN, view.path, context0, view.slots),
            bundleSource = AddOnBundles.source(bundles, view.app),
            http = http,
            kernel = kernel,
            entityChanges = changes,
            entities = view.app.entities,
            navigation = navigation,
            clock = clock,
            storage = profile?.let { p -> AppHostFiles.storage(context, api.server.origin, p.orgId, p.userId) },
            discussions = sh.liaison.core.apphost.EntityDiscussions(api),
        )
    }

    /** Sign-out: prewarmed views go (bundles go with [AppHostFiles.clearServer]). */
    fun close() {
        pool?.drain()
        pool = null
    }

    internal fun setForTest(dir: AddOnDirectory) {
        _directory.value = ListState(listOf(dir), loading = false)
    }
}
