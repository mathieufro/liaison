// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import android.content.Context
import android.content.Intent
import android.view.View
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.flow.StateFlow
import sh.liaison.calls.ApiResult
import sh.liaison.calls.CallEngine
import sh.liaison.calls.CallSnapshot
import sh.liaison.calls.CallStrings
import sh.liaison.calls.CallsApi
import sh.liaison.calls.CallsHost
import sh.liaison.calls.ChunkHeaders
import sh.liaison.calls.JoinGrant
import sh.liaison.calls.RingPoll
import sh.liaison.calls.TranscriptionStop
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.GetCallData
import sh.liaison.core.contract.JoinCallRequest
import sh.liaison.core.contract.LeaveCallRequest
import sh.liaison.core.contract.StartCallRequest
import sh.liaison.core.platform.SecureStore
import sh.liaison.mobile.R

/** What a start or join answered, for the call screen (the engine keeps only the media grant). */
data class CallGrant(
    val server: String,
    val callId: String,
    val threadId: String,
    val startedAt: String?,
    val startedBy: String?,
    val transcription: Boolean,
    val identity: String,
    /** Server ms minus this phone's ms at the answer (the clock offset, R1-C9). */
    val offsetMs: Long,
    /** When this device joined, on the server's clock (D32's order). */
    val joinedAtServerMs: Long,
)

/**
 * The calls REST for the engine, through the core's own session of the call's server
 * (bearer, single-flight refresh, Keystore-held credential). [pin] names the server the
 * NEXT ring or call belongs to (the server on screen otherwise); the engine binds each
 * ring and call to its server once ([bindToCall]) and sends every request of that call
 * there, whatever is pinned or shown later.
 */
class CoreCallsApi(
    /** A signed-in server's API (null when this device holds no session for it): one per server, shared with the app. */
    private val apiFor: (String) -> LiaisonApi?,
    /** The server the app shows now (null signed out). */
    private val activeServer: () -> String?,
    private val onGrant: (CallGrant) -> Unit = {},
    private val nowMs: () -> Long = System::currentTimeMillis,
) : CallsApi {
    @Volatile var pinned: String? = null
        private set

    /** The next ring or call goes to [server] (a ring's server, a started call's). */
    fun pin(server: String) {
        pinned = server
    }

    fun unpin() {
        pinned = null
    }

    /** [server]'s API, for the call screen's own requests (the call's server, not the one shown). */
    fun apiOf(server: String): LiaisonApi? = apiFor(server)

    override fun serverOrigin(): String? = pinned ?: activeServer()

    /** Bound to the server named now; its API is resolved once, for the call's whole life (CAL-1, CAL-4). */
    override fun bindToCall(): CallsApi {
        val server = serverOrigin() ?: return ServerCallsApi(null, null, onGrant, nowMs)
        return ServerCallsApi(server, apiFor(server), onGrant, nowMs)
    }

    override suspend fun start(threadId: String, deviceId: String, ring: List<String>) = bindToCall().start(threadId, deviceId, ring)

    override suspend fun join(callId: String, deviceId: String) = bindToCall().join(callId, deviceId)

    override suspend fun decline(callId: String) = bindToCall().decline(callId)

    override suspend fun leave(callId: String, deviceId: String, finalSeq: Int) = bindToCall().leave(callId, deviceId, finalSeq)

    override suspend fun end(callId: String) = bindToCall().end(callId)

    override suspend fun ringState(callId: String) = bindToCall().ringState(callId)

    override suspend fun uploadChunk(callId: String, headers: ChunkHeaders, audio: ByteArray) = bindToCall().uploadChunk(callId, headers, audio)

    companion object {
        /** An [ApiError] as the engine reads a failure: status 0 is no connection. */
        fun failure(e: ApiError): ApiResult.Failure = when (e) {
            is ApiError.Http -> ApiResult.Failure(e.status, e.code, e.serverMessage)
            is ApiError.Offline -> ApiResult.Failure(0, null, e.message.orEmpty())
            is ApiError.RateLimited -> ApiResult.Failure(429, e.code, e.message.orEmpty())
            is ApiError.ClientUpdateRequired -> ApiResult.Failure(426, null, e.serverMessage)
            else -> ApiResult.Failure(401, "signed_out", e.message.orEmpty())
        }
    }
}

