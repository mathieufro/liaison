// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.tickets

import io.ktor.http.HttpStatusCode
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.contract.WsServerFrameEventPayload
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.tickets.InboxCounts
import sh.liaison.core.tickets.TicketChange
import sh.liaison.core.tickets.TicketView
import sh.liaison.core.tickets.TicketsClient
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.eventually
import sh.liaison.mobile.json
import sh.liaison.mobile.signInWithPassword
import sh.liaison.mobile.threads.PickedFile
import sh.liaison.mobile.designsystem.LiaisonHaptics

/** The tickets models against a fake server answering the tickets tool routes with the server's shapes. */
class TicketsModelsTest {
    private val worlds = mutableListOf<TestWorld>()
    private var offline = false

    @After
    fun tearDown() = worlds.forEach { it.close() }

    private fun world(setup: (TestWorld) -> Unit = {}): Pair<TestWorld, TicketsClient> {
        val w = TestWorld().also { worlds += it }
        setup(w)
        w.signInWithPassword()
        return w to TicketsClient(w.app.workspace.value!!.connection.api)
    }

    private val bodies = CopyOnWriteArrayList<Pair<String, String>>()
    private val keys = CopyOnWriteArrayList<String?>()

    private fun TestWorld.tool(name: String, answer: (Map<String, Any?>) -> String) {
        server.routes["/api/app-tools/tickets/$name"] = { req ->
            val body = server.bodyOf(req)
            bodies += name to body
            keys += req.headers["Idempotency-Key"]
            val params = Json.parseToJsonElement(body).jsonObject["params"]?.jsonObject.orEmpty().mapValues { it.value.toString().trim('"') }
            json(answer(params))
        }
    }

    private fun row(id: String, subject: String = "Ticket $id") =
        """{"id":"$id","handle":"ACME-T-$id","subject":"$subject","status":"open","priority":"normal","unread":false,"lastInboundAt":"2026-11-29T09:00:00.000Z","lastMessageAt":"2026-11-29T09:00:00.000Z","readByRecent":[]}"""

    @Test
    fun theInboxFollowsTheCursorToTheEndAndCountsEachChip() {
        val (w, client) = world { w ->
            w.tool("search") { p ->
                when {
                    p["countOnly"] == "true" -> """{"data":{"items":[],"nextCursor":null,"totalCount":${if (p["smartFilter"] == "closed") 4 else 3}}}"""
                    p["cursor"] == "c2" -> """{"data":{"items":[${row("3")}],"nextCursor":null,"totalCount":3}}"""
                    else -> """{"data":{"items":[${row("1")},${row("2")}],"nextCursor":"c2","totalCount":3}}"""
                }
            }
            w.tool("inboxCounts") { """{"data":{"counts":[{"inboxId":"in1","unread":2}],"totalUnread":2}}""" }
            w.tool("inboxes.list") { """{"data":[{"id":"in1","name":"Support","archived_at":null}]}""" }
        }
        val model = TicketsModel(client, w.scope, { offline })
        w.onModel { model.open() }
        eventually(message = "first page") { model.state.value.rows?.size == 2 }
        assertTrue(model.state.value.hasMore)
        w.onModel { model.loadMore() }
        eventually(message = "to the end") { model.state.value.rows?.map { it.id } == listOf("1", "2", "3") && !model.state.value.hasMore }
        eventually(message = "counts") { model.state.value.counts.size == TicketView.CHIPS.size }
        assertEquals(4L, model.state.value.counts[TicketView.CLOSED])
        // Three independent answers: the unread per inbox is asked after the last chip's count
        // and the inboxes by open() on their own, so each one is waited for, not read as soon as
        // the chips are in (on a loaded machine they arrive later and the read saw the defaults).
        eventually(message = "unread per inbox") { model.state.value.unread != InboxCounts() }
        assertEquals(2L, model.state.value.unread.totalUnread)
        eventually(message = "inboxes") { model.state.value.inboxes.isNotEmpty() }
        assertEquals("Support", model.state.value.inboxes.single().name)
    }

