// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.contract.WsServerFrameEventPayload
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.mobile.eventually
import sh.liaison.mobile.json

/** The conversation model against a fake server: what the charter of tab:kernel:thread asks of the data. */
class ConversationModelTest {
    private val w = ThreadWorld()

    @After
    fun tearDown() = w.close()

    private fun event(entity: String, action: String, data: String) =
        RealtimeEvent.Event(1, WsServerFrameEventPayload(action = action, app = "kernel", entity = entity, data = Json.parseToJsonElement(data) as JsonObject, orgId = "o1"))

    private fun started(rootId: String? = null): ConversationModel {
        val m = w.conversation(rootId)
        w.onModel { m.start() }
        eventually(message = "messages") { m.state.value.messages != null }
        return m
    }

    private fun ConversationModel.ids() = state.value.messages.orEmpty().map { it.item.id }

    private fun notices(m: ConversationModel): MutableList<ConversationNotice> {
        val out = CopyOnWriteArrayList<ConversationNotice>()
        w.scope.launch { m.notices.collect { out += it } }
        Thread.sleep(20)
        return out
    }

    @Test
    fun loadsTheMessagesOldestFirstAndTheHeader() {
        val m = started()
        assertEquals(listOf("m1", "m2"), m.ids())
        eventually(message = "header") { m.state.value.header != null }
        assertEquals(ConversationName.Title("Returns"), m.state.value.header!!.name)
        assertTrue(m.state.value.header!!.isChannel)
    }

    @Test
    fun aLoadFailureSaysSoAndRetryLoads() {
        w.server.fail("/api/threads/t1/messages", HttpStatusCode.Forbidden, "forbidden")
        val m = w.conversation()
        w.onModel { m.start() }
        eventually(message = "failed") { m.state.value.failed }
        w.messages(listOf(Fx.messageJson("m1", "Hello")))
        w.onModel { m.retry() }
        eventually(message = "loaded") { m.ids() == listOf("m1") }
        assertFalse(m.state.value.failed)
    }

    @Test
    fun aSendShowsAtOnceAndItsRealtimeEchoNeverMakesASecondRow() {
        val m = started()
        assertTrue(w.onModel { m.send("On my way") })
        assertEquals("optimistic row", 3, m.state.value.messages!!.size)
        eventually(message = "server copy") { m.ids().contains("s1") }
        w.onModel { m.onEvent(event("message", "create", Fx.messageJson("s1", "On my way", author = Fx.ME, at = "2026-11-28T10:00:00Z"))) }
        assertEquals(listOf("m1", "m2", "s1"), m.ids())
        assertTrue(w.posted.single().contains("\"clientSurface\":\"mobile\""))
        // The row kept its local key: the list does not jump when the id changes.
        assertTrue(m.state.value.messages!!.last().localKey!!.startsWith("local-"))
    }

    @Test
    fun anEchoArrivingBeforeTheAnswerStillLeavesOneRow() {
        val gate = CompletableDeferred<Unit>()
        val m = started()
        val inner = w.server.routes["/api/threads/t1/messages"]!!
        w.server.routes["/api/threads/t1/messages"] = { req ->
            if (req.method == HttpMethod.Post) runBlocking { gate.await() }
            inner(this, req)
        }
        w.onModel { m.send("Hi") }
        w.onModel { m.onEvent(event("message", "create", Fx.messageJson("s1", "Hi", author = Fx.ME, at = "2026-11-28T10:00:00Z"))) }
        gate.complete(Unit)
        eventually(message = "settled") { m.state.value.messages!!.none { it.state == SendState.SENDING } }
        assertEquals(listOf("m1", "m2", "s1"), m.ids())
    }

