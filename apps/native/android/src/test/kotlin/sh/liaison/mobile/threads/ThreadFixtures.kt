// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import io.ktor.http.HttpMethod
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.ListThreadMessagesDataItem
import sh.liaison.core.contract.ListThreadsDataItem
import sh.liaison.core.log.NoopLogger
import sh.liaison.core.platform.ClientInfo
import sh.liaison.core.platform.ClientPlatform
import sh.liaison.core.platform.InMemorySecureStore
import sh.liaison.core.server.ServerConnection
import sh.liaison.core.server.SessionScope
import sh.liaison.mobile.FakeLiaison
import sh.liaison.mobile.SERVER
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.json

/** Sample conversations and messages (test data, not app copy). */
object Fx {
    const val ME = "u1"

    fun user(id: String, name: String) = """{"participantType":"user","id":"$id","name":"$name","agentId":null}"""

    fun agent(id: String, agentId: String, name: String, role: String? = null) =
        """{"participantType":"agent","id":"$id","agentId":"$agentId","name":"$name","avatarUrl":null${role?.let { ""","role":"$it"""" } ?: ""}}"""

    fun threadJson(
        id: String,
        title: String? = null,
        participants: List<String> = listOf(user(ME, "Ada Lovelace")),
        unread: Int = 0,
        muted: Boolean = false,
        pinned: Boolean = false,
        type: String = "thread",
        updatedAt: String = "2026-11-28T09:00:00Z",
        last: String? = null,
        lastAuthor: String = "Claire Martin",
        lastAuthorType: String = "user",
        lastAuthorId: String = "u2",
        handle: String = "h-$id",
    ): String {
        val lm = last?.let { ""","lastMessage":{"authorId":"$lastAuthorId","authorName":"$lastAuthor","authorType":"$lastAuthorType","content":"$it","createdAt":"$updatedAt"}""" } ?: ""
        val t = title?.let { ""","title":"$it"""" } ?: ""
        return """{"createdAt":"2026-11-01T00:00:00Z","discoverable":false,"handle":"$handle","id":"$id","isMuted":$muted,"isPinned":false,"isPinnedByUser":$pinned,
            "notifyAllPosts":false,"participants":[${participants.joinToString(",")}],"tainted":false,"type":"$type","unreadCount":$unread,"updatedAt":"$updatedAt"$t$lm}"""
    }

    fun thread(json: String): ListThreadsDataItem = ContractJson.decodeFromString(ListThreadsDataItem.serializer(), json)

    fun messageJson(
        id: String,
        content: String?,
        author: String = "u2",
        authorName: String = "Claire Martin",
        authorType: String = "user",
        at: String = "2026-11-28T09:00:00Z",
        threadId: String = "t1",
        replyCount: Int = 0,
        replyRootId: String? = null,
        deletedAt: String? = null,
        editedAt: String? = null,
        reactions: String = "[]",
        attachments: String = "[]",
    ): String {
        val c = content?.let { ""","content":${kotlinx.serialization.json.JsonPrimitive(it).toString()}""" } ?: ""
        val r = replyRootId?.let { ""","replyRootId":"$it"""" } ?: ""
        val d = deletedAt?.let { ""","deletedAt":"$it"""" } ?: ""
        val e = editedAt?.let { ""","editedAt":"$it"""" } ?: ""
        return """{"alsoInChannel":false,"attachments":$attachments,"authorId":"$author","authorName":"$authorName","authorType":"$authorType","createdAt":"$at","id":"$id",
            "reactions":$reactions,"replyAuthors":[],"replyCount":$replyCount,"threadId":"$threadId"$c$r$d$e}"""
    }

    fun message(json: String): ListThreadMessagesDataItem = ContractJson.decodeFromString(ListThreadMessagesDataItem.serializer(), json)

    fun getThreadJson(id: String = "t1", title: String? = "Returns", meRole: String = "member") =
        """{"data":{"access":"member","id":"$id","agentReasoningLevels":{},"createdAt":"2026-11-01T00:00:00Z","createdBy":"u2","discoverable":false,"handle":"h-$id",
            "hiddenFromList":false,"isArchived":false,"isMuted":false,"isPinned":false,"isPinnedByUser":false,"notifyAllPosts":false,"references":[],"tainted":false,
            "type":"thread","updatedAt":"2026-11-28T09:00:00Z"${title?.let { ""","title":"$it"""" } ?: ""},
            "participants":[{"participantType":"user","id":"$ME","name":"Ada Lovelace","agentId":null,"role":"$meRole"},{"participantType":"user","id":"u2","name":"Claire Martin","agentId":null,"role":"member"}]}}"""
}

/** A signed-in workspace on a fake server, its model thread, and a scope to run models on. */
class ThreadWorld(val cache: sh.liaison.core.cache.LiaisonCache? = null) {
    val server = FakeLiaison()
    private val thread = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    val scope = CoroutineScope(SupervisorJob() + thread)
    val store = InMemorySecureStore()
    val connection = ServerConnection(SERVER, ClientInfo(ClientPlatform.ANDROID, "2.0.0"), store, NoopLogger, server.engine, cache = cache, cacheDispatcher = Dispatchers.Unconfined)
    val workspace = WorkspaceModel(connection, scope, store, Dispatchers.Unconfined, onUnreachable = {}, onError = {})
    val posted = mutableListOf<String>()
    var offline = false

    init {
        runBlocking {
            connection.auth.saveSession("A0", "R0")
            connection.bind(SessionScope(SERVER, "o1", Fx.ME))
        }
        server.ok("/api/threads/t1", Fx.getThreadJson())
        messages(listOf(Fx.messageJson("m1", "Hello"), Fx.messageJson("m2", "Is the box here?", at = "2026-11-28T09:01:00Z")))
        server.ok("/api/threads/t1/read", """{"data":{"ok":true,"unreadCount":0}}""")
    }

    /** GET answers [items]; POST records the body and answers the sent message as the server would. */
    fun messages(items: List<String>, hasMore: Boolean = false, cursor: String? = null) {
        server.routes["/api/threads/t1/messages"] = { req ->
            if (req.method == HttpMethod.Post) {
                val body = server.bodyOf(req)
                posted += body
                val content = Regex("\"content\":\"([^\"]*)\"").find(body)?.groupValues?.get(1) ?: ""
                val sent = Fx.messageJson("s${posted.size}", content, author = Fx.ME, authorName = "Ada Lovelace", at = "2026-11-28T10:00:00Z").dropLast(1) + ""","threadType":"thread"}"""
                json("""{"data":$sent}""")
            } else {
                json("""{"data":[${items.joinToString(",")}],"meta":{"hasMore":$hasMore,"hiddenRuns":[]${cursor?.let { ""","cursor":"$it"""" } ?: ""}}}""")
            }
        }
    }

    fun conversation(rootId: String? = null, files: ThreadFiles = ThreadFiles(connection, NoTransport)): ConversationModel =
        ConversationModel(workspace, "t1", rootId, files, isOffline = { offline }, scopeOverride = scope)

    fun <T> onModel(block: () -> T): T = runBlocking(thread) { block() }

    fun close() {
        scope.cancel()
        thread.close()
    }
}

object NoTransport : FileTransport {
    override suspend fun put(url: String, bytes: ByteArray, contentType: String, headers: Map<String, String>, onProgress: (Float) -> Unit): Int = 500

    override suspend fun get(url: String, headers: Map<String, String>): Pair<Int, ByteArray> = 404 to ByteArray(0)
}
