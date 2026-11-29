// SPDX-License-Identifier: FSL-1.1-ALv2
@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package sh.liaison.core.realtime

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Port of message-store.stale-turn.test.ts: a snapshot read across the end of the turn, and asking the server. */
class AgentStreamStaleTurnTest {
    private val threadId = "t-stale"
    private val agentId = "agent-1"
    private var now = 1_700_000_000_000L

    private fun AgentStreamReducer.frame(action: String, turnId: String, extra: Map<String, Any?> = emptyMap()) =
        handle(action, obj(mapOf("threadId" to threadId, "agentId" to agentId, "turnId" to turnId) + extra))

    private fun AgentStreamReducer.agentReply(id: String, turnId: String, content: String) =
        onMessageCreated(threadId, agentMessage(id, agentId, content, turnId = turnId))

    private val liveRun = mapOf(
        "agentId" to agentId, "turnId" to "ask-1", "state" to "streaming",
        "content" to "Here is where things stand. Shall I continue", "reasoning" to "",
        "reasoningStreaming" to false, "toolCalls" to emptyList<Any>(), "timeline" to emptyList<Any>(),
    )

    private fun TestScope.reducer(source: StreamStateSource?) = AgentStreamReducer(source, backgroundScope, Clock { now }).also {
        it.onMessagesLoaded(threadId, emptyList())
    }

    @Test
    fun doesNotBringBackATurnWhoseReplyAndEndArrivedWhileItWasOnTheWire() = runTest {
        val api = FakeStreamState { FakeStreamState.snapshot(liveRun) }
        api.gate = CompletableDeferred()
        val r = reducer(api)
        val seeding = async { r.seed(threadId) }
        runCurrent()
        r.agentReply("reply-1", "ask-1", "Here is where things stand. Shall I continue?")
        r.frame("done", "ask-1")
        api.gate!!.complete(Unit)
        seeding.await()
        assertEquals(AgentStreamPhase.IDLE, r.channelAgentStream(threadId).state)
    }

    @Test
    fun doesNotSeedATurnWhoseReplyTheLoadedPageAlreadyHolds() = runTest {
        val r = AgentStreamReducer(FakeStreamState { FakeStreamState.snapshot(liveRun) }, backgroundScope, Clock { now })
        r.onMessagesLoaded(threadId, listOf(agentMessage("reply-1", agentId, "Here is where things stand.", turnId = "ask-1")))
        r.seed(threadId)
        assertEquals(AgentStreamPhase.IDLE, r.channelAgentStream(threadId).state)
    }

    @Test
    fun aPageThatBringsTheTurnsReplyEndsItsLiveBlock() = runTest {
        val r = reducer(null)
        r.frame("start", "ask-1")
        r.frame("delta", "ask-1", mapOf("delta" to "Here is where things stand."))
        r.onMessagesLoaded(threadId, listOf(agentMessage("reply-1", agentId, "Here is where things stand.", turnId = "ask-1")))
        assertEquals(AgentStreamPhase.IDLE, r.channelAgentStream(threadId).state)
    }

    @Test
    fun stillSeedsATurnThatIsRunning() = runTest {
        val r = reducer(FakeStreamState { FakeStreamState.snapshot(liveRun) })
        r.seed(threadId)
        assertEquals(AgentStreamPhase.STREAMING, r.channelAgentStream(threadId).state)
    }

    @Test
    fun clearsAQuietBlockTheServerNoLongerRuns() = runTest {
        val r = reducer(FakeStreamState { FakeStreamState.snapshot(null) })
        r.frame("start", "ask-1")
        r.frame("delta", "ask-1", mapOf("delta" to "Shall I continue"))
        now += 60_000
        r.reconcileWithServer(threadId)
        assertEquals(AgentStreamPhase.IDLE, r.channelAgentStream(threadId).state)
    }

    @Test
    fun keepsAQuietBlockTheServerStillRuns() = runTest {
        val r = reducer(FakeStreamState { FakeStreamState.snapshot(liveRun) })
        r.frame("start", "ask-1")
        now += 60_000
        r.reconcileWithServer(threadId)
        assertEquals(AgentStreamPhase.STREAMING, r.channelAgentStream(threadId).state)
    }

    @Test
    fun aQuietBlockTheServerDrewPastTakesTheServersText() = runTest {
        val r = reducer(FakeStreamState { FakeStreamState.snapshot(liveRun + ("seq" to 9)) })
        r.frame("start", "ask-1", mapOf("seq" to 1))
        r.frame("delta", "ask-1", mapOf("seq" to 2, "delta" to "Here is where things st"))
        now += 60_000
        r.reconcileWithServer(threadId)
        val block = r.channelAgentStream(threadId)
        assertEquals(AgentStreamPhase.STREAMING, block.state)
        assertEquals("Here is where things stand. Shall I continue", block.content)
        // The next frame after the snapshot is drawn on top of it; an older one is dropped.
        r.frame("delta", "ask-1", mapOf("seq" to 5, "delta" to " stale"))
        r.frame("delta", "ask-1", mapOf("seq" to 10, "delta" to "?"))
        assertEquals("Here is where things stand. Shall I continue?", r.channelAgentStream(threadId).content)
    }