    @Test
    fun theEchoTakesThePendingRowsPlaceWhileTheAnswerIsStillOnItsWay() {
        val gate = CompletableDeferred<Unit>()
        val bodies = CopyOnWriteArrayList<String>()
        val m = started()
        val inner = w.server.routes["/api/threads/t1/messages"]!!
        w.server.routes["/api/threads/t1/messages"] = { req ->
            if (req.method == HttpMethod.Post) {
                bodies += w.server.bodyOf(req)
                runBlocking { gate.await() }
            }
            inner(this, req)
        }
        w.onModel { m.send("Hi") }
        eventually(message = "posted") { bodies.isNotEmpty() }
        val correlationId = Regex("\"correlationId\":\"([^\"]+)\"").find(bodies.single())!!.groupValues[1]
        val echo = Fx.messageJson("s1", "Hi", author = Fx.ME, at = "2026-11-28T10:00:00Z").dropLast(1) + ""","correlationId":"$correlationId"}"""
        w.onModel { m.onEvent(event("message", "create", echo)) }
        // The answer is still held: one row for the message, already the server's, same key.
        assertEquals(listOf("m1", "m2", "s1"), m.ids())
        val row = m.state.value.messages!!.last()
        assertEquals(correlationId, row.localKey)
        assertEquals(SendState.SENT, row.state)
        gate.complete(Unit)
        eventually(message = "answered") { w.posted.isNotEmpty() }
        Thread.sleep(50)
        assertEquals(listOf("m1", "m2", "s1"), m.ids())
        assertEquals(correlationId, m.state.value.messages!!.last().localKey)
    }

    @Test
    fun aLostAnswerIsAskedAgainOnceWithTheSameCorrelationId() {
        val m = started()
        val inner = w.server.routes["/api/threads/t1/messages"]!!
        val bodies = CopyOnWriteArrayList<String>()
        w.server.routes["/api/threads/t1/messages"] = { req ->
            if (req.method == HttpMethod.Post) {
                bodies += w.server.bodyOf(req)
                if (bodies.size == 1) throw java.io.IOException("answer lost")
            }
            inner(this, req)
        }
        w.onModel { m.send("Once only") }
        eventually(timeoutMs = 5_000, message = "retried") { w.posted.isNotEmpty() }
        assertEquals(2, bodies.size)
        assertEquals(corr(bodies[0]), corr(bodies[1]))
        eventually(message = "one row") { m.state.value.messages!!.none { it.state == SendState.SENDING } }
        assertEquals(listOf("m1", "m2", "s1"), m.ids())
    }

    @Test
    fun aResendAfterALostAnswerKeepsItsCorrelationIdAndAnInFlightAnswerIsAskedAgain() {
        val m = started()
        val seen = notices(m)
        val inner = w.server.routes["/api/threads/t1/messages"]!!
        val bodies = CopyOnWriteArrayList<String>()
        w.server.routes["/api/threads/t1/messages"] = { req ->
            if (req.method == HttpMethod.Post) {
                bodies += w.server.bodyOf(req)
                if (bodies.size <= 2) throw java.io.IOException("answer lost")
            }
            if (req.method == HttpMethod.Post && bodies.size == 3) {
                json("""{"error":{"code":"IDEMPOTENT_IN_FLIGHT","message":"still committing"}}""", HttpStatusCode.Conflict)
            } else {
                inner(this, req)
            }
        }
        w.onModel { m.send("Did it go?") }
        eventually(timeoutMs = 5_000, message = "failed") { seen.any { it is ConversationNotice.SendFailed } }
        assertEquals(2, bodies.size)
        // The user sends the same text again: the server can match it to the first try.
        w.onModel { m.send("Did it go?") }
        eventually(timeoutMs = 8_000, message = "sent") { w.posted.isNotEmpty() }
        assertEquals(4, bodies.size)
        assertEquals(1, bodies.map(::corr).toSet().size)
    }

    private fun corr(body: String) = Regex("\"correlationId\":\"([^\"]+)\"").find(body)!!.groupValues[1]

    @Test
    fun aRefusedReactionNeverBringsBackAMessageTheServerDeletedMeanwhile() {
        val gate = CompletableDeferred<Unit>()
        val m = started()
        w.server.routes["/api/threads/t1/messages/m1/reactions"] = {
            runBlocking { gate.await() }
            json("""{"error":{"code":"forbidden","message":"nope"}}""", HttpStatusCode.Forbidden)
        }
        val seen = notices(m)
        w.onModel { m.toggleReaction("m1", "🎉") }
        w.onModel { m.onEvent(event("message", "delete", """{"id":"m1","threadId":"t1","deletedAt":"2026-11-28T09:30:00Z"}""")) }
        gate.complete(Unit)
        eventually(message = "refused") { seen.contains(ConversationNotice.ActionFailed) }
        val first = m.state.value.messages!!.first().item
        assertTrue("still deleted", ChatLogic.isDeleted(first))
        assertNull(first.content)
    }

