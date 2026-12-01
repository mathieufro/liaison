// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import sh.liaison.calls.CallSnapshot
import sh.liaison.calls.TranscriptionStop
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.WsCallRingFrame

/** The call this device is in, as the screens show it (beside the engine's snapshot). */
data class CallSession(
    val server: String,
    val threadId: String,
    /** The conversation's name, for "Call in {thread}". */
    val threadTitle: String,
    /** A 1:1: the other person's name ("Calling {name}…" until they join). */
    val calleeName: String?,
    val group: Boolean,
    val callId: String? = null,
    val startedAt: String? = null,
    val offsetMs: Long = 0,
    val identity: String? = null,
    val joinedAtServerMs: Long? = null,
    /** When this phone first saw someone else in the room (the duration's fallback start). */
    val firstOtherAtMs: Long? = null,
)

/** A ring the app shows itself while in front (beside the system's ring). */
data class IncomingRing(
    val server: String,
    val callId: String,
    val threadId: String,
    val callerName: String,
    /** This device is in another call: answering leaves it. */
    val inAnotherCall: Boolean,
)

/** What the call screen and the call bar draw (null: no call on this device). */
data class ActiveCallView(val snapshot: CallSnapshot, val session: CallSession?)

/**
 * THE APP'S SIDE OF THE PHONE'S ONE CALL (ui:call-entry, ui:call-incoming, ui:call-screen).
 * Process-wide like the engine: the screens start, answer, join and leave through it; the
 * workspaces feed it their socket's rings, ring cancels and `kernel:call` events. It keeps
 * what the engine does not (the conversation's name, the start time, the clock offset,
 * this device's identity) and never holds audio itself.
 */
