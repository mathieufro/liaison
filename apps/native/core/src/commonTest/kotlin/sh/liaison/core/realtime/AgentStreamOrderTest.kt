// SPDX-License-Identifier: FSL-1.1-ALv2
@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package sh.liaison.core.realtime

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Port of apps/web/src/modules/threads/message-store.stream-order.test.ts (S28 live turn
 * order), same script: reasoning r0, tool A (call, result), text t2, reasoning r3, tool B
 * (call, result), text t5, seq 1 to 8. Plus D11 (unsequenced frames reseed).
 */
class AgentStreamOrderTest {
    private val threadId = "t-order"
    private val agentId = "agent-1"
    private val turnId = "ask-1"
    private val base = mapOf("threadId" to threadId, "agentId" to agentId, "turnId" to turnId, "askId" to turnId)

    private data class F(val action: String, val data: Map<String, Any?>)

    private val script = listOf(
        F("reasoning", mapOf("delta" to "Let me look.", "seq" to 1, "itemId" to "r0", "itemKind" to "reasoning")),
        F("tool_call", mapOf("toolCallId" to "A", "toolName" to "search_tickets", "args" to emptyMap<String, Any>(), "seq" to 2, "itemId" to "A", "itemKind" to "tool")),
        F("tool_result", mapOf("toolCallId" to "A", "result" to mapOf("ok" to true), "seq" to 3, "itemId" to "A", "itemKind" to "tool")),
        F("delta", mapOf("delta" to "Found the ticket. ", "seq" to 4, "itemId" to "t2", "itemKind" to "text")),
        F("reasoning", mapOf("delta" to "Now the order.", "seq" to 5, "itemId" to "r3", "itemKind" to "reasoning")),
        F("tool_call", mapOf("toolCallId" to "B", "toolName" to "get_order", "args" to emptyMap<String, Any>(), "seq" to 6, "itemId" to "B", "itemKind" to "tool")),
        F("tool_result", mapOf("toolCallId" to "B", "result" to mapOf("ok" to true), "seq" to 7, "itemId" to "B", "itemKind" to "tool")),
        F("delta", mapOf("delta" to "It shipped yesterday.", "seq" to 8, "itemId" to "t5", "itemKind" to "text")),
    )
    private val expected = listOf("reasoning:r0", "tool:A", "text:t2", "reasoning:r3", "tool:B", "text:t5")
    private val replyText = "Found the ticket. It shipped yesterday."

    private fun AgentStreamReducer.deliver(seq: Int) {
        val f = script[seq - 1]
        handle(f.action, obj(base + f.data))
    }

    private fun AgentStreamReducer.start() = handle("start", obj(base))

    private fun AgentStreamReducer.order(): List<String> = agentStream(threadId, agentId).timeline.map { entry ->
        when (entry) {
            is TimelineEntry.Tool -> "tool:${entry.toolCallId}"
            is TimelineEntry.Reasoning, is TimelineEntry.Text -> {
                val kind = if (entry is TimelineEntry.Reasoning) "reasoning" else "text"
                val text = if (entry is TimelineEntry.Reasoning) entry.text else (entry as TimelineEntry.Text).text
                val id = script.firstOrNull { it.data["itemKind"] == kind && text.startsWith(it.data["delta"] as String) }?.data?.get("itemId")
                "$kind:${id ?: "?"}"
            }
        }
    }

