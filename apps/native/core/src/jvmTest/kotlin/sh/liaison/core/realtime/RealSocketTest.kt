// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.receiveText
import io.ktor.server.response.header
import io.ktor.server.response.respondText
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.routing
import io.ktor.server.websocket.WebSockets
import io.ktor.server.websocket.webSocket
import io.ktor.websocket.CloseReason
import io.ktor.websocket.Frame
import io.ktor.websocket.close
import io.ktor.websocket.readText
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.api.PROFILE
import sh.liaison.core.api.TEST_CLIENT
import sh.liaison.core.auth.AuthState
import sh.liaison.core.auth.AuthStore
import sh.liaison.core.auth.SignOutReason
import sh.liaison.core.cache.CacheCollection
import sh.liaison.core.cache.JvmCacheDriverFactory
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.contract.ListThreadsDataItem
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.platform.InMemorySecureStore
import sh.liaison.core.platform.platformHttpEngine
import sh.liaison.core.server.ServerConnection
import sh.liaison.core.server.ServerOrigin
import sh.liaison.core.server.SessionScope

/**
 * The socket transport and the wired realtime session against a real local server (CIO,
 * jvm), through the platform engine (OkHttp, cookies off): P1C-4, P1C-5, P1C-6, P1C-12.
 */
class RealSocketTest {
    /** Headers of every upgrade and request the server saw, by path. */
    private val seenHeaders = ConcurrentHashMap<String, CopyOnWriteArrayList<Map<String, String?>>>()
    private val toClient = Channel<String>(Channel.UNLIMITED)
    private val fromClient = Channel<String>(Channel.UNLIMITED)
    private val logouts = CopyOnWriteArrayList<String>()

    private fun record(path: String, headers: io.ktor.http.Headers) {
        val picked = listOf(HttpHeaders.Cookie, HttpHeaders.UserAgent, HttpHeaders.Authorization, HttpHeaders.Origin, "X-Liaison-Native", "X-Liaison-Client", "X-Request-Id")
            .associateWith { headers[it] }
        seenHeaders.getOrPut(path) { CopyOnWriteArrayList() }.add(picked)
    }

    private val server: EmbeddedServer<*, *> =
        embeddedServer(CIO, port = 0, host = "127.0.0.1") {
            install(WebSockets)
            routing {
                get("/set-cookie") {
                    record("/set-cookie", call.request.headers)
                    call.response.header(HttpHeaders.SetCookie, "sid=secret; Path=/")
                    call.respondText("ok")
                }
                get("/after-cookie") {
                    record("/after-cookie", call.request.headers)
                    call.respondText(call.request.headers[HttpHeaders.Cookie] ?: "none")
                }
                get("/api/users/me") {
                    record("/api/users/me", call.request.headers)
                    call.respondText(PROFILE, io.ktor.http.ContentType.Application.Json)
                }
                post("/api/auth/ws-ticket") {
                    record("/api/auth/ws-ticket", call.request.headers)
                    call.respondText("""{"data":{"ticket":"tk 1"}}""", io.ktor.http.ContentType.Application.Json)
                }
                post("/api/auth/logout") {
                    logouts += call.receiveText()
                    call.respondText("""{"data":{"message":"ok"}}""", io.ktor.http.ContentType.Application.Json)
                }
                webSocket("/ws") {
                    record("/ws?" + call.request.queryParameters["ticket"], call.request.headers)
                    val pump = launch { for (text in toClient) if (text == "CLOSE-4010") close(CloseReason(4010, "stale")) else send(Frame.Text(text)) }
                    try {
                        for (frame in incoming) if (frame is Frame.Text) fromClient.send(frame.readText())
                    } finally {
                        pump.cancel()
                    }
                }
            }
        }.start(wait = false)

    private val port: Int = runBlocking { server.engine.resolvedConnectors().first().port }
    private val origin = ServerOrigin.parse("http://127.0.0.1:$port")!!
    private val confined = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    private val scope = CoroutineScope(SupervisorJob() + confined)

    @AfterTest
    fun stop() {
        scope.cancel()
        confined.close()
        server.stop(100, 500)
    }

    private fun api(): LiaisonApi = LiaisonApi(origin, TEST_CLIENT, AuthStore(origin, InMemorySecureStore()), engine = platformHttpEngine())

    @Test
    fun thePlatformEngineNeverSendsBackACookieTheServerSet() = runBlocking {
        val api = api()
        api.http.get("${origin.origin}/set-cookie").bodyAsText()
        assertEquals("none", api.http.get("${origin.origin}/after-cookie").bodyAsText())
        assertNull(seenHeaders["/after-cookie"]!!.single()[HttpHeaders.Cookie])
    }

