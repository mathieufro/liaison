// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.push

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import sh.liaison.core.api.ApiError
import sh.liaison.core.contract.PostNotificationReceiptRequestOutcome
import sh.liaison.core.platform.SecureStore
import sh.liaison.core.push.PushRegistrar
import sh.liaison.core.server.ServerOrigin

/** The receipt a push's outcome reports (S18; `apps/mobile/src/receipts.ts` semantics), or null for none. */
fun receiptFor(outcome: PushOutcome): Pair<PostNotificationReceiptRequestOutcome, String?>? =
    when (outcome) {
        PushOutcome.SHOWN -> PostNotificationReceiptRequestOutcome.SHOWN to null
        PushOutcome.SUPPRESSED_ON_SCREEN -> PostNotificationReceiptRequestOutcome.SUPPRESSED to "on_screen"
        PushOutcome.NOTIFICATIONS_OFF -> PostNotificationReceiptRequestOutcome.SUPPRESSED to "notifications_off"
        // Not a Liaison push, or one for a server this device is signed out of: nothing to tell.
        PushOutcome.IGNORED, PushOutcome.NOT_SIGNED_IN -> null
    }

/** A receipt whose post failed (offline, a server error), kept for the next flush. */
@Serializable
data class PendingReceipt(
    val server: String,
    val notificationId: String,
    val outcome: String,
    val reason: String? = null,
    val appState: String? = null,
    val atMs: Long,
)

/**
 * Receipts of pushes this device got (S18, P2A-1), posted with the server's receipt
 * credential (core [PushRegistrar.postReceipt]: no session needed, so the push service
 * posts them even when the app is not running). A post that fails for a passing reason is
 * kept in the secure store and sent again at the next [flush] (the app coming to the
 * foreground); the server keeps receipts for a day, so older ones are dropped.
 */
class PushReceipts(
    private val store: SecureStore,
    /** The server's registrar (null: an origin this build does not accept). */
    private val registrarFor: (ServerOrigin) -> PushRegistrar,
    private val allowEmulatorHost: Boolean = false,
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    /** Posts one receipt now; on a passing failure it is queued. */
    suspend fun post(
        server: String,
        notificationId: String,
        outcome: PostNotificationReceiptRequestOutcome,
        reason: String? = null,
        appState: String? = null,
    ) {
        val pending = PendingReceipt(server, notificationId, outcome.wire, reason, appState, nowMs())
        if (!send(pending)) enqueue(pending)
    }

    /** Sends every queued receipt; the ones that fail again stay queued. */
    suspend fun flush() {
        val queued = lock.withLock { read().also { if (it.isNotEmpty()) store.remove(KEY) } }
        if (queued.isEmpty()) return
        val now = nowMs()
        val keep = queued.filter { now - it.atMs < MAX_AGE_MS }.filterNot { send(it) }
        for (receipt in keep) enqueue(receipt)
    }

    /** The receipts waiting (tests). */
    internal suspend fun queued(): List<PendingReceipt> = lock.withLock { read() }

    /** True when the server has it (or will never take it); false: try again later. */
    private suspend fun send(receipt: PendingReceipt): Boolean {
        val origin = ServerOrigin.parse(receipt.server, allowEmulatorHost) ?: return true
        val outcome = PostNotificationReceiptRequestOutcome.entries.firstOrNull { it.wire == receipt.outcome } ?: return true
        return try {
            registrarFor(origin).postReceipt(receipt.notificationId, outcome, appState = receipt.appState, reason = receipt.reason)
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            // Offline, rate limited or a server error: later. A refusal will not change.
            !(e is ApiError.Offline || e is ApiError.RateLimited || (e is ApiError.Http && e.isServerError))
        }
    }

    private suspend fun enqueue(receipt: PendingReceipt) = lock.withLock {
        val list = (read() + receipt).filter { nowMs() - it.atMs < MAX_AGE_MS }.takeLast(MAX_QUEUED)
        store.set(KEY, json.encodeToString(serializer, list))
    }

    private fun read(): List<PendingReceipt> =
        store.get(KEY)?.let { runCatching { json.decodeFromString(serializer, it) }.getOrNull() } ?: emptyList()

    companion object {
        private const val KEY = "push.receipts.pending"
        const val MAX_AGE_MS: Long = 24 * 60 * 60 * 1000L
        const val MAX_QUEUED = 100

        /** One lock for the process: the push service and the app's model share the store. */
        private val lock = Mutex()
        private val json = Json { ignoreUnknownKeys = true }
        private val serializer = ListSerializer(PendingReceipt.serializer())
    }
}