    /** The folded snapshot the server serves at `seq` (the frames through it). */
    private fun snapshotThrough(seq: Int): JsonObject {
        val timeline = mutableListOf<MutableMap<String, Any?>>()
        val toolCalls = mutableListOf<MutableMap<String, Any?>>()
        var content = ""
        var reasoning = ""
        for (f in script.take(seq)) {
            val d = f.data
            val itemId = d["itemId"] as String
            when (f.action) {
                "reasoning", "delta" -> {
                    val kind = if (f.action == "reasoning") "reasoning" else "text"
                    val delta = d["delta"] as String
                    if (kind == "reasoning") reasoning += delta else content += delta
                    val last = timeline.lastOrNull()
                    if (last != null && last["itemId"] == itemId && last["kind"] != "tool") last["text"] = (last["text"] as String) + delta
                    else timeline += mutableMapOf("kind" to kind, "text" to delta, "itemId" to itemId)
                }
                "tool_call" -> {
                    toolCalls += mutableMapOf("toolCallId" to d["toolCallId"], "toolName" to d["toolName"], "args" to emptyMap<String, Any>(), "status" to "running")
                    timeline += mutableMapOf("kind" to "tool", "toolCallId" to d["toolCallId"], "itemId" to itemId)
                }
                "tool_result" -> toolCalls.firstOrNull { it["toolCallId"] == d["toolCallId"] }?.let {
                    it["result"] = d["result"]
                    it["status"] = "completed"
                }
            }
        }
        val run = mapOf(
            "agentId" to agentId, "turnId" to turnId, "askId" to turnId, "state" to "streaming",
            "content" to content, "reasoning" to reasoning, "reasoningStreaming" to false,
            "toolCalls" to toolCalls, "timeline" to timeline, "startedAt" to 0, "seq" to seq,
        )
        return FakeStreamState.snapshot(run)
    }

    private fun server(seq: Int): Pair<FakeStreamState, IntArray> {
        val state = intArrayOf(seq)
        return FakeStreamState { snapshotThrough(state[0]) } to state
    }

    private fun TestScope.reducer(source: StreamStateSource?) =
        AgentStreamReducer(source, backgroundScope, Clock { testScheduler.currentTime })

    @Test
    fun inOrderFramesBuildTheItemsInSeqOrder() = runTest {
        val r = reducer(null)
        r.start()
        for (seq in 1..8) r.deliver(seq)
        assertEquals(expected, r.order())
        assertEquals(
            listOf("A" to ToolCallStatus.COMPLETED, "B" to ToolCallStatus.COMPLETED),
            r.agentStream(threadId, agentId).toolCalls.map { it.toolCallId to it.status },
        )
    }

    @Test
    fun aFrameOvertakenOnTheWireIsPlacedBySeq() = runTest {
        val r = reducer(null)
        r.start()
        for (seq in listOf(1, 2, 3, 5, 4, 6, 7, 8)) r.deliver(seq)
        assertEquals(expected, r.order())
    }

    @Test
    fun aFrameDeliveredTwiceIsAppliedOnce() = runTest {
        val r = reducer(null)
        r.start()
        for (seq in listOf(1, 2, 3, 4, 4, 5, 6, 6, 7, 8)) r.deliver(seq)
        assertEquals(expected, r.order())
        assertEquals(2, r.agentStream(threadId, agentId).toolCalls.size)
        assertEquals(replyText, r.agentStream(threadId, agentId).content)
    }

    @Test
    fun aFrameFoldedIntoTheSnapshotAndDeliveredAfterItIsDropped() = runTest {
        val (api) = server(5)
        val r = reducer(api)
        r.seed(threadId)
        assertEquals(expected.take(4), r.order())
        for (seq in listOf(4, 5, 6)) r.deliver(seq)
        assertEquals(expected.take(5), r.order())
        val stream = r.agentStream(threadId, agentId)
        assertEquals("Found the ticket. ", stream.content)
        assertEquals(1, stream.toolCalls.count { it.toolCallId == "B" })
    }

    @Test
    fun framesThatArriveWhileTheSnapshotIsOnTheWireWaitForIt() = runTest {
        val (api) = server(5)
        api.gate = CompletableDeferred()
        val r = reducer(api)
        val seeding = async { r.seed(threadId) }
        runCurrent()
        for (seq in listOf(4, 5, 6)) r.deliver(seq)
        api.gate!!.complete(Unit)
        seeding.await()
        assertEquals(expected.take(5), r.order())
        assertEquals("Found the ticket. ", r.agentStream(threadId, agentId).content)
    }

