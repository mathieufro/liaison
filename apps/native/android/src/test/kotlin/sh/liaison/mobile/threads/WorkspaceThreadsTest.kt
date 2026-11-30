// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import io.ktor.http.HttpStatusCode
import java.util.UUID
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import sh.liaison.core.cache.AndroidCacheDriverFactory
import sh.liaison.core.cache.CacheInvalidator
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.contract.WsServerFrameEventPayload
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.mobile.eventually
import sh.liaison.mobile.json
import sh.liaison.mobile.threads.Fx.threadJson

/**
 * The Chats list with the device cache on, as the app runs: live events move previews and
 * counts, and an optimistic read, mute, pin or archive is never undone by a cache read.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class WorkspaceThreadsTest {
    private val context = RuntimeEnvironment.getApplication()
    private val dbName = "cache-test-${UUID.randomUUID()}.db"
    private val cache = LiaisonCache(AndroidCacheDriverFactory(context, dbName).create())
    private val w = ThreadWorld(cache)
    private val chats = ChatsModel(w.workspace, w.scope)
    private val invalidator = CacheInvalidator(cache, w.connection.sessionScope.value!!)

    @After
    fun tearDown() {
        w.close()
        context.noBackupFilesDir.resolve(dbName).delete()
    }

    private fun list(vararg json: String) =
        w.server.ok("/api/threads", """{"data":[${json.joinToString(",")}],"meta":{"hasMore":false}}""")

    /** An event as production delivers it: the cache invalidator first, then the workspace. */
    private fun deliver(entity: String, action: String, data: String) {
        val e = RealtimeEvent.Event(1, WsServerFrameEventPayload(action = action, app = "kernel", entity = entity, data = Json.parseToJsonElement(data) as JsonObject, orgId = "o1"))
        invalidator.apply(e)
        w.onModel { w.workspace.onRealtime(e) }
    }

    private fun row(id: String) = w.workspace.threads.value.items!!.first { it.id == id }

    private fun opened() {
        runBlocking(w.scope.coroutineContext) { w.workspace.open() }
        eventually(message = "list") { w.workspace.threads.value.items?.size == 2 && !w.workspace.threads.value.loading }
    }

    @Test
    fun aNewMessageMovesThePreviewLiveWithTheCacheOn() {
        list(threadJson("t1", "Returns", last = "Hello"), threadJson("t2", "Sales"))
        opened()
        list(threadJson("t1", "Returns", last = "The box is here", unread = 1, updatedAt = "2026-11-28T10:00:00Z"), threadJson("t2", "Sales"))
        deliver("message", "create", Fx.messageJson("m9", "The box is here", at = "2026-11-28T10:00:00Z"))
        eventually(message = "preview") { row("t1").lastMessage?.content == "The box is here" }
        assertEquals(1L, row("t1").unreadCount)
    }

    @Test
    fun anOptimisticMuteReadAndArchiveSurviveTheNextCacheRead() {
        list(threadJson("t1", "Returns", unread = 3), threadJson("t2", "Sales"))
        opened()
        w.server.ok("/api/threads/t1/state", """{"data":{"ok":true}}""")
        w.server.ok("/api/threads/t2/state", """{"data":{"ok":true}}""")
        w.server.ok("/api/threads/t1/read", """{"data":{"ok":true,"unreadCount":0}}""")
        // The server is slow to reflect them: its list still answers the old rows.
        w.server.routes["/api/threads"] = { json("""{"error":{"code":"down","message":"nope"}}""", HttpStatusCode.ServiceUnavailable) }
        w.onModel {
            chats.setMuted("t1", true)
            chats.markRead("t1")
            chats.archive("t2")
        }
        // Another conversation's event: the cache is written, the list is read back from it.
        deliver("thread", "update", """{"id":"t9","title":"Elsewhere"}""")
        runBlocking { cache.putAttentionItems(w.connection.sessionScope.value!!, emptyList()) }
        Thread.sleep(600)
        assertTrue("still muted", row("t1").isMuted)
        assertEquals(0L, row("t1").unreadCount)
        assertTrue("still archived", w.workspace.threads.value.items!!.none { it.id == "t2" })
    }

    @Test
    fun everyPageOfTheListIsRead() {
        w.server.routes["/api/threads"] = { req ->
            when (req.url.parameters["cursor"]) {
                null -> json("""{"data":[${(1..50).joinToString(",") { threadJson("a$it", "A $it") }}],"meta":{"hasMore":true,"cursor":"c1"}}""")
                "c1" -> json("""{"data":[${threadJson("b1", "Page two")}],"meta":{"hasMore":false}}""")
                else -> json("""{"data":[],"meta":{"hasMore":false}}""")
            }
        }
        w.workspace.refreshThreads()
        eventually(message = "both pages") { w.workspace.threads.value.items?.size == 51 }
        assertTrue(w.workspace.threads.value.items!!.any { it.id == "b1" })
    }
}
