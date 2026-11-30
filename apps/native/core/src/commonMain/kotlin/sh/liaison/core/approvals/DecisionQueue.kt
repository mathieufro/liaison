// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.approvals

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.DecideApprovalRequestApprove
import sh.liaison.core.contract.DecideApprovalRequestDeny
import sh.liaison.core.contract.DecideScopeRequestRequestApprove
import sh.liaison.core.contract.DecideScopeRequestRequestDeny
import sh.liaison.core.platform.SecureStore
import sh.liaison.core.realtime.Clock

/** What a decision decides: an approval request, or an access (scope) request. */
@Serializable
enum class DecisionKind {
    @SerialName("approval") APPROVAL,

    @SerialName("scope-request") SCOPE_REQUEST,
}

@Serializable
enum class DecisionVerb {
    @SerialName("approve") APPROVE,

    @SerialName("deny") DENY,
}

/**
 * The body of one decision, as stored and sent. An approve carries the payloadHash of the
 * version the person saw ([SeenPayloads]), and a sequence the hash of each step it covers.
 */
@Serializable
data class DecisionBody(
    val decision: DecisionVerb,
    val payloadHash: String? = null,
    val stepPayloadHashes: Map<String, String>? = null,
    val reason: String? = null,
) {
    companion object {
        fun approve(payloadHash: String?, stepPayloadHashes: Map<String, String>? = null): DecisionBody =
            DecisionBody(DecisionVerb.APPROVE, payloadHash = payloadHash, stepPayloadHashes = stepPayloadHashes?.takeIf { it.isNotEmpty() })

        fun deny(reason: String? = null): DecisionBody = DecisionBody(DecisionVerb.DENY, reason = reason?.trim()?.ifEmpty { null })
    }
}

/** What the decision toast names: the row's own title, what it does, a sequence's steps. */
data class DecisionLabel(
    val title: String,
    val detail: String? = null,
    val steps: List<String>? = null,
)

enum class DecisionPhase { QUEUED, SENDING, DONE }

/** One decision as the toast shows it: waiting out its window, being sent, or done. */
data class DecisionToastItem(
    val key: String,
    val kind: DecisionKind,
    val id: String,
    val verb: DecisionVerb,
    val label: DecisionLabel?,
    val phase: DecisionPhase,
    /** When it was made (the queue's clock), the start of its Undo window. */
    val queuedAt: Long,
    val windowMs: Long,
    /**
     * When it was made on the queue's [MonotonicClock], when it has one: drive the countdown
     * from it ([MonotonicClock.elapsedMs]), which a wall-clock change does not move.
     */
    val monotonicAt: Long? = null,
)

/** How a queued decision ended, for the surface that made it. */
sealed interface DecisionOutcome {
    /** The server took it. */
    data object Sent : DecisionOutcome

    /** The person pressed Undo inside the window: nothing was sent. */
    data object Undone : DecisionOutcome

    /** The server refused it, or it could not be reached: the surface shows why and restores the item. */
    data class Failed(val error: ApiError) : DecisionOutcome
}

/** Who decides, where: a stored decision is only ever sent by the same user on the same server. */
data class DecisionOwner(val userId: String, val origin: String)

/**
 * A clock a wall-clock change does not move: Android `SystemClock.elapsedRealtime()` with
 * `Settings.Global.BOOT_COUNT`, iOS `mach_continuous_time` with the kernel boot time. The
 * queue ages a stored decision with it when it was stored on this boot; across a reboot it
 * falls back to the wall clock, checked against the boot ([elapsedMs] since the boot).
 */
interface MonotonicClock {
    /** Milliseconds since this boot, counting deep sleep. */
    fun elapsedMs(): Long

    /** Names this boot (a reboot changes it); null when the platform cannot say. */
    fun bootId(): String?
}

/** Posts one decision (`POST /api/approvals/:id/decide`, `POST /api/scope-requests/:id/decide`). */
fun interface DecisionSender {
    @Throws(ApiError::class, CancellationException::class)
    suspend fun send(kind: DecisionKind, id: String, body: DecisionBody)
}

