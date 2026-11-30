// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

/**
 * THE PHONE'S CALL, as a state machine with no Android in it (D18).
 *
 * A ring arrives by FCM (or the debug path); while it rings the phone polls
 * `GET /api/calls/:id/ring` every 2 s, and the page's socket may report a
 * cancel first. The ring stops when this person answers or declines, when the
 * poll says another device answered, the caller hung up, it was declined
 * elsewhere or it expired, or when its deadline passes with no answer at all
 * (a phone that cannot reach the server stops ringing by itself).
 *
 * `on(event)` returns the effects the controller carries out (show or stop the
 * ring, poll, join, decline, publish). Every transition is a pure function of
 * the state and the event, so the JVM tests cover the whole table.
 */
enum class EndReason(val wire: String) {
    LEFT("left"),
    REMOTE_ENDED("remote_ended"),
    ANSWERED_ELSEWHERE("answered_elsewhere"),
    DECLINED("declined"),
    EXPIRED("expired"),
    FAILED("failed"),
}

sealed interface CallState {
    data object Idle : CallState
    data class Ringing(val ring: RingPayload) : CallState
    /** /join or /threads/:id/calls is in flight. */
    data class Joining(val callId: String, val threadId: String?, val callerName: String?) : CallState
    data class InCall(
        val callId: String,
        val threadId: String,
        val identity: String,
        val callerName: String?,
        val connected: Boolean,
    ) : CallState
    data class Ended(val callId: String?, val threadId: String?, val reason: EndReason, val error: String?) : CallState
}

sealed interface RingEvent {
    data class Pushed(val ring: RingPayload, val nowMs: Long) : RingEvent
    /** The ring poll's answer; `state` null when the server said 404 (no such ring). */
    data class Polled(val callId: String, val state: String?, val callStatus: String?) : RingEvent
    /** The page's socket saw `call_ring_cancel`. */
    data class SocketCancelled(val callId: String) : RingEvent
    data class Tick(val nowMs: Long) : RingEvent
    data class Answer(val callId: String) : RingEvent
    data class Decline(val callId: String) : RingEvent
    data class Start(val threadId: String) : RingEvent
    data class Joined(val callId: String, val threadId: String, val identity: String) : RingEvent
    data class Connected(val callId: String) : RingEvent
    data class Failed(val callId: String?, val message: String) : RingEvent
    data class Left(val callId: String, val reason: EndReason) : RingEvent
    /** Sign-out: whatever rings or runs stops. */
    data object SessionCleared : RingEvent
}

sealed interface RingEffect {
    data class ShowRing(val ring: RingPayload) : RingEffect
    data class StopRing(val callId: String, val reason: EndReason?) : RingEffect
    data class StartPolling(val callId: String) : RingEffect
    data class StopPolling(val callId: String) : RingEffect
    data class Join(val callId: String) : RingEffect
    data class StartCall(val threadId: String) : RingEffect
    data class SendDecline(val callId: String) : RingEffect
    /** Tear the room and the recorder down; `notifyServer` sends /leave. */
    data class Disconnect(val callId: String, val notifyServer: Boolean) : RingEffect
}

class RingMachine(initial: CallState = CallState.Idle) {
    var state: CallState = initial
        private set

    /** A ring whose deadline passed this long ago stops even without a poll answer. */
    val expiryGraceMs = 2_000L

    fun on(event: RingEvent): List<RingEffect> {
        val s = state
        val (next, effects) = transition(s, event)
        state = next
        return effects
    }

    private fun busy(s: CallState) = s is CallState.Ringing || s is CallState.Joining || s is CallState.InCall

    private fun activeCallId(s: CallState): String? = when (s) {
        is CallState.Ringing -> s.ring.callId
        is CallState.Joining -> s.callId
        is CallState.InCall -> s.callId
        else -> null
    }

