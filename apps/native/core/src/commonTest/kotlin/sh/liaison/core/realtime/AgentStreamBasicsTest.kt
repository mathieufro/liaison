// SPDX-License-Identifier: FSL-1.1-ALv2
@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package sh.liaison.core.realtime

import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/**
 * Port of the agent-stream cases of apps/web/src/modules/threads/message-store.test.ts
 * ("handleWsAgentStreamEvent", "two agents streaming into one room", the evict case) and
 * message-store.replies.test.ts ("marks an agent stream started in a reply thread").
 */
class AgentStreamBasicsTest {
    private val threadId = "t-test"

    private fun TestScope.reducer() = AgentStreamReducer(null, backgroundScope, Clock { testScheduler.currentTime })

    @Test
    fun evictDropsTheThreadsAgentStreamOnly() = runTest {
        val r = reducer()
        r.handle("start", obj("threadId" to threadId))
        r.handle("start", obj("threadId" to "other-thread"))
        r.evictThread(threadId)
        assertEquals(AgentStreamState.IDLE, r.agentStream(threadId))
        assertEquals(r.agentStream("never-loaded"), r.agentStream(threadId))
        assertEquals(AgentStreamPhase.STREAMING, r.agentStream("other-thread").state)
    }

    @Test
    fun accumulatesDeltasAndToolUpdatesForAThread() = runTest {
        val r = reducer()
        r.handle("start", obj("threadId" to threadId))
        r.handle("tool_call", obj("threadId" to threadId, "toolCallId" to "tc1", "toolName" to "search_threads", "args" to mapOf("q" to "demo")))
        r.handle("delta", obj("threadId" to threadId, "delta" to "Hello "))
        r.handle("delta", obj("threadId" to threadId, "delta" to "world"))
        r.handle("tool_result", obj("threadId" to threadId, "toolCallId" to "tc1", "result" to mapOf("items" to emptyList<Any>())))
        r.handle("done", obj("threadId" to threadId))
        val stream = r.agentStream(threadId)
        assertEquals(AgentStreamPhase.COMPLETE, stream.state)
        assertEquals("Hello world", stream.content)
        assertEquals(1, stream.toolCalls.size)
        with(stream.toolCalls[0]) {
            assertEquals("tc1", toolCallId)
            assertEquals("search_threads", toolName)
            assertEquals(ToolCallStatus.COMPLETED, status)
        }
    }

    @Test
    fun accumulatesReasoningDeltasAndCollapsesWhenTheAnswerBegins() = runTest {
        val r = reducer()
        r.handle("start", obj("threadId" to threadId))
        r.handle("reasoning", obj("threadId" to threadId, "delta" to "Let me "))
        r.handle("reasoning", obj("threadId" to threadId, "delta" to "think..."))
        with(r.agentStream(threadId)) {
            assertEquals("Let me think...", reasoning)
            assertEquals(true, reasoningStreaming)
            assertEquals("", content)
        }
        r.handle("delta", obj("threadId" to threadId, "delta" to "Answer"))
        with(r.agentStream(threadId)) {
            assertEquals("Let me think...", reasoning)
            assertEquals(false, reasoningStreaming)
            assertEquals("Answer", content)
        }
        r.handle("done", obj("threadId" to threadId))
        assertEquals(false, r.agentStream(threadId).reasoningStreaming)
        assertEquals("Let me think...", r.agentStream(threadId).reasoning)
    }

    @Test
    fun clearsActiveStreamWhenTheFinalAgentMessageArrives() = runTest {
        val r = reducer()
        r.handle("start", obj("threadId" to threadId))
        r.handle("delta", obj("threadId" to threadId, "delta" to "Partial"))
        r.onMessagesLoaded(threadId, emptyList())
        r.consume(
            RealtimeEvent.Event(
                eventId = 7,
                payload = sh.liaison.core.contract.WsServerFrameEventPayload(
                    action = "create",
                    app = "kernel",
                    entity = "message",
                    data = obj(
                        "id" to "m-agent", "threadId" to threadId, "authorId" to "u-agent", "authorName" to "Liaison",
                        "authorType" to "agent", "authorAgentId" to null, "content" to "Final", "createdAt" to "2026-01-01T00:01:00Z",
                    ),
                ),
            ),
        )
        assertEquals(AgentStreamPhase.IDLE, r.agentStream(threadId).state)
        assertEquals("", r.agentStream(threadId).content)
    }

    @Test
    fun storesErrorStateForFailedStreams() = runTest {
        val r = reducer()
        r.handle("start", obj("threadId" to threadId))
        r.handle("delta", obj("threadId" to threadId, "delta" to "Partial"))
        r.handle("error", obj("threadId" to threadId, "message" to "Provider timeout", "code" to "timeout"))
        with(r.agentStream(threadId)) {
            assertEquals(AgentStreamPhase.ERROR, state)
            assertEquals("Partial", content)
            assertEquals(AgentStreamError("Provider timeout", "timeout"), error)
        }
    }

    private val room = "room-1"
    private val alpha = "agent-alpha"
    private val beta = "agent-beta"

    @Test
    fun twoAgentsKeepALiveBlockEachWithItsOwnContent() = runTest {
        val r = reducer()
        r.handle("start", obj("threadId" to room, "agentId" to alpha))
        r.handle("delta", obj("threadId" to room, "agentId" to alpha, "delta" to "alpha says"))
        r.handle("start", obj("threadId" to room, "agentId" to beta))
        r.handle("delta", obj("threadId" to room, "agentId" to beta, "delta" to "beta says"))
        assertEquals(2, r.liveStreams(room).size)
        assertEquals("alpha says", r.agentStream(room, alpha).content)
        assertEquals("beta says", r.agentStream(room, beta).content)
    }

    @Test
    fun oneAgentFinishingLeavesTheOtherStreaming() = runTest {
        val r = reducer()
        r.handle("start", obj("threadId" to room, "agentId" to alpha))
        r.handle("start", obj("threadId" to room, "agentId" to beta))
        r.handle("done", obj("threadId" to room, "agentId" to alpha, "finishReason" to "stop"))
        assertEquals(AgentStreamPhase.COMPLETE, r.agentStream(room, alpha).state)
        assertEquals(AgentStreamPhase.STREAMING, r.agentStream(room, beta).state)
    }

    @Test
    fun oneAgentsReplyLandingDoesNotClearTheOthersLiveBlock() = runTest {
        val r = reducer()
        r.handle("start", obj("threadId" to room, "agentId" to alpha))
        r.handle("start", obj("threadId" to room, "agentId" to beta))
        r.onMessageCreated(room, agentMessage("m-1", alpha, "alpha's answer"))
        assertEquals(AgentStreamPhase.IDLE, r.agentStream(room, alpha).state)
        assertEquals(AgentStreamPhase.STREAMING, r.agentStream(room, beta).state)
    }

    @Test
    fun marksAnAgentStreamStartedInAReplyThreadWithItsRoot() = runTest {
        val r = reducer()
        r.handle("start", obj("threadId" to threadId, "agentId" to "ag-1", "replyRootId" to "root-1"))
        assertEquals("root-1", r.agentStream(threadId, "ag-1").replyRootId)
        // A reply-thread turn is not the channel's.
        assertEquals(AgentStreamState.IDLE, r.channelAgentStream(threadId))
        assertNull(r.agentStream(threadId, "ag-1").error)
    }
}
