// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.api

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.auth.AuthStore
import sh.liaison.core.log.LogLevel
import sh.liaison.core.log.Logger
import sh.liaison.core.platform.ClientInfo
import sh.liaison.core.platform.ClientPlatform
import sh.liaison.core.platform.InMemorySecureStore
import sh.liaison.core.server.ServerOrigin

val TEST_SERVER: ServerOrigin = ServerOrigin.parse("https://liaison.example.com")!!
val TEST_CLIENT: ClientInfo = ClientInfo(ClientPlatform.IOS, "2.0.0")

/** One request the fake server saw. */
class Seen(val data: HttpRequestData) {
    val path: String get() = data.url.encodedPath
    val body: String get() = (data.body as? TextContent)?.text ?: ""
    val json: JsonObject get() = Json.parseToJsonElement(body).jsonObject
    fun header(name: String): String? = data.headers[name]
    fun bodyString(key: String): String? = json[key]?.jsonPrimitive?.content
}

class LogLine(val level: LogLevel, val message: String, val traceId: String?)

class RecordingLogger : Logger {
    val lines = MutableStateFlow<List<LogLine>>(emptyList())
    override fun log(level: LogLevel, message: String, traceId: String?) {
        lines.update { it + LogLine(level, message, traceId) }
    }
}

/** A MockEngine-backed server plus a client wired to it. */
class FakeServer(
    val handler: suspend MockRequestHandleScope.(Seen) -> HttpResponseData,
) {
    private val seenFlow = MutableStateFlow<List<Seen>>(emptyList())
    val seen: List<Seen> get() = seenFlow.value
    val store = InMemorySecureStore()
    val logger = RecordingLogger()

    val engine = MockEngine { request ->
        val s = Seen(request)
        seenFlow.update { it + s }
        handler(s)
    }

    fun seen(path: String): List<Seen> = seen.filter { it.path == path }

    fun authStore(scope: TestScope): AuthStore = AuthStore(TEST_SERVER, store, logger, StandardTestDispatcher(scope.testScheduler))

    fun api(scope: TestScope, auth: AuthStore = authStore(scope), retryPolicy: RetryPolicy = RetryPolicy()): LiaisonApi =
        LiaisonApi(TEST_SERVER, TEST_CLIENT, auth, logger, engine, retryPolicy)
}

fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK, vararg headers: Pair<String, String>): HttpResponseData =
    respond(
        body,
        status,
        headersOf(*(listOf(HttpHeaders.ContentType to listOf("application/json")) + headers.map { it.first to listOf(it.second) }).toTypedArray()),
    )

fun MockRequestHandleScope.error(status: HttpStatusCode, code: String?, message: String = "nope", extra: String = ""): HttpResponseData =
    json("""{"error":{${code?.let { "\"code\":\"$it\"," } ?: ""}"message":"$message"$extra}}""", status)

const val PROFILE = """{"data":{"id":"u1","orgId":"o1","email":"a@example.com","name":"Ada","status":"active","totpEnabled":false,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}}"""

fun tokens(access: String, refresh: String) = """{"data":{"accessToken":"$access","refreshToken":"$refresh"}}"""

fun MockRequestHandleScope.noContent(): HttpResponseData = respond("", HttpStatusCode.NoContent)
