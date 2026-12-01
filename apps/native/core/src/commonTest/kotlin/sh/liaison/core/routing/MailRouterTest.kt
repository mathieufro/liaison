// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import sh.liaison.core.server.ServerOrigin

/** Mail links (S18): web paths and attention links, cold and warm, the list under the conversation. */
class MailRouterTest {
    private val current = ServerOrigin.parse("https://acme.liaison.sh")!!
    private val ctx = RouterContext(current)

    private fun opened(link: String): RouteResult.Open = assertIs<RouteResult.Open>(Router.route(link, ctx), link)

    private fun ignored(link: String) = assertEquals(RouteResult.Ignored, Router.route(link, ctx), link)

    @Test
    fun aConversationLinkOpensAboveTheList() {
        val o = opened("https://acme.liaison.sh/mail/conv-1")
        assertEquals(Destination.MailConversation("conv-1"), o.destination)
        assertEquals(listOf(Destination.Mail, Destination.MailConversation("conv-1")), o.backStack)
        assertEquals(listOf<Destination>(Destination.Mail), opened("https://acme.liaison.sh/mail").backStack)
        assertEquals(Destination.MailConversation("conv-2"), opened("liaison://attention/mail/conversation/conv-2").destination)
    }

    @Test
    fun aMailPushOpensWarmAndCold() {
        val push = mapOf("deepLink" to "liaison://attention/mail/conversation/c-4", "server" to "https://acme.liaison.sh")
        val warm = assertIs<RouteResult.Open>(Router.routePush(push, ctx))
        assertEquals(listOf(Destination.Mail, Destination.MailConversation("c-4")), warm.backStack)
        val queue = DeepLinkQueue()
        queue.offer(Router.routePush(mapOf("deepLink" to "liaison://attention/mail/conversation/c-5"), RouterContext(null)))
        assertEquals(listOf<Destination>(Destination.MailConversation("c-5")), queue.pending().map { (it as RouteResult.Open).destination })
    }

    @Test
    fun malformedMailLinksAreRefused() {
        ignored("https://acme.liaison.sh/mail/a/b")
        ignored("https://acme.liaison.sh/mail/..")
        ignored("liaison://attention/mail/conversation/a%2F..")
    }
}
