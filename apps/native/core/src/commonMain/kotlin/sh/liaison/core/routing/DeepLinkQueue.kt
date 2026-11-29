// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

/**
 * Holds what links and push taps asked for until the app can navigate (port of
 * `createDeepLinkQueue`, apps/mobile/src/deep-link.ts). The OS hands the app a link as
 * part of LAUNCHING it (cold start), before any screen exists: a result delivered into
 * nothing would drop exactly the push tap the user made, so results wait here until
 * [markAppReady], in order, and each is delivered exactly once. [RouteResult.Ignored]
 * is never queued.
 */
class DeepLinkQueue(navigator: (RouteResult) -> Unit = {}) {
    private var navigate: (RouteResult) -> Unit = navigator
    private var ready = false
    private val waiting = ArrayList<RouteResult>()

    /** A routed link or push tap ([Router.route], [Router.routePush]). */
    fun offer(result: RouteResult) {
        if (result is RouteResult.Ignored) return
        if (!ready) {
            waiting.add(result)
            return
        }
        navigate(result)
    }

    /** Replaces the navigator; called at launch, before [markAppReady]. */
    fun registerNavigator(next: (RouteResult) -> Unit) {
        navigate = next
    }

    /** The app can navigate now: delivers whatever arrived before, once. */
    fun markAppReady() {
        ready = true
        // Taken out before delivery, so a navigator that re-enters never sees one twice.
        val flush = waiting.toList()
        waiting.clear()
        flush.forEach { navigate(it) }
    }

    /** Results waiting for the app (tests, diagnostics). */
    fun pending(): List<RouteResult> = waiting.toList()
}