    @Test
    fun aFailedLoadIsNeverTheEmptyView() {
        val (w, client) = world { it.server.fail("/api/app-tools/tickets/search", HttpStatusCode.InternalServerError, "boom") }
        val model = TicketsModel(client, w.scope, { offline })
        w.onModel { model.open() }
        eventually(message = "failed") { model.state.value.failed }
        assertNull("no rows means no 'No tickets' state", model.state.value.rows)
    }

    @Test
    fun aSearchWhileTheIndexIsDownSaysSo() {
        val (w, client) = world { it.server.fail("/api/app-tools/tickets/search", HttpStatusCode.ServiceUnavailable, "SEARCH_UNAVAILABLE") }
        val model = TicketsModel(client, w.scope, { offline }, searchDebounceMs = 0)
        w.onModel { model.type("refund") }
        eventually(message = "unavailable") { model.state.value.searchUnavailable }
        assertFalse(model.state.value.failed)
    }

    @Test
    fun aRealtimeChangeRefreshesTheRowsInPlace() {
        var subject = "Before"
        val (w, client) = world { w -> w.tool("search") { p -> if (p["countOnly"] == "true") """{"data":{"items":[],"nextCursor":null,"totalCount":1}}""" else """{"data":{"items":[${row("1", subject)}],"nextCursor":null}}""" } }
        val model = TicketsModel(client, w.scope, { offline })
        w.onModel { model.reload() }
        eventually(message = "loaded") { model.state.value.rows?.single()?.subject == "Before" }
        subject = "After"
        val event = RealtimeEvent.Event(1, WsServerFrameEventPayload(action = "update", app = "tickets", entity = "ticket", entityId = "1"))
        w.onModel { model.onChange(TicketChange.of(event)!!) }
        eventually(message = "patched") { model.state.value.rows?.single()?.subject == "After" }
    }

    @Test
    fun offlineActionsAreRefusedAndNothingIsSent() {
        val (w, client) = world()
        offline = true
        val model = TicketsModel(client, w.scope, { offline })
        w.onModel { model.act("assign|", listOf("1")) { t, id, k -> t.assign(id, null, k) } }
        assertEquals(TicketNotice.OFFLINE, model.state.value.notice)
        assertTrue(w.server.seen.none { it.startsWith("/api/app-tools/") })
        val ticket = TicketModel("t1", client, w.scope, { offline })
        w.onModel {
            ticket.setText("Hello")
            ticket.send()
        }
        assertEquals(TicketNotice.OFFLINE, ticket.state.value.composer.error)
        assertEquals("the typed text stays", "Hello", ticket.state.value.composer.text)
    }

    private fun detail(messages: String = "", unread: Boolean = true) =
        """{"data":{"ticket":{"id":"t1","handle":"ACME-T-1","subject":"Parcel","status":"open","priority":"normal","unread":$unread,"readByRecent":[]},"messages":{"items":[$messages],"nextCursor":null},"composeSignatureText":null}}"""