    @Test
    fun aRefusedEditRollsBackTheTextOnlyKeepingAReactionThatArrived() {
        w.messages(listOf(Fx.messageJson("mine", "Mine", author = Fx.ME, authorName = "Ada Lovelace")))
        val gate = CompletableDeferred<Unit>()
        w.server.routes["/api/threads/t1/messages/mine"] = {
            runBlocking { gate.await() }
            json("""{"error":{"code":"forbidden","message":"nope"}}""", HttpStatusCode.Forbidden)
        }
        val m = started()
        w.onModel { m.saveEdit("mine", "Mine, edited") }
        w.onModel { m.onEvent(event("reaction", "add", """{"threadId":"t1","messageId":"mine","emoji":"👍","userId":"u3","userName":"Tomas"}""")) }
        gate.complete(Unit)
        eventually(message = "text back") { m.state.value.messages!!.single().item.content == "Mine" }
        assertEquals(1L, m.state.value.messages!!.single().item.reactions.single().count)
    }

    @Test
    fun theUsersAgentRepliesCountAsUnreadAndAreNotTheUsersOwn() {
        w.server.ok("/api/threads", """{"data":[${Fx.threadJson("t1", "Returns", unread = 1)}],"meta":{"hasMore":false}}""")
        w.workspace.refreshThreads()
        eventually(message = "list") { w.workspace.threads.value.items?.single()?.unreadCount == 1L }
        // The agent's row carries the id of the user who started it.
        w.messages(listOf(Fx.messageJson("m1", "Hello"), Fx.messageJson("a1", "Done", author = Fx.ME, authorName = "Ada's agent", authorType = "agent", at = "2026-11-28T09:05:00Z")))
        val m = started()
        assertEquals("a1", m.state.value.firstUnreadId)
    }

    @Test
    fun aFailedSendPutsTheTextBackAndRemovesTheRow() {
        val m = started()
        val seen = notices(m)
        w.server.fail("/api/threads/t1/messages", HttpStatusCode.InternalServerError, "boom")
        w.onModel { m.send("Lost?") }
        eventually(message = "notice") { seen.any { it is ConversationNotice.SendFailed } }
        assertEquals("Lost?", (seen.first { it is ConversationNotice.SendFailed } as ConversationNotice.SendFailed).text)
        assertEquals(listOf("m1", "m2"), m.ids())
    }

    @Test
    fun offlineASendIsRefusedNeverQueuedSilently() {
        val m = started()
        val seen = notices(m)
        w.offline = true
        assertFalse("the composer keeps the text", w.onModel { m.send("Later") })
        eventually(message = "refused") { seen.contains(ConversationNotice.OfflineRefused) }
        assertTrue(w.posted.isEmpty())
    }

    @Test
    fun anAgentReplyArrivingTwiceKeepsItsTurnWhicheverCopyLandsLast() {
        // persist-agent-turn: the outbox copy (label only) races the low-latency copy (the turn).
        fun reply(id: String, metadata: String) =
            Fx.messageJson(id, "**Done**", author = Fx.ME, authorType = "agent", at = "2026-11-28T09:05:00Z").dropLast(1) + ""","metadata":$metadata}"""
        val thin = """{"agentAuthorLabel":"Elodie's agent"}"""
        val turn = """{"agentAuthorLabel":"Elodie's agent","turnId":"t-1","timeline":[{"kind":"text","text":"**Done**"}]}"""
        val m = started()
        w.onModel { m.onEvent(event("message", "create", reply("a1", turn))) }
        w.onModel { m.onEvent(event("message", "create", reply("a1", thin))) }
        val kept = m.state.value.messages!!.single { it.item.id == "a1" }.item.metadata!!
        assertTrue("the turn survives the thin copy", kept.containsKey("timeline"))
        w.onModel { m.onEvent(event("message", "create", reply("a2", thin))) }
        w.onModel { m.onEvent(event("message", "create", reply("a2", turn))) }
        assertTrue("the turn replaces the thin copy", m.state.value.messages!!.single { it.item.id == "a2" }.item.metadata!!.containsKey("timeline"))
        assertEquals("one row each", 1, m.ids().count { it == "a1" })
    }

