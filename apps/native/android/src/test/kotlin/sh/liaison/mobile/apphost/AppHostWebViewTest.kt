// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import android.net.Uri
import android.webkit.PermissionRequest
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The Android container's half of the 4.7.2 guard: who reaches native (rule 1), what loads and
 * where it may go (rules 4, 5), and isolation (rule 6). The core proves the call rules.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class AppHostWebViewTest {
    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()

    private class Events : AppHostWebEvents {
        val refused = mutableListOf<String>()
        var gone = false
        override fun onHostMessage(text: String) {}
        override fun onRendererGone() { gone = true }
        override fun onRefused(url: String) { refused += url }
    }

    private fun request(url: String, mainFrame: Boolean, method: String = "GET") = object : WebResourceRequest {
        override fun getUrl(): Uri = Uri.parse(url)
        override fun isForMainFrame() = mainFrame
        override fun isRedirect() = false
        override fun hasGesture() = false
        override fun getMethod() = method
        override fun getRequestHeaders(): Map<String, String> = emptyMap()
    }

    @Test
    fun onlyTheMainFrameOfTheAssetOriginReachesNative() {
        assertTrue(AppHostBridge.accepts("https://appassets.androidplatform.net", isMainFrame = true))
        assertFalse("a nested frame's post", AppHostBridge.accepts("https://appassets.androidplatform.net", isMainFrame = false))
        assertFalse("the sandboxed frame (opaque origin)", AppHostBridge.accepts("null", isMainFrame = false))
        assertFalse(AppHostBridge.accepts("https://evil.example", isMainFrame = true))
        assertFalse(AppHostBridge.accepts("http://appassets.androidplatform.net", isMainFrame = true))
    }

    @Test
    fun theViewLoadsItsOwnThreeFilesAndNothingElse() {
        val o = AppHostWebView.ORIGIN
        assertEquals("app-host.html", AppHostAssets.assetFor("$o/apphost/app-host.html", "GET", true))
        assertEquals("app-host.js", AppHostAssets.assetFor("$o/apphost/app-host.js", "GET", false))
        assertEquals("app-frame.html", AppHostAssets.assetFor("$o/apphost/app-frame.html", "GET", false))
        for ((url, main) in listOf(
            "$o/apphost/app-host.html" to false, // the frame navigating itself to the host page
            "$o/apphost/app-frame.html" to true, // the frame document as the top page
            "$o/apphost/other.html" to true,
            "$o/apphost/app-host.html?x=1" to true,
            "$o/apphost/../apphost/app-host.html" to true,
            "https://evil.example/apphost/app-host.html" to true,
            "http://appassets.androidplatform.net/apphost/app-host.html" to true,
            "https://appassets.androidplatform.net:8443/apphost/app-host.html" to true,
            "https://liaison.example.com/api/auth/refresh" to false,
            "file:///android_asset/apphost/app-host.html" to true,
        )) {
            assertNull(url, AppHostAssets.assetFor(url, "GET", main))
        }
        assertNull(AppHostAssets.assetFor("$o/apphost/app-host.html", "POST", true))
    }

    @Test
    fun everyOtherRequestIsRefusedAndEveryNavigationDenied() {
        val events = Events()
        val client = AppHostWebViewClient(context.assets, events)
        val view = WebView(context)
        val outside = client.shouldInterceptRequest(view, request("https://evil.example/pixel.png", false))
        assertEquals(403, outside.statusCode)
        assertEquals(0, outside.data.available())
        for (url in listOf("https://evil.example", "${AppHostWebView.ORIGIN}/apphost/app-host.html", "intent://x", "javascript:alert(1)")) {
            assertTrue(url, client.shouldOverrideUrlLoading(view, request(url, true)))
        }
        assertEquals(5, events.refused.size)
    }

    @Test
    fun theStrictestSettings() {
        val view = AppHostWebView.create(context)
        val s = view.settings
        assertTrue(s.javaScriptEnabled)
        assertFalse(s.javaScriptCanOpenWindowsAutomatically)
        assertFalse(s.supportMultipleWindows())
        assertFalse(s.allowFileAccess)
        assertFalse(s.allowContentAccess)
        assertFalse(s.domStorageEnabled)
        @Suppress("DEPRECATION")
        assertFalse(s.databaseEnabled)
        assertTrue(s.mediaPlaybackRequiresUserGesture)
        assertEquals(WebSettings.MIXED_CONTENT_NEVER_ALLOW, s.mixedContentMode)
        assertEquals(WebSettings.LOAD_NO_CACHE, s.cacheMode)
        view.destroy()
    }

    /**
     * A view made with the web view's defaults (a pool's plain `WebView(context)`) gets the
     * container's settings when it is attached, before the host page loads: with the defaults
     * JavaScript is off, the host page never runs and no frame ever says `ready`.
     */
    @Test
    fun attachGivesAPlainViewTheContainerSettings() {
        val view = WebView(context)
        assertFalse("the web view's default", view.settings.javaScriptEnabled)
        // Robolectric has no web message listener: the bridge step may throw after the settings.
        runCatching { AppHostWebView.attach(view, Events()) }
        val s = view.settings
        assertTrue(s.javaScriptEnabled)
        assertFalse(s.allowFileAccess)
        assertFalse(s.allowContentAccess)
        assertFalse(s.domStorageEnabled)
        assertFalse(s.javaScriptCanOpenWindowsAutomatically)
        assertEquals(WebSettings.MIXED_CONTENT_NEVER_ALLOW, s.mixedContentMode)
        view.destroy()
    }

    @Test
    fun noWindowNoPermissionNoPageDialog() {
        val chrome = AppHostChromeClient(Events())
        val view = WebView(context)
        assertFalse(chrome.onCreateWindow(view, false, true, android.os.Message()))
        var denied = false
        val permission = object : PermissionRequest() {
            override fun getOrigin(): Uri = Uri.parse("https://appassets.androidplatform.net")
            override fun getResources(): Array<String> = arrayOf(RESOURCE_VIDEO_CAPTURE, RESOURCE_AUDIO_CAPTURE)
            override fun grant(resources: Array<String>) = error("never granted")
            override fun deny() { denied = true }
        }
        chrome.onPermissionRequest(permission)
        assertTrue(denied)
        var location: Boolean? = null
        chrome.onGeolocationPermissionsShowPrompt("https://x") { _, allow, _ -> location = allow }
        assertEquals(false, location)
    }

    @Test
    fun aRendererCrashEndsTheFrame() {
        val events = Events()
        assertTrue(AppHostWebViewClient(context.assets, events).onRenderProcessGone(WebView(context), object : android.webkit.RenderProcessGoneDetail() {
            override fun didCrash() = true
            override fun rendererPriorityAtExit() = 0
        }))
        assertTrue(events.gone)
    }

    @Test
    fun aViewServesOneFrameAndIsDestroyedNeverReused() {
        val made = mutableListOf<WebView>()
        val posted = mutableListOf<Runnable>()
        val pool = WebViewPool({ WebView(context).also { made += it } }, { posted += it })
        pool.prewarm()
        assertEquals(2, pool.size)
        val first = pool.acquire()
        assertEquals(1, pool.size)
        posted.forEach { it.run() }
        assertEquals(2, pool.size)
        pool.release(first)
        val second = pool.acquire()
        assertTrue("a released view never comes back", second !== first)
        pool.onTrimMemory(android.content.ComponentCallbacks2.TRIM_MEMORY_BACKGROUND)
        assertEquals(0, pool.size)
        assertEquals(3, made.size)
    }

    @Test
    fun aViewMadeAheadDrawsOnItsScreenSoASelectCanOpenItsList() {
        // P8-F94: views made on the application context could not open a <select>'s list (a window).
        val pool = WebViewPool({ WebView(android.content.MutableContextWrapper(context)) }, { })
        pool.prewarm()
        val screen = org.robolectric.Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
        val view = pool.acquire(screen)
        val wrapper = view.context as android.content.MutableContextWrapper
        assertTrue("the handed-out view is on the activity", wrapper.baseContext === screen)
        pool.release(view)
        assertTrue("a released view lets the activity go", wrapper.baseContext === context.applicationContext)
    }

    @Test
    fun thePoolFillsAtTheFirstIdleMomentOnceAndNotAfterADrain() {
        val looper = org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper())
        val pool = WebViewPool({ WebView(context) }, { it.run() })
        pool.prewarmWhenIdle(android.os.Looper.getMainLooper().queue)
        assertEquals("nothing made before the thread is idle", 0, pool.size)
        looper.idle()
        assertEquals(2, pool.size)
        pool.acquire()
        assertEquals("refilled after a hand-out", 2, pool.size)

        val drained = WebViewPool({ WebView(context) }, { it.run() })
        drained.prewarmWhenIdle(android.os.Looper.getMainLooper().queue)
        drained.drain()
        looper.idle()
        assertEquals("a drain before the idle moment keeps it empty", 0, drained.size)
    }
}
