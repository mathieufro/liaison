// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.content.ContextCompat
import io.livekit.android.AudioOptions
import io.livekit.android.LiveKit
import io.livekit.android.LiveKitOverrides
import io.livekit.android.audio.NoAudioHandler
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.room.Room
import io.livekit.android.room.track.LocalAudioTrack
import io.livekit.android.room.track.Track
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** One snapshot of the phone's call, for the app's UI (and the call screen). */
data class CallSnapshot(
    /** idle | ringing | connecting | connected | ended */
    val phase: String,
    val callId: String?,
    val threadId: String?,
    val callerName: String?,
    val identity: String?,
    val deviceId: String,
    val micEnabled: Boolean,
    val cameraEnabled: Boolean,
    val speakerOn: Boolean,
    /** recording | idle | stopped */
    val recorder: String,
    val endReason: EndReason?,
    val error: String?,
)

/**
 * THE PHONE'S ONE CALL, process-wide (spec C5). Everything that can start or
 * touch a call goes through [dispatch]: the FCM ring ([handlePush], called by
 * the app's FirebaseMessagingService with the message's data), the ring
 * notification's buttons, the call screen, Telecom, and the app's own UI
 * ([start], [answer], [decline], [leave], …). It feeds the pure [RingMachine]
 * and carries out the effects it answers. Runs on the main thread; network
 * goes through the injected [CallsApi], encoding to a worker.
 */
@SuppressLint("StaticFieldLeak") // Holds the application context only.
object CallEngine {
    private const val TAG = "LiaisonCalls"
    private const val POLL_MS = 2_000L

    private lateinit var app: Context
    private lateinit var callsHost: CallsHost
    private lateinit var notifier: RingNotifier
    private lateinit var telecom: TelecomCalls

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val machine = RingMachine()

    private var pollJob: Job? = null
    private var tickJob: Job? = null
    private var roomJob: Job? = null
    private var room: Room? = null
    private var micTrack: LocalAudioTrack? = null
    private var recorder: ChunkRecorder? = null
    private var offsetMs = 0L
    private var leavingOnPurpose = false
    private var pendingRing: List<String> = emptyList()

    private var micEnabled = true
    private var cameraEnabled = false
    private var speakerOn = false
    private var recorderState = "idle"

    private val _state = MutableStateFlow(
        CallSnapshot("idle", null, null, null, null, "", true, false, false, "idle", null, null),
    )

    /** The call, for the app's UI. */
    val state: StateFlow<CallSnapshot> = _state.asStateFlow()

    val installed: Boolean get() = ::callsHost.isInitialized

    /** Once, from Application.onCreate. */
    fun install(context: Context, callsHost: CallsHost) {
        if (installed) return
        app = context.applicationContext
        this.callsHost = callsHost
        notifier = RingNotifier(app, callsHost)
        telecom = TelecomCalls(app, scope)
        publish()
    }

    internal fun host(): CallsHost = callsHost

    // ---- entry points ----

    /**
     * The FCM handoff: the data map of a message. Answers false when it is not
     * a ring (the caller handles it as a notification), true when it was one
     * (rung, or refused and logged).
     */
    fun handlePush(data: Map<String, String>): Boolean {
        check(installed) { "CallEngine.install first" }
        return when (val parsed = RingPayloads.parse(data, callsHost.api.serverOrigin())) {
            RingParse.NotARing -> false
            is RingParse.Invalid -> {
                Log.w(TAG, "ring refused: ${parsed.reason}")
                true
            }
            is RingParse.Ring -> {
                scope.launch { dispatch(RingEvent.Pushed(parsed.ring, System.currentTimeMillis() + offsetMs)) }
                true
            }
        }
    }

    fun start(threadId: String, ring: List<String> = emptyList()) {
        pendingRing = ring
        dispatch(RingEvent.Start(threadId))
    }

    fun answer(callId: String) = dispatch(RingEvent.Answer(callId))

    fun decline(callId: String) = dispatch(RingEvent.Decline(callId))

    /** The app's socket saw `call_ring_cancel` (faster than the poll while awake). */
    fun ringCancelled(callId: String) = dispatch(RingEvent.SocketCancelled(callId))

    /** Sign-out: whatever rings or runs stops. */
    fun signedOut() = dispatch(RingEvent.SessionCleared)

    fun leave() {
        when (val s = machine.state) {
            is CallState.InCall -> dispatch(RingEvent.Left(s.callId, EndReason.LEFT))
            is CallState.Joining -> if (s.callId.isNotEmpty()) dispatch(RingEvent.Left(s.callId, EndReason.LEFT))
            is CallState.Ringing -> dispatch(RingEvent.Decline(s.ring.callId))
            else -> Unit
        }
    }

    /** The starter's "End": leave, then end it for everyone. */
    fun end() {
        val id = (machine.state as? CallState.InCall)?.callId ?: return
        dispatch(RingEvent.Left(id, EndReason.LEFT))
        scope.launch { callsHost.api.end(id) }
    }