    @Test
    fun othersMessagesEditsDeletesAndReactionsArriveLive() {
        val m = started()
        w.onModel { m.onEvent(event("message", "create", Fx.messageJson("m3", "New one", at = "2026-11-28T09:05:00Z"))) }
        assertEquals(listOf("m1", "m2", "m3"), m.ids())
        w.onModel { m.onEvent(event("message", "update", """{"id":"m3","threadId":"t1","content":"New one!","editedAt":"2026-11-28T09:06:00Z"}""")) }
        assertEquals("New one!", m.state.value.messages!!.last().item.content)
        w.onModel { m.onEvent(event("reaction", "add", """{"threadId":"t1","messageId":"m3","emoji":"👍","userId":"u3","userName":"Tomas"}""")) }
        w.onModel { m.onEvent(event("reaction", "add", """{"threadId":"t1","messageId":"m3","emoji":"👍","userId":"u3","userName":"Tomas"}""")) }
        assertEquals("a replayed add counts once", 1L, m.state.value.messages!!.last().item.reactions.single().count)
        w.onModel { m.onEvent(event("message", "delete", """{"id":"m3","threadId":"t1"}""")) }
        val deleted = m.state.value.messages!!.last().item
        assertTrue(ChatLogic.isDeleted(deleted))
        assertNull("no text survives a delete", deleted.content)
        assertTrue(deleted.attachments.isEmpty() && deleted.reactions.isEmpty())
        // Another conversation's message is not this one's.
        w.onModel { m.onEvent(event("message", "create", Fx.messageJson("x1", "elsewhere", threadId = "t9"))) }
        assertFalse(m.ids().contains("x1"))
    }

    @Test
    fun aReplyBumpsItsRootsCountInsteadOfJoiningTheList() {
        val m = started()
        w.onModel { m.onEvent(event("message", "create", Fx.messageJson("r1", "reply", replyRootId = "m1", at = "2026-11-28T09:10:00Z"))) }
        assertEquals(listOf("m1", "m2"), m.ids())
        assertEquals(1L, m.state.value.messages!!.first().item.replyCount)
    }

    @Test
    fun editAndDeleteAreOfferedOnOwnMessagesOnlyAndDeleteForAnyToAThreadAdmin() {
        w.messages(listOf(Fx.messageJson("mine", "Mine", author = Fx.ME, authorName = "Ada Lovelace"), Fx.messageJson("theirs", "Theirs", at = "2026-11-28T09:05:00Z")))
        val m = started()
        eventually(message = "header") { m.state.value.header != null }
        val (mine, theirs) = m.state.value.messages!!
        assertTrue(m.canEdit(mine) && m.canDelete(mine))
        assertFalse(m.canEdit(theirs))
        assertFalse(m.canDelete(theirs))
        w.server.ok("/api/threads/t1", Fx.getThreadJson(meRole = "admin"))
        val admin = started()
        eventually(message = "admin header") { admin.state.value.header?.isAdmin == true }
        assertTrue(admin.canDelete(admin.state.value.messages!!.last()))
        assertFalse(admin.canEdit(admin.state.value.messages!!.last()))
    }

    @Test
    fun aRefusedReactionRollsBackAndSaysSo() {
        val m = started()
        val seen = notices(m)
        w.server.fail("/api/threads/t1/messages/m1/reactions", HttpStatusCode.Forbidden, "forbidden")
        w.onModel { m.toggleReaction("m1", "🎉") }
        eventually(message = "rollback") { seen.contains(ConversationNotice.ActionFailed) }
        assertTrue(m.state.value.messages!!.first().item.reactions.isEmpty())
    }