    @Test
    fun openingMarksReadAndARetriedReplyReusesItsKey() {
        val played = CopyOnWriteArrayList<LiaisonHaptics.Kind>()
        LiaisonHaptics.recorder = { played += it }
        val (w, client) = world { w ->
            w.tool("get") { detail() }
            w.tool("markRead") { """{"data":{"ok":true}}""" }
        }
        val model = TicketModel("t1", client, w.scope, { offline })
        w.onModel { model.open() }
        eventually(message = "read") { w.server.seen.contains("/api/app-tools/tickets/markRead") }
        // The first answer is lost (the server got the send): the retry carries the same key.
        val seenKeys = CopyOnWriteArrayList<String?>()
        w.server.routes["/api/app-tools/tickets/reply"] = { req ->
            seenKeys += req.headers["Idempotency-Key"]
            if (seenKeys.size == 1) throw java.io.IOException("answer lost")
            json("""{"data":{"messageId":"m9"}}""")
        }
        w.onModel {
            model.setText("We are on it")
            model.send()
        }
        eventually(message = "failed send") { model.state.value.composer.error != null }
        assertEquals("the typed text stays", "We are on it", model.state.value.composer.text)
        assertEquals("a failed send buzzes an error", LiaisonHaptics.Kind.ERROR, played.lastOrNull())
        w.onModel { model.send() }
        eventually(message = "sent") { model.state.value.composer.text.isEmpty() && !model.state.value.composer.sending }
        eventually(message = "sent tap") { played.lastOrNull() == LiaisonHaptics.Kind.SENT }
        assertEquals(2, seenKeys.size)
        assertTrue(seenKeys[0] != null && seenKeys[0] == seenKeys[1])
        // A new reply gets a new key.
        w.onModel {
            model.setText("Another")
            model.send()
        }
        eventually(message = "second") { seenKeys.size == 3 }
        assertTrue(seenKeys[2] != seenKeys[0])
        LiaisonHaptics.recorder = null
    }

    @Test
    fun aGatedReplyIsPendingNeverSent() {
        val (w, client) = world { w ->
            w.tool("get") { detail(unread = false) }
            w.tool("reply") { """{"data":{"blocked":{"approvalRequestId":"ap1"}}}""" }
        }
        val model = TicketModel("t1", client, w.scope, { offline })
        w.onModel {
            model.open()
            model.setText("Refund approved")
            model.send()
        }
        eventually(message = "pending") { model.state.value.notice == TicketNotice.PENDING }
        assertTrue(model.state.value.composer.awaitingSecond)
    }

    @Test
    fun aRemovedAttachmentIsNeverSent() {
        val removed = CopyOnWriteArrayList<String>()
        val staging = object : TicketFileStaging {
            override suspend fun session(ticketId: String) = "s1"
            override suspend fun upload(sessionId: String, file: PickedFile, ordinal: Long, onProgress: (Float) -> Unit) = "f-" + file.name
            override suspend fun remove(fileId: String) {
                removed += fileId
            }
        }
        val (w, client) = world { w ->
            w.tool("get") { detail(unread = false) }
            w.tool("addNote") { """{"data":{"messageId":"n1"}}""" }
        }
        val model = TicketModel("t1", client, w.scope, { offline }, staging)
        w.onModel {
            model.setMode(ComposerMode.NOTE)
            model.setText("See the photo")
            model.attach(PickedFile("a.jpg", "image/jpeg", ByteArray(3)))
        }
        eventually(message = "staged") { model.state.value.composer.files.singleOrNull()?.fileId == "f-a.jpg" }
        val local = model.state.value.composer.files.single().localId
        w.onModel { model.removeFile(local) }
        eventually(message = "removed from the session") { removed == listOf("f-a.jpg") }
        w.onModel { model.send() }
        eventually(message = "note sent") { bodies.any { it.first == "addNote" } }
        val sent = Json.parseToJsonElement(bodies.first { it.first == "addNote" }.second).jsonObject["params"]!!.jsonObject
        assertNull("no session rides a note whose files were all removed", sent["attachmentSessionId"])
        assertEquals("See the photo", sent["text"]!!.jsonPrimitive.content)
    }

    @Test
    fun aGoneTicketSaysItCannotBeOpened() {
        val (w, client) = world { it.server.fail("/api/app-tools/tickets/get", HttpStatusCode.NotFound, "not_found") }
        val model = TicketModel("t1", client, w.scope, { offline })
        w.onModel { model.open() }
        eventually(message = "gone") { model.state.value.gone }
        assertFalse(model.state.value.failed)
    }

    @Test
    fun agentDraftsAreFoundByTicket() {
        val drafts = draftsByTicket(emptyList())
        assertTrue(drafts.isEmpty())
    }

