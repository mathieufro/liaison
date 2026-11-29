// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import kotlin.test.Test
import kotlin.test.assertEquals
import sh.liaison.core.server.ServerOrigin

/** Ports the queue cases of deep-link.test.ts and deep-link-coldstart.test.ts. */
class DeepLinkQueueTest {
    private val ctx = RouterContext(ServerOrigin.parse("https://acme.liaison.sh"))

    private fun routed(link: String) = Router.route(link, ctx)

    private fun destinations(seen: List<RouteResult>) = seen.map { (it as RouteResult.Open).destination }

    @Test
    fun queuesALinkReceivedBeforeReadyAndFlushesItOnceReady() {
        val seen = mutableListOf<RouteResult>()
        val queue = DeepLinkQueue()
        queue.offer(routed("liaison://thread/coldstart1"))
        queue.registerNavigator { seen += it }
        assertEquals(emptyList(), seen)
        assertEquals(listOf(Destination.Thread("coldstart1")), destinations(queue.pending()))
        queue.markAppReady()
        assertEquals(listOf(Destination.Thread("coldstart1")), destinations(seen))
        assertEquals(emptyList(), queue.pending())
    }

    @Test
    fun deliversALinkExactlyOnceNeverTwice() {
        val seen = mutableListOf<RouteResult>()
        val queue = DeepLinkQueue { seen += it }
        queue.offer(routed("liaison://session/coldsession1"))
        queue.markAppReady()
        queue.markAppReady()
        assertEquals(listOf(Destination.Session("coldsession1")), destinations(seen))
    }

    @Test
    fun keepsTheOrderOfSeveralLinksTakenDuringLaunch() {
        val seen = mutableListOf<RouteResult>()
        val queue = DeepLinkQueue { seen += it }
        queue.offer(routed("liaison://thread/first"))
        queue.offer(routed("liaison://thread/second"))
        queue.markAppReady()
        assertEquals(listOf(Destination.Thread("first"), Destination.Thread("second")), destinations(seen))
    }

    @Test
    fun navigatesStraightAwayOnceTheAppIsReady() {
        val seen = mutableListOf<RouteResult>()
        val queue = DeepLinkQueue { seen += it }
        queue.markAppReady()
        queue.offer(routed("liaison://thread/one"))
        queue.offer(routed("liaison://thread/two"))
        assertEquals(listOf(Destination.Thread("one"), Destination.Thread("two")), destinations(seen))
    }

    @Test
    fun dropsALinkItCannotValidateRatherThanQueueingIt() {
        val seen = mutableListOf<RouteResult>()
        val queue = DeepLinkQueue { seen += it }
        queue.offer(routed("liaison://thread/../settings"))
        queue.offer(routed("https://example.com/threads/x"))
        assertEquals(emptyList(), queue.pending())
        queue.markAppReady()
        assertEquals(emptyList(), seen)
    }

    @Test
    fun queuesAServerConfirmLikeAnyOtherResult() {
        val seen = mutableListOf<RouteResult>()
        val queue = DeepLinkQueue { seen += it }
        queue.offer(routed("liaison://connect?server=https://acme.example.com"))
        queue.markAppReady()
        assertEquals(1, seen.size)
        assertEquals(ServerOrigin.parse("https://acme.example.com"), (seen.single() as RouteResult.ConfirmServerSwitch).target)
    }
}
