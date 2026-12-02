// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.AssetManager
import android.net.Uri
import android.os.Message
import android.view.MotionEvent
import android.view.View
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream

/**
 * The add-on container's web view (P6, App Store 4.7.2 / Play equivalent guard): what it loads,
 * what reaches native, and the settings that keep the hosted app a web page and nothing more.
 *
 * - It loads only its own two assets and the frame document, at [ORIGIN]/apphost/ ([AppHostAssets]);
 *   every other request answers 403 and every navigation is denied (rules 4 and 5).
 * - The one bridge is the origin-scoped web message listener `liaisonHost` ([AppHostBridge]): the
 *   main frame of [ORIGIN] only, never `addJavascriptInterface` (rule 1).
 * - No cookies, no file or content access, no DOM storage or databases (the sandboxed frame has an
 *   opaque origin and no storage anyway), no popups, no geolocation, no device permission (rule 6).
 */
object AppHostWebView {
    /** The web view's own origin for local assets (WebViewAssetLoader's default domain). */
    const val ORIGIN: String = "https://appassets.androidplatform.net"
    const val HOST_PAGE_URL: String = "$ORIGIN/apphost/app-host.html"
    const val BRIDGE_NAME: String = "liaisonHost"

    /** The web view supports the origin-scoped listener; without it the container shows "Update Android System WebView". */
    fun supported(): Boolean = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)

    /** A new web view with the strictest settings, not yet bridged or loaded (the pool makes these ahead). */
    @SuppressLint("SetJavaScriptEnabled")
    fun create(context: Context): WebView = WebView(context).also(::prepare)

    /**
     * The container's settings on [view]. [attach] applies them again before it loads anything,
     * so a view made anywhere (a pool's own factory included) never loads the host page with the
     * web view's defaults: JavaScript off (no `ready`, the frame never starts) and file and
     * content access on.
     */
    fun prepare(view: WebView) {
        configure(view.settings)
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false)
        view.overScrollMode = View.OVER_SCROLL_NEVER
        view.setBackgroundColor(android.graphics.Color.TRANSPARENT)
    }

    /**
     * Gives a fresh view the container's settings, its clients and its bridge, then loads the host page. Answers the sender
     * to the host page. Called once per view: a view serves one frame and is destroyed after.
     */
    @SuppressLint("ClickableViewAccessibility")
    fun attach(view: WebView, events: AppHostWebEvents): (String) -> Unit {
        prepare(view)
        // The person's own taps, as the view sees them (a page's synthetic click is not one):
        // what opening a page outside Liaison needs. The touch still goes to the page.
        view.setOnTouchListener { _, event ->
            if (event.actionMasked == MotionEvent.ACTION_UP) events.onUserGesture()
            false
        }
        view.webViewClient = AppHostWebViewClient(view.context.assets, events)
        view.webChromeClient = AppHostChromeClient(events)
        val send = AppHostBridge.install(view, events::onHostMessage)
        view.loadUrl(HOST_PAGE_URL)
        return send
    }

    /** The settings, separate so a test can read them back. */
    @SuppressLint("SetJavaScriptEnabled")
    fun configure(settings: WebSettings) {
        settings.javaScriptEnabled = true
        settings.javaScriptCanOpenWindowsAutomatically = false
        settings.setSupportMultipleWindows(false)
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.domStorageEnabled = false
        @Suppress("DEPRECATION")
        settings.databaseEnabled = false
        settings.setGeolocationEnabled(false)
        settings.mediaPlaybackRequiresUserGesture = true
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.cacheMode = WebSettings.LOAD_NO_CACHE
        settings.safeBrowsingEnabled = true
        @Suppress("DEPRECATION")
        settings.saveFormData = false
        settings.builtInZoomControls = false
        settings.displayZoomControls = false
    }

    /** Cookies off for every web view of the app (the container never uses one). */
    fun disableCookies() {
        CookieManager.getInstance().setAcceptCookie(false)
    }
}

/** What the container hears from its web view. */
interface AppHostWebEvents {
    /** A post of the host page's main frame (already origin-checked by [AppHostBridge]). */
    fun onHostMessage(text: String)

    /** The renderer died: the view is gone, the container shows its error view. */
    fun onRendererGone()

    /** The frame's own `<input type=file>`: the system picker (user-initiated, browser-equivalent). */
    fun onShowFileChooser(callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams): Boolean = false

    /** A navigation or request the container refused (counted for the parity gate). */
    fun onRefused(url: String) {}

    /** The person lifted a finger on the web view (a real touch, never the page's own events). */
    fun onUserGesture() {}
}

