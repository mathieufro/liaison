// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import io.ktor.client.HttpClient
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsBytes
import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.io.files.Path
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import platform.Foundation.NSData
import platform.Foundation.NSDate
import platform.Foundation.create
import platform.Foundation.timeIntervalSince1970
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.platform.platformHttpEngine
import sh.liaison.core.server.ServerOrigin
import kotlin.coroutines.resume

/**
 * For Swift: the platform half of a frame's host calls ([AppHostChrome]) without suspend
 * functions or JSON values, which Swift cannot implement. Every rule stays in the core: the
 * dispatcher has already checked each argument before any of these runs.
 */
interface SwiftAppHostChrome {
    /** Moves Liaison to [path] (already limited by [FramePaths.navigationTarget]). */
    fun navigate(path: String)

    /** Opens one of this build's tab types; false when it knows none of that name. */
    fun openTab(type: String, entityId: String, label: String): Boolean

    /** Whether a path outside `/<app>` opens one of this app's own tab types. */
    fun ownsTabPath(path: String): Boolean

    fun toast(message: String, variant: String)

    fun setOpenRecord(tabType: String, entityId: String?)

    /**
     * Opens an https page the core allowed (a declared link host, right after a tap in the
     * frame) in an in-app browser (SFSafariViewController): it never leaves Liaison.
     */
    fun openExternal(url: String)

    /** `openConnect` / `openConnectDialog`: the app's settings page, where the host draws every step. */
    fun openAppSettings(app: String)

    /**
     * Shows bytes the host fetched (Quick Look / share sheet). [filename]'s extension is the
     * server's [contentType]'s ([HostFileTypes.fileName]); markup types never get here.
     */
    fun showFile(bytes: NSData, contentType: String, filename: String)

    /**
     * The host's own approval dialog through an [ApprovalConfirmGate]: [answer] gets the
     * fingerprint the person confirmed, or null (cancelled, or a dialog was already open).
     */
    fun confirmApproval(prompt: ApprovalPrompt, answer: (String?) -> Unit)

    fun openRecord(app: String, entity: String, id: String)

    fun openApprovals()

    /** The legacy bridge's `closeTab`. */
    fun closeView()

    // Host API 1.6 (the core has checked and capped every argument before these run).

    /** `tabLabel`: the view's native title (trimmed, 1 to 200 characters). */
    fun setTitle(label: String)

    /**
     * `confirm`: a yes/no dialog the host draws, naming [app]. [answer] gets true only on
     * confirm, false on cancel, when a dialog is already open or when the view closes.
     */
    fun confirm(app: String, message: String, destructive: Boolean, confirmLabel: String?, answer: (Boolean) -> Unit)

    /**
     * A tapped https link to a host [app] does not declare (D31): the same dialog, its message
     * naming [host]. [answer] gets true only on Open.
     */
    fun confirmOpenLink(app: String, host: String, answer: (Boolean) -> Unit)

    /**
     * `openBlob`: bytes the app holds. [contentType] is one a viewer may render
     * ([HostFileTypes.blobType]); [filename] carries its extension; [download] saves or shares
     * the file instead of previewing it.
     */
    fun openBlob(bytes: NSData, contentType: String, filename: String, download: Boolean)

    /**
     * `copyText`, right after a tap in the frame: true when the pasteboard took it. (Not named
     * `copy...`: Objective-C would export that as `doCopyText`.)
     */
    fun putOnPasteboard(text: String): Boolean
}

/** For Swift: what the chrome hears from a frame ([FrameSessionListener]). */
interface SwiftFrameListener {
    fun onReady()

    fun onFirstRender()

    fun onHeight(height: Double)

    /** The view drew nothing (true, after a settle) or drew again (false): [FrameSessionListener.onEmpty]. */
    fun onEmpty(empty: Boolean)

    fun onMissingExport()

    fun onLoadFailed(message: String)

    fun onCloseRequested()

    /** A slot anchor of the frame (an invoicing document's Shipment tab): its contribution as a pushed screen. */
    fun onSlotAnchor(anchor: SlotAnchor)

