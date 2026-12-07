// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.tickets

import io.ktor.http.HttpStatusCode
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import sh.liaison.core.cache.AndroidCacheDriverFactory
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.tickets.TicketChange
import sh.liaison.core.tickets.Ticket
import sh.liaison.core.tickets.TicketDetail
import sh.liaison.core.tickets.TicketMessage
import sh.liaison.core.tickets.TicketMessagePage
import sh.liaison.core.tickets.TicketQuery
import sh.liaison.core.tickets.TicketsClient
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.eventually
import sh.liaison.mobile.R
import sh.liaison.mobile.json
import sh.liaison.mobile.signInWithPassword

/** The tickets screens with the device cache on: what is kept, and what is forgotten. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class TicketsCacheTest {
    private val context = RuntimeEnvironment.getApplication()
    private val dbName = "tickets-cache-${UUID.randomUUID()}.db"
    private val cache = LiaisonCache(AndroidCacheDriverFactory(context, dbName).create())
    private val w = TestWorld()

    @After
    fun tearDown() {
        w.close()
        context.noBackupFilesDir.resolve(dbName).delete()
    }

    private fun setUp(): Pair<TicketsClient, TicketsCache> {
        w.signInWithPassword()
        val connection = w.app.workspace.value!!.connection
        return TicketsClient(connection.api) to TicketsCache(cache, { connection.sessionScope.value }, Dispatchers.Unconfined)
    }

    @Test
    fun aSearchIsNeverKeptOnTheDevice() {
        w.server.routes["/api/app-tools/tickets/search"] = { _ ->
            json("""{"data":{"items":[{"id":"1","handle":"ACME-T-1","subject":"Refund","status":"open","priority":"normal","readByRecent":[]}],"nextCursor":null,"totalCount":1}}""")
        }
        val (client, tc) = setUp()
        val model = TicketsModel(client, w.scope, { false }, tc, searchDebounceMs = 0)
        w.onModel { model.type("refund") }
        eventually(message = "found") { model.state.value.rows?.size == 1 }
        Thread.sleep(200)
        val scope = tc.scope()!!
        assertTrue(cache.entityList(scope, TicketsModel.KIND, TicketQuery(text = "refund").cacheKey, Ticket.serializer()).value.isEmpty())
    }

    @Test
    fun aTicketNoLongerReadableIsNotShownFromTheCacheAndIsForgotten() {
        w.server.fail("/api/app-tools/tickets/get", HttpStatusCode.Forbidden, "forbidden")
        val (client, tc) = setUp()
        val scope = tc.scope()!!
        val cached = TicketDetail(
            ticket = Ticket(id = "t1", handle = "ACME-T-1", subject = "Secret", status = "open", priority = "normal"),
            messages = TicketMessagePage(items = listOf(TicketMessage(id = "m1", textBody = "Private"))),
        )
        cache.putEntity(scope, TicketModel.DETAIL_KIND, "t1", cached, TicketDetail.serializer())
        val model = TicketModel("t1", client, w.scope, { false }, cache = tc)
        w.onModel { model.open() }
        eventually(message = "gone") { model.state.value.gone }
        assertNull("the cached conversation is not shown", model.state.value.ticket)
        assertTrue(model.state.value.messages.isEmpty())
        eventually(message = "forgotten") { cache.entity(scope, TicketModel.DETAIL_KIND, "t1", TicketDetail.serializer()) == null }
        assertEquals(false, model.state.value.failed)
    }

    private fun detailJson(vararg messages: Pair<String, String>) =
        """{"data":{"ticket":{"id":"t1","handle":"ACME-T-1","subject":"Parcel","status":"open","priority":"normal","unread":false,"readByRecent":[]},""" +
            """"messages":{"items":[${messages.joinToString(",") { (id, text) -> """{"id":"$id","ticketId":"t1","kind":"inbound","textBody":"$text"}""" }}],"nextCursor":null},"composeSignatureText":null}}"""

    @Test
    fun offlineTheCachedTicketShowsAReplyIsRefusedWithItsMessageAndReconnectResyncs() {
        // S17, one pass: read online (the cache keeps it), lose the network, reopen: the cached
        // conversation shows; a reply is refused with the offline line and never sent; back
        // online, the socket's resync refetches and the new message shows.
        var offline = false
        w.server.routes["/api/app-tools/tickets/get"] = { _ -> json(detailJson("m2" to "Still waiting", "m1" to "Where is my parcel?")) }
        val (client, tc) = setUp()
        val scope = tc.scope()!!
        val first = TicketModel("t1", client, w.scope, { offline }, cache = tc)
        w.onModel { first.open() }
        eventually(message = "read online") { first.state.value.messages.size == 2 }
        eventually(message = "kept on the device") { cache.entity(scope, TicketModel.DETAIL_KIND, "t1", TicketDetail.serializer()) != null }

        offline = true
        w.server.unreachable = true
        val reopened = TicketModel("t1", client, w.scope, { offline }, cache = tc)
        w.onModel { reopened.open() }
        eventually(message = "the offline load settles") { !reopened.state.value.loading }
        assertEquals("Parcel", reopened.state.value.ticket?.subject)
        assertEquals(listOf("Where is my parcel?", "Still waiting"), reopened.state.value.messages.map { it.textBody })
        assertFalse("never 'can't be opened' offline", reopened.state.value.gone)

        val before = w.server.seen.size
        w.onModel {
            reopened.setText("It left the warehouse today.")
            reopened.send()
        }
        assertEquals(TicketNotice.OFFLINE, reopened.state.value.composer.error)
        assertEquals("the typed reply stays", "It left the warehouse today.", reopened.state.value.composer.text)
        assertTrue("nothing reached the server", w.server.seen.drop(before).none { it.endsWith("/reply") })
        assertEquals(
            "You are offline. Nothing was changed; try again once you are back online.",
            context.getString(R.string.native_tickets_offlineRefused),
        )

        w.server.routes["/api/app-tools/tickets/get"] = { _ ->
            json(detailJson("m3" to "Thanks, got it", "m2" to "Still waiting", "m1" to "Where is my parcel?"))
        }
        w.server.unreachable = false
        offline = false
        w.onModel { reopened.onChange(TicketChange.of(RealtimeEvent.ResyncRequired)!!) }
        eventually(message = "resynced") { reopened.state.value.messages.lastOrNull()?.textBody == "Thanks, got it" }
        eventually(message = "the cache follows") {
            cache.entity(scope, TicketModel.DETAIL_KIND, "t1", TicketDetail.serializer())?.messages?.items?.size == 3
        }
    }
}