    fun setMicrophoneEnabled(enabled: Boolean) {
        micEnabled = enabled
        room?.let { r -> scope.launch { runCatching { r.localParticipant.setMicrophoneEnabled(enabled) } } }
        publish()
    }

    fun setCameraEnabled(enabled: Boolean) {
        cameraEnabled = enabled
        room?.let { r -> scope.launch { runCatching { r.localParticipant.setCameraEnabled(enabled) } } }
        publish()
    }

    fun setSpeakerEnabled(enabled: Boolean) {
        speakerOn = enabled
        telecom.setSpeaker(enabled)
        publish()
    }

    internal fun dispatch(event: RingEvent) {
        val effects = machine.on(event)
        for (fx in effects) run(fx)
        publish()
    }

    internal fun machineState(): CallState = machine.state

    // ---- effects ----

    private fun run(fx: RingEffect) {
        when (fx) {
            is RingEffect.ShowRing -> {
                notifier.showRing(fx.ring)
                telecom.addIncoming(
                    fx.ring,
                    onAnswer = { dispatch(RingEvent.Answer(fx.ring.callId)) },
                    onDisconnect = { onTelecomDisconnect(fx.ring.callId) },
                )
                tickJob?.cancel()
                tickJob = scope.launch {
                    while (isActive) {
                        delay(1_000)
                        dispatch(RingEvent.Tick(System.currentTimeMillis() + offsetMs))
                    }
                }
            }
            is RingEffect.StopRing -> {
                tickJob?.cancel()
                notifier.cancelRing()
                // null: this phone answered or moved on; Telecom's call carries on or is replaced.
                if (fx.reason != null) telecom.end(fx.reason)
            }
            is RingEffect.StartPolling -> startPolling(fx.callId)
            is RingEffect.StopPolling -> {
                pollJob?.cancel()
                pollJob = null
            }
            is RingEffect.Join -> {
                tickJob?.cancel()
                notifier.cancelRing()
                startCallService()
                telecom.answer()
                scope.launch { joinWith { callsHost.api.join(fx.callId, callsHost.deviceId()) } }
            }
            is RingEffect.StartCall -> {
                startCallService()
                val ring = pendingRing
                pendingRing = emptyList()
                scope.launch { joinWith { callsHost.api.start(fx.threadId, callsHost.deviceId(), ring) } }
            }
            is RingEffect.SendDecline -> scope.launch { refusedCheck(callsHost.api.decline(fx.callId)) }
            is RingEffect.Disconnect -> disconnect(fx.callId, fx.notifyServer)
        }
    }

    private fun refusedCheck(r: ApiResult<*>) {
        if (r is ApiResult.Failure && r.status == 401) callsHost.onSessionRefused()
    }

    private fun onTelecomDisconnect(callId: String) {
        when (val s = machine.state) {
            is CallState.Ringing -> if (s.ring.callId == callId) dispatch(RingEvent.Decline(callId))
            is CallState.InCall -> if (s.callId == callId) dispatch(RingEvent.Left(callId, EndReason.LEFT))
            else -> Unit
        }
    }

    private fun startPolling(callId: String) {
        pollJob?.cancel()
        pollJob = scope.launch {
            while (isActive) {
                delay(POLL_MS)
                when (val r = callsHost.api.ringState(callId)) {
                    is ApiResult.Ok -> dispatch(RingEvent.Polled(callId, r.value.state, r.value.callStatus))
                    is ApiResult.Failure -> when (r.status) {
                        404 -> dispatch(RingEvent.Polled(callId, null, null))
                        401 -> callsHost.onSessionRefused()
                        // Network trouble: keep ringing; the deadline (Tick) stops it.
                        else -> Unit
                    }
                }
            }
        }
    }

    private suspend fun joinWith(send: suspend () -> ApiResult<JoinGrant>) {
        val sentAt = System.currentTimeMillis()
        val r = send()
        val receivedAt = System.currentTimeMillis()
        val grant = when (r) {
            is ApiResult.Ok -> r.value
            is ApiResult.Failure -> {
                refusedCheck(r)
                dispatch(RingEvent.Failed(null, if (r.status == 0) callsHost.strings.noConnection else r.message))
                return
            }
        }
        offsetMs = clockOffset(sentAt, receivedAt, grant.serverNowMs)
        dispatch(RingEvent.Joined(grant.callId, grant.threadId, grant.identity))
        val inCall = machine.state as? CallState.InCall ?: return
        if (inCall.callId != grant.callId) return
        telecom.ensureActive(grant.callId, inCall.callerName ?: callsHost.strings.ongoingCall)
        connectRoom(grant)
    }