    @Test
    fun keepsABlockThatStreamedRecentlyWhateverTheServerSays() = runTest {
        val r = reducer(FakeStreamState { FakeStreamState.snapshot(null) })
        r.frame("start", "ask-1")
        r.frame("delta", "ask-1", mapOf("delta" to "Working"))
        r.reconcileWithServer(threadId)
        assertEquals(AgentStreamPhase.STREAMING, r.channelAgentStream(threadId).state)
    }
}

/** Port of message-store.stream-resume.test.ts: a turn another process takes over (S10). */
class AgentStreamResumeTest {
    private val threadId = "t-resume"
    private val agentId = "agent-1"
    private val turnId = "ask-1"
    private val base = mapOf("threadId" to threadId, "agentId" to agentId, "turnId" to turnId, "askId" to turnId)
    private val cutText = "Found the tick"
    private val step2 = "Found the ticket. "
    private val step3 = "It shipped yesterday."

    private fun AgentStreamReducer.frame(action: String, data: Map<String, Any?>) = handle(action, obj(base + data))

    private fun AgentStreamReducer.streamOnA() {
        frame("start", mapOf("seq" to 0))
        frame("tool_call", mapOf("toolCallId" to "A", "toolName" to "search_tickets", "args" to emptyMap<String, Any>(), "seq" to 1, "itemId" to "A", "itemKind" to "tool"))
        frame("tool_result", mapOf("toolCallId" to "A", "result" to mapOf("ok" to true), "seq" to 2, "itemId" to "A", "itemKind" to "tool"))
        frame("delta", mapOf("delta" to "", "seq" to 3, "itemId" to "b1", "itemKind" to "text"))
        frame("delta", mapOf("delta" to cutText, "seq" to 4, "itemId" to "t-cut", "itemKind" to "text"))
        frame("reasoning", mapOf("delta" to "Half a thought", "seq" to 5, "itemId" to "r-cut", "itemKind" to "reasoning"))
    }

    private fun server(snapshotSeq: Int) = FakeStreamState {
        FakeStreamState.snapshot(
            mapOf(
                "agentId" to agentId, "turnId" to turnId, "askId" to turnId, "state" to "streaming",
                "content" to "", "reasoning" to "", "reasoningStreaming" to false,
                "toolCalls" to listOf(mapOf("toolCallId" to "A", "toolName" to "search_tickets", "args" to emptyMap<String, Any>(), "status" to "completed", "result" to mapOf("ok" to true))),
                "timeline" to listOf(mapOf("kind" to "tool", "toolCallId" to "A", "itemId" to "A")),
                "startedAt" to 0, "seq" to snapshotSeq,
            ),
        )
    }

    private fun TestScope.reducer(source: StreamStateSource) = AgentStreamReducer(source, backgroundScope, Clock { testScheduler.currentTime })

    @Test
    fun theResumeFrameDropsTheCutStepsTextAndTheReissuedStepDrawsOnce() = runTest {
        val api = server(6)
        val r = reducer(api)
        r.streamOnA()
        assertEquals(cutText, r.agentStream(threadId, agentId).content)
        r.frame("resume", mapOf("seq" to 6, "rewindToSeq" to 3))
        // B's re-issued step 2 can overtake the snapshot's answer: it waits for it.
        r.frame("delta", mapOf("delta" to step2, "seq" to 7, "itemId" to "t2", "itemKind" to "text"))
        r.frame("delta", mapOf("delta" to step3, "seq" to 8, "itemId" to "t2", "itemKind" to "text"))
        runCurrent()
        assertEquals(1, api.calls)
        val stream = r.agentStream(threadId, agentId)
        assertEquals(step2 + step3, stream.content)
        assertFalse(stream.content.contains(cutText + step2))
        assertFalse(stream.reasoning.contains("Half a thought"))
        assertEquals(listOf("tool", "text"), stream.timeline.map { if (it is TimelineEntry.Tool) "tool" else if (it is TimelineEntry.Text) "text" else "reasoning" })
        assertEquals(listOf("A"), stream.toolCalls.map { it.toolCallId })
    }

