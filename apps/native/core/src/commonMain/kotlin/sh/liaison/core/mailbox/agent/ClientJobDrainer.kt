// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.agent

import kotlin.coroutines.cancellation.CancellationException
import kotlin.time.ExperimentalTime
import kotlin.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import sh.liaison.core.mailbox.crypto.OpenedMessage

/**
 * The mailbox client job drainer on the phone: a port of the web's
 * client-job-drainer.ts (spec section 5.3c, task 11.3).
 *
 * A server-side trigger writes an envelope-only job; this claims it while the
 * mailbox is unlocked and the app is in the foreground, opens the ids it names
 * with the unlocked session, and feeds that plaintext into a normal SERVER-SIDE
 * agent turn through [runAgentTurn]. The phone never runs an agent. Four failure
 * modes shape it, as on the web:
 *
 *  - The app can go to the background or lock mid-drain: the LEASE makes that
 *    safe. It is re-checked after the turn, and a result is posted only while
 *    the claim's `leaseExpiresAt` (minus a 5 s margin) is still ahead, so a job
 *    another device reclaimed is never overwritten.
 *  - Two devices can be unlocked at once: the claim is single winner on the
 *    server (`POST .../claim` answers 409 to the loser), and a refused claim is a
 *    skip, not an error.
 *  - The mailbox can lock (or the app leave the foreground) between jobs: the
 *    drain stops where it is ([isRunnable] is checked before each job).
 *  - A job can lapse: `failed`/`expired` jobs are surfaced, never retried here.
 *
 * Nothing it handles is persisted: the opened text lives in the turn's scope for
 * the turn, and the result leaves the phone sealed ([sealResult]: D7 under
 * `client-job:<jobId>`).
 */
class ClientJobDrainer(private val deps: Deps) {
    class Deps(
        val api: ClientJobsApi,
        /** Opaque per-process id: names a lease holder, never an identity. */
        val sessionId: String,
        /** Unlocked AND in the foreground: the only state a job may run in. */
        val isRunnable: () -> Boolean,
        /** Fetch the job's sealed rows and open them; throws when any cannot be opened. */
        val openMessages: suspend (ClientJob) -> List<OpenedMessage>,
        /** Absent: list the queue, claim nothing (a build that cannot finish a job must not take one). */
        val runAgentTurn: (suspend (AgentTurnRequest) -> String)?,
        val sealResult: suspend (jobId: String, plaintext: String) -> String,
        val mintNonce: () -> String,
        val now: () -> Long,
        val onJobsChanged: (List<ClientJob>) -> Unit = {},
        /** The job running on this device now (null between jobs): the pending row shows it. */
        val onRunning: (String?) -> Unit = {},
        val logWarn: (String, String) -> Unit = { _, _ -> },
    )

    private var known: List<ClientJob> = emptyList()
    private var inFlight: CompletableDeferred<DrainSummary>? = null

    fun jobs(): List<ClientJob> = known

    fun pendingCount(): Int = known.count { it.status == ClientJob.PENDING }

    fun needsAttention(): List<ClientJob> = known.filter { it.status == ClientJob.FAILED || it.status == ClientJob.EXPIRED }

    private suspend fun list(): List<ClientJob> {
        val rows = deps.api.list()
        known = rows
        deps.onJobsChanged(rows)
        return rows
    }

    @OptIn(ExperimentalTime::class)
    private fun leaseHeld(leaseExpiresAt: String?): Boolean {
        if (leaseExpiresAt == null) return false
        val until = try {
            Instant.parse(leaseExpiresAt).toEpochMilliseconds()
        } catch (_: IllegalArgumentException) {
            return false
        }
        return until - LEASE_SAFETY_MARGIN_MS > deps.now()
    }