/** The [DecisionSender] over the core API client. */
class ApiDecisionSender(private val api: LiaisonApi) : DecisionSender {
    override suspend fun send(kind: DecisionKind, id: String, body: DecisionBody) {
        when (kind) {
            DecisionKind.APPROVAL -> api.decideApproval(
                id,
                when (body.decision) {
                    DecisionVerb.APPROVE -> DecideApprovalRequestApprove(payloadHash = body.payloadHash, stepPayloadHashes = body.stepPayloadHashes)
                    DecisionVerb.DENY -> DecideApprovalRequestDeny(reason = body.reason)
                },
            )
            DecisionKind.SCOPE_REQUEST -> api.decideScopeRequest(
                id,
                when (body.decision) {
                    DecisionVerb.APPROVE -> DecideScopeRequestRequestApprove
                    DecisionVerb.DENY -> DecideScopeRequestRequestDeny(reason = body.reason)
                },
            )
        }
    }
}

/**
 * THE ONE PLACE A DECISION IS SENT on the native apps: a port of the web's
 * `apps/web/src/modules/approvals/decision-queue.ts` with the same rules.
 *
 * Approve and Deny wait out an Undo window ([windowMs], 8 s as the web) before they reach
 * the server: the card hides at once, a toast names the decision and offers Undo, and only
 * then is the decision posted; the toast then says it is carried out and that it was
 * ([DONE_LINGER_MS]). Undo restores the card and sends nothing. The queue outlives the
 * screen that decided (it is the session's), [flush] sends everything at once when the app
 * goes to the background, and each decision is also kept in the [store] until the server
 * answered it, so a process killed inside the window still sends it at the next start
 * ([resendStored]) — unless it is older than [STORED_DECISION_MAX_AGE_MS] (15 min): then it
 * is dropped unsent and its card says so ([notSent]). A stored decision belongs to one user
 * on one server ([DecisionOwner]); any other is discarded, never sent. [signOut] sends what
 * is queued while the session still authenticates it, then forgets everything.
 *
 * Stored decisions are kept per user and server ([storageKey]): a queue reads and removes only
 * its own owner's, so two queues (a workspace switch) never clobber each other's, and only the
 * sign-out or session end of that user on that server ([clear]) forgets them unsent.
 *
 * With a [monotonic] clock, a stored decision's age is measured on it while the device has not
 * rebooted, so a wall-clock change can neither resend an old decision nor drop a fresh one;
 * after a reboot the wall age must be within the cap and the boot must postdate the decision.
 *
 * Confinement: the queue is not thread-safe. Call it from one confined dispatcher (the same
 * as [scope]: Main). iOS: build it with a Main-confined scope and call it on Main only; a
 * [flush] when the app goes to the background must run inside `beginBackgroundTask` so the
 * system lets the requests finish.
 */
