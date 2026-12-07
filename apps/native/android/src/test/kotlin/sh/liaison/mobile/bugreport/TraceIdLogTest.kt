// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.bugreport

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import java.util.Collections
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.platform.ClientInfo
import sh.liaison.core.platform.ClientPlatform
import sh.liaison.core.platform.InMemorySecureStore
import sh.liaison.core.server.ServerConnection
import sh.liaison.core.server.ServerOrigin

/**
 * S31: one trace id from the app to the server. The connection is wired as the app wires
 * it (LiaisonApplication.connectionFor: the logger is this server's RecentLogs), and the
 * fake server behaves as the API's request-id middleware does: it takes the call's
 * `X-Request-Id`, logs it and answers it in its own `X-Request-Id`. The id in the app's
 * log lines (what a bug report shows) must be the one the server logged, for a call that
 * succeeds and for one that fails (whose error carries the same id to the screen).
 */
class TraceIdLogTest {
    private val origin: ServerOrigin = ServerOrigin.parse("https://trace.example.com")!!

    /** The server's own log: the X-Request-Id of each request it received, by path. */
    private val serverLog: MutableList<Pair<String, String?>> = Collections.synchronizedList(mutableListOf())

    /** The server fails every call (a 500 with the error envelope). */
    @Volatile private var failing = false

    private val engine = MockEngine { request ->
        val id = request.headers[LiaisonApi.REQUEST_ID_HEADER]
        val path = request.url.encodedPath
        serverLog += path to id
        val headers = headersOf(
            HttpHeaders.ContentType to listOf("application/json"),
            LiaisonApi.REQUEST_ID_HEADER to listOfNotNull(id),
        )
        when {
            !failing && path == "/api/client-policy" ->
                respond(
                    """{"data":{"android":"2.0.0","desktop":"1.0.0","ios":"2.0.0","servedShell":false,"settingsSchema":1}}""",
                    HttpStatusCode.OK,
                    headers,
                )
            else -> respond("""{"error":{"code":"boom","message":"server error"}}""", HttpStatusCode.InternalServerError, headers)
        }
    }

    private fun connection() =
        ServerConnection(
            origin,
            ClientInfo(ClientPlatform.ANDROID, "2.0.0"),
            InMemorySecureStore(),
            RecentLogs.forServer(origin.origin),
            engine,
        )

    /** The trace ids of this server's app log lines. */
    private fun appTraceIds(): List<String> =
        RecentLogs.snapshot(origin.origin).mapNotNull { line -> Regex(""" trace=(\S+)$""").find(line)?.groupValues?.get(1) }

    @After
    fun clear() {
        RecentLogs.clear(origin.origin)
    }

    @Test
    fun theAppLogsTheIdTheServerReceivedAndAnswered() = runTest {
        RecentLogs.clear(origin.origin)
        connection().api.getClientPolicy()

        val (path, serverId) = serverLog.single()
        assertEquals("/api/client-policy", path)
        assertTrue("the call carried an X-Request-Id", !serverId.isNullOrBlank())
        val appIds = appTraceIds()
        assertTrue("the app logged the call (request and answer lines)", appIds.size >= 2)
        assertEquals("every app log line of the call carries the server's id", setOf(serverId), appIds.toSet())
    }

    @Test
    fun aFailedCallShowsAndLogsTheSameIdTheServerLogged() = runTest {
        RecentLogs.clear(origin.origin)
        failing = true
        val error =
            try {
                connection().api.getClientPolicy()
                fail("a 500 throws")
                return@runTest
            } catch (e: ApiError) {
                e
            }

        val (path, serverId) = serverLog.single()
        assertEquals("/api/client-policy", path)
        assertTrue("the call carried an X-Request-Id", !serverId.isNullOrBlank())
        assertEquals("the error the app shows names the server's id", serverId, error.traceId)
        val appIds = appTraceIds()
        assertTrue("the app logged the failed call", appIds.isNotEmpty())
        assertEquals("every app log line of the call carries the server's id", setOf(serverId), appIds.toSet())
    }
}
