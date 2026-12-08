// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import android.content.ComponentCallbacks2
import android.content.Context
import android.content.MutableContextWrapper
import android.os.MessageQueue
import android.webkit.WebView

/**
 * Two web views made ahead of time (after the first idle moment past sign-in), so an add-on view
 * opens without paying the web view's start. A view is handed out once and destroyed when its
 * view closes: never put back, never reused for another app (4.7.2 guard, rule 6). The pool is
 * refilled after each hand-out and emptied when the system asks for memory.
 */
class WebViewPool(
    private val make: () -> WebView,
    private val post: (Runnable) -> Unit,
    val capacity: Int = 2,
) {
    private val ready = ArrayDeque<WebView>()
    private var started = false

    /** Fills the pool (idempotent). */
    fun prewarm() {
        started = true
        while (ready.size < capacity) ready.addLast(make())
    }

    val size: Int get() = ready.size

    private var idleQueued = false
    private var drained = false

    /**
     * Fills the pool at [queue]'s next idle moment, once (the signed-in shell asks for it); a
     * pool drained meanwhile (sign-out, memory) stays empty.
     */
    fun prewarmWhenIdle(queue: MessageQueue) {
        if (idleQueued) return
        idleQueued = true
        queue.addIdleHandler {
            if (!drained) prewarm()
            false
        }
    }

    /**
     * A fresh web view: one made ahead, else a new one. The pool refills later. A view made on the
     * application context ahead of time is moved onto [screen] (the activity's): a page's `<select>`
     * opens its list in a window, which the application context cannot show (P8-F94: every select
     * of an add-on view stayed shut on Android).
     */
    fun acquire(screen: Context? = null): WebView {
        val view = ready.removeFirstOrNull() ?: make()
        if (screen != null) (view.context as? MutableContextWrapper)?.baseContext = screen
        if (started) post { prewarm() }
        return view
    }

    /** The view's frame is done: destroyed, whatever it held, and the screen let go. */
    fun release(view: WebView) {
        (view.context as? MutableContextWrapper)?.let { it.baseContext = it.applicationContext }
        view.stopLoading()
        view.loadUrl("about:blank")
        view.removeAllViews()
        view.destroy()
    }

    fun onTrimMemory(level: Int) {
        if (level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) drain()
    }

    /** Every prewarmed view destroyed (sign-out, memory pressure). */
    fun drain() {
        drained = true
        while (ready.isNotEmpty()) release(ready.removeFirst())
        started = false
    }
}
