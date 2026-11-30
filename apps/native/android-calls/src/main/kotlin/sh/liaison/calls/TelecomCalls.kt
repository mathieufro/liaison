// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import android.content.Context
import android.net.Uri
import android.telecom.DisconnectCause
import android.util.Log
import androidx.core.telecom.CallAttributesCompat
import androidx.core.telecom.CallControlScope
import androidx.core.telecom.CallEndpointCompat
import androidx.core.telecom.CallsManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * The ring and the call as a SYSTEM call, through androidx core-telecom
 * (spec C5, D28). One API across the app's range (minSdk 28 to 16): on 14+ it is the platform's
 * transactional Telecom API, below it the library's own self-managed
 * ConnectionService. Telecom then knows a call is live (a cellular call holds
 * it, the audio mode is the call's, Bluetooth headsets answer and hang up) and
 * the audio route is chosen from its endpoints (earpiece, speaker, Bluetooth,
 * wired) rather than by LiveKit's AudioSwitch.
 */
class TelecomCalls(context: Context, private val scope: CoroutineScope) {
    private val manager: CallsManager? = try {
        CallsManager(context).also {
            it.registerAppWithTelecom(CallsManager.CAPABILITY_BASELINE or CallsManager.CAPABILITY_SUPPORTS_VIDEO_CALLING)
        }
    } catch (e: Exception) {
        // A build without Telecom (some emulators, Android Go): the ring is the notification alone.
        Log.w(TAG, "telecom unavailable", e)
        null
    }

    val available: Boolean get() = manager != null

    private var job: Job? = null
    private var control: CallControlScope? = null
    private var callId: String? = null
    private var endpoints: List<CallEndpointCompat> = emptyList()
    private var answered = false
    private var wantSpeaker = false

    fun addIncoming(ring: RingPayload, onAnswer: () -> Unit, onDisconnect: () -> Unit) {
        add(ring.callId, ring.callerName, CallAttributesCompat.DIRECTION_INCOMING, onAnswer, onDisconnect)
    }

    /** An outgoing or web-answered call with no ring on this phone: make it a system call too. */
    fun ensureActive(id: String, name: String) {
        if (callId == id) return
        add(id, name, CallAttributesCompat.DIRECTION_OUTGOING, {}, { CallEngine.leave() })
        answered = true
    }

    private fun add(id: String, name: String, direction: Int, onAnswer: () -> Unit, onDisconnect: () -> Unit) {
        val m = manager ?: return
        job?.cancel()
        callId = id
        answered = false
        val attributes = CallAttributesCompat(
            name,
            Uri.fromParts("liaison", id, null),
            direction,
            CallAttributesCompat.CALL_TYPE_AUDIO_CALL,
            CallAttributesCompat.SUPPORTS_SET_INACTIVE,
        )
        job = scope.launch {
            try {
                m.addCall(
                    attributes,
                    onAnswer = { _ -> answered = true; onAnswer() },
                    onDisconnect = { _ -> if (callId == id) { control = null; callId = null; onDisconnect() } },
                    onSetActive = {},
                    onSetInactive = {},
                ) {
                    control = this
                    if (direction == CallAttributesCompat.DIRECTION_OUTGOING) {
                        launch { setActive() }
                    }
                    launch { availableEndpoints.collect { endpoints = it; if (wantSpeaker) route(true) } }
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "telecom call not added", e)
                if (callId == id) callId = null
            }
        }
    }

    fun answer() {
        val c = control ?: return
        if (answered) return
        answered = true
        scope.launch { runCatching { c.answer(CallAttributesCompat.CALL_TYPE_AUDIO_CALL) } }
    }

    fun end(reason: EndReason) {
        val c = control
        control = null
        callId = null
        if (c == null) {
            job?.cancel()
            return
        }
        val code = when (reason) {
            EndReason.LEFT -> DisconnectCause.LOCAL
            EndReason.DECLINED -> DisconnectCause.REJECTED
            EndReason.ANSWERED_ELSEWHERE -> DisconnectCause.ANSWERED_ELSEWHERE
            EndReason.EXPIRED -> DisconnectCause.MISSED
            EndReason.REMOTE_ENDED -> DisconnectCause.REMOTE
            EndReason.FAILED -> DisconnectCause.ERROR
        }
        scope.launch {
            runCatching { c.disconnect(DisconnectCause(code)) }
            job?.cancel()
        }
    }

    fun setSpeaker(on: Boolean) {
        wantSpeaker = on
        route(on)
    }

    private fun route(speaker: Boolean) {
        val c = control ?: return
        val target = if (speaker) {
            endpoints.firstOrNull { it.type == CallEndpointCompat.TYPE_SPEAKER }
        } else {
            endpoints.firstOrNull { it.type == CallEndpointCompat.TYPE_BLUETOOTH }
                ?: endpoints.firstOrNull { it.type == CallEndpointCompat.TYPE_WIRED_HEADSET }
                ?: endpoints.firstOrNull { it.type == CallEndpointCompat.TYPE_EARPIECE }
        } ?: return
        scope.launch { runCatching { c.requestEndpointChange(target) } }
    }

    private companion object {
        const val TAG = "LiaisonCalls"
    }
}
