// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.server.ServerOrigin
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/**
 * 4.7.2 guard, rule 4: the frame client sends the access token and nothing else of the session,
 * only to the app's own routes; every refused vector is refused before any request.
 */
class FrameHttpClientTest {
    private val server = ServerOrigin.parse("https://liaison.example.com")!!
    private val sent = mutableListOf<HttpRequestData>()
    private var status = HttpStatusCode.OK
    private var unauthorizedOnce = false

    private val tokens = object : FrameTokenSource {
        var fresh = 0
        var current = "access-1"
        override suspend fun accessToken() = current
        override suspend fun freshAccessToken(rejected: String): String? {
            fresh++
            current = "access-${fresh + 1}"
            return current
        }
    }
    private var now = 1_000_000L

    private val engine = MockEngine { request ->
        sent += request
        val code = if (unauthorizedOnce) {
            unauthorizedOnce = false
            HttpStatusCode.Unauthorized
        } else status
        respond("""{"data":{"ok":true}}""", code, headersOf(HttpHeaders.ContentType, "application/json"))
    }

    private val client = FrameHttpClient(server, tokens, "Liaison/2.0.0 (android)", engine) { now }

    @Test
    fun ownRouteCarriesTheAccessTokenAndNothingElse() = runTest {
        val value = FrameHttpClient.valueOf(client.appRequest("fixture", "/api/apps/fixture/items?q=a b"))
        assertEquals(JsonObject(mapOf("ok" to JsonPrimitive(true))), value)
        val request = sent.single()
        assertEquals("https://liaison.example.com/api/apps/fixture/items?q=a%20b", request.url.toString())
        assertEquals("Bearer access-1", request.headers[HttpHeaders.Authorization])
        val names = request.headers.names().map { it.lowercase() }.toSet()
        assertTrue("x-liaison-native" !in names, "the frame client never sends the native marker")
        assertTrue(names.none { it.contains("refresh") || it == "cookie" }, "no refresh token, no cookie: $names")
        assertEquals(setOf("authorization", "user-agent", "accept"), names)
        assertTrue(request.body.toString().let { !it.contains("refresh") })
    }

    @Test
    fun everyRefusedVectorIsRefusedBeforeAnyRequest() = runTest {
        val root = Json.parseToJsonElement(File("../parity/frame-path-vectors.json").readText()) as JsonObject
        val app = root["app"]!!.jsonPrimitive.content
        val refused = (root["cases"] as JsonArray).map { it as JsonObject }.filter { it["own"] == null || it["own"] is JsonNull }
        check(refused.size > 10)
        for (case in refused) {
            val path = case["path"]!!.jsonPrimitive.content
            assertFailsWith<FrameCallException>(path) { client.appRequest(app, path) }
            assertFailsWith<FrameCallException>(path) { client.appRequest(app, path, "POST", "{}") }
        }
        assertFailsWith<FrameCallException> { client.appRequest("parity-fixture", "/api/apps/parity-fixture/../../auth/refresh") }
        assertFailsWith<FrameCallException> { client.appRequest("parity-fixture", "/api/apps/tickets/teams") }
        assertEquals(0, sent.size)
    }

    @Test
    fun aRejectedTokenAsksTheSessionOnceThenGivesUp() = runTest {
        unauthorizedOnce = true
        client.appRequest("fixture", "/api/apps/fixture/items")
        assertEquals(listOf("Bearer access-1", "Bearer access-2"), sent.map { it.headers[HttpHeaders.Authorization] })
        assertEquals(1, tokens.fresh)

        sent.clear()
        status = HttpStatusCode.Unauthorized
        val response = client.appRequest("fixture", "/api/apps/fixture/items")
        assertEquals(401, response.status)
        assertEquals(1, sent.size, "within the window a 401 goes back as is, never a loop")
    }

    @Test
    fun anAppRouteAnswering401NeverRotatesTheSessionMoreThanOncePerWindow() = runTest {
        // ACS-3: the app's own handler answers 401 to every call, at the gate's 50 calls/s.
        status = HttpStatusCode.Unauthorized
        repeat(50) { assertEquals(401, client.appRequest("fixture", "/api/apps/fixture/x").status) }
        assertEquals(1, tokens.fresh, "one rotation for 50 rejected calls")
        assertEquals(51, sent.size)
        // The window passes: one more rotation at most.
        now += FrameHttpClient.REFRESH_WINDOW_MS
        repeat(10) { client.appRequest("fixture", "/api/apps/fixture/x") }
        assertEquals(2, tokens.fresh)
    }