class DecisionQueue(
    private val sender: DecisionSender,
    private val store: SecureStore,
    private val scope: CoroutineScope,
    private val clock: Clock,
    /** The signed-in user on this queue's server, null while nobody is. */
    private val owner: () -> DecisionOwner?,
    private val windowMs: Long = UNDO_WINDOW_MS,
    /** Ages stored decisions and drives the countdown; null: the wall [clock] alone. */
    private val monotonic: MonotonicClock? = null,
    /**
     * The Undo window of the next decision, never shorter than [windowMs]: an accessibility
     * setting may ask for more time (Android `getRecommendedTimeoutMillis`).
     */
    private val window: (() -> Long)? = null,
) {
    private class Entry(
        val item: StoredDecision,
        val label: DecisionLabel?,
        val result: CompletableDeferred<DecisionOutcome>,
        val windowMs: Long,
    ) {
        var timer: Job? = null
        var sending: Job? = null
    }

    private val entries = LinkedHashMap<String, Entry>()
    private val doneItems = LinkedHashMap<String, DecisionToastItem>()
    private val doneTimers = HashMap<String, Job>()
    private val resending = HashSet<String>()
    private var resendJob: Job? = null

    /** Every owner this queue stored or read decisions for: [clear] forgets theirs. */
    private val owners = LinkedHashSet<DecisionOwner>()

    /** A sign-out started: no new decision is taken. */
    private var closing = false

    private val _toastItems = MutableStateFlow<List<DecisionToastItem>>(emptyList())
    private val _inFlight = MutableStateFlow<Set<String>>(emptySet())
    private val _notSent = MutableStateFlow<Set<String>>(emptySet())

    /** What the decision toast shows, oldest first. */
    val toastItems: StateFlow<List<DecisionToastItem>> = _toastItems.asStateFlow()

    /** Keys ([keyOf]) whose card stays hidden: waiting out the window, being sent, just done, or resent. */
    val inFlight: StateFlow<Set<String>> = _inFlight.asStateFlow()

    /** Keys whose stored decision was dropped as too old: their card says "Not sent ... Decide again." */
    val notSent: StateFlow<Set<String>> = _notSent.asStateFlow()

    fun isInFlight(kind: DecisionKind, id: String): Boolean = keyOf(kind, id) in _inFlight.value

    fun isNotSent(kind: DecisionKind, id: String): Boolean = keyOf(kind, id) in _notSent.value

    /**
     * Queues a decision behind the Undo window. Returns its outcome, or null when a decision on
     * this item is already queued or being sent (one decision per item at a time).
     */
    fun queue(kind: DecisionKind, id: String, body: DecisionBody, label: DecisionLabel? = null): Deferred<DecisionOutcome>? {
        val key = keyOf(kind, id)
        if (closing || entries.containsKey(key)) return null
        val who = owner()
        val item = StoredDecision(
            kind, id, body, clock.nowMs(), who?.userId, who?.origin ?: "",
            monoAt = monotonic?.elapsedMs(), bootId = monotonic?.bootId(),
        )
        val itemWindow = window?.invoke()?.coerceAtLeast(windowMs) ?: windowMs
        val entry = Entry(item, label, CompletableDeferred(), itemWindow)
        doneTimers.remove(key)?.cancel()
        doneItems.remove(key)
        markNotSent(key, false)
        entries[key] = entry
        storeItem(item)
        sync()
        if (itemWindow <= 0) {
            send(key)
        } else {
            entry.timer = scope.launch {
                delay(itemWindow)
                send(key)
            }
        }
        return entry.result
    }

    /** Undo a decision still inside its window: nothing is sent. False once it has gone. */
    fun undo(kind: DecisionKind, id: String): Boolean {
        val key = keyOf(kind, id)
        val entry = entries[key] ?: return false
        if (entry.sending != null) return false
        entry.timer?.cancel()
        entries.remove(key)
        unstore(key)
        sync()
        entry.result.complete(DecisionOutcome.Undone)
        return true
    }

    /** Undo every decision still inside its window ("Undo all"). Returns how many were undone. */
    fun undoAll(): Int = entries.values.filter { it.sending == null }.map { it.item }.count { undo(it.kind, it.id) }

    /** Sends every queued decision now (the app goes to the background) and waits for the answers. */
    suspend fun flush() {
        for (key in entries.keys.toList()) send(key)
        entries.values.mapNotNull { it.sending }.joinAll()
    }

    /**
     * At start (or once a user is known): sends every stored decision of the current user on
     * this server a previous run queued but may not have delivered. Another user's or server's
     * is discarded; one older than [STORED_DECISION_MAX_AGE_MS] is dropped unsent and marked
     * [notSent]. A 404/409 answer is the decision having landed (decided, or gone).
     */
    fun resendStored(): Job? {
        val who = owner() ?: return null
        if (resendJob?.isActive == true) return resendJob
        owners += who
        val job = scope.launch {
            for (item in readStored(who)) {
                val key = keyOf(item.kind, item.id)
                if (entries.containsKey(key)) continue
                if (item.userId != who.userId || item.origin != who.origin) {
                    unstore(key)
                    continue
                }
                if (!freshEnough(item)) {
                    unstore(key)
                    markNotSent(key, true)
                    continue
                }
                resending += key
                sync()
                try {
                    sender.send(item.kind, item.id, item.body)
                    unstore(key)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: ApiError) {
                    if (serverAnswered(e)) unstore(key)
                } finally {
                    resending -= key
                    sync()
                }
            }
        }
        resendJob = job
        return job
    }

    /** Before a sign-out: sends what this user queued while the session still authenticates it, then forgets all of it. */
    suspend fun signOut() = signOut(SIGN_OUT_FLUSH_MS)

    /**
     * [signOut] that waits at most [flushTimeoutMs] for the server (0: not at all, the device is
     * offline), so a sign-out never stalls; from its start no new decision is taken. What did not
     * reach the server in time is forgotten with the session.
     */
    suspend fun signOut(flushTimeoutMs: Long) {
        closing = true
        try {
            if (flushTimeoutMs > 0) {
                withTimeoutOrNull(flushTimeoutMs) { flush() }
            }
        } finally {
            clear()
            closing = false
        }
    }

    /**
     * Forgets everything without sending: the sign-out or end of the session of this queue's
     * user on its server. Only that user's stored decisions go; another user's or server's stay
     * for their own owner.
     */
    fun clear() {
        for (e in entries.values) {
            e.timer?.cancel()
            e.result.complete(DecisionOutcome.Undone)
        }
        entries.clear()
        doneTimers.values.forEach { it.cancel() }
        doneTimers.clear()
        doneItems.clear()
        resending.clear()
        resendJob?.cancel()
        _notSent.value = emptySet()
        owner()?.let { owners += it }
        for (o in owners) store.remove(storageKey(o))
        owners.clear()
        sync()
    }

    /** A card was decided again (or seen decided elsewhere): it no longer says "not sent". */
    fun forgetNotSent(kind: DecisionKind, id: String) = markNotSent(keyOf(kind, id), false)

    private fun send(key: String) {
        val entry = entries[key] ?: return
        if (entry.sending != null) return
        entry.timer?.cancel()
        entry.timer = null
        entry.sending = scope.launch {
            sync()
            val outcome = try {
                sender.send(entry.item.kind, entry.item.id, entry.item.body)
                unstore(key)
                showDone(key, entry)
                DecisionOutcome.Sent
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                // Unstored once the server answered; a failed send stays for the next start.
                // It leaves the toast at once: the surface that decided shows why and restores it.
                if (serverAnswered(e)) unstore(key)
                DecisionOutcome.Failed(e)
            }
            entries.remove(key)
            sync()
            entry.result.complete(outcome)
        }
        sync()
    }

    private fun showDone(key: String, entry: Entry) {
        doneItems[key] = toastItem(key, entry, DecisionPhase.DONE)
        doneTimers.remove(key)?.cancel()
        doneTimers[key] = scope.launch {
            delay(DONE_LINGER_MS)
            doneTimers.remove(key)
            doneItems.remove(key)
            sync()
        }
    }

    private fun toastItem(key: String, e: Entry, phase: DecisionPhase) =
        DecisionToastItem(key, e.item.kind, e.item.id, e.item.body.decision, e.label, phase, e.item.queuedAt, e.windowMs, e.item.monoAt)

    private fun sync() {
        val live = entries.map { (key, e) -> toastItem(key, e, if (e.sending != null) DecisionPhase.SENDING else DecisionPhase.QUEUED) }
        _toastItems.value = (live + doneItems.values.filter { it.key !in entries }).sortedWith(compareBy({ it.queuedAt }, { it.key }))
        _inFlight.value = entries.keys + doneItems.keys + resending
    }

    private fun markNotSent(key: String, notSent: Boolean) {
        val now = _notSent.value
        if (notSent == (key in now)) return
        _notSent.value = if (notSent) now + key else now - key
    }

    private fun freshEnough(item: StoredDecision): Boolean {
        val wallAge = clock.nowMs() - item.queuedAt
        val mono = monotonic ?: return wallAge in 0..STORED_DECISION_MAX_AGE_MS
        val boot = mono.bootId()
        val elapsed = mono.elapsedMs()
        if (item.monoAt != null && item.bootId != null && boot != null && item.bootId == boot) {
            // The same boot: the monotonic age, whatever the wall clock did.
            return elapsed - item.monoAt in 0..STORED_DECISION_MAX_AGE_MS
        }
        // Another boot (or unknown): the wall age, and the boot must have come after the decision.
        val bootStartedAt = clock.nowMs() - elapsed
        return wallAge in 0..STORED_DECISION_MAX_AGE_MS && bootStartedAt > item.queuedAt
    }

    private fun ownerOf(item: StoredDecision): DecisionOwner? = item.userId?.let { DecisionOwner(it, item.origin) }

    private fun readStored(who: DecisionOwner): List<StoredDecision> =
        store.get(storageKey(who))?.let { raw -> runCatching { json.decodeFromString(storedList, raw) }.getOrNull() } ?: emptyList()

    private fun writeStored(who: DecisionOwner, items: List<StoredDecision>) {
        val k = storageKey(who)
        if (items.isEmpty()) store.remove(k) else store.set(k, json.encodeToString(storedList, items))
    }

    private fun storeItem(item: StoredDecision) {
        val who = ownerOf(item) ?: return
        owners += who
        val key = keyOf(item.kind, item.id)
        writeStored(who, readStored(who).filter { keyOf(it.kind, it.id) != key } + item)
    }

    private fun unstore(key: String) {
        // The entry's own owner (a resend reads its owner's list; a queued one stored under its maker).
        val owned = entries[key]?.item?.let { ownerOf(it) }
        for (who in listOfNotNull(owned) + owners.toList() + listOfNotNull(owner())) {
            val stored = readStored(who)
            val kept = stored.filter { keyOf(it.kind, it.id) != key }
            if (kept.size != stored.size) {
                writeStored(who, kept)
                return
            }
        }
    }

    @Serializable
    internal data class StoredDecision(
        val kind: DecisionKind,
        val id: String,
        val body: DecisionBody,
        val queuedAt: Long,
        val userId: String?,
        val origin: String,
        /** [MonotonicClock.elapsedMs] when it was made, and the boot it was made on. */
        val monoAt: Long? = null,
        val bootId: String? = null,
    )

    companion object {
        /** The Undo window, the same as the web's (UNDO_WINDOW_MS). */
        const val UNDO_WINDOW_MS: Long = 8_000

        /** How long a done decision stays in the toast before it leaves (web DONE_LINGER_MS). */
        const val DONE_LINGER_MS: Long = 1_800

        /** How long a stored decision may wait for the next start before it is dropped unsent. */
        const val STORED_DECISION_MAX_AGE_MS: Long = 15 * 60_000

        /** The prefix of the store keys ([storageKey]): one per user and server, gone at their sign-out. */
        const val STORAGE_KEY: String = "liaison.native.pendingDecisions.v1"

        /** How long a sign-out waits for the server to take what is queued. */
        const val SIGN_OUT_FLUSH_MS: Long = 3_000

        /** Where [owner]'s undelivered decisions are kept. */
        fun storageKey(owner: DecisionOwner): String = "$STORAGE_KEY:${owner.origin}|${owner.userId}"

        fun keyOf(kind: DecisionKind, id: String): String =
            when (kind) {
                DecisionKind.APPROVAL -> "approval:$id"
                DecisionKind.SCOPE_REQUEST -> "scope-request:$id"
            }

        /** The server answered: the decision landed or was refused for good (a 4xx other than 401). */
        fun serverAnswered(e: ApiError): Boolean = e is ApiError.Http && e.status in 400..499 && e.status != 401

        private val json = Json { ignoreUnknownKeys = true }
        private val storedList = ListSerializer(StoredDecision.serializer())
    }
}