/**
 * One ring's or call's server: [server]'s one API (the app's own connection of it), the
 * same object for every request of the call. Null: no session there (every request
 * answers "signed out").
 */
class ServerCallsApi(
    private val server: String?,
    private val api: LiaisonApi?,
    private val onGrant: (CallGrant) -> Unit,
    private val nowMs: () -> Long,
) : CallsApi {
    override fun serverOrigin(): String? = server

    private suspend fun <T> call(block: suspend (LiaisonApi) -> T): ApiResult<T> {
        val api = api ?: return ApiResult.Failure(401, "signed_out", "Not signed in")
        return try {
            ApiResult.Ok(block(api))
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            CoreCallsApi.failure(e)
        }
    }

    private fun grant(call: GetCallData, token: String, url: String, identity: String, serverNowMs: Long, sentAt: Long): JoinGrant {
        val receivedAt = nowMs()
        val offset = serverNowMs - (sentAt + receivedAt) / 2
        server?.let { onGrant(CallGrant(it, call.id, call.threadId, call.startedAt, call.startedBy, call.transcription, identity, offset, serverNowMs)) }
        return JoinGrant(call.id, call.threadId, call.status.wire, call.transcription, token, url, identity, serverNowMs)
    }

    override suspend fun start(threadId: String, deviceId: String, ring: List<String>): ApiResult<JoinGrant> = call { api ->
        val sentAt = nowMs()
        val d = api.startCall(threadId, StartCallRequest(deviceId, ring.ifEmpty { null }))
        grant(d.call, d.token, d.url, d.identity, d.serverNowMs, sentAt)
    }

    override suspend fun join(callId: String, deviceId: String): ApiResult<JoinGrant> = call { api ->
        val sentAt = nowMs()
        val d = api.joinCall(callId, JoinCallRequest(deviceId))
        grant(d.call, d.token, d.url, d.identity, d.serverNowMs, sentAt)
    }

    override suspend fun decline(callId: String): ApiResult<Unit> = call { it.declineCall(callId); Unit }

    override suspend fun leave(callId: String, deviceId: String, finalSeq: Int): ApiResult<Unit> =
        call { it.leaveCall(callId, LeaveCallRequest(deviceId, finalSeq.toLong())); Unit }

    override suspend fun end(callId: String): ApiResult<Unit> = call { it.endCall(callId); Unit }

    override suspend fun ringState(callId: String): ApiResult<RingPoll> = call { api ->
        val r = api.getMyCallRing(callId)
        RingPoll(r.state.wire, r.callStatus.wire)
    }

    override suspend fun uploadChunk(callId: String, headers: ChunkHeaders, audio: ByteArray): ApiResult<Unit> = call { api ->
        api.uploadCallChunk(
            id = callId,
            deviceId = headers.deviceId,
            seq = headers.seq.toLong(),
            capturedAtMs = headers.capturedAtServerMs,
            durationMs = maxOf(1L, headers.durationMs),
            final = headers.final,
            audio = audio,
        )
        Unit
    }
}

/** This install's call device id (`x-call-device`): stable across launches, `^[A-Za-z0-9_-]{1,64}$`. */
fun callDeviceId(store: SecureStore): String {
    val key = "calls.deviceId"
    store.get(key)?.takeIf { Regex("^[A-Za-z0-9_-]{1,64}$").matches(it) }?.let { return it }
    val id = "android-" + java.util.UUID.randomUUID().toString().replace("-", "")
    store.set(key, id)
    return id
}

/** The engine's copy, from the app's generated string resources. */
fun callStrings(context: Context): CallStrings {
    fun s(id: Int) = context.getString(id)
    return CallStrings(
        ringChannel = s(R.string.native_calls_ringChannel),
        ringChannelDescription = s(R.string.native_calls_ringChannelDescription),
        ongoingChannel = s(R.string.native_calls_ongoingChannel),
        incomingCall = s(R.string.calls_ringBody),
        ongoingCall = s(R.string.native_calls_ongoingCall),
        answer = s(R.string.calls_ui_answer),
        decline = s(R.string.calls_ui_decline),
        hangUp = s(R.string.calls_ui_leave),
        mute = s(R.string.calls_ui_mute),
        unmute = s(R.string.calls_ui_unmute),
        speaker = s(R.string.native_calls_speakerOn),
        speakerOff = s(R.string.native_calls_speakerOff),
        camera = s(R.string.calls_ui_cameraOn),
        cameraOff = s(R.string.calls_ui_cameraOff),
        connecting = s(R.string.calls_ui_connecting),
        inCall = s(R.string.calls_ui_inProgress),
        answeredElsewhere = s(R.string.native_calls_answeredElsewhere),
        declined = s(R.string.calls_ui_cardDeclined),
        missed = s(R.string.calls_ui_cardMissed),
        ended = s(R.string.calls_cardEnded),
        failed = s(R.string.calls_cardFailed),
        noConnection = s(R.string.native_calls_noConnection),
        transcribing = s(R.string.calls_ui_transcribing),
        transcriptionOff = s(R.string.calls_ui_transcriptionOff),
        transcribingOtherDevice = s(R.string.calls_ui_transcribingOtherDevice),
    )
}