    private suspend fun connectRoom(grant: JoinGrant) {
        val r = LiveKit.create(
            app,
            overrides = LiveKitOverrides(
                // Telecom owns the audio route (speaker, earpiece, Bluetooth);
                // LiveKit's own AudioSwitch would fight it.
                audioOptions = if (telecom.available) AudioOptions(audioHandler = NoAudioHandler()) else AudioOptions(),
            ),
        )
        room = r
        leavingOnPurpose = false
        roomJob = scope.launch {
            r.events.collect { event ->
                when (event) {
                    is RoomEvent.Disconnected -> if (!leavingOnPurpose) {
                        dispatch(RingEvent.Left(grant.callId, EndReason.REMOTE_ENDED))
                    }
                    is RoomEvent.Reconnected -> attachRecorder()
                    else -> Unit
                }
            }
        }
        try {
            r.connect(grant.url, grant.token)
            r.localParticipant.setMicrophoneEnabled(micEnabled)
            if (cameraEnabled) r.localParticipant.setCameraEnabled(true)
        } catch (e: Exception) {
            Log.w(TAG, "connect failed", e)
            dispatch(RingEvent.Failed(grant.callId, callsHost.strings.failed))
            return
        }
        if (grant.transcription) {
            recorder = ChunkRecorder(
                callId = grant.callId,
                deviceId = callsHost.deviceId(),
                api = callsHost.api,
                scratchDir = app.cacheDir,
                serverOffsetMs = { offsetMs },
                onStopped = { scope.launch { recorderState = "stopped"; publish() } },
                onSessionRefused = { callsHost.onSessionRefused() },
            )
            recorderState = "recording"
            attachRecorder()
        }
        dispatch(RingEvent.Connected(grant.callId))
    }

    private fun attachRecorder() {
        val rec = recorder ?: return
        val track = room?.localParticipant?.getTrackPublication(Track.Source.MICROPHONE)?.track as? LocalAudioTrack
        if (track === micTrack) return
        micTrack?.removeSink(rec)
        micTrack = track
        track?.addSink(rec)
    }

    private fun disconnect(callId: String, notifyServer: Boolean) {
        leavingOnPurpose = true
        val r = room
        val rec = recorder
        room = null
        recorder = null
        micTrack?.let { t -> rec?.let { t.removeSink(it) } }
        micTrack = null
        roomJob?.cancel()
        roomJob = null
        recorderState = if (rec != null) "stopped" else "idle"
        telecom.end(EndReason.LEFT)
        scope.launch {
            val finalSeq = withContext(Dispatchers.IO) { rec?.stop() ?: -1 }
            r?.disconnect()
            r?.release()
            if (notifyServer) refusedCheck(callsHost.api.leave(callId, callsHost.deviceId(), finalSeq))
            stopCallService()
            recorderState = "idle"
            cameraEnabled = false
            speakerOn = false
            micEnabled = true
            publish()
        }
    }

    // ---- the foreground service ----

    private fun startCallService() {
        try {
            ContextCompat.startForegroundService(app, Intent(app, CallService::class.java))
        } catch (e: Exception) {
            // Android 12+ refuses a foreground service started from the
            // background; the call still connects while the app is visible.
            Log.w(TAG, "call service not started", e)
        }
    }

    private fun stopCallService() {
        app.stopService(Intent(app, CallService::class.java))
    }

    internal fun ongoingTitle(): String = when (val s = machine.state) {
        is CallState.InCall -> s.callerName ?: callsHost.strings.ongoingCall
        is CallState.Joining -> s.callerName ?: callsHost.strings.ongoingCall
        else -> callsHost.strings.ongoingCall
    }

    internal fun notifier(): RingNotifier = notifier

    // ---- state out ----

    private fun snapshot(): CallSnapshot {
        val base = CallSnapshot(
            phase = "idle", callId = null, threadId = null, callerName = null, identity = null,
            deviceId = callsHost.deviceId(), micEnabled = micEnabled, cameraEnabled = cameraEnabled,
            speakerOn = speakerOn, recorder = recorderState, endReason = null, error = null,
        )
        return when (val s = machine.state) {
            CallState.Idle -> base
            is CallState.Ringing -> base.copy(
                phase = "ringing", callId = s.ring.callId, threadId = s.ring.threadId, callerName = s.ring.callerName,
            )
            is CallState.Joining -> base.copy(
                phase = "connecting", callId = s.callId.ifEmpty { null }, threadId = s.threadId, callerName = s.callerName,
            )
            is CallState.InCall -> base.copy(
                phase = if (s.connected) "connected" else "connecting",
                callId = s.callId, threadId = s.threadId, identity = s.identity, callerName = s.callerName,
            )
            is CallState.Ended -> base.copy(
                phase = "ended", callId = s.callId, threadId = s.threadId, endReason = s.reason, error = s.error,
            )
        }
    }

    private fun publish() {
        if (!installed) return
        val snap = snapshot()
        Log.i(TAG, "state ${snap.phase} call=${snap.callId} reason=${snap.endReason?.wire}")
        _state.value = snap
        CallActivity.refresh()
    }
}