    private fun transition(s: CallState, e: RingEvent): Pair<CallState, List<RingEffect>> {
        val none = s to emptyList<RingEffect>()
        return when (e) {
            is RingEvent.Pushed -> when {
                e.ring.expiresAtMs <= e.nowMs -> none
                s is CallState.Ringing && s.ring.callId == e.ring.callId -> CallState.Ringing(e.ring) to emptyList()
                // One call at a time: a second ring while busy is not shown;
                // its caller sees it unanswered (the page still shows it).
                busy(s) -> none
                else -> CallState.Ringing(e.ring) to listOf(
                    RingEffect.ShowRing(e.ring),
                    RingEffect.StartPolling(e.ring.callId),
                )
            }

            is RingEvent.Polled -> {
                if (s !is CallState.Ringing || s.ring.callId != e.callId) return none
                val reason = when (e.state) {
                    "ringing" -> if (e.callStatus == "ended") EndReason.REMOTE_ENDED else null
                    "answered" -> EndReason.ANSWERED_ELSEWHERE
                    "declined" -> EndReason.DECLINED
                    "expired" -> EndReason.EXPIRED
                    "cancelled" -> EndReason.REMOTE_ENDED
                    null -> EndReason.REMOTE_ENDED
                    else -> null
                } ?: return none
                stopRinging(s, reason)
            }

            is RingEvent.SocketCancelled ->
                if (s is CallState.Ringing && s.ring.callId == e.callId) stopRinging(s, EndReason.REMOTE_ENDED) else none

            is RingEvent.Tick ->
                if (s is CallState.Ringing && e.nowMs >= s.ring.expiresAtMs + expiryGraceMs) {
                    stopRinging(s, EndReason.EXPIRED)
                } else none

            is RingEvent.Answer -> when {
                s is CallState.Ringing && s.ring.callId == e.callId ->
                    CallState.Joining(e.callId, s.ring.threadId, s.ring.callerName) to listOf(
                        RingEffect.StopPolling(e.callId),
                        RingEffect.Join(e.callId),
                    )
                activeCallId(s) == e.callId -> none
                // Answering while in another call leaves that one first.
                s is CallState.InCall || s is CallState.Joining -> {
                    val old = activeCallId(s)!!
                    CallState.Joining(e.callId, null, null) to listOf(
                        RingEffect.Disconnect(old, notifyServer = true),
                        RingEffect.Join(e.callId),
                    )
                }
                s is CallState.Ringing -> CallState.Joining(e.callId, null, null) to listOf(
                    RingEffect.StopPolling(s.ring.callId),
                    RingEffect.StopRing(s.ring.callId, null),
                    RingEffect.Join(e.callId),
                )
                else -> CallState.Joining(e.callId, null, null) to listOf(RingEffect.Join(e.callId))
            }

            is RingEvent.Decline -> if (s is CallState.Ringing && s.ring.callId == e.callId) {
                val (next, fx) = stopRinging(s, EndReason.DECLINED)
                next to fx + RingEffect.SendDecline(e.callId)
            } else {
                // A ring this phone is not showing (the page's ring card): still decline it.
                s to listOf(RingEffect.SendDecline(e.callId))
            }

            is RingEvent.Start -> {
                val fx = mutableListOf<RingEffect>()
                activeCallId(s)?.let { old ->
                    if (s is CallState.Ringing) {
                        fx += RingEffect.StopPolling(old)
                        fx += RingEffect.StopRing(old, null)
                    } else {
                        fx += RingEffect.Disconnect(old, notifyServer = true)
                    }
                }
                fx += RingEffect.StartCall(e.threadId)
                CallState.Joining("", e.threadId, null) to fx
            }

            is RingEvent.Joined -> if (s is CallState.Joining && (s.callId == e.callId || s.callId.isEmpty())) {
                CallState.InCall(e.callId, e.threadId, e.identity, s.callerName, connected = false) to emptyList()
            } else none

            is RingEvent.Connected ->
                if (s is CallState.InCall && s.callId == e.callId) s.copy(connected = true) to emptyList() else none

            is RingEvent.Failed -> {
                val id = activeCallId(s)
                if (id == null || (e.callId != null && e.callId != id && id.isNotEmpty())) return none
                val fx = mutableListOf<RingEffect>()
                if (s is CallState.Ringing) {
                    fx += RingEffect.StopPolling(id)
                    fx += RingEffect.StopRing(id, EndReason.FAILED)
                } else if (id.isNotEmpty()) {
                    fx += RingEffect.Disconnect(id, notifyServer = true)
                }
                CallState.Ended(id.ifEmpty { null }, threadOf(s), EndReason.FAILED, e.message) to fx
            }

            is RingEvent.Left -> {
                val id = activeCallId(s)
                if (id != e.callId) return none
                CallState.Ended(id, threadOf(s), e.reason, null) to listOf(
                    RingEffect.Disconnect(id, notifyServer = e.reason == EndReason.LEFT),
                )
            }

            RingEvent.SessionCleared -> {
                val id = activeCallId(s) ?: return CallState.Idle to emptyList()
                val fx = if (s is CallState.Ringing) {
                    listOf(RingEffect.StopPolling(id), RingEffect.StopRing(id, EndReason.LEFT))
                } else {
                    listOf(RingEffect.Disconnect(id, notifyServer = true))
                }
                CallState.Idle to fx
            }
        }
    }

    private fun threadOf(s: CallState): String? = when (s) {
        is CallState.Ringing -> s.ring.threadId
        is CallState.Joining -> s.threadId
        is CallState.InCall -> s.threadId
        is CallState.Ended -> s.threadId
        CallState.Idle -> null
    }

    private fun stopRinging(s: CallState.Ringing, reason: EndReason): Pair<CallState, List<RingEffect>> =
        CallState.Ended(s.ring.callId, s.ring.threadId, reason, null) to listOf(
            RingEffect.StopPolling(s.ring.callId),
            RingEffect.StopRing(s.ring.callId, reason),
        )
}