    // ---- review batch 1 (TKT-1, 4, 6, 7, 9, 15) ----------------------------------------------

    @Test
    fun aCloseRetriedAfterALostAnswerReusesItsKeyUntilAnswered() {
        val seenKeys = CopyOnWriteArrayList<String?>()
        val (w, client) = world { w -> w.tool("get") { detail(unread = false) } }
        w.server.routes["/api/app-tools/tickets/close"] = { req ->
            seenKeys += req.headers["Idempotency-Key"]
            if (seenKeys.size == 1) throw java.io.IOException("answer lost")
            json("""{"data":{"ok":true}}""")
        }
        val model = TicketModel("t1", client, w.scope, { offline })
        // The sheet closes on the press, so each press is a new call with the same content.
        fun press() = w.onModel { model.act("close:t1|resolved|Thanks") { c, k -> c.close("t1", "resolved", k, "Thanks") } }
        press()
        eventually(message = "failed") { model.state.value.notice == TicketNotice.FAILED && !model.state.value.busy }
        press()
        eventually(message = "closed") { seenKeys.size == 2 && !model.state.value.busy }
        assertTrue(seenKeys[0] != null && seenKeys[0] == seenKeys[1])
        press()
        eventually(message = "third") { seenKeys.size == 3 }
        assertTrue("after an answer, a new close is a new request", seenKeys[2] != seenKeys[0])
    }

    @Test
    fun oneTicketActionAtATime() {
        val gate = java.util.concurrent.CountDownLatch(1)
        val calls = java.util.concurrent.atomic.AtomicInteger()
        val (w, client) = world { w -> w.tool("get") { detail(unread = false) } }
        w.server.routes["/api/app-tools/tickets/deleteNote"] = { _ ->
            calls.incrementAndGet()
            gate.await(5, java.util.concurrent.TimeUnit.SECONDS)
            json("""{"data":{"ok":true}}""")
        }
        val model = TicketModel("t1", client, w.scope, { offline })
        w.onModel { model.act("deleteNote:n1") { c, k -> c.deleteNote("t1", "n1", k) } }
        eventually(message = "running") { calls.get() == 1 }
        val second = w.onModel { model.act("deleteNote:n1") { c, k -> c.deleteNote("t1", "n1", k) } }
        assertNull("a second tap while one runs is ignored", second)
        gate.countDown()
        eventually(message = "done") { !model.state.value.busy }
        assertEquals(1, calls.get())
    }

    private class SlowStaging : TicketFileStaging {
        val sessions = java.util.concurrent.atomic.AtomicInteger()
        val removeGate = java.util.concurrent.CompletableFuture<Boolean>()
        val uploads = CopyOnWriteArrayList<Pair<String, String>>()
        override suspend fun session(ticketId: String) = "s" + sessions.incrementAndGet()
        override suspend fun upload(sessionId: String, file: PickedFile, ordinal: Long, onProgress: (Float) -> Unit): String {
            uploads += sessionId to file.name
            return "f-" + file.name + "-" + sessionId
        }
        override suspend fun remove(fileId: String) {
            val ok = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { removeGate.get(5, java.util.concurrent.TimeUnit.SECONDS) }
            if (!ok) throw java.io.IOException("delete failed")
        }
    }

    private fun stagedTwoRemovedOne(staging: SlowStaging): Pair<TestWorld, TicketModel> {
        val (w, client) = world { w ->
            w.tool("get") { detail(unread = false) }
            w.tool("addNote") { """{"data":{"messageId":"n1"}}""" }
        }
        val model = TicketModel("t1", client, w.scope, { offline }, staging)
        w.onModel {
            model.setMode(ComposerMode.NOTE)
            model.setText("Two photos")
            model.attach(PickedFile("a.jpg", "image/jpeg", ByteArray(3)))
            model.attach(PickedFile("b.jpg", "image/jpeg", ByteArray(3)))
        }
        eventually(message = "staged") { model.state.value.composer.files.size == 2 && model.state.value.composer.files.all { it.fileId != null } }
        val a = model.state.value.composer.files.first { it.name == "a.jpg" }.localId
        w.onModel { model.removeFile(a) }
        return w to model
    }

