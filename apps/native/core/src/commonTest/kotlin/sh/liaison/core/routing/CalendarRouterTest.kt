// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import sh.liaison.core.calendar.CalendarPoint
import sh.liaison.core.calendar.EventLink
import sh.liaison.core.server.ServerOrigin

/**
 * Event links (S18): a universal link, an attention link and a push, cold and warm, each
 * opening the event with the calendar underneath so back returns to it; one occurrence of a
 * series keeps its original start in the id.
 */
class CalendarRouterTest {
    private val current = ServerOrigin.parse("https://acme.liaison.sh")!!
    private val ctx = RouterContext(current)

    private fun opened(link: String): RouteResult.Open = assertIs<RouteResult.Open>(Router.route(link, ctx), link)

    private fun ignored(link: String) = assertEquals(RouteResult.Ignored, Router.route(link, ctx), link)

    @Test
    fun anEventLinkOpensTheEventAboveTheCalendar() {
        val o = opened("https://acme.liaison.sh/calendar/event/ev-1")
        assertEquals(Destination.CalendarEvent("ev-1"), o.destination)
        assertEquals(listOf(Destination.Calendar, Destination.CalendarEvent("ev-1")), o.backStack)
        assertEquals(listOf(Destination.Calendar), opened("https://acme.liaison.sh/calendar").backStack)
        assertEquals(Destination.CalendarEvent("ev-2"), opened("liaison://attention/calendar/event/ev-2").destination)
    }

    @Test
    fun anOccurrenceLinkKeepsItsStart() {
        val o = opened("https://acme.liaison.sh/calendar/event/s1~20260329T080000Z")
        val id = assertIs<Destination.CalendarEvent>(o.destination).eventId
        assertEquals("s1" to CalendarPoint(dateTime = "2026-03-29T08:00:00.000Z"), EventLink.parse(id))
        assertEquals("s2" to CalendarPoint(date = "2026-11-16"), EventLink.parse(assertIs<Destination.CalendarEvent>(opened("https://acme.liaison.sh/calendar/event/s2~20261116").destination).eventId))
        assertEquals("s1~20260329T080000Z", EventLink.idOf("s1", CalendarPoint(dateTime = "2026-03-29T10:00:00+02:00")))
    }

    @Test
    fun anEventPushOpensWarmAndCold() {
        val push = mapOf("deepLink" to "liaison://attention/calendar/event/ev-4", "server" to "https://acme.liaison.sh")
        val warm = assertIs<RouteResult.Open>(Router.routePush(push, ctx))
        assertEquals(listOf(Destination.Calendar, Destination.CalendarEvent("ev-4")), warm.backStack)
        val queue = DeepLinkQueue()
        queue.offer(Router.routePush(mapOf("deepLink" to "liaison://attention/calendar/event/ev-5"), RouterContext(null)))
        assertEquals(listOf<Destination>(Destination.CalendarEvent("ev-5")), queue.pending().map { (it as RouteResult.Open).destination })
    }

    @Test
    fun malformedEventLinksAreRefused() {
        ignored("https://acme.liaison.sh/calendar/event/../settings")
        ignored("https://acme.liaison.sh/calendar/event")
        ignored("https://acme.liaison.sh/calendar/event/a/b")
        ignored("https://acme.liaison.sh/calendar/event/a~bad")
        ignored("https://acme.liaison.sh/calendar/week")
        ignored("liaison://attention/calendar/event/a%2F..")
    }
}
