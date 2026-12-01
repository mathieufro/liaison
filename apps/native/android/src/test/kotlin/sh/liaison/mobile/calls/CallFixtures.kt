// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import sh.liaison.calls.CallParticipant
import sh.liaison.calls.CallSnapshot
import sh.liaison.calls.LinkQuality

/** Calls test data in the server's own shapes (api modules/calls service.ts). */
object CallFx {
    const val CALL = "0b6f7e0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b"
    const val THREAD = "1a2b3c4d-5e6f-4a1b-9c2d-3e4f5a6b7c8d"
    const val SERVER = "https://liaison.example.com"

    /** `cardMetadata` as the server writes it (live call: inCallIds; ended: empty). */
    fun cardJson(
        status: String = "ended",
        participantIds: List<String> = listOf("me", "u2"),
        inCallIds: List<String> = emptyList(),
        durationSec: Int? = 247,
        hasSummary: Boolean = true,
        transcript: String = "available",
        transcriptionOffAt: String? = null,
        transcriptDocumentId: String? = "doc-transcript",
        summaryDocumentId: String? = "doc-summary",
    ) = """{"type":"call","callId":"$CALL","status":"$status","startedBy":"u2","startedAt":"2026-11-28T09:00:00.000Z","scheduledAt":null,
        "endedAt":${if (status == "ended") "\"2026-11-28T09:04:07.000Z\"" else "null"},"durationSec":${durationSec ?: "null"},
        "participantIds":${participantIds.joinToString(",", "[", "]") { "\"$it\"" }},"inCallIds":${inCallIds.joinToString(",", "[", "]") { "\"$it\"" }},
        "transcriptionOffAt":${transcriptionOffAt?.let { "\"$it\"" } ?: "null"},"hasSummary":$hasSummary,"transcript":"$transcript",
        "transcriptDocumentId":${transcriptDocumentId?.let { "\"$it\"" } ?: "null"},"summaryDocumentId":${summaryDocumentId?.let { "\"$it\"" } ?: "null"}}"""

    fun meta(json: String): Map<String, JsonElement> = Json.parseToJsonElement(json).jsonObject

    /** `eventData` of a `kernel:call:*` event. */
    fun eventJson(status: String = "active", transcription: Boolean = true, offAt: String? = null, joined: String? = null, joinedAtMs: Long? = null) =
        """{"callId":"$CALL","threadId":"$THREAD","status":"$status","startedBy":"u2","transcription":$transcription,
            "transcriptionOffAt":${offAt?.let { "\"$it\"" } ?: "null"}${joined?.let { ""","joinedIdentity":"$it"""" } ?: ""}${joinedAtMs?.let { ""","joinedAtMs":$it""" } ?: ""}}"""

    fun eventData(json: String): JsonObject = Json.parseToJsonElement(json).jsonObject

    fun participant(identity: String, name: String, local: Boolean = false, speaking: Boolean = false, mic: Boolean = true, quality: LinkQuality = LinkQuality.GOOD) =
        CallParticipant(identity, name, local, speaking, mic, cameraEnabled = false, quality = quality)

    fun snapshot(
        phase: String,
        callId: String? = CALL,
        threadId: String? = THREAD,
        callerName: String? = null,
        identity: String? = "me:dev1",
        transcription: Boolean = true,
        recorder: String = "recording",
        participants: List<CallParticipant> = emptyList(),
        reconnecting: Boolean = false,
        mic: Boolean = true,
    ) = CallSnapshot(phase, callId, threadId, callerName, identity, "dev1", mic, false, false, recorder, null, null, transcription, reconnecting, participants)
}

/** The engine as the controller sees it, recording every call. */
class FakeEngine : CallEnginePort {
    val calls = mutableListOf<String>()
    val pushes = mutableListOf<Map<String, String>>()
    private val _state = MutableStateFlow(CallFx.snapshot("idle", callId = null, threadId = null, identity = null, recorder = "idle", transcription = false))
    override val state: StateFlow<CallSnapshot> = _state

    fun set(s: CallSnapshot) {
        _state.value = s
    }

    override fun handlePush(data: Map<String, String>): Boolean {
        pushes += data
        if (data["type"] != "call_ring") return false
        _state.update { CallFx.snapshot("ringing", callId = data["callId"], threadId = data["threadId"], callerName = data["callerName"], recorder = "idle") }
        return true
    }

    override fun start(threadId: String, ring: List<String>) {
        calls += "start $threadId $ring"
        _state.value = CallFx.snapshot("connecting", callId = null, threadId = threadId, recorder = "idle")
    }

    override fun answer(callId: String) {
        calls += "answer $callId"
        _state.value = CallFx.snapshot("connecting", callId = callId, recorder = "idle")
    }

    override fun decline(callId: String) {
        calls += "decline $callId"
    }

    override fun leave() {
        calls += "leave"
        _state.value = CallFx.snapshot("ended", recorder = "idle", transcription = false)
    }

    override fun ringCancelled(callId: String) {
        calls += "ringCancelled $callId"
    }

    override fun signedOut() {
        calls += "signedOut"
    }

    override fun setMicrophoneEnabled(enabled: Boolean) {
        calls += "mic $enabled"
    }

    override fun setSpeakerEnabled(enabled: Boolean) {
        calls += "speaker $enabled"
    }

    override fun setCameraEnabled(enabled: Boolean) {
        calls += "camera $enabled"
    }

    override fun stopTranscription(reason: sh.liaison.calls.TranscriptionStop) {
        calls += "stopTranscription ${reason.wire}"
    }

    /** Completed by the test: the last call's close (last piece, /leave) finished. */
    val closed = kotlinx.coroutines.CompletableDeferred<Unit>()

    override suspend fun awaitClosed() {
        calls += "awaitClosed"
        closed.await()
        calls += "closed"
    }

    /** The video views asked for, by identity (the tile keying test). */
    val videoViews = mutableListOf<String>()

    override fun createVideoView(context: android.content.Context, identity: String): android.view.View {
        videoViews += identity
        return android.view.View(context)
    }
}
