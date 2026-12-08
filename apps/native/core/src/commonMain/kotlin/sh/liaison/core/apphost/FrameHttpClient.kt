// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import io.ktor.client.HttpClient
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.request.headers
import io.ktor.client.request.request
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsBytes
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.content.ByteArrayContent
import io.ktor.utils.io.CancellationException
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.platform.platformHttpEngine
import sh.liaison.core.server.ServerOrigin

/**
 * Where the frame client gets its bearer. The frame client never sees the refresh token and
 * never refreshes: [freshAccessToken] asks the session (the app's own [LiaisonApi]), which runs
 * its single-flight refresh as for any other 401.
 */
interface FrameTokenSource {
    /** The access token in memory now, or null when signed out. */
    suspend fun accessToken(): String?

    /** A new access token after [rejected] got a 401, or null when the session ended. */
    suspend fun freshAccessToken(rejected: String): String?
}

/**
 * The session's tokens for the frame client: access tokens only, refreshed by the session. The
 * rejected token goes along: when the session already holds a newer one, that one comes back
 * and nothing rotates.
 */
class SessionFrameTokens(private val api: LiaisonApi) : FrameTokenSource {
    override suspend fun accessToken(): String? = runCatching { api.auth.currentAccessToken() }.getOrNull()

    override suspend fun freshAccessToken(rejected: String): String? =
        try {
            api.refreshRejectedAccessToken(rejected)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
}

/** An answer of the frame client. */
class FrameResponse(val status: Int, val contentType: String, val body: ByteArray) {
    val ok: Boolean get() = status in 200..299
}

/**
 * A refusal or failure a frame's call is answered with (the message goes back to the frame), with
 * the server's machine code when it named one (`error.code` of a refused tool), so an app can tell
 * a person what happened instead of showing the text written for an agent.
 */
class FrameCallException(message: String, val code: String? = null) : Exception(message)

/** A call this host does not draw yet: answered `{error: "unsupported", method}`, like an unknown one. */
class FrameUnsupportedException(val method: String) : Exception("unsupported")

/**
 * The only HTTP client a frame's calls go through (4.7.2 guard, rule 4). A Ktor client of its
 * own, separate from [LiaisonApi]:
 *
 * - it reaches only `/api/apps/<app>/...` of the calling app (normalised by [FramePaths]) and
 *   the bytes of a file the host entitled the frame to (`/api/files/<id>/inline`);
 * - it carries the current access token and nothing else of the session: no refresh token, no
 *   `X-Liaison-Native` (the server refuses the marker on `/api/apps/...`), no cookie, no redirect;
 * - a 401 asks the session for a fresh token once ([FrameTokenSource]), then gives up; and an
 *   app's own route answering 401 again and again never rotates the session's tokens more
 *   than once per [REFRESH_WINDOW_MS] (ACS-3): within the window the 401 goes back as is.
 */
class FrameHttpClient(
    private val server: ServerOrigin,
    private val tokens: FrameTokenSource,
    private val userAgent: String,
    engine: HttpClientEngine = platformHttpEngine(),
    private val clock: () -> Long = ::appHostNowMs,
) {
    /** When this client last asked the session for a fresh token (null: never). */
    private var lastRefreshAt: Long? = null

    private val http: HttpClient = HttpClient(engine) {
        expectSuccess = false
        followRedirects = false
        install(HttpTimeout) {
            connectTimeoutMillis = 15_000
            requestTimeoutMillis = 60_000
            socketTimeoutMillis = 60_000
        }
    }

    /** A request to the app's own routes; refused (before any request) for any other path. */
    suspend fun appRequest(app: String, path: String, method: String = "GET", jsonBody: String? = null): FrameResponse {
        val own = FramePaths.appOwnRoute(app, path)
            ?: throw FrameCallException("fetch: only this app's own routes (/api/apps/$app/...)")
        val verb = method.uppercase()
        if (verb !in ALLOWED_METHODS) throw FrameCallException("fetch: unsupported method $verb")
        PersonOnly.route(verb, own)?.let { throw FrameCallException(PersonOnly.refusal(it)) }
        // As the web host: a body is a JSON string the app built itself.
        if (jsonBody != null && runCatching { FrameProtocol.json.parseToJsonElement(jsonBody) }.isFailure) {
            throw FrameCallException("fetch($path): body string is not JSON, only JSON requests supported")
        }
        return send(verb, own, if (verb == "GET") null else jsonBody)
    }

    /** Runs one of the app's own tools (`POST /api/apps/<app>/tools/<tool>`, the `params` envelope). */
    suspend fun invokeTool(app: String, tool: String, args: JsonObject): FrameResponse {
        // `kernel:slots.list` is the one kernel shim a frame calls by tool name (the server
        // answers the slot's panels for this person); any other name keeps the app's alphabet.
        if (!TOOL_NAME.matches(tool) && tool != SLOTS_LIST) throw FrameCallException("invokeTool: a tool name is required")
        PersonOnly.tool(app, tool)?.let { throw FrameCallException(PersonOnly.refusal(it)) }
        val body = buildJsonObject {
            put("params", args)
            (args["threadId"] as? JsonPrimitive)?.takeIf { it.isString }?.let { put("threadId", it) }
        }
        return appRequest(app, "/api/apps/$app/tools/$tool", "POST", body.toString())
    }

    /** The bytes of a file the caller already entitled this frame to. */
    suspend fun entitledFileBytes(fileId: String): FrameResponse {
        val path = FramePaths.fileInlinePath(fileId) ?: throw FrameCallException("openFile: a file id is required")
        return send("GET", path, null)
    }

    private suspend fun send(method: String, path: String, jsonBody: String?): FrameResponse {
        var token = tokens.accessToken() ?: throw FrameCallException("signed out")
        var retried = false
        while (true) {
            val response = http.request(server.origin + path) {
                this.method = HttpMethod.parse(method)
                headers {
                    append(HttpHeaders.Authorization, "Bearer $token")
                    append(HttpHeaders.UserAgent, userAgent)
                    append(HttpHeaders.Accept, "application/json, */*")
                }
                if (jsonBody != null) setBody(ByteArrayContent(jsonBody.encodeToByteArray(), ContentType.Application.Json))
            }
            if (response.status.value == 401 && !retried && mayRefresh(token)) {
                retried = true
                token = tokens.freshAccessToken(token) ?: throw FrameCallException("signed out")
                continue
            }
            return FrameResponse(
                response.status.value,
                response.headers[HttpHeaders.ContentType].orEmpty(),
                response.bodyAsBytes(),
            )
        }
    }

    /**
     * Whether a 401 with [rejected] may ask the session for a fresh token: always when the
     * session already moved on (no rotation happens), else once per [REFRESH_WINDOW_MS].
     */
    private suspend fun mayRefresh(rejected: String): Boolean {
        val current = tokens.accessToken()
        if (current != null && current != rejected) return true
        val now = clock()
        val last = lastRefreshAt
        if (last != null && now - last in 0 until REFRESH_WINDOW_MS) return false
        lastRefreshAt = now
        return true
    }

    fun close() = http.close()

    companion object {
        val ALLOWED_METHODS: Set<String> = setOf("GET", "POST", "PUT", "PATCH", "DELETE")

        /** At most one token rotation a frame's 401s can cause in this window. */
        const val REFRESH_WINDOW_MS: Long = 60_000
        private val TOOL_NAME = Regex("^[A-Za-z0-9_.-]{1,128}$")

        /** A machine code the server names a refusal with (`applies_required`). */
        private val CODE = Regex("^[a-z][a-z0-9_]{0,79}$")
        const val SLOTS_LIST = "kernel:slots.list"

        /**
         * What a frame's `fetch` resolves to, as the web's api client: a JSON envelope's `data`,
         * other JSON as is, text as a string, nothing as null. A failure throws with the server's
         * error message.
         */
        fun valueOf(response: FrameResponse): JsonElement {
            val type = response.contentType.lowercase()
            val text = response.body.decodeToString()
            if (!response.ok) {
                val error = runCatching {
                    (FrameProtocol.json.parseToJsonElement(text) as? JsonObject)?.get("error") as? JsonObject
                }.getOrNull()
                val message = (error?.get("message") as? JsonPrimitive)?.content
                val code = (error?.get("code") as? JsonPrimitive)?.content?.takeIf { CODE.matches(it) }
                throw FrameCallException(message ?: "HTTP ${response.status}", code)
            }
            if (text.isBlank()) return JsonNull
            if (type.contains("json")) {
                val json = runCatching { FrameProtocol.json.parseToJsonElement(text) }.getOrElse {
                    throw FrameCallException("the server answered invalid JSON")
                }
                return if (json is JsonObject && "data" in json) json["data"] ?: JsonNull else json
            }
            if (type.startsWith("text/html")) throw FrameCallException("the server answered a web page, not data")
            return JsonPrimitive(text)
        }
    }
}