    @Test
    fun anEditSavesThroughTheServer() {
        w.messages(listOf(Fx.messageJson("mine", "Mine", author = Fx.ME, authorName = "Ada Lovelace")))
        w.server.ok("/api/threads/t1/messages/mine", """{"data":{"id":"mine","content":"Mine, edited","createdAt":"2026-11-28T09:00:00Z","editedAt":"2026-11-28T09:30:00Z"}}""")
        val m = started()
        w.onModel {
            m.startEdit("mine")
            m.saveEdit("mine", "Mine, edited")
        }
        eventually(message = "saved") { m.state.value.messages!!.single().item.editedAt == "2026-11-28T09:30:00Z" }
        assertNull(m.state.value.editingId)
        assertEquals("Mine, edited", m.state.value.messages!!.single().item.content)
    }

    @Test
    fun openingMarksTheConversationReadAndTheListCountFollows() {
        w.server.ok("/api/threads", """{"data":[${Fx.threadJson("t1", "Returns", unread = 2)}],"meta":{"hasMore":false}}""")
        w.workspace.refreshThreads()
        eventually(message = "list") { w.workspace.threads.value.items?.single()?.unreadCount == 2L }
        val m = started()
        w.onModel { m.setVisible(true) }
        eventually(message = "read") { w.server.seen.contains("/api/threads/t1/read") }
        eventually(message = "count") { w.workspace.threads.value.items!!.single().unreadCount == 0L }
    }

    @Test
    fun typingShowsOthersNeverTheUserAndExpires() {
        var now = 1_000_000L
        val m = ConversationModel(w.workspace, "t1", null, ThreadFiles(w.connection, NoTransport), { false }, w.scope, clock = { now })
        w.onModel {
            m.onEvent(event("typing", "start", """{"threadId":"t1","userId":"u2","userName":"Claire"}"""))
            m.onEvent(event("typing", "start", """{"threadId":"t1","userId":"u1","userName":"Ada"}"""))
            m.onEvent(event("typing", "start", """{"threadId":"t1","userId":"u3","userName":"Tomas"}"""))
        }
        assertEquals(listOf("Claire", "Tomas"), m.state.value.typing)
        w.onModel { m.onEvent(event("typing", "stop", """{"threadId":"t1","userId":"u2"}""")) }
        assertEquals(listOf("Tomas"), m.state.value.typing)
        now += ConversationModel.TYPING_TTL_MS + 1
        w.onModel { m.onEvent(event("typing", "stop", """{"threadId":"t1","userId":"nobody"}""")) }
        assertTrue(m.state.value.typing.isEmpty())
    }

    @Test
    fun repliesLoadUnderTheirRootAndOnlyTheirRepliesJoin() {
        w.server.ok(
            "/api/threads/t1/messages/m1/replies",
            """{"data":{"root":${Fx.messageJson("m1", "Root", replyCount = 1)},"replies":[${Fx.messageJson("r1", "First reply", replyRootId = "m1", at = "2026-11-28T09:30:00Z")}]},"meta":{"hasMore":false,"hiddenRuns":[]}}""",
        )
        val m = started(rootId = "m1")
        assertEquals("m1", m.state.value.root!!.item.id)
        assertEquals(listOf("r1"), m.ids())
        w.onModel { m.onEvent(event("message", "create", Fx.messageJson("r2", "Second", replyRootId = "m1", at = "2026-11-28T09:40:00Z"))) }
        w.onModel { m.onEvent(event("message", "create", Fx.messageJson("x", "Top level", at = "2026-11-28T09:41:00Z"))) }
        assertEquals(listOf("r1", "r2"), m.ids())
    }

    @Test
    fun olderPagesLoadAboveWithoutDuplicates() {
        w.messages(listOf(Fx.messageJson("m3", "c", at = "2026-11-28T09:03:00Z")), hasMore = true, cursor = "cur1")
        val m = started()
        w.messages(listOf(Fx.messageJson("m1", "a"), Fx.messageJson("m3", "c", at = "2026-11-28T09:03:00Z")), hasMore = false)
        w.onModel { m.loadOlder() }
        eventually(message = "older") { m.ids() == listOf("m1", "m3") }
        assertFalse(m.state.value.hasOlder)
    }
}

/** Files staged for a message: upload-url, the bytes with progress, confirm; the send waits for them. */
class ConversationUploadTest {
    private val w = ThreadWorld()

    @After
    fun tearDown() = w.close()