    @Test
    fun theTransportUpgradesWithTheNativeHeadersAndCarriesFramesAndCloseCodes() = runBlocking {
        val api = api()
        api.http.get("${origin.origin}/set-cookie").bodyAsText()
        val connection = withTimeout(10_000) { api.webSocketTransport().connect("${origin.wsOrigin}/ws?ticket=t1") }
        waitUntil { seenHeaders["/ws?t1"] != null }
        val upgrade = seenHeaders["/ws?t1"]!!.single()
        assertEquals("1", upgrade["X-Liaison-Native"])
        assertEquals(TEST_CLIENT.clientHeader, upgrade["X-Liaison-Client"])
        assertEquals(TEST_CLIENT.userAgent, upgrade[HttpHeaders.UserAgent])
        assertTrue(sh.liaison.core.log.TraceId.PATTERN.matches(upgrade["X-Request-Id"]!!))
        assertNull(upgrade[HttpHeaders.Cookie], "no cookie on the upgrade either")
        assertNull(upgrade[HttpHeaders.Origin])

        connection.send("""{"type":"ping"}""")
        assertEquals("""{"type":"ping"}""", withTimeout(5_000) { fromClient.receive() })
        toClient.send("""{"type":"pong"}""")
        assertEquals(WsIncoming.Text("""{"type":"pong"}"""), withTimeout(5_000) { connection.incoming.receive() })
        toClient.send("CLOSE-4010")
        val closed = withTimeout(5_000) { connection.incoming.receive() }
        assertEquals(4010, assertIs<WsIncoming.Closed>(closed).code)
    }

    @Test
    fun theWiredSessionAppliesEventsToTheCacheAndEndsWithTheUsersSession() = runBlocking {
        val cache = LiaisonCache(JvmCacheDriverFactory().create())
        val connection = ServerConnection(
            origin, TEST_CLIENT, InMemorySecureStore(), engine = platformHttpEngine(), cache = cache, cacheDispatcher = confined,
        )
        connection.auth.saveSession("A0", "R0")
        withContext(confined) { connection.loadProfile() }
        val me = SessionScope(origin, "o1", "u1")
        assertEquals(me, connection.sessionScope.value)
        withContext(confined) { cache.putThreads(me, listOf(thread("t1"))) }

        val online = object : Connectivity { override val online = MutableStateFlow(true) }
        val realtime = withContext(confined) { connection.openRealtime(online, scope).also { it.connect() } }
        val hello = ContractJson.parseToJsonElement(withTimeout(10_000) { fromClient.receive() })
        assertEquals("hello", hello.jsonObjectString("type"))
        assertEquals("Bearer A0", seenHeaders["/api/auth/ws-ticket"]!!.single()[HttpHeaders.Authorization])
        assertTrue(seenHeaders.keys.contains("/ws?tk 1"), "the ticket is percent-encoded into the URL and decoded by the server")

        // No screen collects events: the cache still hears it, then the cursor moves.
        toClient.send("""{"type":"event","eventId":7,"payload":{"app":"kernel","entity":"thread","action":"update","entityId":"t1","orgId":"o1","data":{"id":"t1"}}}""")
        waitUntil { withContext(confined) { cache.cursors.load(me) } == 7L }
        assertTrue(withContext(confined) { cache.isStale(me, CacheCollection.Threads) })
        assertEquals(RealtimeStatus.CONNECTED, realtime.status.value)

        // The user signs out: the server's per-user rows, the cursor and the socket go.
        connection.signIn.logout()
        assertEquals(AuthState.SignedOut(SignOutReason.USER), connection.auth.state.value)
        assertTrue(logouts.single().contains("R0"))
        assertNull(connection.sessionScope.value)
        assertEquals(emptyList(), withContext(confined) { cache.threads(me).value })
        assertEquals(0L, withContext(confined) { cache.cursors.load(me) })
        waitUntil { realtime.status.value == RealtimeStatus.DISCONNECTED }
    }

    private suspend fun waitUntil(condition: suspend () -> Boolean) {
        withTimeout(10_000) { while (!condition()) delay(10) }
    }

    private fun kotlinx.serialization.json.JsonElement.jsonObjectString(key: String): String? =
        (this as kotlinx.serialization.json.JsonObject)[key]?.let { (it as kotlinx.serialization.json.JsonPrimitive).content }

    private fun thread(id: String) =
        ContractJson.decodeFromString(
            ListThreadsDataItem.serializer(),
            """{"createdAt":"2026-11-01T00:00:00Z","discoverable":false,"handle":"h-$id","id":"$id","isMuted":false,
               "isPinned":false,"isPinnedByUser":false,"notifyAllPosts":false,"participants":[],"tainted":false,
               "type":"thread","unreadCount":0,"updatedAt":"2026-11-01T10:00:00Z","title":"T $id"}""",
        )
}