    @Test
    fun aLateCopyOfACutFrameAfterTheResumeIsNotDrawn() = runTest {
        val r = reducer(server(6))
        r.streamOnA()
        r.frame("resume", mapOf("seq" to 6, "rewindToSeq" to 3))
        runCurrent()
        r.frame("reasoning", mapOf("delta" to "Half a thought", "seq" to 5, "itemId" to "r-cut", "itemKind" to "reasoning"))
        r.frame("delta", mapOf("delta" to step2, "seq" to 7, "itemId" to "t2", "itemKind" to "text"))
        val stream = r.agentStream(threadId, agentId)
        assertEquals(step2, stream.content)
        assertEquals("", stream.reasoning)
    }
}

/** Port of message-store.running-turn.test.ts: turns the server runs before any frame reached this view. */
class AgentStreamRunningTurnTest {
    private val threadId = "t-running"
    private val acceptedRun = mapOf(
        "agentId" to "agent-1", "turnId" to "ask-1", "state" to "streaming", "content" to "", "reasoning" to "",
        "reasoningStreaming" to false, "toolCalls" to emptyList<Any>(), "timeline" to emptyList<Any>(),
    )

    @Test
    fun aReloadTheServersWordDrawsTheTurnsLiveBlockAtOnce() = runTest {
        val r = AgentStreamReducer(FakeStreamState { FakeStreamState.snapshot(acceptedRun) }, backgroundScope, Clock { testScheduler.currentTime })
        r.onMessagesLoaded(threadId, listOf(LandedMessage("ask-1", "user", null, null, "Add an internal note to this ticket")))
        r.seed(threadId)
        val stream = r.channelAgentStream(threadId)
        assertEquals(AgentStreamPhase.STREAMING, stream.state)
        assertEquals("ask-1", stream.turnId)
    }

    @Test
    fun aResyncATurnThatStartedWhileTheSocketWasAwayIsDrawnLive() = runTest {
        var running = false
        val r = AgentStreamReducer(
            FakeStreamState { FakeStreamState.snapshot(if (running) acceptedRun else null) },
            backgroundScope,
            Clock { testScheduler.currentTime },
        )
        r.seed(threadId)
        assertEquals(AgentStreamPhase.IDLE, r.channelAgentStream(threadId).state)
        running = true
        r.resync(listOf(threadId))
        runCurrent()
        val stream = r.channelAgentStream(threadId)
        assertEquals(AgentStreamPhase.STREAMING, stream.state)
        assertEquals("ask-1", stream.turnId)
    }
}

/** Port of message-store.replaced-turn.test.ts: two turns of one agent in one conversation, and accepted turns. */
class AgentStreamReplacedTurnTest {
    private val threadId = "t-replaced"
    private val agentId = "agent-1"

    private fun AgentStreamReducer.frame(action: String, turnId: String, extra: Map<String, Any?> = emptyMap()) =
        handle(action, obj(mapOf("threadId" to threadId, "agentId" to agentId, "turnId" to turnId) + extra))

    private fun AgentStreamReducer.agentReply(id: String, turnId: String?, content: String) =
        onMessageCreated(threadId, agentMessage(id, agentId, content, turnId = turnId))

    private fun TestScope.reducer() = AgentStreamReducer(null, backgroundScope, Clock { testScheduler.currentTime }).also {
        it.onMessagesLoaded(threadId, emptyList())
    }

    @Test
    fun theNewerTurnsStartKeepsTheOlderTurnsBlock() = runTest {
        val r = reducer()
        r.frame("start", "ask-1")
        r.frame("tool_call", "ask-1", mapOf("toolCallId" to "c1", "toolName" to "kernel__web_search", "args" to emptyMap<String, Any>()))
        r.frame("start", "ask-2")
        r.frame("reasoning", "ask-2", mapOf("delta" to "Thinking about the task"))
        val live = r.liveStreams(threadId)
        assertEquals(2, live.size)
        assertTrue(live[0].replaced)
        assertEquals(listOf("kernel__web_search"), live[0].stream.toolCalls.map { it.toolName })
        assertEquals("Thinking about the task", live[1].stream.reasoning)
        assertEquals("ask-2", r.channelAgentStream(threadId).turnId)
    }

    @Test
    fun theOlderTurnsFramesStayOnItsOwnBlock() = runTest {
        val r = reducer()
        r.frame("start", "ask-1")
        r.frame("start", "ask-2")
        r.frame("tool_result", "ask-1", mapOf("toolCallId" to "c1", "result" to emptyMap<String, Any>()))
        r.frame("delta", "ask-1", mapOf("delta" to "older text"))
        val live = r.liveStreams(threadId)
        assertEquals("", live.first { !it.replaced }.stream.content)
        assertEquals("older text", live.first { it.replaced }.stream.content)
    }

