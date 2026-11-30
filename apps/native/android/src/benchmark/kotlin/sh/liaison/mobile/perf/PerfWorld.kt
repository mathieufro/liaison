// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.perf

import android.content.Context
import android.util.Log
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import java.time.Instant
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonPrimitive
import sh.liaison.core.cache.AndroidCacheDriverFactory
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.log.NoopLogger
import sh.liaison.core.platform.ClientInfo
import sh.liaison.core.platform.ClientPlatform
import sh.liaison.core.platform.InMemorySecureStore
import sh.liaison.core.realtime.Connectivity
import sh.liaison.core.realtime.WsConnection
import sh.liaison.core.realtime.WsIncoming
import sh.liaison.core.realtime.WsTransport
import sh.liaison.core.server.ServerConnection
import sh.liaison.core.server.ServerOrigin
import sh.liaison.core.server.ServerRegistry
import sh.liaison.mobile.BuildConfig
import sh.liaison.mobile.app.AppEnvironment
import sh.liaison.mobile.app.AppLockSettings
import sh.liaison.mobile.threads.AttachmentStore

/**
 * The seeded stand-in server of the `benchmark` build (S21 harness): one signed-in
 * workspace answered by a MockEngine, the same shapes the server sends. Home has 12
 * attention items, Chats 24 conversations, and "Support escalations" (`t-long`) holds 500
 * messages paged 50 at a time like the server, where every 7th message mentions the user,
 * every 5th carries reactions and every 13th a picture (the iOS stand-in's mix). The
 * realtime socket connects and stays silent. Sample data, not app copy.
 */
object PerfWorld {
    val SERVER: ServerOrigin = ServerOrigin.parse("https://perf.liaison.example")!!
    const val LONG_THREAD = "t-long"
    const val LONG_COUNT = 500
    private const val ME = "u1"
    private const val TAG = "LiaisonPerf"

    private val people = listOf("u2" to "Amina Cherif", "u3" to "Lucas Moreau", "u4" to "Margot Dufour", "u5" to "Tobias Brandt")

    fun environment(context: Context, imageBase: String): AppEnvironment {
        val store = InMemorySecureStore()
        val client = ClientInfo(ClientPlatform.ANDROID, BuildConfig.VERSION_NAME)
        val engine = engine(imageBase)
        val registry = ServerRegistry(store)
        registry.add(SERVER)
        runBlocking { ServerConnection(SERVER, client, store, NoopLogger, engine).auth.saveSession("perf-access", "perf-refresh") }
        val cache = LiaisonCache(AndroidCacheDriverFactory(context).create())
        return AppEnvironment(
            registry = registry,
            connectionFor = { origin -> ServerConnection(origin, client, store, NoopLogger, engine, cache = cache, cacheDispatcher = Dispatchers.IO) },
            connectivity = AlwaysOnline,
            cloudSignIn = PerfCloud.signIn,
            cloudSignup = PerfCloud.signup,
            appLock = LockOff,
            secureStore = store,
            cache = cache,
            cacheDispatcher = Dispatchers.IO,
            attachments = AttachmentStore.of(context),
            locale = { Locale.getDefault().language },
            realtimeTransport = { SilentSocket },
        )
    }

    // ---- the server -----------------------------------------------------------------------

    private fun engine(imageBase: String): MockEngine {
        val longThread = (0 until LONG_COUNT).map { longMessage(it) }
        val threads = threadList()
        return MockEngine { request ->
            val path = request.url.encodedPath
            when {
                path == "/api/client-policy" -> json("""{"data":{"android":"2.0.0","desktop":"1.0.0","ios":"2.0.0","servedShell":false,"settingsSchema":1}}""")
                path == "/api/users/me" -> json(PROFILE)
                path == "/api/attention-items" -> json(attention())
                path == "/api/threads" -> json("""{"data":[${threads.joinToString(",")}],"meta":{"hasMore":false}}""")
                path == "/api/auth/ws-ticket" -> json("""{"data":{"ticket":"perf"}}""")
                path == "/api/auth/refresh" -> json("""{"data":{"accessToken":"perf-access","refreshToken":"perf-refresh"}}""")
                path.startsWith("/api/files/") && path.endsWith("/download-url") -> json(download(path.removePrefix("/api/files/").removeSuffix("/download-url"), imageBase))
                path.startsWith("/api/threads/") -> {
                    val rest = path.removePrefix("/api/threads/").split("/")
                    val id = rest[0]
                    when {
                        rest.size == 1 -> json(threadDetail(id))
                        rest[1] == "read" -> json("""{"data":{"ok":true,"unreadCount":0}}""")
                        rest[1] == "messages" && request.method == HttpMethod.Get -> {
                            val all = if (id == LONG_THREAD) longThread else shortThread(id)
                            json(page(all, request.url.parameters["before"], request.url.parameters["limit"]?.toIntOrNull() ?: 50))
                        }
                        else -> notFound(path)
                    }
                }
                else -> notFound(path)
            }
        }
    }