    @Test
    fun aResumeAfterADropFillsTheGapInPlace() = runTest {
        val (api) = server(6)
        val r = reducer(api)
        r.start()
        r.deliver(1)
        r.deliver(2)
        // Frames 3 to 6 are lost with the socket; frame 7 arrives after it.
        r.deliver(7)
        assertEquals(expected.take(2), r.order())
        advanceTimeBy(AgentStreamReducer.GAP_WAIT_MS + 10)
        runCurrent()
        assertEquals(1, api.calls)
        assertEquals(expected.take(5), r.order())
        assertEquals(ToolCallStatus.COMPLETED, r.agentStream(threadId, agentId).toolCalls.first { it.toolCallId == "B" }.status)
        // The stream goes on from there, once.
        r.deliver(8)
        r.deliver(7)
        assertEquals(expected, r.order())
    }

    @Test
    fun aReconnectMidTurnReplacesThePartialBlockWithTheSnapshot() = runTest {
        val (api) = server(5)
        val r = reducer(api)
        r.start()
        r.deliver(1)
        r.deliver(2)
        r.seed(threadId, replace = true)
        assertEquals(expected.take(4), r.order())
        r.deliver(6)
        r.deliver(5)
        assertEquals(expected.take(5), r.order())
        assertEquals(AgentStreamPhase.STREAMING, r.agentStream(threadId, agentId).state)
    }

    @Test
    fun aSeqGapTriggersAReseed() = runTest {
        val (api) = server(4)
        val r = reducer(api)
        r.start()
        r.deliver(1)
        r.deliver(5)
        assertEquals(0, api.calls)
        advanceTimeBy(AgentStreamReducer.GAP_WAIT_MS + 10)
        runCurrent()
        assertEquals(1, api.calls)
        assertEquals(expected.take(4), r.order())
    }

    @Test
    fun theHandoverReplacesTheLiveViewWhole() = runTest {
        val r = reducer(null)
        r.onMessagesLoaded(threadId, emptyList())
        r.start()
        for (seq in 1..8) r.deliver(seq)
        // The outbox copy lands first, written before the reply's metadata: held, not drawn.
        r.onMessageCreated(threadId, agentMessage("reply-1", agentId, replyText))
        assertEquals(AgentStreamPhase.STREAMING, r.agentStream(threadId, agentId).state)
        assertEquals(listOf("reply-1"), r.agentStream(threadId, agentId).heldReplyIds)
        // Then the full copy, naming the turn and carrying its timeline.
        r.onMessageCreated(threadId, agentMessage("reply-1", agentId, replyText, turnId = turnId, timeline = listOf("x")))
        assertEquals(AgentStreamPhase.IDLE, r.agentStream(threadId, agentId).state)
        assertEquals(emptyList(), r.agentStream(threadId, agentId).heldReplyIds)
    }

    @Test
    fun aLateFrameOfATurnWhoseReplyLandedNeverReopensTheBlock() = runTest {
        val api = FakeStreamState { FakeStreamState.snapshot(null) }
        val r = reducer(api)
        r.start()
        for (seq in 1..7) r.deliver(seq)
        // The reply naming the turn overtakes the turn's last frame.
        r.onMessageCreated(threadId, agentMessage("reply-1", agentId, replyText, turnId = turnId))
        assertEquals(AgentStreamPhase.IDLE, r.agentStream(threadId, agentId).state)
        r.deliver(8)
        advanceTimeBy(AgentStreamReducer.GAP_WAIT_MS * 4)
        runCurrent()
        val stream = r.agentStream(threadId, agentId)
        assertEquals(AgentStreamPhase.IDLE, stream.state)
        assertEquals("", stream.content)
        assertEquals(0, api.calls)
    }

    @Test
    fun framesThatOvertakeTheirTurnsStartAreDrawnAfterIt() = runTest {
        val r = reducer(null)
        fun text(delta: String, seq: Int) =
            r.handle("delta", obj(base + mapOf("delta" to delta, "seq" to seq, "itemId" to "t", "itemKind" to "text")))
        text("Hello ", 2)
        r.handle("start", obj(base + mapOf("seq" to 1)))
        text("world", 3)
        val stream = r.agentStream(threadId, agentId)
        assertEquals(AgentStreamPhase.STREAMING, stream.state)
        assertEquals("Hello world", stream.content)
    }