    /** The record's discussion the frame shows now, or null: the chrome's Discussion action. */
    fun onDiscussionAnchor(anchor: DiscussionAnchor?)
}

/**
 * For Swift stand-ins (UI tests, previews): the kernel half of the typed calls as one callback
 * with JSON text. [call] gets the method name (`listMyApprovals`, `getApproval`, `decide`,
 * `editApproval`, `fileApp`, `listDocumentTemplates`, `printDocuments`) and its arguments as a
 * JSON object, and answers JSON text or an error message. Live builds use [LiaisonAppHostKernel].
 */
interface SwiftAppHostKernelCalls {
    fun call(method: String, argsText: String, answer: (resultText: String?, error: String?) -> Unit)
}

/** Where a link the frame followed may go, decided by the core (never by the platform). */
class SwiftLinkTarget internal constructor(
    /** A Liaison path for the router ([FramePaths.navigationTarget]), or null. */
    val inAppPath: String?,
    /** An https page on a declared host for the system browser ([FramePaths.externalTarget]), or null. */
    val externalUrl: String?,
)

/** A frame's bundle source: from the hash-checked [BundleCache], or given (stand-ins). */
class SwiftBundle internal constructor(internal val load: suspend () -> String)

/**
 * For Swift: one add-on frame on iOS. It holds the core [FrameSession] (gate, dispatch, init,
 * subscriptions, metrics) on the main thread; the web view hands it every post of the host
 * page ([onPageMessage]) and sends the page whatever [post] gives it. No rule lives in Swift.
 */