/** What the app gives the engine (installed from Application.onCreate). */
class AppCallsHost(
    private val context: Context,
    override val api: CoreCallsApi,
    private val store: SecureStore,
) : CallsHost {
    override fun deviceId(): String = callDeviceId(store)

    override val strings: CallStrings by lazy { callStrings(context) }

    override val notificationIcon: Int = R.drawable.ic_stat_liaison

    /**
     * The app's call screen, through its non-exported door: MainActivity opens it over the
     * conversation (the app lock applies); nothing rides on MainActivity's intent.
     */
    override fun appCallIntent(context: Context): Intent =
        Intent(context, CallScreenTapActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
}

/** The engine as the app uses it: one seam, so the controller's tests drive a fake. */
interface CallEnginePort {
    val state: StateFlow<CallSnapshot>

    fun handlePush(data: Map<String, String>): Boolean

    fun start(threadId: String, ring: List<String>)

    fun answer(callId: String)

    fun decline(callId: String)

    fun leave()

    fun ringCancelled(callId: String)

    fun signedOut()

    fun setMicrophoneEnabled(enabled: Boolean)

    fun setSpeakerEnabled(enabled: Boolean)

    fun setCameraEnabled(enabled: Boolean)

    fun stopTranscription(reason: TranscriptionStop)

    /** Waits until the last call's close (last piece, /leave, against its server) finished. */
    suspend fun awaitClosed() = Unit

    fun createVideoView(context: Context, identity: String): View? = null

    /** A view of [identity]'s shared screen (null when none can be drawn now). */
    fun createScreenView(context: Context, identity: String): View? = null

    fun releaseVideoView(view: View) = Unit

    /** Presents this device's screen ([consent]: the system's capture consent) or stops. */
    fun setScreenShareEnabled(enabled: Boolean, consent: Intent?) = Unit
}

/** The process's one [CallEngine]. */
object LiveCallEngine : CallEnginePort {
    override val state: StateFlow<CallSnapshot> get() = CallEngine.state

    override fun handlePush(data: Map<String, String>): Boolean = CallEngine.handlePush(data)

    override fun start(threadId: String, ring: List<String>) = CallEngine.start(threadId, ring)

    override fun answer(callId: String) = CallEngine.answer(callId)

    override fun decline(callId: String) = CallEngine.decline(callId)

    override fun leave() = CallEngine.leave()

    override fun ringCancelled(callId: String) = CallEngine.ringCancelled(callId)

    override fun signedOut() = CallEngine.signedOut()

    override fun setMicrophoneEnabled(enabled: Boolean) = CallEngine.setMicrophoneEnabled(enabled)

    override fun setSpeakerEnabled(enabled: Boolean) = CallEngine.setSpeakerEnabled(enabled)

    override fun setCameraEnabled(enabled: Boolean) = CallEngine.setCameraEnabled(enabled)

    override fun stopTranscription(reason: TranscriptionStop) = CallEngine.stopTranscription(reason)

    override suspend fun awaitClosed() = CallEngine.awaitClosed()

    override fun createVideoView(context: Context, identity: String): View? = CallEngine.createVideoView(context, identity)

    override fun createScreenView(context: Context, identity: String): View? = CallEngine.createVideoView(context, identity, screen = true)

    override fun releaseVideoView(view: View) = CallEngine.releaseVideoView(view)

    override fun setScreenShareEnabled(enabled: Boolean, consent: Intent?) = CallEngine.setScreenShareEnabled(enabled, consent)
}