    private class RecordingTransport : FileTransport {
        val progress = CopyOnWriteArrayList<Float>()
        val urls = CopyOnWriteArrayList<String>()
        val auth = CopyOnWriteArrayList<String?>()
        val release = CompletableDeferred<Unit>()
        var status = 200

        override suspend fun put(url: String, bytes: ByteArray, contentType: String, headers: Map<String, String>, onProgress: (Float) -> Unit): Int {
            urls += url
            auth += headers["Authorization"]
            onProgress(0.5f)
            progress += 0.5f
            release.await()
            onProgress(1f)
            return status
        }

        override suspend fun get(url: String, headers: Map<String, String>): Pair<Int, ByteArray> = 200 to ByteArray(0)
    }

    private fun routes(mode: String = "direct") {
        w.server.ok("/api/files/upload-sessions", """{"data":{"id":"us1","targetApp":"kernel","targetEntityType":"message"}}""")
        w.server.ok("/api/files/upload-url", """{"data":{"fileToken":"ft1","storageKey":"k","uploadMode":"$mode","uploadUrl":"https://store.example.com/put?sig=1"}}""")
        w.server.ok(
            "/api/files/confirm",
            """{"data":{"app":"kernel","createdAt":"2026-11-28T10:00:00Z","disposition":"inline","entityId":"us1","entityType":"file_upload_session","filename":"box.jpg","id":"f1","mimeType":"image/jpeg","ordinal":0,"sizeBytes":3,"storageKey":"k"}}""",
        )
    }

    /**
     * A server that keeps upload sessions as the real one does: confirm puts the file on
     * its session, DELETE takes it off, and the post carries whatever the session holds.
     */
    private inner class SessionServer(private val failDeletes: Boolean = false) {
        val sessions = java.util.concurrent.ConcurrentHashMap<String, MutableSet<String>>()
        val created = java.util.concurrent.atomic.AtomicInteger()
        val deletes = CopyOnWriteArrayList<String>()
        /** What the session named by each post held at that moment. */
        val sentFiles = CopyOnWriteArrayList<Set<String>>()
        val confirmed = CopyOnWriteArrayList<String>()

        init {
            // Every file id the tests can make, routed up front (the route table is not thread-safe).
            for (name in listOf("keep.jpg", "wrong.jpg", "box.jpg")) for (n in 1..3) {
                val id = "f-$name-us$n"
                w.server.routes["/api/files/$id"] = {
                    deletes += id
                    if (failDeletes) {
                        json("""{"error":{"code":"boom","message":"nope"}}""", HttpStatusCode.InternalServerError)
                    } else {
                        sessions["us$n"]?.remove(id)
                        respond("", HttpStatusCode.NoContent)
                    }
                }
            }
            w.server.routes["/api/files/upload-sessions"] = {
                val id = "us${created.incrementAndGet()}"
                sessions[id] = java.util.concurrent.ConcurrentHashMap.newKeySet()
                json("""{"data":{"id":"$id","targetApp":"kernel","targetEntityType":"message"}}""")
            }
            w.server.routes["/api/files/upload-url"] = { req ->
                val body = w.server.bodyOf(req)
                val session = Regex("\"entityId\":\"([^\"]+)\"").find(body)!!.groupValues[1]
                val name = Regex("\"filename\":\"([^\"]+)\"").find(body)!!.groupValues[1]
                json("""{"data":{"fileToken":"$session|$name","storageKey":"k","uploadMode":"direct","uploadUrl":"https://store.example.com/put/$name"}}""")
            }
            w.server.routes["/api/files/confirm"] = { req ->
                val token = Regex("\"fileToken\":\"([^\"]+)\"").find(w.server.bodyOf(req))!!.groupValues[1]
                val (session, name) = token.split("|")
                val id = "f-$name-$session"
                sessions.getValue(session) += id
                confirmed += id
                json(
                    """{"data":{"app":"kernel","createdAt":"2026-11-28T10:00:00Z","disposition":"attachment","entityId":"$session","entityType":"file_upload_session","filename":"$name","id":"$id","mimeType":"image/jpeg","ordinal":0,"sizeBytes":3,"storageKey":"k"}}""",
                )
            }
            val inner = w.server.routes["/api/threads/t1/messages"]!!
            w.server.routes["/api/threads/t1/messages"] = { req ->
                if (req.method == HttpMethod.Post) {
                    val session = Regex("\"attachmentSessionId\":\"([^\"]+)\"").find(w.server.bodyOf(req))?.groupValues?.get(1)
                    sentFiles += session?.let { sessions.getValue(it).toSet() } ?: emptySet()
                }
                inner(this, req)
            }
        }
    }