    @Test
    fun sendWaitsWhileARemovedFileLeavesTheSession() {
        val staging = SlowStaging()
        val (w, model) = stagedTwoRemovedOne(staging)
        eventually(message = "removing") { model.state.value.composer.removing == 1 }
        assertFalse("Send waits for the removal", model.state.value.composer.canSend)
        assertNull(w.onModel { model.send() })
        assertTrue(bodies.none { it.first == "addNote" })
        staging.removeGate.complete(true)
        eventually(message = "removed") { model.state.value.composer.canSend }
        w.onModel { model.send() }
        eventually(message = "sent") { bodies.any { it.first == "addNote" } }
        val sent = Json.parseToJsonElement(bodies.first { it.first == "addNote" }.second).jsonObject["params"]!!.jsonObject
        assertEquals("s1", sent["attachmentSessionId"]!!.jsonPrimitive.content)
    }

    @Test
    fun aFailedRemovalMovesTheKeptFilesToANewSession() {
        val staging = SlowStaging()
        val (w, model) = stagedTwoRemovedOne(staging)
        staging.removeGate.complete(false)
        eventually(message = "restaged") { model.state.value.composer.canSend && staging.uploads.any { it.first == "s2" } }
        assertEquals(listOf("s2" to "b.jpg"), staging.uploads.filter { it.first == "s2" })
        w.onModel { model.send() }
        eventually(message = "sent") { bodies.any { it.first == "addNote" } }
        val sent = Json.parseToJsonElement(bodies.first { it.first == "addNote" }.second).jsonObject["params"]!!.jsonObject
        assertEquals("the old session, which still holds the removed file, is never sent", "s2", sent["attachmentSessionId"]!!.jsonPrimitive.content)
    }

    @Test
    fun aRefreshForAViewLeftMeanwhileIsDropped() {
        val slow = java.util.concurrent.CountDownLatch(1)
        val (w, client) = world { w ->
            w.tool("search") { p ->
                when {
                    p["countOnly"] == "true" -> """{"data":{"items":[],"nextCursor":null,"totalCount":0}}"""
                    p["smartFilter"] == "closed" -> """{"data":{"items":[${row("9", "Closed one")}],"nextCursor":null}}"""
                    p["limit"] == "25" && p["smartFilter"] == "all-open" && slow.count == 0L -> {
                        Thread.sleep(300)
                        """{"data":{"items":[${row("1", "Open one")}],"nextCursor":null}}"""
                    }
                    else -> """{"data":{"items":[${row("1", "Open one")}],"nextCursor":null}}"""
                }
            }
        }
        val model = TicketsModel(client, w.scope, { offline })
        w.onModel { model.reload() }
        eventually(message = "open view") { model.state.value.rows?.single()?.id == "1" }
        slow.countDown()
        val event = RealtimeEvent.Event(1, WsServerFrameEventPayload(action = "update", app = "tickets", entity = "ticket", entityId = "1"))
        w.onModel { model.onChange(TicketChange.of(event)!!) }
        Thread.sleep(TicketsModel.REFRESH_DEBOUNCE_MS + 100)
        w.onModel { model.selectView(TicketView.CLOSED) }
        eventually(message = "closed view") { model.state.value.rows?.singleOrNull()?.id == "9" }
        Thread.sleep(500)
        assertEquals("the old view's refresh never lands under the new chip", listOf("9"), model.state.value.rows?.map { it.id })
    }