class CallsController(
    private val engine: CallEnginePort,
    private val bridge: CoreCallsApi?,
    private val scope: CoroutineScope,
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    private val _session = MutableStateFlow<CallSession?>(null)
    private val _socketRing = MutableStateFlow<IncomingRing?>(null)

    val snapshot: StateFlow<CallSnapshot> get() = engine.state
    val session: StateFlow<CallSession?> = _session.asStateFlow()

    /** The call screen's subject: a live call of this device (connecting or connected). */
    val active: StateFlow<ActiveCallView?> = combine(engine.state, _session) { s, session ->
        if (s.phase == "connecting" || s.phase == "connected") ActiveCallView(s, session) else null
    }.stateIn(scope, SharingStarted.Eagerly, null)

    /**
     * The ring the app shows in front: the engine's (a push or a socket ring it took), or a
     * socket ring that came while this device is already in a call ("answering leaves it").
     */
    val incoming: StateFlow<IncomingRing?> = combine(engine.state, _socketRing, _session) { s, socket, session ->
        when {
            s.phase == "ringing" && s.callId != null -> IncomingRing(
                server = bridge?.serverOrigin() ?: session?.server.orEmpty(),
                callId = s.callId!!,
                threadId = s.threadId.orEmpty(),
                callerName = s.callerName.orEmpty(),
                inAnotherCall = false,
            )
            socket != null && socket.callId != s.callId -> socket.copy(inAnotherCall = s.phase == "connecting" || s.phase == "connected")
            else -> null
        }
    }.stateIn(scope, SharingStarted.Eagerly, null)

    init {
        scope.launch {
            engine.state.collect { s ->
                when (s.phase) {
                    // The engine bound the call to its server: /leave and the last piece go there.
                    "idle", "ended" -> _session.value = null
                    "connected" -> if (s.participants.any { !it.isLocal }) {
                        _session.update { it?.takeIf { x -> x.firstOtherAtMs == null }?.copy(firstOtherAtMs = nowMs()) ?: it }
                    }
                }
                // A ring answered here, or one the engine moved past: the in-app copy goes.
                val socket = _socketRing.value
                if (socket != null && s.callId == socket.callId && s.phase != "ringing") _socketRing.value = null
            }
        }
    }

    /** Whether this device is in [threadId]'s call now (the Call control hides then). */
    fun inCallOn(threadId: String): Boolean {
        val s = engine.state.value
        return (s.phase == "connecting" || s.phase == "connected") && (s.threadId == threadId || _session.value?.threadId == threadId)
    }

    /**
     * Start a call on [threadId] of [server], or join the one running there (the server
     * answers a start on a live call's thread with that call). [ring]: the people a group
     * call rings (empty rings nobody in a group; a 1:1 rings the other by the server's rule).
     */
    fun start(server: String, threadId: String, threadTitle: String, calleeName: String?, group: Boolean, ring: List<String> = emptyList()) {
        bridge?.pin(server)
        _session.value = CallSession(server, threadId, threadTitle, calleeName, group)
        engine.start(threadId, ring)
    }

    /**
     * The API of the live call's server, for the call screen's own requests (Ring…, the
     * transcription switch, the people list): never the server shown, which may be another.
     */
    fun callApi(): LiaisonApi? = _session.value?.server?.takeIf { it.isNotEmpty() }?.let { bridge?.apiOf(it) }

    /**
     * Answer a ring ([IncomingRing]); in another call, the engine leaves that one first: its
     * last piece and /leave go to its own server and finish before this /join goes out.
     */
    fun answer(ring: IncomingRing, threadTitle: String, group: Boolean) {
        if (ring.server.isNotEmpty()) bridge?.pin(ring.server)
        _socketRing.value = null
        _session.value = CallSession(ring.server, ring.threadId, threadTitle, null, group)
        engine.answer(ring.callId)
    }

    fun decline(ring: IncomingRing) {
        if (_socketRing.value?.callId == ring.callId) _socketRing.value = null
        // A ring the engine is not showing (the in-app copy while in a call) goes to its own server.
        if (ring.server.isNotEmpty() && engine.state.value.callId != ring.callId) bridge?.pin(ring.server)
        engine.decline(ring.callId)
    }

    fun leave() = engine.leave()

    fun setMuted(muted: Boolean) = engine.setMicrophoneEnabled(!muted)

    fun setSpeaker(on: Boolean) = engine.setSpeakerEnabled(on)

    fun setCamera(on: Boolean) = engine.setCameraEnabled(on)

    /** Presents this device's screen ([consent]: the system's capture consent result) or stops. */
    fun setScreenShare(on: Boolean, consent: android.content.Intent? = null) = engine.setScreenShareEnabled(on, consent)

    /** The engine and the server reported what a start or a join answered. */
    fun onGrant(grant: CallGrant) {
        _session.update { s ->
            val base = s?.takeIf { it.threadId == grant.threadId } ?: CallSession(grant.server, grant.threadId, "", null, group = false)
            base.copy(
                server = grant.server,
                callId = grant.callId,
                startedAt = grant.startedAt,
                offsetMs = grant.offsetMs,
                identity = grant.identity,
                joinedAtServerMs = grant.joinedAtServerMs,
            )
        }
    }

    /** The conversation's name became known (the screen opened after an answer from the lock screen). */
    fun describe(threadId: String, title: String, calleeName: String?, group: Boolean) {
        _session.update { s -> if (s?.threadId == threadId && s.threadTitle.isEmpty()) s.copy(threadTitle = title, calleeName = calleeName, group = group) else s }
    }

    // ---- the workspaces' socket ----

    /**
     * An FCM push: a ring goes to the engine (pinned to its server first, when this device
     * holds a session there and is not busy). Answers whether it was a ring.
     */
    fun onPush(data: Map<String, String>, holdsSession: (String) -> Boolean): Boolean {
        if (data["type"] != "call_ring") return false
        val server = data["server"]
        val s = engine.state.value
        val busy = s.phase == "ringing" || s.phase == "connecting" || s.phase == "connected"
        if (!busy && server != null && holdsSession(server)) {
            sh.liaison.calls.RingPayloads.normaliseOrigin(server)?.let { bridge?.pin(it) }
        }
        return engine.handlePush(data)
    }

    /** A `call_ring` frame of [server]'s socket. */
    fun onRingFrame(server: String, frame: WsCallRingFrame) {
        if (frame.expiresAt <= nowMs()) return
        val s = engine.state.value
        val busy = s.phase == "ringing" || s.phase == "connecting" || s.phase == "connected"
        if (!busy) {
            // The engine's own ring path: the system ring, the poll, the deadline.
            bridge?.pin(server)
            if (engine.handlePush(CallLogic.pushData(frame, server))) return
        }
        if (s.callId == frame.callId) return
        _socketRing.value = IncomingRing(server, frame.callId, frame.threadId, frame.callerName, inAnotherCall = busy)
    }

    /** `call_ring_cancel`: answered elsewhere, declined, cancelled by the caller or expired. */
    fun onRingCancel(callId: String) {
        if (_socketRing.value?.callId == callId) _socketRing.value = null
        engine.ringCancelled(callId)
    }

    /** A `kernel:call` event of [server] (every member of the thread gets them). */
    fun onCallEvent(server: String, event: CallEvent) {
        if (event.over) onRingCancel(event.callId)
        val s = engine.state.value
        val session = _session.value
        val mine = s.callId == event.callId && (s.phase == "connecting" || s.phase == "connected") && (session == null || session.server == server)
        if (!mine) return
        if (event.over) {
            engine.leave()
            return
        }
        if (!event.transcription || event.transcriptionOffAt != null) engine.stopTranscription(TranscriptionStop.OFF)
        if (CallLogic.otherDeviceTookOver(session?.identity ?: s.identity, session?.joinedAtServerMs, event)) {
            engine.stopTranscription(TranscriptionStop.OTHER_DEVICE)
        }
    }

    /**
     * "Sign out" of [server], BEFORE its session ends: the call there stops and its close
     * (last piece, /leave) finishes under the session that made it. Bounded: a close that
     * cannot reach the server does not hold the sign-out past [timeoutMs].
     */
    suspend fun closeFor(server: String, timeoutMs: Long = 25_000) {
        onSignedOut(server)
        withTimeoutOrNull(timeoutMs) { engine.awaitClosed() }
    }

    /** [server]'s session ended on this device: its ring and its call stop. */
    fun onSignedOut(server: String) {
        if (_socketRing.value?.server == server) _socketRing.value = null
        if (_session.value?.server == server || bridge?.serverOrigin() == server) {
            engine.signedOut()
            _session.value = null
        }
        // The engine bound the call to its server: the pin only names the next call's.
        if (bridge?.pinned == server) bridge.unpin()
    }
}
