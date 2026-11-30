// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import androidx.compose.runtime.staticCompositionLocalOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.approvals.ApiDecisionSender
import sh.liaison.core.approvals.DecisionOwner
import sh.liaison.core.approvals.DecisionQueue
import sh.liaison.core.approvals.DecisionSender
import sh.liaison.core.approvals.MonotonicClock
import sh.liaison.core.approvals.SeenPayloads
import sh.liaison.core.platform.SecureStore
import sh.liaison.core.realtime.Clock
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.realtime.RealtimeSession
import sh.liaison.core.server.ServerConnection

/** A change of one kernel entity an agent card shows (approval, access request, secret card). */
data class CardChange(val entity: String, val id: String?)

/**
 * The agent side of one signed-in workspace: the decision queue every Approve, Deny, Grant
 * goes through (core [DecisionQueue], 8 s Undo), which version of each request the person
 * saw ([SeenPayloads]), the approvals waiting on them ([approvals]), and the live socket the
 * conversation's agent turns stream from ([realtime], the core AgentStream reducer).
 *
 * Built by the app per workspace; the screens read it through [LocalAgentDesk].
 */
class AgentDesk(
    val connection: ServerConnection,
    private val scope: CoroutineScope,
    store: SecureStore,
    clock: Clock = Clock { System.currentTimeMillis() },
    sender: DecisionSender = ApiDecisionSender(connection.api),
    windowMs: Long = DecisionQueue.UNDO_WINDOW_MS,
    monotonic: MonotonicClock? = null,
    window: (() -> Long)? = null,
) {
    val api: LiaisonApi get() = connection.api

    val queue = DecisionQueue(
        sender = sender,
        store = store,
        scope = scope,
        clock = clock,
        owner = { connection.sessionScope.value?.let { DecisionOwner(it.userId, connection.origin.origin) } },
        windowMs = windowMs,
        monotonic = monotonic,
        window = window,
    )

    val seen = SeenPayloads()

    private val _realtime = MutableStateFlow<RealtimeSession?>(null)

    /** The live socket while the app is in front (null otherwise): agent streams and card events. */
    val realtime: StateFlow<RealtimeSession?> = _realtime.asStateFlow()

    private val _changes = MutableSharedFlow<CardChange>(extraBufferCapacity = 32)

    /** Approval, access-request and secret-card changes from the socket (the cards re-read). */
    val changes: SharedFlow<CardChange> = _changes.asSharedFlow()

    val approvals = ApprovalsModel(this, scope)

    /** Where a typed secret is saved; null until the native contract carries those routes. */
    var secretSaver: SecretSaver? = null

    init {
        scope.launch {
            _realtime.collectLatest { session -> session?.events?.collect(::onEvent) }
        }
    }

    /** The socket opened ([session]) or closed (null). */
    fun attachRealtime(session: RealtimeSession?) {
        _realtime.value = session
        if (session != null) approvals.refresh()
    }

    /** A user is bound: decisions a previous run stored are sent, the queue is read. */
    fun opened() {
        queue.resendStored()
        approvals.refresh()
    }

    /** The app went to the background: every queued decision goes now. */
    fun onBackground() {
        scope.launch { queue.flush() }
    }

    /**
     * Before the sign-out: what is queued is sent while the session still authenticates it,
     * waiting at most [DecisionQueue.SIGN_OUT_FLUSH_MS], and not at all when [online] is false
     * (an offline sign-out never stalls). No decision is taken once it started.
     */
    suspend fun beforeSignOut(online: Boolean = true) {
        queue.signOut(if (online) DecisionQueue.SIGN_OUT_FLUSH_MS else 0)
        seen.clear()
    }

    /**
     * This desk is left while its session still holds (another server's sign-in opens, a
     * switch): every queued decision is sent now under that session; one that cannot reach
     * the server stays stored for this user's next start. Nothing is forgotten.
     */
    suspend fun leave() {
        queue.flush()
    }

    /** The session ended (revoked, another account): nothing queued is ever sent. */
    fun sessionEnded() {
        queue.clear()
        seen.clear()
        _realtime.value = null
    }

    private fun onEvent(event: RealtimeEvent) {
        val p = (event as? RealtimeEvent.Event)?.payload ?: return
        if (p.app != "kernel") return
        if (p.entity != "approval_request" && p.entity != "scope_request" && p.entity != "secret_request") return
        val id = ((p.data as? JsonObject)?.get("id") as? JsonPrimitive)?.takeIf { it.isString }?.content ?: p.entityId
        _changes.tryEmit(CardChange(p.entity, id))
        if (p.entity != "secret_request") approvals.refresh()
    }
}

/**
 * Saves a typed secret where its card names (the route of its kind), never through the
 * agent or the thread; the card completes the request after. Null: not available here.
 */
fun interface SecretSaver {
    suspend fun save(row: sh.liaison.core.contract.GetSecretRequestData, values: Map<String, String>)
}

/** The signed-in workspace's [AgentDesk] (null before sign-in and in previews). */
val LocalAgentDesk = staticCompositionLocalOf<AgentDesk?> { null }