    @Test
    fun aRefreshKeepsEveryLoadedRow() {
        val all = (1..150).map { row("$it") }
        val (w, client) = world { w ->
            w.tool("search") { p ->
                if (p["countOnly"] == "true") return@tool """{"data":{"items":[],"nextCursor":null,"totalCount":150}}"""
                val from = (p["cursor"] as String?)?.toIntOrNull() ?: 0
                val limit = (p["limit"] as String).toInt()
                val to = (from + limit).coerceAtMost(all.size)
                val next = if (to < all.size) "\"$to\"" else "null"
                """{"data":{"items":[${all.subList(from, to).joinToString(",")}],"nextCursor":$next}}"""
            }
        }
        val model = TicketsModel(client, w.scope, { offline })
        w.onModel { model.reload() }
        eventually(message = "first") { model.state.value.rows?.size == 25 }
        while (model.state.value.rows!!.size < 150) {
            val n = model.state.value.rows!!.size
            w.onModel { model.loadMore() }
            eventually(message = "page after $n") { model.state.value.rows!!.size > n }
        }
        val event = RealtimeEvent.Event(1, WsServerFrameEventPayload(action = "update", app = "tickets", entity = "ticket", entityId = "3"))
        val before = bodies.size
        w.onModel { model.onChange(TicketChange.of(event)!!) }
        eventually(message = "refreshed") { bodies.drop(before).count { it.first == "search" && !it.second.contains("countOnly") } >= 2 }
        Thread.sleep(200)
        assertEquals(150, model.state.value.rows?.size)
    }

    @Test
    fun aBulkActionTriesEveryTicketAndSaysHowManyFailed() {
        val (w, client) = world { w ->
            w.tool("search") { """{"data":{"items":[],"nextCursor":null,"totalCount":0}}""" }
        }
        w.server.routes["/api/app-tools/tickets/setPriority"] = { req ->
            val body = w.server.bodyOf(req)
            if (body.contains("\"t2\"")) throw java.io.IOException("lost") else json("""{"data":{"ok":true}}""")
        }
        val model = TicketsModel(client, w.scope, { offline })
        w.onModel { model.act("priority|high", listOf("t1", "t2", "t3")) { t, id, k -> t.setPriority(id, "high", k) } }
        eventually(message = "done") { model.state.value.notice != null && !model.state.value.busy }
        assertEquals(TicketNotice.PARTIAL, model.state.value.notice)
        assertEquals(1, model.state.value.failedCount)
        assertTrue(w.server.seen.count { it == "/api/app-tools/tickets/setPriority" } >= 3)
    }

    @Test
    fun theBulkAudienceSetsEachTicket() {
        val (w, client) = world { w ->
            w.tool("setAudience") { """{"data":{"ok":true}}""" }
            w.tool("search") { """{"data":{"items":[],"nextCursor":null,"totalCount":0}}""" }
        }
        val model = TicketsModel(client, w.scope, { offline })
        w.onModel { model.act("audience|b2b", listOf("t1", "t2")) { t, id, k -> t.setAudience(id, "b2b", k) } }
        eventually(message = "set") { bodies.count { it.first == "setAudience" } == 2 && !model.state.value.busy }
        assertTrue(bodies.filter { it.first == "setAudience" }.all { it.second.contains("\"audience\":\"b2b\"") })
    }

    @Test
    fun membersBeyondOnePageAreFoundBySearch() = kotlinx.coroutines.runBlocking {
        val everyone = Members.load(null) { _, limit -> List(limit) { Assignee("u$it", "Person $it") } to 260L }
        assertFalse("260 people, 200 listed: not everyone", everyone.complete)
        assertTrue(everyone.searchable)
        var asked: String? = null
        val found = Members.load(" Zoe ") { q, _ -> asked = q; listOf(Assignee("u250", "Zoe")) to 1L }
        assertEquals("Zoe", asked)
        assertTrue(found.complete)
        assertTrue("a typed search keeps the field", found.searchable)
        val small = Members.load(null) { _, _ -> listOf(Assignee("u1", "Ada")) to 1L }
        assertFalse(small.searchable)
    }
}