class SwiftFrameHost(
    app: String,
    externalHosts: List<String>,
    private val serverOrigin: String,
    exportName: String,
    /** The view's props as a JSON object. */
    propsText: String,
    locale: String,
    theme: String?,
    /** The system text size (Dynamic Type as a factor of the default size). */
    fontScale: Double,
    hostOrigin: String,
    path: String,
    /** Org and person as a JSON object, or null. */
    contextText: String?,
    /** The contributions to the app's own slots (`AddOnView.slots`) as a JSON object, or null. */
    slotsText: String?,
    /** This app's record types (`listDocumentTemplates`, `printDocuments`). */
    entities: List<String>,
    bundle: SwiftBundle,
    http: FrameHttpClient,
    kernel: AppHostKernel,
    entityChanges: EntityChangeSource?,
    private val chrome: SwiftAppHostChrome,
    listener: SwiftFrameListener,
    post: (String) -> Unit,
    /** The app's own store on this device (`storage.*`; [SwiftAppHost.storage]), or null: refused as unsupported. */
    storage: AppHostStorage?,
) {
    private val frame = FrameApp(app, externalHosts, serverOrigin) { chrome.ownsTabPath(it) }
    private val session: FrameSession
    private val dispatcher: AppHostDispatcher

    init {
        val props = (SwiftAppHost.parse(propsText) as? JsonObject).orEmpty()
        val context = SwiftAppHost.parse(contextText) as? JsonObject
        val slots = (SwiftAppHost.parse(slotsText) as? JsonObject).orEmpty()
        val init = FrameInit(exportName, props, locale, theme, fontScale, hostOrigin, path, context, JsonObject(slots))
        dispatcher = AppHostDispatcher(frame, FrameCallState(entities, SwiftAppHost::nowMs), http, kernel, ChromeAdapter(chrome), storage)
        session = FrameSession(
            frame, init, bundle.load, dispatcher, entityChanges,
            CoroutineScope(SupervisorJob() + Dispatchers.Main), SwiftAppHost::nowMs, post,
            object : FrameSessionListener {
                override fun onReady() = listener.onReady()
                override fun onFirstRender() = listener.onFirstRender()
                override fun onHeight(height: Double) = listener.onHeight(height)
                override fun onEmpty(empty: Boolean) = listener.onEmpty(empty)
                override fun onMissingExport() = listener.onMissingExport()
                override fun onLoadFailed(message: String) = listener.onLoadFailed(message)
                override fun onCloseRequested() = listener.onCloseRequested()
                override fun onSlotAnchor(anchor: SlotAnchor) = listener.onSlotAnchor(anchor = anchor)
                override fun onDiscussionAnchor(anchor: DiscussionAnchor?) = listener.onDiscussionAnchor(anchor = anchor)
            },
        )
    }

    val metrics: AppHostMetrics get() = session.metrics

    /** The app's theme or Dynamic Type changed: the frame follows at once. */
    fun setAppearance(theme: String?, fontScale: Double) = session.setAppearance(theme, fontScale)

    /** Posts of the host page dropped for [reason] (a [DropReason.wire] name), for the gate and tests. */
    fun dropped(reason: String): Int = metrics.dropped.entries.firstOrNull { it.key.wire == reason }?.value ?: 0

    /** Every dropped post, whatever the reason. */
    fun droppedTotal(): Int = metrics.dropped.values.sum()

    fun onPageMessage(raw: String) = session.onPageMessage(raw)

    fun setPath(path: String) = session.setPath(path)

    fun setLocale(locale: String) = session.setLocale(locale)

    /** The person touched the web view (a real touch, seen by the view, not the page). */
    fun noteUserGesture() = session.noteUserGesture()

    /**
     * A link the frame followed (the web view denied the navigation): an in-app page of this
     * app goes to the router, an https page on a declared host to the system browser, anything
     * else nowhere. [url] is the navigation's URL; [assetOrigin] the container's own origin
     * (a path under it is a Liaison path the frame wrote relative to itself). Like a call, it
     * goes through the gate's budget, and it needs a tap of the person in the last second (a
     * script's `a.click()` is not one).
     */
    fun linkTarget(url: String, assetOrigin: String): SwiftLinkTarget? {
        val inApp = if (url.startsWith("$assetOrigin/")) {
            FramePaths.navigationTarget(frame.app, url.removePrefix(assetOrigin), frame.ownTabPath) ?: return null
        } else {
            null
        }
        val external = if (inApp == null) FramePaths.externalTarget(url, frame.externalHosts, serverOrigin) ?: return null else null
        if (!session.admitLinkFollow()) return null
        return SwiftLinkTarget(inApp, external)
    }

    fun close() = session.close()

    private class ChromeAdapter(private val chrome: SwiftAppHostChrome) : AppHostChrome {
        override fun navigate(path: String) = chrome.navigate(path)

        override fun openTab(type: String, entityId: String, label: String): Boolean = chrome.openTab(type, entityId, label)

        override fun toast(message: String, variant: String) = chrome.toast(message, variant)

        override fun setOpenRecord(tabType: String, entityId: String?) = chrome.setOpenRecord(tabType, entityId)

        override fun openExternal(url: String) = chrome.openExternal(url)

        override suspend fun openConnect(app: String, connectionName: String?, params: Map<String, String>): JsonElement {
            chrome.openAppSettings(app)
            return JsonNull
        }

        override suspend fun openConnectDialog(app: String, connectionName: String?, identifier: String?, fields: List<String>?): JsonElement {
            chrome.openAppSettings(app)
            return JsonNull
        }

        override suspend fun showFile(bytes: ByteArray, contentType: String, filename: String) =
            chrome.showFile(SwiftAppHost.nsData(bytes), contentType, filename)

        override suspend fun confirmApproval(prompt: ApprovalPrompt): String? =
            suspendCancellableCoroutine { cont ->
                chrome.confirmApproval(prompt) { confirmed ->
                    if (cont.isActive) cont.resume(confirmed)
                }
            }

        override fun openRecord(app: String, entity: String, id: String) = chrome.openRecord(app, entity, id)

        override fun openApprovals() = chrome.openApprovals()

        override fun closeView() = chrome.closeView()

        override fun setTitle(label: String) = chrome.setTitle(label)

        override suspend fun confirm(app: String, message: String, destructive: Boolean, confirmLabel: String?): Boolean =
            suspendCancellableCoroutine { cont ->
                chrome.confirm(app, message, destructive, confirmLabel) { confirmed ->
                    if (cont.isActive) cont.resume(confirmed)
                }
            }

        override suspend fun confirmOpenLink(app: String, host: String): Boolean =
            suspendCancellableCoroutine { cont ->
                chrome.confirmOpenLink(app, host) { confirmed ->
                    if (cont.isActive) cont.resume(confirmed)
                }
            }

        override suspend fun openBlob(bytes: ByteArray, contentType: String, filename: String, download: Boolean) =
            chrome.openBlob(SwiftAppHost.nsData(bytes), contentType, filename, download)

        override fun copyText(text: String): Boolean = chrome.putOnPasteboard(text)
    }
}

