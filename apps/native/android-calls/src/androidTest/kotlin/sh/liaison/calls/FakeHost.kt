// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import java.util.concurrent.CopyOnWriteArrayList

/** An in-process API for the device tests: answers what each test sets, records every call. */
class FakeApi(private val origin: String = "https://liaison.test") : CallsApi {
    val calls = CopyOnWriteArrayList<String>()
    val chunks = CopyOnWriteArrayList<ChunkHeaders>()
    @Volatile var ring: ApiResult<RingPoll> = ApiResult.Ok(RingPoll("ringing", "ringing"))
    @Volatile var grant: ApiResult<JoinGrant> = ApiResult.Failure(0, null, "offline")

    override fun serverOrigin() = origin
    override suspend fun start(threadId: String, deviceId: String, ring: List<String>) =
        grant.also { calls += "start $threadId $deviceId $ring" }
    override suspend fun join(callId: String, deviceId: String) = grant.also { calls += "join $callId $deviceId" }
    override suspend fun decline(callId: String) = ApiResult.Ok(Unit).also { calls += "decline $callId" }
    override suspend fun leave(callId: String, deviceId: String, finalSeq: Int) =
        ApiResult.Ok(Unit).also { calls += "leave $callId $deviceId $finalSeq" }
    override suspend fun end(callId: String) = ApiResult.Ok(Unit).also { calls += "end $callId" }
    override suspend fun ringState(callId: String) = ring.also { calls += "ring $callId" }
    override suspend fun uploadChunk(callId: String, headers: ChunkHeaders, audio: ByteArray): ApiResult<Unit> {
        chunks += headers
        calls += "chunk $callId ${headers.seq} ${audio.size}"
        return ApiResult.Ok(Unit)
    }
}

class FakeHost(override val api: FakeApi = FakeApi()) : CallsHost {
    override fun deviceId() = "android-devicetest"
    override val notificationIcon: Int = android.R.drawable.ic_menu_call
    override val strings = CallStrings(
        ringChannel = "Incoming calls", ringChannelDescription = "Rings for calls", ongoingChannel = "Ongoing calls",
        incomingCall = "Incoming call", ongoingCall = "Call", answer = "Answer", decline = "Decline", hangUp = "Hang up",
        mute = "Mute", unmute = "Unmute", speaker = "Speaker", speakerOff = "Speaker off", camera = "Camera",
        cameraOff = "Camera off", connecting = "Connecting", inCall = "In call", answeredElsewhere = "Answered elsewhere",
        declined = "Declined", missed = "Missed", ended = "Ended", failed = "Failed", noConnection = "No connection",
    )
}