    @Test
    fun theReplacedTurnsReplyAndEndLeaveTheNewerTurnRunning() = runTest {
        val r = reducer()
        r.frame("start", "ask-1")
        r.frame("start", "ask-2")
        r.frame("tool_call", "ask-2", mapOf("toolCallId" to "c2", "toolName" to "kernel__web_search", "args" to emptyMap<String, Any>()))
        r.agentReply("reply-1", null, "I stopped working on this message.")
        r.agentReply("reply-1", "ask-1", "I stopped working on this message.")
        r.frame("done", "ask-1")
        val live = r.liveStreams(threadId)
        assertEquals(1, live.size)
        assertFalse(live[0].replaced)
        assertEquals(AgentStreamPhase.STREAMING, live[0].stream.state)
        assertEquals(1, live[0].stream.toolCalls.size)
    }

    @Test
    fun theNewerTurnsOwnReplyEndsItsBlock() = runTest {
        val r = reducer()
        r.frame("start", "ask-1")
        r.frame("start", "ask-2")
        r.frame("done", "ask-1")
        r.frame("delta", "ask-2", mapOf("delta" to "The answer"))
        r.agentReply("reply-2", null, "The answer")
        assertEquals(1, r.liveStreams(threadId).size)
        r.agentReply("reply-2", "ask-2", "The answer")
        r.frame("done", "ask-2")
        assertEquals(0, r.liveStreams(threadId).size)
    }

    @Test
    fun aTurnThatNamesNoneEndsOnAnyReplyOfItsAgent() = runTest {
        val r = reducer()
        r.handle("start", obj("threadId" to threadId, "agentId" to agentId))
        r.agentReply("reply-x", null, "Done")
        assertEquals(0, r.liveStreams(threadId).size)
    }

    @Test
    fun theNewerTurnShowsBesideTheOlderOneWhileTheOlderStillAnswers() = runTest {
        val r = reducer()
        r.frame("start", "ask-1", mapOf("seq" to 1))
        r.frame("reasoning", "ask-1", mapOf("delta" to "Looking it up", "seq" to 2))
        r.frame("accepted", "ask-2")
        assertEquals(2, r.liveStreams(threadId).size)
        assertEquals("ask-2", r.channelAgentStream(threadId).turnId)
        r.agentReply("reply-1", "ask-1", "The answer.")
        r.frame("done", "ask-1", mapOf("seq" to 3))
        assertEquals(listOf("ask-2"), r.liveStreams(threadId).map { it.stream.turnId })
        r.frame("start", "ask-2", mapOf("seq" to 1))
        r.frame("delta", "ask-2", mapOf("delta" to "Created it.", "seq" to 2))
        val live = r.liveStreams(threadId)
        assertEquals(1, live.size)
        assertEquals("Created it.", live[0].stream.content)
    }

    @Test
    fun twoTurnsAcceptedBeforeEitherStartsStayTwoBlocksNeverThree() = runTest {
        val r = reducer()
        r.frame("accepted", "ask-1")
        r.frame("accepted", "ask-2")
        assertEquals(2, r.liveStreams(threadId).size)
        r.frame("start", "ask-1", mapOf("seq" to 1))
        r.frame("delta", "ask-1", mapOf("delta" to "older", "seq" to 2))
        assertEquals(2, r.liveStreams(threadId).size)
        r.frame("start", "ask-2", mapOf("seq" to 1))
        r.frame("delta", "ask-2", mapOf("delta" to "newer", "seq" to 2))
        val live = r.liveStreams(threadId)
        assertEquals(listOf("newer", "older"), live.map { it.stream.content }.sorted())
        assertEquals("ask-2", r.channelAgentStream(threadId).turnId)
    }

    @Test
    fun anAcceptedFrameThatArrivesAfterItsStartRedrawsNothing() = runTest {
        val r = reducer()
        r.frame("start", "ask-1", mapOf("seq" to 1))
        r.frame("delta", "ask-1", mapOf("delta" to "drawn", "seq" to 2))
        r.frame("accepted", "ask-1")
        val live = r.liveStreams(threadId)
        assertEquals(1, live.size)
        assertEquals("drawn", live[0].stream.content)
    }

    @Test
    fun anAcceptedFrameOfATurnAlreadyAnsweredOpensNoBlock() = runTest {
        val r = reducer()
        r.agentReply("reply-1", "ask-1", "The answer.")
        r.frame("accepted", "ask-1")
        assertEquals(0, r.liveStreams(threadId).size)
    }

    @Test
    fun aWithdrawnTurnsEmptyBlockGoesAStartedOneStays() = runTest {
        val r = reducer()
        r.frame("start", "ask-1", mapOf("seq" to 1))
        r.frame("accepted", "ask-2")
        r.frame("withdrawn", "ask-2")
        assertEquals(listOf("ask-1"), r.liveStreams(threadId).map { it.stream.turnId })
        r.frame("withdrawn", "ask-1")
        assertEquals(listOf("ask-1"), r.liveStreams(threadId).map { it.stream.turnId })
        assertNull(r.liveStreams(threadId)[0].stream.error)
    }
}
