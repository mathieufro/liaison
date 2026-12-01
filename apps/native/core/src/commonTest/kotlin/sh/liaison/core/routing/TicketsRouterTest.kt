// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import sh.liaison.core.server.ServerOrigin

/**
 * Ticket links (S18): a universal link, a custom-scheme attention link and a push, cold
 * (queued before the app is ready) and warm, each opening the ticket above the inbox so
 * back returns to it.
 */
class TicketsRouterTest {
    private val current = ServerOrigin.parse("https://acme.liaison.sh")!!
    private val ctx = RouterContext(current)

    private fun opened(link: String): RouteResult.Open = assertIs<RouteResult.Open>(Router.route(link, ctx), link)

    private fun ignored(link: String) = assertEquals(RouteResult.Ignored, Router.route(link, ctx), link)

    @Test
    fun aTicketLinkOpensTheTicketAboveTheInbox() {
        val o = opened("https://acme.liaison.sh/tickets/t-123")
        assertEquals(Destination.Ticket("t-123"), o.destination)
        assertEquals(listOf(Destination.TicketsInbox, Destination.Ticket("t-123")), o.backStack)
        assertEquals(listOf(Destination.TicketsInbox), opened("https://acme.liaison.sh/tickets").backStack)
        assertEquals(Destination.Ticket("t-9"), opened("liaison://attention/tickets/ticket/t-9").destination)
    }

    @Test
    fun aTicketPushOpensTheTicketWarmAndCold() {
        val push = mapOf("deepLink" to "liaison://attention/tickets/ticket/t-4", "server" to "https://acme.liaison.sh")
        val warm = assertIs<RouteResult.Open>(Router.routePush(push, ctx))
        assertEquals(listOf(Destination.TicketsInbox, Destination.Ticket("t-4")), warm.backStack)
        // Cold: no server is current yet; the push is kept until the app is ready.
        val queue = DeepLinkQueue()
        queue.offer(Router.routePush(mapOf("deepLink" to "liaison://attention/tickets/ticket/t-5"), RouterContext(null)))
        val delivered = queue.pending().map { (it as RouteResult.Open).destination }
        assertEquals(listOf(Destination.Ticket("t-5")), delivered)
    }

    @Test
    fun aDiscussionFocusStaysAnAttentionItem() {
        assertIs<Destination.AttentionEntity>(opened("liaison://attention/tickets/ticket/t-1?thread=th1&message=m1").destination)
    }

    @Test
    fun malformedTicketLinksAreRefused() {
        ignored("https://acme.liaison.sh/tickets/../settings")
        ignored("https://acme.liaison.sh/tickets/a/b")
        ignored("https://acme.liaison.sh/tickets/a%2F..")
        ignored("https://acme.liaison.sh/tickets?filter=closed")
        ignored("liaison://attention/tickets/ticket/a%2F..")
    }
}
