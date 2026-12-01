// SPDX-License-Identifier: FSL-1.1-ALv2
@file:OptIn(kotlin.time.ExperimentalTime::class)

package sh.liaison.core.mailbox

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import sh.liaison.core.api.SseEvent
import sh.liaison.core.mailbox.agent.AgentTurnRequest
import sh.liaison.core.mailbox.agent.AgentTurnSession
import sh.liaison.core.mailbox.agent.ClientJob
import sh.liaison.core.mailbox.agent.ClientJobDrainer
import sh.liaison.core.mailbox.agent.ClientJobsApi
import sh.liaison.core.mailbox.agent.JobTurnFailed
import sh.liaison.core.mailbox.agent.JobTurnTransport
import sh.liaison.core.mailbox.agent.openMessagesForTurn
import sh.liaison.core.mailbox.agent.readTurnStream
import sh.liaison.core.mailbox.crypto.OpenedMessage

/**
 * The drainer's lease and lifecycle rules (client-job-drainer.test.ts): a lost
 * claim is a skip, a lock stops the drain between jobs, a lapsed lease posts
 * nothing, a failed turn posts `failed` without a reason, a result leaves only
 * sealed, and the plaintext never rides in the prompt. Plus the turn stream
 * reader and the turn session's scope.
 */
class ClientJobDrainerTest {
    private val now = 1_764_547_200_000L // 2025-12-01T00:00:00Z
    private fun iso(ms: Long) = kotlin.time.Instant.fromEpochMilliseconds(ms).toString()

    private fun job(id: String, status: String = ClientJob.PENDING) = ClientJob(
        id, "summarise", status,
        mapOf("conversationId" to JsonPrimitive("c-1"), "messageIds" to JsonArray(listOf(JsonPrimitive("m-1")))),
        null,
    )

    private class Api(val jobs: List<ClientJob>, val lease: (String) -> String?, val refuse: Set<String> = emptySet()) : ClientJobsApi {
        val claims = mutableListOf<String>()
        val completes = mutableListOf<Triple<String, String, String?>>()
        override suspend fun list() = jobs
        override suspend fun claim(jobId: String, sessionId: String): ClientJob {
            claims += jobId
            if (jobId in refuse) error("409 another device holds it")
            return jobs.first { it.id == jobId }.copy(status = ClientJob.CLAIMED, leaseExpiresAt = lease(jobId))
        }
        override suspend fun complete(jobId: String, sessionId: String, status: String, resultCiphertext: String?) {
            completes += Triple(jobId, status, resultCiphertext)
        }
    }

    private val secret = OpenedMessage("m-1", "Private subject", "Private body", null, null)

    private fun drainer(
        api: Api,
        runnable: () -> Boolean = { true },
        clock: () -> Long = { now },
        turn: (suspend (AgentTurnRequest) -> String)? = { "summary" },
        prompts: MutableList<AgentTurnRequest> = mutableListOf(),
    ) = ClientJobDrainer(
        ClientJobDrainer.Deps(
            api = api,
            sessionId = "app-1",
            isRunnable = runnable,
            openMessages = { listOf(secret) },
            runAgentTurn = turn?.let { t -> { r: AgentTurnRequest -> prompts += r; t(r) } },
            sealResult = { jobId, text -> "sealed($jobId:${text.length})" },
            mintNonce = { "nonce-1234" },
            now = clock,
        ),
    )

    @Test
    fun runsAJobAndPostsOnlyTheSealedResult() = runTest {
        val api = Api(listOf(job("j1"), job("j2", ClientJob.FAILED)), lease = { iso(now + 300_000) })
        val prompts = mutableListOf<AgentTurnRequest>()
        val summary = drainer(api, prompts = prompts).drainOnce()
        assertEquals(1, summary.drained)
        assertEquals(listOf("j1"), api.claims, "only pending jobs are claimed")
        assertEquals(listOf<Triple<String, String, String?>>(Triple("j1", "done", "sealed(j1:7)")), api.completes)
        val prompt = prompts.single().prompt
        assertFalse(prompt.contains("Private"), "the plaintext never rides in the prompt")
        assertEquals(listOf(secret), prompts.single().plaintext)
    }

    @Test
    fun aLostClaimIsASkip() = runTest {
        val api = Api(listOf(job("j1")), lease = { iso(now + 300_000) }, refuse = setOf("j1"))
        val summary = drainer(api).drainOnce()
        assertEquals(1, summary.skipped)
        assertTrue(api.completes.isEmpty())
    }

