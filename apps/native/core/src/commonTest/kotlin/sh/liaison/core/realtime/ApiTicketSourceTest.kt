// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.withContext
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.api.TEST_SERVER
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.api.tokens
import sh.liaison.core.log.TraceId
import sh.liaison.core.server.SessionScope

/** The socket's tickets from the API (P1C-4): headers, refresh, and the terminal states. */
class ApiTicketSourceTest {
    private val ticket = "/api/auth/ws-ticket"
    private val refresh = "/api/auth/refresh"

    /** ws-ticket answers [onTicket] for the bearer it got; refresh rotates to A1/R1. */
    private fun server(onTicket: (bearer: String?) -> Pair<HttpStatusCode, String>) =
        FakeServer { seen ->
            when (seen.path) {
                ticket -> onTicket(seen.header(HttpHeaders.Authorization)).let { (status, body) -> json(body, status) }
                refresh -> json(tokens("A1", "R1"))
                else -> error(HttpStatusCode.NotFound, null)
            }
        }

    private suspend fun signedIn(server: FakeServer, scope: TestScope): LiaisonApi =
        server.api(scope).also { it.auth.saveSession("A0", "R0") }

    @Test
    fun theTicketCallCarriesTheNativeHeadersAndTheBearer() = runTest {
        val server = server { HttpStatusCode.OK to """{"data":{"ticket":"tk"}}""" }
        assertEquals("tk", ApiTicketSource(signedIn(server, this)).ticket(false))
        val call = server.seen(ticket).single()
        assertEquals("POST", call.data.method.value)
        assertEquals("Bearer A0", call.header(HttpHeaders.Authorization))
        assertEquals("1", call.header(LiaisonApi.NATIVE_HEADER))
        assertEquals("ios/2.0.0", call.header(LiaisonApi.CLIENT_HEADER))
        assertEquals("Liaison/2.0.0 (ios)", call.header(HttpHeaders.UserAgent))
        assertTrue(TraceId.PATTERN.matches(call.header(LiaisonApi.REQUEST_ID_HEADER)!!))
        assertNull(call.header(HttpHeaders.Cookie))
    }

    @Test
    fun a401RefreshesOnceThenRetries() = runTest {
        val server = server { bearer -> if (bearer == "Bearer A1") HttpStatusCode.OK to """{"data":{"ticket":"tk"}}""" else HttpStatusCode.Unauthorized to """{"error":{"message":"expired"}}""" }
        assertEquals("tk", ApiTicketSource(signedIn(server, this)).ticket(false))
        assertEquals(1, server.seen(refresh).size)
        assertEquals(listOf("Bearer A0", "Bearer A1"), server.seen(ticket).map { it.header(HttpHeaders.Authorization) })
    }

    @Test
    fun aForcedRefreshRotatesFirstWhateverTheTokenInMemory() = runTest {
        val server = server { HttpStatusCode.OK to """{"data":{"ticket":"tk"}}""" }
        ApiTicketSource(signedIn(server, this)).ticket(true)
        assertEquals(listOf(refresh, ticket), server.seen.map { it.path })
        assertEquals("Bearer A1", server.seen(ticket).single().header(HttpHeaders.Authorization))
    }

    @Test
    fun refusalsMapToTheSocketsStates() = runTest {
        suspend fun refusal(status: HttpStatusCode, body: String): Throwable {
            val server = server { status to body }
            return assertFailsWith<Exception> { ApiTicketSource(signedIn(server, this)).ticket(false) }
        }
        val update = refusal(HttpStatusCode.UpgradeRequired, """{"error":{"message":"update","code":"CLIENT_UPDATE_REQUIRED","minimum":"2.1.0"}}""")
        assertEquals(426, (update as WsTicketException).status)
        val suspended = refusal(HttpStatusCode.Forbidden, """{"error":{"message":"suspended","code":"org_suspended"}}""")
        assertEquals(403, (suspended as WsTicketException).status)
        assertEquals("org_suspended", suspended.code)
        val moving = refusal(HttpStatusCode.ServiceUnavailable, """{"error":{"message":"moving","code":"org_moving"}}""")
        assertEquals(503 to "org_moving", (moving as WsTicketException).status to moving.code)
    }

    @Test
    fun anEndedSessionIsAuthLost() = runTest {
        val server = FakeServer { seen ->
            when (seen.path) {
                ticket -> error(HttpStatusCode.Unauthorized, null, "expired")
                else -> error(HttpStatusCode.Unauthorized, null, "Invalid session")
            }
        }
        assertFailsWith<RealtimeAuthLostException> { ApiTicketSource(signedIn(server, this)).ticket(false) }
    }

    @Test
    fun theSocketStopsOnA426TicketAndOnAnEndedSession() = runTest {
        for ((answer, expected) in listOf(
            (HttpStatusCode.UpgradeRequired to """{"error":{"message":"update"}}""") to RealtimeStatus.CLIENT_UPDATE_REQUIRED,
            (HttpStatusCode.Unauthorized to """{"error":{"message":"expired"}}""") to RealtimeStatus.AUTH_LOST,
        )) {
            val server = FakeServer { seen ->
                when (seen.path) {
                    ticket -> json(answer.second, answer.first)
                    else -> error(HttpStatusCode.Unauthorized, null, "Invalid session")
                }
            }
            val api = signedIn(server, this)
            val transport = RealtimeClientTest.FakeTransport { testScheduler.currentTime }
            val client = RealtimeClient(
                wsBaseUrl = TEST_SERVER.wsOrigin,
                tickets = ApiTicketSource(api),
                transport = transport,
                cursors = InMemoryCursorStore(),
                cursorScope = { SessionScope(TEST_SERVER, "o1", "u1") },
                connectivity = RealtimeClientTest.FakeConnectivity(),
                scope = backgroundScope,
                clock = Clock { testScheduler.currentTime },
            )
            client.connect()
            // The engine answers on its own threads: wait in real time.
            repeat(400) {
                runCurrent()
                if (client.status.value == expected) return@repeat
                withContext(Dispatchers.Default) { delay(5) }
            }
            assertEquals(expected, client.status.value)
            assertEquals(0, transport.urls.size, "no socket without a ticket")
        }
    }
}