    @Test
    fun anUnrelatedUnnamedAgentMessageThatMerelyStartsLikeTheLiveTextIsDrawn() = runTest {
        val r = reducer(null)
        r.onMessagesLoaded(threadId, emptyList())
        r.start()
        r.handle("delta", obj(base + mapOf("delta" to "Ok", "seq" to 1, "itemId" to "t", "itemKind" to "text")))
        r.onMessageCreated(threadId, agentMessage("other-1", agentId, "Ok, I emailed the customer about the refund."))
        assertEquals(emptyList(), r.agentStream(threadId, agentId).heldReplyIds)
        assertEquals(AgentStreamPhase.STREAMING, r.agentStream(threadId, agentId).state)
    }

    @Test
    fun framesWithoutSeqKeepTodaysAppend() = runTest {
        val r = reducer(null)
        r.start()
        for (f in script) r.handle(f.action, obj(base + (f.data - "seq" - "itemId" - "itemKind")))
        assertEquals(
            listOf("reasoning", "tool", "text", "reasoning", "tool", "text"),
            r.agentStream(threadId, agentId).timeline.map {
                when (it) {
                    is TimelineEntry.Reasoning -> "reasoning"
                    is TimelineEntry.Text -> "text"
                    is TimelineEntry.Tool -> "tool"
                }
            },
        )
    }

    // --- D11: a frame whose seq the server could not record ---

    private fun unsequenced(seq: Int): Map<String, Any?> = script[seq - 1].data - "seq" + ("unsequenced" to true)

    @Test
    fun anUnsequencedFrameReseedsBeforeAnythingNewerApplies() = runTest {
        val (api) = server(5)
        val r = reducer(api)
        r.start()
        for (seq in 1..3) r.deliver(seq)
        // Frame 4 came without its seq: the turn reseeds at once; frame 6 (next after the
        // snapshot) waits for it, even though nothing visible is missing yet.
        r.handle("delta", obj(base + unsequenced(4)))
        r.deliver(6)
        assertEquals(expected.take(2), r.order())
        runCurrent()
        assertEquals(1, api.calls)
        assertEquals(expected.take(5), r.order())
        assertEquals("Found the ticket. ", r.agentStream(threadId, agentId).content)
    }

    @Test
    fun anUnsequencedFrameTheSnapshotDoesNotCoverIsDrawnAsSent() = runTest {
        val api = FakeStreamState { FakeStreamState.snapshot(null) }
        val r = reducer(api)
        r.start()
        for (seq in 1..3) r.deliver(seq)
        r.handle("delta", obj(base + unsequenced(4)))
        r.deliver(4)
        runCurrent()
        assertEquals(1, api.calls)
        // The server ran nothing it could show: the unsequenced text draws once, then seq 4 on top.
        val content = r.agentStream(threadId, agentId).content
        assertTrue(content.startsWith("Found the ticket. "), content)
        r.deliver(5)
        assertEquals(AgentStreamPhase.STREAMING, r.agentStream(threadId, agentId).state)
        advanceUntilIdle()
    }

    @Test
    fun aTerminalFrameWhileAnUnsequencedReseedWaitsDrawsTheHeldFramesFirst() = runTest {
        val api = FakeStreamState { FakeStreamState.snapshot(null) }
        api.gate = CompletableDeferred()
        val r = reducer(api)
        r.start()
        r.deliver(1)
        r.handle("delta", obj(base + mapOf("delta" to "Done.", "unsequenced" to true)))
        r.handle("done", obj(base + mapOf("seq" to 3)))
        val stream = r.agentStream(threadId, agentId)
        assertEquals(AgentStreamPhase.COMPLETE, stream.state)
        assertEquals("Done.", stream.content)
        api.gate!!.complete(Unit)
        advanceUntilIdle()
        assertEquals("Done.", r.agentStream(threadId, agentId).content)
    }
}
