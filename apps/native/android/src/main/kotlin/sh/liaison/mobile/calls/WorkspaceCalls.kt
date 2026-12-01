// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.auth.grants
import sh.liaison.core.contract.GetCallsCapabilityData
import sh.liaison.core.realtime.RealtimeEvent

/**
 * Calls in one workspace (one server): whether this org can call (GET /api/calls/capability,
 * asked once per workspace and again after a failure), the calls running per thread (the
 * `kernel:call` events this app saw), and the socket's ring frames, handed to the
 * process-wide [CallsController].
 */
class WorkspaceCalls(
    val api: LiaisonApi,
    val server: String,
    val controller: CallsController?,
    private val scope: CoroutineScope,
    private val me: () -> String?,
) {
    private val _capability = MutableStateFlow<GetCallsCapabilityData?>(null)
    private val _events = MutableStateFlow<Map<String, CallEvent>>(emptyMap())
    private val _admin = MutableStateFlow(false)
    private val _adminKnown = MutableStateFlow(false)
    private var asked = false

    /** Null until known (and after a failed read): no Call control meanwhile. */
    val capability: StateFlow<GetCallsCapabilityData?> = _capability.asStateFlow()

    /** The latest `kernel:call` event per thread. */
    val events: StateFlow<Map<String, CallEvent>> = _events.asStateFlow()

    /** The signed-in user holds kernel:org:admin (Workspace > Calls shows). */
    val admin: StateFlow<Boolean> = _admin.asStateFlow()

    /** The admin read finished (after a request that leaves a fresh access token in memory). */
    val adminKnown: StateFlow<Boolean> = _adminKnown.asStateFlow()

    val userId: String? get() = me()

    fun load() {
        if (asked) {
            // Asked already: the admin flag is read again (a role may have changed, CAL-6).
            scope.launch { readAdmin() }
            return
        }
        asked = true
        scope.launch {
            try {
                _capability.value = api.getCallsCapability()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                asked = false
            }
            // After the request: on a cold start the access token is in memory only once
            // a request refreshed it, so reading it before would always say "not admin".
            readAdmin()
        }
    }

    private suspend fun readAdmin() {
        _admin.value = try {
            api.auth.grants("kernel:org:admin")
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        }
        _adminKnown.value = true
    }

    /** The call running on [threadId] now (events first, then the newest card in [latestCard]). */
    fun liveCall(threadId: String, latestCard: CallCardMeta?): LiveCall? = CallLogic.liveCall(threadId, _events.value[threadId], latestCard)

    fun onRealtime(event: RealtimeEvent) {
        when (event) {
            is RealtimeEvent.Unknown -> when (event.type) {
                "call_ring" -> CallLogic.ringFrame(event.raw)?.let { controller?.onRingFrame(server, it) }
                "call_ring_cancel" -> CallLogic.ringCancelFrame(event.raw)?.let { controller?.onRingCancel(it.callId) }
            }
            is RealtimeEvent.Event -> {
                val p = event.payload
                if (p.app != "kernel" || p.entity != "call") return
                val e = CallLogic.event(p.action, p.data as? JsonObject) ?: return
                _events.update { it + (e.threadId to e) }
                controller?.onCallEvent(server, e)
            }
            // The socket came back after missing events: the cards are the truth again.
            RealtimeEvent.ResyncRequired -> _events.value = emptyMap()
            else -> Unit
        }
    }
}