    /** Uploads that finish when their file's gate opens (all open unless held). */
    private class GatedTransport(held: Collection<String> = emptyList()) : FileTransport {
        val gates = held.associateWith { CompletableDeferred<Unit>() }

        override suspend fun put(url: String, bytes: ByteArray, contentType: String, headers: Map<String, String>, onProgress: (Float) -> Unit): Int {
            gates[url.substringAfterLast('/')]?.await()
            onProgress(1f)
            return 200
        }

        override suspend fun get(url: String, headers: Map<String, String>): Pair<Int, ByteArray> = 200 to ByteArray(0)
    }

    private fun photo(name: String) = PickedFile(name, "image/jpeg", byteArrayOf(1, 2, 3))

    @Test
    fun aRemovedAttachmentLeavesTheSessionBeforeTheMessageGoes() {
        val server = SessionServer()
        val m = w.conversation(files = ThreadFiles(w.connection, GatedTransport()))
        w.onModel { m.start() }
        eventually { m.state.value.messages != null }
        w.onModel {
            m.attach(photo("keep.jpg"))
            m.attach(photo("wrong.jpg"))
        }
        eventually(message = "uploaded") { m.state.value.attachments.size == 2 && m.state.value.attachments.all { it.uploaded != null } }
        assertEquals("both files share one session", 1, server.created.get())
        val wrong = m.state.value.attachments.first { it.name == "wrong.jpg" }.localId
        w.onModel {
            m.removeAttachment(wrong)
            m.send("Here it is")
        }
        eventually(message = "sent") { server.sentFiles.isNotEmpty() }
        assertEquals(setOf("f-keep.jpg-us1"), server.sentFiles.single())
        assertEquals(listOf("f-wrong.jpg-us1"), server.deletes)
    }

    @Test
    fun aFileRemovedWhileUploadingIsDeletedWhenItLandsAndTheSendWaitsForIt() {
        val server = SessionServer()
        val t = GatedTransport(held = listOf("wrong.jpg"))
        val m = w.conversation(files = ThreadFiles(w.connection, t))
        w.onModel { m.start() }
        eventually { m.state.value.messages != null }
        w.onModel {
            m.attach(photo("keep.jpg"))
            m.attach(photo("wrong.jpg"))
        }
        eventually(message = "keep uploaded") { m.state.value.attachments.firstOrNull { it.name == "keep.jpg" }?.uploaded != null }
        val wrong = m.state.value.attachments.first { it.name == "wrong.jpg" }.localId
        w.onModel { m.removeAttachment(wrong) }
        t.gates.getValue("wrong.jpg").complete(Unit)
        // It lands on the session after it left the strip.
        eventually(message = "landed") { server.confirmed.contains("f-wrong.jpg-us1") }
        w.onModel { assertTrue(m.send("Only one")) }
        eventually(message = "sent") { server.sentFiles.isNotEmpty() }
        assertEquals(setOf("f-keep.jpg-us1"), server.sentFiles.single())
        assertEquals(listOf("f-wrong.jpg-us1"), server.deletes)
    }

    @Test
    fun whenTheDeleteFailsTheKeptFilesGoAgainOntoAFreshSession() {
        val server = SessionServer(failDeletes = true)
        val m = w.conversation(files = ThreadFiles(w.connection, GatedTransport()))
        w.onModel { m.start() }
        eventually { m.state.value.messages != null }
        w.onModel {
            m.attach(photo("keep.jpg"))
            m.attach(photo("wrong.jpg"))
        }
        eventually(message = "uploaded") { m.state.value.attachments.size == 2 && m.state.value.attachments.all { it.uploaded != null } }
        val wrong = m.state.value.attachments.first { it.name == "wrong.jpg" }.localId
        w.onModel {
            m.removeAttachment(wrong)
            m.send("Here it is")
        }
        eventually(message = "sent") { server.sentFiles.isNotEmpty() }
        assertEquals(2, server.created.get())
        assertEquals(setOf("f-keep.jpg-us2"), server.sentFiles.single())
        assertTrue(w.posted.single().contains("\"attachmentSessionId\":\"us2\""))
    }