    private suspend fun runJob(job: ClientJob, runAgentTurn: suspend (AgentTurnRequest) -> String, summary: DrainSummary) {
        val claim = try {
            deps.api.claim(job.id, deps.sessionId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Another device won the claim, or the job moved on. Both are normal.
            summary.skipped++
            return
        }
        deps.onRunning(job.id)
        try {
            val ids = job.messageIds()
            val plaintext = try {
                if (ids.isNotEmpty()) deps.openMessages(job) else emptyList()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // A decrypt failure is a mailbox problem, not a job result: the lease
                // lapses and the job comes back.
                deps.logWarn("mailbox client job could not decrypt its messages", job.id)
                summary.skipped++
                return
            }
            val text = try {
                runAgentTurn(AgentTurnRequest(job.id, job.kind, buildJobPrompt(job), deps.mintNonce(), ids, plaintext))
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // No reason string: a message from a device that just decrypted mail is
                // the shape of an accidental leak back into the control plane.
                if (leaseHeld(claim.leaseExpiresAt)) {
                    try {
                        deps.api.complete(job.id, deps.sessionId, ClientJob.FAILED, null)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        // The lease lapses instead.
                    }
                }
                summary.failed++
                return
            }
            // Re-checked HERE, after the turn, because that is where the time went.
            if (!leaseHeld(claim.leaseExpiresAt)) {
                deps.logWarn("mailbox client job lost its lease before the result was posted", job.id)
                summary.leaseLost++
                return
            }
            val sealed = deps.sealResult(job.id, text)
            deps.api.complete(job.id, deps.sessionId, ClientJob.DONE, sealed)
            summary.drained++
        } finally {
            deps.onRunning(null)
        }
    }

    private suspend fun drain(): DrainSummary {
        if (!deps.isRunnable()) return DrainSummary(locked = true)
        val summary = DrainSummary(locked = false)
        val jobs = list()
        val runner = deps.runAgentTurn
        if (runner == null) {
            summary.noRunner = true
            summary.skipped = jobs.count { it.status == ClientJob.PENDING }
            return summary
        }
        for (job in jobs) {
            if (job.status != ClientJob.PENDING) continue
            if (!deps.isRunnable()) {
                summary.stoppedBecauseLocked = true
                break
            }
            runJob(job, runner, summary)
        }
        return summary
    }

    /** One drain at a time: a poll landing on a wake would double-claim from this device. */
    suspend fun drainOnce(): DrainSummary {
        inFlight?.let { return it.await() }
        val mine = CompletableDeferred<DrainSummary>()
        inFlight = mine
        try {
            val result = drain()
            mine.complete(result)
            return result
        } catch (e: Throwable) {
            mine.completeExceptionally(e)
            throw e
        } finally {
            inFlight = null
        }
    }

    companion object {
        /** Poll floor while unlocked in the foreground; the wake event covers the gap. */
        const val DRAIN_POLL_INTERVAL_MS = 60_000L

        /** Stop with this much lease left rather than race the clock into a refused post. */
        const val LEASE_SAFETY_MARGIN_MS = 5_000L

        /** The ephemeral event a server-side enqueue broadcasts. */
        const val WAKE_APP = "kernel"
        const val WAKE_ENTITY = "mailbox_jobs"
        const val WAKE_ACTION = "pending"
    }
}

/** The REST surface the drainer drives (`/api/mailbox/client-jobs`). */
interface ClientJobsApi {
    suspend fun list(): List<ClientJob>

    /** Single winner; throws (409) when another session holds it. */
    suspend fun claim(jobId: String, sessionId: String): ClientJob

    suspend fun complete(jobId: String, sessionId: String, status: String, resultCiphertext: String?)
}

/** The row as the REST surface projects it: `payload` is envelope only. */
data class ClientJob(
    val id: String,
    val kind: String,
    val status: String,
    val payload: Map<String, JsonElement>,
    val leaseExpiresAt: String?,
) {
    fun messageIds(): List<String> =
        (payload["messageIds"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }

    companion object {
        const val PENDING = "pending"
        const val CLAIMED = "claimed"
        const val DONE = "done"
        const val FAILED = "failed"
        const val EXPIRED = "expired"
    }
}

data class AgentTurnRequest(
    val jobId: String,
    val kind: String,
    /** Envelope only: the plaintext travels in the turn's decrypt answer, never here. */
    val prompt: String,
    val turnNonce: String,
    val messageIds: List<String>,
    val plaintext: List<OpenedMessage>,
)

class DrainSummary(
    val locked: Boolean,
    var drained: Int = 0,
    var skipped: Int = 0,
    var failed: Int = 0,
    var leaseLost: Int = 0,
    var stoppedBecauseLocked: Boolean = false,
    var noRunner: Boolean = false,
)

/**
 * client-job-drainer.ts `buildJobPrompt`: the instruction the server-side turn
 * runs, from ENVELOPE fields only. Byte for byte with the web (vectors `jobPrompts`).
 */
fun buildJobPrompt(job: ClientJob): String {
    val payload = job.payload
    val ids = job.messageIds()
    val lines = mutableListOf(
        "Run the queued mailbox job \"${job.kind}\".",
        "Messages: ${ids.joinToString(", ").ifEmpty { "none named" }}.",
    )
    val from = (payload["fromEmail"] as? JsonPrimitive)?.takeIf { it.isString }?.content
    if (!from.isNullOrEmpty()) lines += "From: $from."
    val labels = payload["labels"] as? JsonArray
    if (labels != null && labels.isNotEmpty()) lines += "Labels: ${labels.joinToString(", ") { jsString(it) }}."
    val files = payload["attachmentFilenames"] as? JsonArray
    if (files != null && files.isNotEmpty()) lines += "Attachments: ${files.joinToString(", ") { jsString(it) }}."
    lines += "The message text is supplied to this turn separately and must not be repeated back verbatim."
    return lines.joinToString("\n")
}

/** JavaScript's `Array.prototype.join` rendering of one element (strings bare, null empty). */
private fun jsString(element: JsonElement): String = when (element) {
    is JsonPrimitive -> if (element.isString) element.content else if (element.content == "null") "" else element.content
    else -> element.toString()
}
