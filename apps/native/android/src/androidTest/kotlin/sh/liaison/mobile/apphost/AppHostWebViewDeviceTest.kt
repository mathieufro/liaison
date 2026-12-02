// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import android.net.Uri
import android.os.SystemClock
import android.util.Log
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.Collections

/**
 * The container's real web view on a device: the built host page (app-host.html + app-host.js)
 * loads the built frame document (app-frame.html) in its sandboxed iframe, and the frame
 * runtime's first post, `ready`, reaches native through the `liaisonHost` listener. No server:
 * `ready` comes before any bundle. Robolectric has no web view, so this is the one test that
 * runs the three assets together under every container rule (AppHostWebView). The view is a
 * plain `WebView(context)`, as the pool made them: with the web view's defaults (JavaScript off)
 * the host page never ran and no add-on frame ever said `ready` (T6.4 parity gate, 0/62).
 */
@RunWith(AndroidJUnit4::class)
class AppHostWebViewDeviceTest {
    @Test
    fun frameRuntimeSaysReadyThroughTheBridge() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val messages = Collections.synchronizedList(mutableListOf<String>())
        val refused = Collections.synchronizedList(mutableListOf<String>())
        var rendererGone = false
        lateinit var view: WebView
        instrumentation.runOnMainSync {
            WebView.setWebContentsDebuggingEnabled(true)
            // A plain view, as a pool's factory makes it: attach must give it the container's settings.
            view = WebView(context)
            val events = object : AppHostWebEvents {
                override fun onHostMessage(text: String) {
                    messages += text
                }

                override fun onRendererGone() {
                    rendererGone = true
                }

                override fun onRefused(url: String) {
                    refused += url
                }

                override fun onShowFileChooser(callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams) = false
            }
            AppHostWebView.attach(view, events)
        }
        val deadline = SystemClock.uptimeMillis() + 20_000
        while (SystemClock.uptimeMillis() < deadline && messages.none { it.contains("\"kind\":\"ready\"") } && !rendererGone) {
            SystemClock.sleep(100)
        }
        instrumentation.runOnMainSync { view.destroy() }
        val report = "messages=$messages refused=$refused rendererGone=$rendererGone"
        Log.i("AppHostWebViewDeviceTest", report)
        assertTrue(report, messages.any { it.contains("\"kind\":\"ready\"") })
    }
}