    @Test
    fun aTokenTheSessionAlreadyReplacedIsRetriedWithTheNewOneWithoutARotation() = runTest {
        val refreshes = tokens.fresh
        // Another part of the app rotated meanwhile: the session holds a newer token.
        val stale = object : FrameTokenSource {
            var calls = 0
            override suspend fun accessToken() = if (calls++ == 0) "old" else "newer"
            override suspend fun freshAccessToken(rejected: String) = "newer"
        }
        val c = FrameHttpClient(server, stale, "t", engine) { now }
        unauthorizedOnce = true
        assertEquals(200, c.appRequest("fixture", "/api/apps/fixture/x").status)
        assertEquals(listOf("Bearer old", "Bearer newer"), sent.map { it.headers[HttpHeaders.Authorization] })
        assertEquals(refreshes, tokens.fresh)
    }

    @Test
    fun personOnlyToolsAndBadBodiesAreRefused() = runTest {
        assertFailsWith<FrameCallException> { client.invokeTool("kernel", "contacts_address_verify", JsonObject(emptyMap())) }
        assertFailsWith<FrameCallException> { client.appRequest("kernel", "/api/apps/kernel/tools/contacts_address_verify", "POST", "{}") }
        assertFailsWith<FrameCallException> { client.appRequest("fixture", "/api/apps/fixture/items", "POST", "not json") }
        assertFailsWith<FrameCallException> { client.appRequest("fixture", "/api/apps/fixture/items", "TRACE") }
        assertEquals(0, sent.size)
    }

    @Test
    fun toolRunsUseTheParamsEnvelope() = runTest {
        client.invokeTool("fixture", "items_list", JsonObject(mapOf("threadId" to JsonPrimitive("t1"))))
        val request = sent.single()
        assertEquals("/api/apps/fixture/tools/items_list", request.url.encodedPath)
        val body = (request.body as io.ktor.http.content.ByteArrayContent).bytes().decodeToString()
        assertEquals("""{"params":{"threadId":"t1"},"threadId":"t1"}""", body)
    }

    @Test
    fun answersReadAsTheWebClientReadsThem() {
        fun r(type: String, body: String, code: Int = 200) = FrameResponse(code, type, body.encodeToByteArray())
        assertEquals(JsonNull, FrameHttpClient.valueOf(r("application/json", """{"data":null}""")))
        assertEquals(Json.parseToJsonElement("[1]"), FrameHttpClient.valueOf(r("application/json", "[1]")))
        assertEquals(JsonPrimitive("hi"), FrameHttpClient.valueOf(r("text/plain", "hi")))
        assertEquals(JsonNull, FrameHttpClient.valueOf(r("application/json", "")))
        val error = assertFailsWith<FrameCallException> { FrameHttpClient.valueOf(r("application/json", """{"error":{"message":"nope"}}""", 403)) }
        assertEquals("nope", error.message)
        assertFailsWith<FrameCallException> { FrameHttpClient.valueOf(r("text/html", "<html>")) }
    }

    @Test
    fun aRefusedToolKeepsItsCodeForTheFrame() {
        // A tool refusal is written for an agent; the code lets the app say it to a person.
        val refused = FrameResponse(
            400, "application/json",
            """{"error":{"message":"Draft d1 is a scheduled row; pass applies.","code":"applies_required"}}""".encodeToByteArray(),
        )
        val error = assertFailsWith<FrameCallException> { FrameHttpClient.valueOf(refused) }
        assertEquals("applies_required", error.code)
        val answer = FrameProtocol.failure(7, error.message ?: "", code = error.code)
        assertEquals("applies_required", answer["code"]!!.jsonPrimitive.content)
        assertEquals("Draft d1 is a scheduled row; pass applies.", answer["error"]!!.jsonPrimitive.content)
        // No code, or one that is not a code, sends none.
        val plain = assertFailsWith<FrameCallException> {
            FrameHttpClient.valueOf(FrameResponse(400, "application/json", """{"error":{"message":"x","code":"Not A Code"}}""".encodeToByteArray()))
        }
        assertEquals(null, plain.code)
        assertEquals(null, FrameProtocol.failure(8, "x")["code"])
    }
}
