// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import io.ktor.http.HttpStatusCode
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.mobile.eventually
import sh.liaison.mobile.json
import sh.liaison.mobile.threads.Fx.ME
import sh.liaison.mobile.threads.Fx.agent
import sh.liaison.mobile.threads.Fx.threadJson
import sh.liaison.mobile.threads.Fx.user

/** The Chats actions: optimistic, rolled back with a notice; new conversations never duplicate a DM. */
class ChatsModelTest {
    private val w = ThreadWorld()
    private val chats = ChatsModel(w.workspace, w.scope)

    @After
    fun tearDown() = w.close()

    private fun list(vararg json: String) {
        w.server.ok("/api/threads", """{"data":[${json.joinToString(",")}],"meta":{"hasMore":false}}""")
        w.workspace.refreshThreads()
        eventually(message = "list") { w.workspace.threads.value.items?.size == json.size }
    }

    private fun row(id: String) = w.workspace.threads.value.items!!.first { it.id == id }

    @Test
    fun pinMuteAndReadApplyAtOnceAndARefusalRollsBackWithANotice() {
        list(threadJson("t1", "Returns", unread = 2))
        val seen = CopyOnWriteArrayList<ChatsNotice>()
        w.scope.launch { chats.notices.collect { seen += it } }
        Thread.sleep(20)
        w.server.ok("/api/threads/t1/state", """{"data":{"ok":true}}""")
        w.onModel { chats.setMuted("t1", true) }
        assertTrue(row("t1").isMuted)
        w.onModel { chats.markRead("t1") }
        assertEquals(0L, row("t1").unreadCount)
        w.server.fail("/api/threads/t1/state", HttpStatusCode.Forbidden, "forbidden")
        w.onModel { chats.setPinned("t1", true) }
        assertTrue(row("t1").isPinnedByUser)
        eventually(message = "rollback") { !row("t1").isPinnedByUser }
        eventually(message = "notice") { seen.contains(ChatsNotice.ActionFailed) }
    }

    @Test
    fun archiveDropsTheRowAndARefusalPutsItBack() {
        list(threadJson("t1", "Returns"), threadJson("t2", "Sales"))
        w.server.fail("/api/threads/t1/state", HttpStatusCode.Forbidden, "forbidden")
        w.onModel { chats.archive("t1") }
        eventually(message = "back") { w.workspace.threads.value.items!!.any { it.id == "t1" } }
    }

    @Test
    fun theArchivedListLoadsAndUnarchiveTakesARowOut() {
        w.server.ok("/api/threads", """{"data":[${threadJson("a1", "Old project")}],"meta":{"hasMore":false}}""")
        w.server.ok("/api/threads/a1/state", """{"data":{"ok":true}}""")
        w.onModel { chats.loadArchived() }
        eventually(message = "archived") { chats.archived.value.items?.map { it.id } == listOf("a1") }
        w.onModel { chats.unarchive("a1") }
        assertTrue(chats.archived.value.items!!.isEmpty())
    }

    @Test
    fun theArchivedListReadsEveryPage() {
        w.server.routes["/api/threads"] = { req ->
            if (req.url.parameters["cursor"] == "c1") json("""{"data":[${threadJson("a2", "Older project")}],"meta":{"hasMore":false}}""")
            else json("""{"data":[${threadJson("a1", "Old project")}],"meta":{"hasMore":true,"cursor":"c1"}}""")
        }
        w.onModel { chats.loadArchived() }
        eventually(message = "both pages") { chats.archived.value.items?.map { it.id } == listOf("a1", "a2") }
    }

    @Test
    fun aNewMessageToThePeopleOfAnExistingDmOpensItNeverADuplicate() = runBlocking {
        list(threadJson("d1", null, listOf(user(ME, "Ada"), user("u2", "Claire"))), threadJson("a1", null, listOf(user(ME, "Ada"), agent("s1", "ag1", "Support"))))
        assertEquals("d1", chats.open(listOf(MentionCandidate("u2", "Claire", "user"))))
        assertEquals("a1", chats.open(listOf(MentionCandidate("ag1", "Support", "agent"))))
        assertFalse(w.server.seen.any { it == "/api/threads/dm" })
        w.server.ok("/api/threads", """{"data":{"id":"new1"}}""")
        assertEquals("new1", chats.open(listOf(MentionCandidate("u3", "Tomas", "user"))))
    }

    @Test
    fun peopleSearchNeverOffersTheUser() = runBlocking {
        w.server.ok(
            "/api/mentions",
            """{"data":[{"id":"$ME","label":"Ada","type":"user"},{"id":"u2","label":"Claire","type":"user"},{"id":"ag1","label":"Support","type":"agent"},{"id":"t5","label":"Returns","type":"thread"}]}""",
        )
        assertEquals(listOf("u2", "ag1"), chats.searchPeople("a").map { it.id })
    }

    @Test
    fun anotherDevicesReadClearsTheRowCountLive() {
        list(threadJson("t1", "Returns", unread = 4))
        val frame = RealtimeEvent.Event(
            9,
            sh.liaison.core.contract.WsServerFrameEventPayload(
                action = "update",
                app = "kernel",
                entity = "read_state",
                data = kotlinx.serialization.json.Json.parseToJsonElement("""{"kind":"thread","threadId":"t1","unreadCount":0}"""),
            ),
        )
        w.onModel { w.workspace.onRealtime(frame) }
        assertEquals(0L, row("t1").unreadCount)
    }
}
