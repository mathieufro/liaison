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
import io.livekit.android.room.track.screencapture.ScreenCaptureParams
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
    /** recording | idle | stopped | other_device (this person's newer device transcribes) | transcription_off */
    val recorder: String,
    val endReason: EndReason?,
    val error: String?,
    /** The call is transcribed (the grant's flag, until someone switches it off). */
    val transcription: Boolean = false,
    /** The media connection is recovering (LiveKit Reconnecting until Reconnected). */
    val reconnecting: Boolean = false,
    /** The people in the room, this device first (empty until connected). */
    val participants: List<CallParticipant> = emptyList(),
    /** This device is presenting its screen to the call. */
    val screenSharing: Boolean = false,
    /**
     * The last call's close is still running (its last transcript piece and `/leave`,
     * against that call's server). A sign-out waits for it before ending the session.
     */
    val closing: Boolean = false,
)

/** Why this device's transcript recorder stopped before the call ended (logged and shown). */
enum class TranscriptionStop(val wire: String) {
    /** Someone switched transcription off for the call (D8). */
    OFF("transcription_off"),

    /** This person's newer device took the recording over (D32). */
    OTHER_DEVICE("other_device"),
}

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

    /** The ring's server (bound when it showed): its poll, its decline, its /join. */
    private var ringApi: CallsApi? = null
    private var ringCallId: String? = null

    /** The live call's server, bound for the call's whole life (start, chunks, leave, end). */
    private var callApi: CallsApi? = null
    private val sequence = CallSequence(scope)

    /** A recorder that stopped early (D8/D32): /leave still waits for it and sends its last seq. */
    private var stoppedRecorder: ChunkRecorder? = null

    private var micEnabled = true
    private var cameraEnabled = false
    private var speakerOn = false
    private var screenSharing = false
    private var recorderState = "idle"
    private var transcription = false
    private var reconnecting = false
    private var participants: List<CallParticipant> = emptyList()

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
        // A process that died mid-call may have left a piece behind: nothing of a call stays.
        scratchDir().deleteRecursively()
        publish()
    }

    internal fun host(): CallsHost = callsHost

    private fun scratchDir() = java.io.File(app.cacheDir, "calls-scratch")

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
        val api = callApi ?: callsHost.api
        dispatch(RingEvent.Left(id, EndReason.LEFT))
        scope.launch { api.end(id) }
    }

    /** Waits until the last call's close (last piece, /leave) has finished. */
    suspend fun awaitClosed() = sequence.awaitClosed()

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

    /**
     * Presents this device's screen to the call ([consent]: the system's screen capture
     * consent result) or stops presenting. LiveKit runs the capture under its own
     * media projection foreground service; the system's Stop (or a revoked consent) ends it.
     */
    fun setScreenShareEnabled(enabled: Boolean, consent: Intent?) {
        val r = room ?: return
        if (enabled && consent == null) return
        scope.launch {
            val ok = runCatching {
                val params = consent?.let {
                    ScreenCaptureParams(it, onStop = {
                        scope.launch {
                            screenSharing = false
                            refreshParticipants(r)
                        }
                    })
                }
                r.localParticipant.setScreenShareEnabled(enabled, params)
            }.onFailure { Log.w(TAG, "screen share ${if (enabled) "start" else "stop"} failed", it) }.getOrDefault(false)
            screenSharing = if (enabled) ok else false
            refreshParticipants(r)
        }
    }

    /**
     * Transcription went off for this call (someone switched it off, D8: the socket's
     * event, the room's metadata or the chunk endpoint's 409) or another device of this
     * person took the recording over (D32): the recorder stops now, without sending the
     * piece it was collecting. [reason] picks what is shown and logged.
     */
    fun stopTranscription(reason: TranscriptionStop) {
        val live = machine.state is CallState.InCall || machine.state is CallState.Joining
        if (!live) return
        val otherDevice = reason == TranscriptionStop.OTHER_DEVICE
        // Already off: a later "other device" does not relabel it, nor does a repeat.
        if (recorderState == "transcription_off" || recorderState == reason.wire) return
        if (otherDevice && !transcription) return
        Log.i(TAG, "transcription stopped on this device: ${reason.wire}")
        val rec = recorder
        recorder = null
        micTrack?.let { t -> rec?.let { t.removeSink(it) } }
        micTrack = null
        if (!otherDevice) transcription = false
        recorderState = reason.wire
        if (rec != null) {
            rec.abort()
            // The pieces it gave out still count at /leave (finalise waits for each).
            stoppedRecorder = rec
        }
        publish()
    }

    /**
     * A video view of [identity]'s camera (the app's call tile), or null when the room
     * has no such camera track. Release it with [releaseVideoView] when the tile goes.
     */
    fun createVideoView(context: Context, identity: String, screen: Boolean = false): android.view.View? {
        val r = room ?: return null
        val p = if (r.localParticipant.identity?.value == identity) r.localParticipant
        else r.remoteParticipants.values.firstOrNull { it.identity?.value == identity } ?: return null
        val pub = p.getTrackPublication(if (screen) Track.Source.SCREEN_SHARE else Track.Source.CAMERA) ?: return null
        val track = pub.track as? io.livekit.android.room.track.VideoTrack ?: return null
        if (pub.muted) return null
        return try {
            io.livekit.android.renderer.TextureViewRenderer(context).also { view ->
                r.initVideoRenderer(view)
                // A camera is cropped to fill its tile (the stage sizes tiles 4:3..16:9, so at
                // most a quarter is cut); a shared screen is fitted whole, never cropped.
                view.setScalingType(
                    if (screen) livekit.org.webrtc.RendererCommon.ScalingType.SCALE_ASPECT_FIT
                    else livekit.org.webrtc.RendererCommon.ScalingType.SCALE_ASPECT_FILL,
                )
                track.addRenderer(view)
                view.tag = track
            }
        } catch (e: Exception) {
            Log.w(TAG, "video view not created", e)
            null
        }
    }

    fun releaseVideoView(view: android.view.View) {
        val renderer = view as? io.livekit.android.renderer.TextureViewRenderer ?: return
        (renderer.tag as? io.livekit.android.room.track.VideoTrack)?.removeRenderer(renderer)
        runCatching { renderer.release() }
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
                // The ring belongs to the server it came from, whatever the app shows later.
                ringApi = callsHost.api.bindToCall()
                ringCallId = fx.ring.callId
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
            is RingEffect.StartPolling -> startPolling(fx.callId, ringApiFor(fx.callId))
            is RingEffect.StopPolling -> {
                pollJob?.cancel()
                pollJob = null
            }
            is RingEffect.Join -> {
                tickJob?.cancel()
                notifier.cancelRing()
                startCallService()
                telecom.answer()
                val api = ringApiFor(fx.callId)
                callApi = api
                // The call left for this one closes first, against its own server.
                sequence.next { joinWith(api) { api.join(fx.callId, callsHost.deviceId()) } }
            }
            is RingEffect.StartCall -> {
                startCallService()
                val ring = pendingRing
                pendingRing = emptyList()
                val api = callsHost.api.bindToCall()
                callApi = api
                sequence.next { joinWith(api) { api.start(fx.threadId, callsHost.deviceId(), ring) } }
            }
            is RingEffect.SendDecline -> {
                val api = ringApiFor(fx.callId)
                scope.launch { refusedCheck(api.decline(fx.callId)) }
            }
            is RingEffect.Disconnect -> disconnect(fx.callId, fx.notifyServer)
        }
    }

    /** The shown ring's bound server when it is [callId]'s, else the server the app pinned now. */
    private fun ringApiFor(callId: String): CallsApi =
        ringApi?.takeIf { ringCallId == callId } ?: callsHost.api.bindToCall()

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

    private fun startPolling(callId: String, api: CallsApi) {
        pollJob?.cancel()
        pollJob = scope.launch {
            while (isActive) {
                delay(POLL_MS)
                when (val r = api.ringState(callId)) {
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

    private suspend fun joinWith(api: CallsApi, send: suspend () -> ApiResult<JoinGrant>) {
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
        connectRoom(grant, api)
    }

    private suspend fun connectRoom(grant: JoinGrant, api: CallsApi) {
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
                    is RoomEvent.Reconnecting -> {
                        reconnecting = true
                        refreshParticipants(r)
                    }
                    is RoomEvent.Reconnected -> {
                        reconnecting = false
                        attachRecorder()
                        refreshParticipants(r)
                    }
                    // The server's switch-off reaches a locked phone through the media
                    // connection, not the app's socket (closed in the background).
                    is RoomEvent.RoomMetadataChanged -> if (room === r && TranscriptionMetadata.saysOff(event.newMetadata)) {
                        stopTranscription(TranscriptionStop.OFF)
                    }
                    is RoomEvent.ParticipantConnected, is RoomEvent.ParticipantDisconnected,
                    is RoomEvent.TrackMuted, is RoomEvent.TrackUnmuted,
                    is RoomEvent.TrackPublished, is RoomEvent.TrackUnpublished,
                    is RoomEvent.TrackSubscribed, is RoomEvent.TrackUnsubscribed,
                    is RoomEvent.ActiveSpeakersChanged, is RoomEvent.ConnectionQualityChanged,
                    is RoomEvent.ParticipantNameChanged, is RoomEvent.Connected,
                    -> refreshParticipants(r)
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
        // A switch-off seen while joining stands: the grant was minted before it.
        if (recorderState != "transcription_off") transcription = grant.transcription
        if (TranscriptionMetadata.saysOff(r.metadata)) {
            transcription = false
            recorderState = "transcription_off"
        }
        refreshParticipants(r)
        if (transcription && recorderState != "other_device" && recorderState != "transcription_off") {
            stoppedRecorder = null
            recorder = ChunkRecorder(
                callId = grant.callId,
                deviceId = callsHost.deviceId(),
                api = api,
                scratchDir = scratchDir(),
                serverOffsetMs = { offsetMs },
                onStopped = { outcome ->
                    scope.launch {
                        when (outcome) {
                            // The server refused the piece: stop at once, as a switch-off would.
                            ChunkOutcome.STOP_TRANSCRIPTION_OFF -> stopTranscription(TranscriptionStop.OFF)
                            ChunkOutcome.STOP_OTHER_DEVICE -> stopTranscription(TranscriptionStop.OTHER_DEVICE)
                            else -> {
                                recorderState = "stopped"
                                publish()
                            }
                        }
                    }
                },
                onSessionRefused = { callsHost.onSessionRefused() },
            )
            recorderState = "recording"
            attachRecorder()
        }
        dispatch(RingEvent.Connected(grant.callId))
    }

    private fun refreshParticipants(r: Room) {
        if (room !== r) return
        fun of(p: io.livekit.android.room.participant.Participant, local: Boolean) = CallParticipant(
            identity = p.identity?.value.orEmpty(),
            name = p.name.orEmpty(),
            isLocal = local,
            speaking = p.isSpeaking,
            micEnabled = p.isMicrophoneEnabled,
            cameraEnabled = p.isCameraEnabled,
            quality = RoomTiles.quality(p.connectionQuality.name),
            videoTrack = p.getTrackPublication(Track.Source.CAMERA)
                ?.takeIf { !it.muted && it.track is io.livekit.android.room.track.VideoTrack }?.sid,
            screenTrack = p.getTrackPublication(Track.Source.SCREEN_SHARE)
                ?.takeIf { !local && !it.muted && it.track is io.livekit.android.room.track.VideoTrack }?.sid,
            sharing = p.isScreenShareEnabled,
        )
        participants = RoomTiles.ordered(of(r.localParticipant, true), r.remoteParticipants.values.map { of(it, false) })
        publish()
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
        // This call's server, captured now: the next call binds its own.
        val api = callApi ?: callsHost.api
        val early = stoppedRecorder
        room = null
        recorder = null
        callApi = null
        stoppedRecorder = null
        micTrack?.let { t -> rec?.let { t.removeSink(it) } }
        micTrack = null
        roomJob?.cancel()
        roomJob = null
        telecom.end(EndReason.LEFT)
        r?.disconnect()
        // The media is gone now; this device's state is the next call's from here.
        recorderState = "idle"
        transcription = false
        reconnecting = false
        participants = emptyList()
        cameraEnabled = false
        screenSharing = false
        speakerOn = false
        micEnabled = true
        // The network close runs under the call's foreground service, in order (CallSequence).
        sequence.close(
            close = {
                val finalSeq = withContext(Dispatchers.IO) { (rec ?: early)?.stop() ?: -1 }
                r?.release()
                if (notifyServer) refusedCheck(api.leave(callId, callsHost.deviceId(), finalSeq))
            },
            done = {
                val next = machine.state
                if (next !is CallState.Joining && next !is CallState.InCall) stopCallService()
                publish()
            },
        )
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
            transcription = transcription, reconnecting = reconnecting, participants = participants,
            screenSharing = screenSharing, closing = sequence.closingNow,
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
                reconnecting = false, participants = emptyList(), screenSharing = false,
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
