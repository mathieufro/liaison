// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

/**
 * THE NETWORK, INJECTED. Every request the call engine makes, against the
 * calls REST (apps/api modules/calls/routes.ts and chunk-routes.ts). The app's
 * Kotlin Multiplatform core implements it with its own session (bearer,
 * refresh, Keystore-held credential, so a ring answered on a locked phone can
 * still join); [OkHttpCallsApi] is the reference implementation the tests use.
 *
 * Every call answers an [ApiResult] and never throws for an HTTP or network
 * failure. Status 0 is "no connection"; 401 tells the engine the session was
 * refused (the host refreshes it, [CallsHost.onSessionRefused]).
 */
interface CallsApi {
    /** The signed-in server's origin (`https://host[:port]`), null when signed out. A ring naming another server is refused. */
    fun serverOrigin(): String?

    /**
     * This API bound to the server it names now, for one ring or call's whole life: the
     * engine sends that call's every request (poll, join, chunks, leave, end) through it,
     * so a server the app switches to meanwhile never gets them. An API of one fixed
     * server (like [OkHttpCallsApi]) is already bound.
     */
    fun bindToCall(): CallsApi = this

    /** `POST /api/threads/:threadId/calls {deviceId, ring?}`: start, or join the thread's live call. */
    suspend fun start(threadId: String, deviceId: String, ring: List<String>): ApiResult<JoinGrant>

    /** `POST /api/calls/:id/join {deviceId}`: answers this person's ring. */
    suspend fun join(callId: String, deviceId: String): ApiResult<JoinGrant>

    /** `POST /api/calls/:id/decline`. */
    suspend fun decline(callId: String): ApiResult<Unit>

    /** `POST /api/calls/:id/leave {deviceId, finalSeq}`: finalSeq is the last chunk seq given out, -1 when none. */
    suspend fun leave(callId: String, deviceId: String, finalSeq: Int): ApiResult<Unit>

    /** `POST /api/calls/:id/end`: the starter ends it for everyone. */
    suspend fun end(callId: String): ApiResult<Unit>

    /** `GET /api/calls/:id/ring`: the ring poll (D18). A 404 (no such ring) is `Failure(404, …)`. */
    suspend fun ringState(callId: String): ApiResult<RingPoll>

    /** `POST /api/calls/:id/chunks`, body `audio/mp4`, headers from [ChunkHeaders.toMap]. */
    suspend fun uploadChunk(callId: String, headers: ChunkHeaders, audio: ByteArray): ApiResult<Unit>
}

sealed interface ApiResult<out T> {
    data class Ok<T>(val value: T) : ApiResult<T>

    /** `status` 0: no connection. `code`/`message` from the `{ error: { message, code? } }` envelope. */
    data class Failure(val status: Int, val code: String?, val message: String) : ApiResult<Nothing>
}

/** `JoinGrant` (apps/api modules/calls/service.ts), the answer of start and /join. */
data class JoinGrant(
    val callId: String,
    val threadId: String,
    val callStatus: String,
    val transcription: Boolean,
    val token: String,
    /** The media server, wss:// (ws:// only for a loopback or emulator host). */
    val url: String,
    val identity: String,
    val serverNowMs: Long,
)

/** `GET /api/calls/:id/ring` (D18): state ringing|answered|declined|cancelled|expired. */
data class RingPoll(val state: String, val callStatus: String?)