/** The kernel half of the typed calls over a Swift stand-in ([SwiftAppHostKernelCalls]). */
class CallbackAppHostKernel(private val calls: SwiftAppHostKernelCalls) : AppHostKernel {
    private suspend fun call(method: String, args: JsonObject): JsonElement = suspendCancellableCoroutine { cont ->
        calls.call(method, args.toString()) { text, error ->
            if (!cont.isActive) return@call
            if (error != null) cont.resumeWith(Result.failure(FrameCallException(error)))
            else cont.resume(SwiftAppHost.parse(text) ?: JsonNull)
        }
    }

    override suspend fun listMyApprovals(app: String): List<JsonElement> =
        (call("listMyApprovals", buildJsonObject { put("app", app) }) as? JsonArray).orEmpty()

    override suspend fun getApproval(id: String): HostApproval {
        val row = call("getApproval", buildJsonObject { put("id", id) }) as? JsonObject ?: throw FrameCallException("approval not found")
        fun str(key: String) = (row[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
        return HostApproval(
            id = str("id") ?: id,
            toolName = str("toolName").orEmpty(),
            status = str("status"),
            payloadHash = str("payloadHash"),
            title = str("title"),
            lines = (row["lines"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content }.orEmpty(),
        )
    }

    override suspend fun decide(id: String, approve: Boolean, payloadHash: String?, title: String): JsonElement =
        call("decide", buildJsonObject { put("id", id); put("approve", approve); put("payloadHash", payloadHash); put("title", title) })

    override suspend fun editApproval(id: String, fields: JsonObject): JsonElement =
        call("editApproval", buildJsonObject { put("id", id); put("fields", fields) })

    override suspend fun fileApp(fileId: String): String? =
        (call("fileApp", buildJsonObject { put("fileId", fileId) }) as? JsonPrimitive)?.takeIf { it.isString }?.content

    override suspend fun listDocumentTemplates(app: String, entity: String): JsonElement =
        call("listDocumentTemplates", buildJsonObject { put("app", app); put("entity", entity) })

    override suspend fun printDocuments(app: String, entity: String, id: String, templateIds: List<String>, merge: Boolean): JsonElement =
        call(
            "printDocuments",
            buildJsonObject {
                put("app", app); put("entity", entity); put("id", id); put("merge", merge)
                put("templateIds", buildJsonArray { templateIds.forEach { add(JsonPrimitive(it)) } })
            },
        )
}

/** For Swift: the core objects a frame needs, built with the core's own types. */
object SwiftAppHost {
    internal fun parse(text: String?): JsonElement? = text?.let { runCatching { FrameProtocol.json.parseToJsonElement(it) }.getOrNull() }

    internal fun nowMs(): Long = (NSDate().timeIntervalSince1970 * 1000).toLong()

    @OptIn(ExperimentalForeignApi::class, BetaInteropApi::class)
    internal fun nsData(bytes: ByteArray): NSData =
        if (bytes.isEmpty()) NSData() else bytes.usePinned { NSData.create(bytes = it.addressOf(0), length = bytes.size.toULong()) }

    /** The frame client of [api]'s signed-in session (access token only, the app's own routes). */
    fun httpClient(api: LiaisonApi, userAgent: String): FrameHttpClient = FrameHttpClient(api.server, SessionFrameTokens(api), userAgent)

    /**
     * A frame client with no session (stand-ins and tests): every call is refused before any
     * request ("signed out"), so a stand-in frame never reaches a network.
     */
    fun signedOutHttpClient(origin: String, userAgent: String): FrameHttpClient? {
        val server = ServerOrigin.parse(origin) ?: return null
        return FrameHttpClient(server, SignedOut, userAgent)
    }

    private object SignedOut : FrameTokenSource {
        override suspend fun accessToken(): String? = null

        override suspend fun freshAccessToken(rejected: String): String? = null
    }

    /** The kernel half of the typed calls over [api]'s session (contract routes, never `/api/apps`). */
    fun kernel(api: LiaisonApi): AppHostKernel = LiaisonAppHostKernel(api)

    /** A stand-in kernel ([SwiftAppHostKernelCalls]). */
    fun kernel(calls: SwiftAppHostKernelCalls): AppHostKernel = CallbackAppHostKernel(calls)

    /**
     * The bundle cache of one server: [serverDir] is that server's own folder (purged at
     * sign-out). Bundles are fetched by their token URL on [server] only, with no header of the
     * session (the token in the URL is the grant).
     */
    fun bundleCache(server: ServerOrigin, serverDir: String): BundleCache {
        val http = HttpClient(platformHttpEngine()) {
            expectSuccess = false
            followRedirects = false
        }
        return BundleCache(Path(serverDir), { url -> fetchBundle(http, server, url) }, ::nowMs)
    }

    private suspend fun fetchBundle(http: HttpClient, server: ServerOrigin, url: String): ByteArray {
        val absolute = bundleUrl(server.origin, url) ?: throw FrameCallException("bundle: not a URL of this server")
        val response = http.get(absolute)
        if (response.status.value != 200) throw FrameCallException("bundle: HTTP ${response.status.value}")
        return response.bodyAsBytes()
    }

    /** [url] (a manifest's `uiBundleUrl`, relative or absolute) on [origin], or null when it points elsewhere. */
    fun bundleUrl(origin: String, url: String): String? = when {
        url.startsWith("/") && !url.startsWith("//") && !url.contains('\\') -> origin + url
        url.startsWith("$origin/") -> url
        else -> null
    }

    /**
     * The bundle of [app] at [version] through [cache], checked on every read against
     * [expectedSha256] (the add-on list's `uiBundleSha256`; null when the server declares none).
     */
    fun cachedBundle(cache: BundleCache, app: String, version: String, url: String, expectedSha256: String?): SwiftBundle =
        SwiftBundle { cache.source(app, version, url, expectedSha256) }

    /** The host's approval dialog rules ([ApprovalConfirmGate]) on the device's clock. */
    fun approvalGate(): ApprovalConfirmGate = ApprovalConfirmGate(::nowMs)

    /** The add-on bundles' folder of [origin] under [root] ([bundleCache]'s `serverDir`). */
    fun bundleServerDir(root: String, origin: String): String = BundleCache.serverDir(root, origin).toString()

    /** Sign-out of [origin]: its add-on bundles go. */
    fun purgeBundles(root: String, origin: String) = BundleCache.purgeServer(root, origin)

    /** Server switch: every other server's add-on bundles go. */
    fun keepBundlesOnly(root: String, origin: String?) = BundleCache.keepOnly(root, origin)

    /**
     * The add-ons' own stores of one person in one org of [origin], under [root] (host API 1.6
     * `storage`; [AppHostStorage]: the web's key rule and 256 KB per app).
     */
    fun storage(root: String, origin: String, orgId: String, userId: String): AppHostStorage = AppHostStorage(root, origin, orgId, userId)

    /** Sign-out of [origin]: every add-on store of that server goes. */
    fun purgeStorage(root: String, origin: String) = AppHostStorage.purgeServer(root, origin)

    /** Server switch: every other server's add-on stores go. */
    fun keepStorageOnly(root: String, origin: String?) = AppHostStorage.keepOnly(root, origin)

    /** A bundle given as source (stand-ins and tests). */
    fun inlineBundle(source: String): SwiftBundle = SwiftBundle { source }

    /** A bundle whose load fails with [message] (the chrome's error view in stand-ins). */
    fun failingBundle(message: String): SwiftBundle = SwiftBundle { throw FrameCallException(message) }
}