/** Which local asset a request may get, by path and frame (rule 4). */
object AppHostAssets {
    const val HOST_PAGE = "app-host.html"
    const val HOST_SCRIPT = "app-host.js"
    const val FRAME_DOCUMENT = "app-frame.html"

    /** The asset file (under assets/apphost/) a request gets, or null (403). */
    fun assetFor(url: String, method: String, isForMainFrame: Boolean): String? {
        if (!method.equals("GET", ignoreCase = true)) return null
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return null
        if (uri.scheme != "https" || uri.host != Uri.parse(AppHostWebView.ORIGIN).host || uri.port != -1) return null
        if (!uri.query.isNullOrEmpty()) return null
        return when (uri.encodedPath) {
            // The host page is the main frame only; the frame document is only ever the iframe.
            "/apphost/$HOST_PAGE" -> HOST_PAGE.takeIf { isForMainFrame }
            "/apphost/$HOST_SCRIPT" -> HOST_SCRIPT.takeIf { !isForMainFrame }
            "/apphost/$FRAME_DOCUMENT" -> FRAME_DOCUMENT.takeIf { !isForMainFrame }
            else -> null
        }
    }

    fun mimeOf(asset: String): String = if (asset.endsWith(".js")) "text/javascript" else "text/html"

    fun respond(assets: AssetManager, request: WebResourceRequest): WebResourceResponse {
        val asset = assetFor(request.url.toString(), request.method, request.isForMainFrame) ?: return refused()
        val bytes = runCatching { assets.open("apphost/$asset").use { it.readBytes() } }.getOrNull() ?: return refused(404)
        return WebResourceResponse(mimeOf(asset), "utf-8", 200, "OK", HEADERS, ByteArrayInputStream(bytes))
    }

    fun refused(status: Int = 403): WebResourceResponse =
        WebResourceResponse("text/plain", "utf-8", status, if (status == 404) "Not Found" else "Forbidden", HEADERS, ByteArrayInputStream(ByteArray(0)))

    private val HEADERS = mapOf(
        "Cache-Control" to "no-store",
        "X-Content-Type-Options" to "nosniff",
        "Referrer-Policy" to "no-referrer",
    )
}

/** Denies every navigation and serves only [AppHostAssets]. */
class AppHostWebViewClient(private val assets: AssetManager, private val events: AppHostWebEvents) : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        events.onRefused(request.url.toString())
        return true
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
        val response = AppHostAssets.respond(assets, request)
        if (response.statusCode != 200) events.onRefused(request.url.toString())
        return response
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        events.onRendererGone()
        return true
    }
}

/** No window, no permission, no dialog of the page's own (the host draws its dialogs). */
class AppHostChromeClient(private val events: AppHostWebEvents) : WebChromeClient() {
    override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean = false

    override fun onPermissionRequest(request: PermissionRequest) = request.deny()

    override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) =
        callback.invoke(origin, false, false)

    override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult): Boolean {
        result.cancel()
        return true
    }

    override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean {
        result.cancel()
        return true
    }

    override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String?, result: JsPromptResult): Boolean {
        result.cancel()
        return true
    }

    override fun onJsBeforeUnload(view: WebView, url: String, message: String, result: JsResult): Boolean {
        result.confirm()
        return true
    }

    override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean =
        events.onShowFileChooser(callback, params)
}

/**
 * The only way from a web page to native (rule 1): `WebViewCompat.addWebMessageListener` for
 * [AppHostWebView.ORIGIN], which the web view injects into frames of that origin only (the
 * sandboxed frame's origin is opaque, so it never gets `liaisonHost`), and which native checks
 * again per post: main frame, that origin.
 */
object AppHostBridge {
    fun accepts(sourceOrigin: String, isMainFrame: Boolean): Boolean = isMainFrame && sourceOrigin == AppHostWebView.ORIGIN

    /** Installs the listener; the answer sends text to the host page (after its first post). */
    fun install(view: WebView, onMessage: (String) -> Unit): (String) -> Unit {
        var reply: androidx.webkit.JavaScriptReplyProxy? = null
        WebViewCompat.addWebMessageListener(view, AppHostWebView.BRIDGE_NAME, setOf(AppHostWebView.ORIGIN)) { _, message, sourceOrigin, isMainFrame, replyProxy ->
            if (!accepts(sourceOrigin.toString().trimEnd('/'), isMainFrame)) return@addWebMessageListener
            reply = replyProxy
            message.data?.let(onMessage)
        }
        return { text -> reply?.postMessage(text) }
    }
}