    @Test
    fun everyComposerFileIsConfirmedAsAnAttachmentAsOnTheWeb() {
        routes()
        val confirms = CopyOnWriteArrayList<String>()
        val inner = w.server.routes["/api/files/confirm"]!!
        w.server.routes["/api/files/confirm"] = { req ->
            confirms += w.server.bodyOf(req)
            inner(this, req)
        }
        val m = w.conversation(files = ThreadFiles(w.connection, GatedTransport()))
        w.onModel { m.attach(photo("box.jpg")) }
        eventually(message = "uploaded") { m.state.value.attachments.single().uploaded != null }
        assertTrue(confirms.single().contains("\"disposition\":\"attachment\""))
    }

    @Test
    fun aFileOverTheLimitIsShownFailedAndBlocksTheSend() {
        val m = w.conversation()
        w.onModel { m.attachTooLarge("movie.mov", "video/quicktime", 200L * 1024 * 1024, "larger than 100 MB") }
        val a = m.state.value.attachments.single()
        assertTrue(a.failed)
        assertEquals("larger than 100 MB", a.failureReason)
        assertFalse(w.onModel { m.send("the film") })
    }

    @Test
    fun aDirectUploadShowsProgressAndTheQueuedSendGoesWhenItIsDone() {
        routes()
        val t = RecordingTransport()
        val m = w.conversation(files = ThreadFiles(w.connection, t))
        w.onModel { m.start() }
        eventually { m.state.value.messages != null }
        w.onModel { m.attach(PickedFile("box.jpg", "image/jpeg", byteArrayOf(1, 2, 3))) }
        eventually(message = "progress") { m.state.value.attachments.single().progress == 0.5f }
        assertTrue(w.onModel { m.send("Photo of the box") })
        assertEquals("Photo of the box", m.state.value.queuedText)
        assertTrue("nothing sent before the upload ends", w.posted.isEmpty())
        t.release.complete(Unit)
        eventually(message = "sent") { w.posted.isNotEmpty() }
        assertTrue(w.posted.single().contains("\"attachmentSessionId\":\"us1\""))
        assertEquals(listOf("https://store.example.com/put?sig=1"), t.urls)
        assertNull("the object store never gets the bearer", t.auth.single())
        eventually { m.state.value.attachments.isEmpty() && m.state.value.queuedText == null }
    }

    @Test
    fun aRelayedUploadCarriesTheBearerToTheServerOnly() {
        routes(mode = "relay")
        val t = RecordingTransport().apply { release.complete(Unit) }
        val m = w.conversation(files = ThreadFiles(w.connection, t))
        w.onModel { m.attach(PickedFile("notes.pdf", "application/pdf", byteArrayOf(1))) }
        eventually(message = "uploaded") { m.state.value.attachments.single().uploaded != null }
        assertEquals("https://liaison.example.com/api/file-relay/ft1", t.urls.single())
        assertEquals("Bearer A0", t.auth.single())
    }

    @Test
    fun aFailedUploadSaysWhyOffersRetryAndBlocksTheSend() {
        w.server.ok("/api/files/upload-sessions", """{"data":{"id":"us1","targetApp":"kernel","targetEntityType":"message"}}""")
        w.server.fail("/api/files/upload-url", HttpStatusCode.PayloadTooLarge, "FILE_TOO_LARGE")
        val m = w.conversation(files = ThreadFiles(w.connection, RecordingTransport()))
        w.onModel { m.attach(PickedFile("huge.mov", "video/quicktime", byteArrayOf(1))) }
        eventually(message = "failed") { m.state.value.attachments.single().failed }
        assertEquals("nope", m.state.value.attachments.single().failureReason)
        assertFalse(w.onModel { m.send("with the video") })
        routes()
        val id = m.state.value.attachments.single().localId
        w.onModel { m.removeAttachment(id) }
        assertTrue(m.state.value.attachments.isEmpty())
    }
}