    /** Messages oldest first; a page is the [limit] before the cursor (a message id), the cursor its first. */
    private fun page(all: List<Pair<String, String>>, before: String?, limit: Int): String {
        val end = before?.let { cursor -> all.indexOfFirst { it.first == cursor }.takeIf { it >= 0 } } ?: all.size
        val start = (end - limit).coerceAtLeast(0)
        val slice = all.subList(start, end)
        val cursor = slice.firstOrNull()?.first
        val more = start > 0
        return """{"data":[${slice.joinToString(",") { it.second }}],"meta":{"hasMore":$more,"hiddenRuns":[]${if (more && cursor != null) ""","cursor":"$cursor"""" else ""}}}"""
    }

    private val unknown = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    private fun MockRequestHandleScope.notFound(path: String): HttpResponseData {
        if (unknown.add(path)) Log.i(TAG, """{"unseededRoute":"$path"}""")
        return json("""{"error":{"code":"not_found","message":"not seeded"}}""", HttpStatusCode.NotFound)
    }

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK): HttpResponseData =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    // ---- the data -------------------------------------------------------------------------

    private const val PROFILE =
        """{"data":{"id":"u1","orgId":"o1","email":"elodie@resonantaudiolabs.example","name":"Elodie Vasseur","status":"active","totpEnabled":false,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}}"""

    private fun at(minutesAgo: Long): String = Instant.parse("2026-11-28T12:00:00Z").minusSeconds(minutesAgo * 60).toString()

    private fun attention(): String {
        val items = (0 until 12).map { i ->
            val (kind, entity, summary) = when (i % 3) {
                0 -> Triple("mention", "thread", "${people[i % 4].second} mentioned you in Support escalations")
                1 -> Triple("approval", "approval_request", "Approve the refund for order ${1040 + i}")
                else -> Triple("assignment", "ticket", "Ticket ${2200 + i} is waiting on you")
            }
            val target = if (entity == "thread") LONG_THREAD else "e$i"
            """{"action":{"type":"open_entity","entityId":"$target","tabType":"$entity"},"app":"kernel","entity":"$entity","entityId":"$target","id":"a$i","kind":"$kind","occurredAt":"${at(i * 37L)}","summary":"$summary","urgency":${0.9 - i * 0.05}}"""
        }
        return """{"data":{"errors":[],"items":[${items.joinToString(",")}]}}"""
    }

    private fun user(id: String, name: String) = """{"participantType":"user","id":"$id","name":"$name","agentId":null}"""

    private fun threadList(): List<String> = (0 until 24).map { i ->
        val id = if (i == 0) LONG_THREAD else "t$i"
        val title = if (i == 0) "Support escalations" else "Conversation $i"
        val (pid, pname) = people[i % 4]
        """{"createdAt":"2026-11-01T00:00:00Z","discoverable":false,"handle":"h-$id","id":"$id","isMuted":false,"isPinned":false,"isPinnedByUser":false,
            "notifyAllPosts":false,"participants":[${user(ME, "Elodie Vasseur")},${user(pid, pname)}],"tainted":false,"type":"${if (i % 4 == 0) "channel" else "thread"}",
            "unreadCount":${if (i % 5 == 0) 3 else 0},"updatedAt":"${at(i * 50L)}","title":"$title",
            "lastMessage":{"authorId":"$pid","authorName":"$pname","authorType":"user","content":"Last word in conversation $i","createdAt":"${at(i * 50L)}"}}"""
    }

    private fun threadDetail(id: String): String =
        """{"data":{"access":"member","id":"$id","agentReasoningLevels":{},"createdAt":"2026-11-01T00:00:00Z","createdBy":"u2","discoverable":false,"handle":"h-$id",
            "hiddenFromList":false,"isArchived":false,"isMuted":false,"isPinned":false,"isPinnedByUser":false,"notifyAllPosts":false,"references":[],"tainted":false,
            "type":"thread","updatedAt":"2026-11-28T09:00:00Z","title":"${if (id == LONG_THREAD) "Support escalations" else "Conversation ${id.removePrefix("t")}"}",
            "participants":[{"participantType":"user","id":"$ME","name":"Elodie Vasseur","agentId":null,"role":"member"},{"participantType":"user","id":"u2","name":"Amina Cherif","agentId":null,"role":"member"}]}}"""

    private fun message(id: String, threadId: String, author: Pair<String, String>, text: String, createdAt: String, reactions: String = "[]", attachments: String = "[]") =
        """{"alsoInChannel":false,"attachments":$attachments,"authorId":"${author.first}","authorName":"${author.second}","authorType":"user","createdAt":"$createdAt","id":"$id",
            "reactions":$reactions,"replyAuthors":[],"replyCount":0,"threadId":"$threadId","content":${JsonPrimitive(text)}}"""

    private fun longMessage(i: Int): Pair<String, String> {
        val id = "long-$i"
        val author = if (i % 3 == 0) ME to "Elodie Vasseur" else people[i % 4]
        val mention = if (i % 7 == 0) " @[Elodie Vasseur](user:$ME) can you check?" else ""
        val text = "Escalation $i: the customer reports the unit still hums after the firmware update, " +
            (if (i % 2 == 0) "and the replacement has not shipped yet." else "logs attached in the ticket.") + mention
        val reactions = if (i % 5 == 0) {
            """[{"count":2,"emoji":"👍","reacted":true,"users":[{"id":"$ME","name":"Elodie Vasseur"},{"id":"u4","name":"Margot Dufour"}]},{"count":1,"emoji":"🎉","reacted":false,"users":[{"id":"u3","name":"Lucas Moreau"}]}]"""
        } else {
            "[]"
        }
        val attachments = if (i % 13 == 0) {
            """[{"createdAt":"${at(LONG_COUNT - i.toLong())}","disposition":"inline","filename":"photo-$i.jpg","id":"img-$i","mimeType":"image/jpeg","ordinal":0,"sizeBytes":240000}]"""
        } else {
            "[]"
        }
        return id to message(id, LONG_THREAD, author, text, at((LONG_COUNT - i) * 7L), reactions, attachments)
    }

    private fun shortThread(id: String): List<Pair<String, String>> = (0 until 20).map { i ->
        val mid = "$id-$i"
        mid to message(mid, id, if (i % 2 == 0) ME to "Elodie Vasseur" else people[i % 4], "Message $i of $id", at((20 - i) * 11L))
    }

    private fun download(fileId: String, imageBase: String): String {
        val n = fileId.removePrefix("img-").toIntOrNull() ?: 0
        return """{"data":{"app":"kernel","createdAt":"2026-11-28T09:00:00Z","delivery":"direct","disposition":"inline","downloadUrl":"$imageBase/$n","entityId":"$LONG_THREAD",
            "entityType":"message","filename":"photo-$n.jpg","id":"$fileId","mimeType":"image/jpeg","ordinal":0,"sizeBytes":240000,"storageKey":"perf/$fileId"}}"""
    }

    // ---- the device seams -----------------------------------------------------------------

    private object AlwaysOnline : Connectivity {
        override val online: StateFlow<Boolean> = MutableStateFlow(true)
    }

    private object LockOff : AppLockSettings {
        override val enabled: StateFlow<Boolean> = MutableStateFlow(false)

        override fun setEnabled(value: Boolean) = Unit
    }

    /** The realtime socket: connects and stays open, silent. */
    private object SilentSocket : WsTransport {
        override suspend fun connect(url: String): WsConnection {
            val incoming = Channel<WsIncoming>(Channel.UNLIMITED)
            return object : WsConnection {
                override val incoming = incoming

                override suspend fun send(text: String) = Unit

                override suspend fun close(code: Int) {
                    incoming.close()
                }
            }
        }
    }
}
