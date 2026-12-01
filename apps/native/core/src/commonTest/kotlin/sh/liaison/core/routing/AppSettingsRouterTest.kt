// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import sh.liaison.core.server.ServerOrigin

/** App settings links (S18): `/settings/apps/<app>[?section=<id>]`, above Settings, warm and queued. */
class AppSettingsRouterTest {
    private val current = ServerOrigin.parse("https://acme.liaison.sh")!!
    private val ctx = RouterContext(current)

    private fun opened(link: String): RouteResult.Open = assertIs<RouteResult.Open>(Router.route(link, ctx), link)

    private fun ignored(link: String) = assertEquals(RouteResult.Ignored, Router.route(link, ctx), link)

    @Test
    fun anAppSettingsLinkOpensThePageAboveSettings() {
        val o = opened("https://acme.liaison.sh/settings/apps/tickets")
        assertEquals(Destination.AppSettings("tickets"), o.destination)
        assertEquals(listOf(Destination.Settings, Destination.AppSettings("tickets")), o.backStack)
        assertEquals(
            Destination.AppSettings("calendar", "away"),
            opened("https://acme.liaison.sh/settings/apps/calendar?section=away").destination,
        )
    }

    @Test
    fun aSettingsLinkQueuedBeforeTheAppIsReadyIsDelivered() {
        val queue = DeepLinkQueue()
        queue.offer(Router.route("https://acme.liaison.sh/settings/apps/mail?section=providers", ctx))
        assertEquals(
            listOf<Destination>(Destination.AppSettings("mail", "providers")),
            queue.pending().map { (it as RouteResult.Open).destination },
        )
    }

    @Test
    fun malformedSettingsLinksAreRefused() {
        ignored("https://acme.liaison.sh/settings/apps/Tickets")
        ignored("https://acme.liaison.sh/settings/apps/tickets/extra")
        ignored("https://acme.liaison.sh/settings/apps/tickets?section=Bad_Id")
        ignored("https://acme.liaison.sh/settings/apps/tickets?section=a&x=1")
        ignored("https://acme.liaison.sh/settings/apps/tickets?tab=a")
        ignored("https://acme.liaison.sh/settings/apps/..%2Fadmin")
    }
}