    @Test
    fun aLapsedLeasePostsNothing() = runTest {
        var clock = now
        val api = Api(listOf(job("j1")), lease = { iso(now + 300_000) })
        // The turn took longer than the lease (minus the 5 s margin).
        val summary = drainer(api, clock = { clock }, turn = { clock = now + 296_000; "late" }).drainOnce()
        assertEquals(1, summary.leaseLost)
        assertTrue(api.completes.isEmpty(), "a result on a lease another device may hold is dropped")
    }

    @Test
    fun aFailedTurnPostsFailedWithNoReason() = runTest {
        val api = Api(listOf(job("j1")), lease = { iso(now + 300_000) })
        val summary = drainer(api, turn = { error("the model said something about Private body") }).drainOnce()
        assertEquals(1, summary.failed)
        assertEquals(listOf<Triple<String, String, String?>>(Triple("j1", "failed", null)), api.completes)
    }

    @Test
    fun aLockOrBackgroundStopsTheDrainBetweenJobs() = runTest {
        var runnable = true
        val api = Api(listOf(job("j1"), job("j2")), lease = { iso(now + 300_000) })
        val summary = drainer(api, runnable = { runnable }, turn = { runnable = false; "ok" }).drainOnce()
        assertEquals(1, summary.drained)
        assertTrue(summary.stoppedBecauseLocked)
        assertEquals(listOf("j1"), api.claims)
        runnable = false
        val locked = drainer(api, runnable = { false }).drainOnce()
        assertTrue(locked.locked)
    }

    @Test
    fun withoutARunnerItListsAndClaimsNothing() = runTest {
        val api = Api(listOf(job("j1")), lease = { iso(now + 300_000) })
        val summary = drainer(api, turn = null).drainOnce()
        assertTrue(summary.noRunner)
        assertTrue(api.claims.isEmpty())
    }

    @Test
    fun theTurnSessionServesOnlyWhatItHoldsAndForgetsIt() = runTest {
        val session = AgentTurnSession(now = { now }, mintNonce = { "n-1" })
        val nonce = session.begin(listOf("m-1"), listOf(secret))
        assertTrue(session.isOpenTurn(nonce))
        val open = openMessagesForTurn(session) { emptyList() }
        assertEquals(listOf(secret), open(listOf("m-1", "m-2"), nonce), "an id it does not hold is not opened")
        session.end(nonce)
        assertFalse(session.isOpenTurn(nonce))
        assertTrue(open(listOf("m-1"), nonce).isEmpty(), "ended: the plaintext is gone")
    }

    private fun sse(vararg events: Pair<String, String>): Flow<SseEvent> = flowOf(*events.map { SseEvent(it.first, it.second) }.toTypedArray())

    @Test
    fun readsATurnStreamAsTheWeb() = runTest {
        val r = readTurnStream(sse("message-start" to """{"turnId":"t1"}""", "text-delta" to """{"delta":"Hel"}""", "text-delta" to """{"delta":"lo"}""", "done" to """{"messageId":"m"}"""))
        assertEquals("Hello", r.text)
        assertTrue(r.terminal)
        assertFailsWith<JobTurnFailed> { readTurnStream(sse("text-delta" to """{"delta":"half"}""", "error" to """{"message":"x"}""")) }
        val cut = readTurnStream(sse("message-start" to """{"turnId":"t1"}""", "text-delta" to """{"delta":"half"}"""))
        assertFalse(cut.terminal, "a stream that just stops is not the answer")
    }

    @Test
    fun followsATurnThatMovedAndRefusesOneThatNeverEnds() = runTest {
        val followed = mutableListOf<String>()
        val transport = JobTurnTransport(
            createThread = { "dm-1" },
            run = { _, _, _ -> sse("message-start" to """{"turnId":"t1"}""", "text-delta" to """{"delta":"part"}""", "restart" to """{"turnId":"t1","threadId":"dm-1"}""") },
            follow = { id -> followed += id; sse("attached" to """{"turnId":"t1","threadId":"dm-1"}""", "rewind" to """{"text":"whole"}""", "done" to """{"messageId":null,"text":"whole answer"}""") },
        )
        assertEquals("whole answer", transport.submit("p", "nonce-1234"))
        assertEquals(listOf("t1"), followed)
        val never = JobTurnTransport(
            createThread = { "dm-1" },
            run = { _, _, _ -> sse("message-start" to """{"turnId":"t1"}""") },
            follow = { flow { emit(SseEvent("attached", """{"turnId":"t1","threadId":"dm-1"}""")) } },
        )
        assertFailsWith<JobTurnFailed> { never.submit("p", "nonce-1234") }
    }
}
