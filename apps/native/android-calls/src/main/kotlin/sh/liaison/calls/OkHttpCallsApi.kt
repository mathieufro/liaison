// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * The reference [CallsApi] over OkHttp, with a bearer from `bearer`. The app's
 * KMP core has its own implementation (its HTTP client and session); this one
 * is what the module's tests (and a host with nothing better) use.
 */
class OkHttpCallsApi(
    origin: String,
    private val bearer: suspend () -> String?,
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .followRedirects(false)
        .build(),
) : CallsApi {
    private val origin: String = RingPayloads.normaliseOrigin(origin)
        ?: throw IllegalArgumentException("not an http(s) origin: $origin")

    override fun serverOrigin(): String = origin

    override suspend fun start(threadId: String, deviceId: String, ring: List<String>) =
        grant(post("/api/threads/$threadId/calls", json(ApiJson.startBody(deviceId, ring))))

    override suspend fun join(callId: String, deviceId: String) =
        grant(post("/api/calls/$callId/join", json(ApiJson.deviceBody(deviceId))))

    override suspend fun decline(callId: String) = unit(post("/api/calls/$callId/decline", json("{}")))

    override suspend fun leave(callId: String, deviceId: String, finalSeq: Int) =
        unit(post("/api/calls/$callId/leave", json(ApiJson.leaveBody(deviceId, finalSeq))))

    override suspend fun end(callId: String) = unit(post("/api/calls/$callId/end", json("{}")))

    override suspend fun ringState(callId: String): ApiResult<RingPoll> {
        val (status, body) = send(Request.Builder().url(origin + "/api/calls/$callId/ring").get(), emptyMap())
        if (status !in 200..299) return failure(status, body)
        return ApiJson.ringPoll(body.orEmpty())?.let { ApiResult.Ok(it) } ?: ApiResult.Failure(status, null, "Malformed ring")
    }

    override suspend fun uploadChunk(callId: String, headers: ChunkHeaders, audio: ByteArray): ApiResult<Unit> {
        val map = headers.toMap()
        val body = audio.toRequestBody(map.getValue("content-type").toMediaType())
        return unit(send(Request.Builder().url(origin + "/api/calls/$callId/chunks").post(body), map - "content-type"))
    }

    private fun json(s: String): RequestBody = s.toRequestBody(JSON)

    private suspend fun post(path: String, body: RequestBody) =
        send(Request.Builder().url(origin + path).post(body), emptyMap())

    private suspend fun send(builder: Request.Builder, headers: Map<String, String>): Pair<Int, String?> {
        val token = bearer()
        for ((k, v) in headers) builder.header(k, v)
        builder.header("Accept", "application/json")
        if (token != null) builder.header("Authorization", "Bearer $token")
        return withContext(Dispatchers.IO) {
            try {
                client.newCall(builder.build()).execute().use { it.code to it.body?.string() }
            } catch (e: IOException) {
                0 to e.message
            }
        }
    }

    private fun grant(r: Pair<Int, String?>): ApiResult<JoinGrant> {
        val (status, body) = r
        if (status !in 200..299) return failure(status, body)
        return ApiJson.joinGrant(body.orEmpty())?.let { ApiResult.Ok(it) }
            ?: ApiResult.Failure(status, null, "Malformed join grant")
    }

    private fun unit(r: Pair<Int, String?>): ApiResult<Unit> =
        if (r.first in 200..299) ApiResult.Ok(Unit) else failure(r.first, r.second)

    private fun failure(status: Int, body: String?): ApiResult.Failure {
        if (status == 0) return ApiResult.Failure(0, null, "No connection to the server")
        val e = ApiJson.error(status, body)
        return ApiResult.Failure(status, e.code, e.message)
    }

    private companion object {
        val JSON = "application/json".toMediaType()
    }
}
