// SPDX-License-Identifier: FSL-1.1-ALv2
@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package sh.liaison.core.realtime

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * Only the live stage of an agent's answer is in progress: a thinking block ends when a tool
 * starts, and nothing is left running once the turn has ended (done, error, or reloaded from
 * its persisted message). The apps draw a spinner for exactly what this model calls running.
 */
class AgentStageStateTest {
    private val threadId = "t-stages"
    private val agentId = "agent-1"

    private fun AgentStreamReducer.frame(action: String, extra: Map<String, Any?> = emptyMap()) =
        handle(action, obj(mapOf("threadId" to threadId, "agentId" to agentId, "turnId" to "turn-1") + extra))

    private fun open(status: AgentStreamState) =
        status.toolCalls.filter { it.status == ToolCallStatus.RUNNING || it.status == ToolCallStatus.PENDING }

    @Test
    fun aToolStartingEndsTheThinkingBeforeIt() = runTest {
        val r = AgentStreamReducer(null, backgroundScope, Clock { 1_700_000_000_000L })
        r.onMessagesLoaded(threadId, emptyList())
        r.frame("start")
        r.frame("reasoning", mapOf("delta" to "Look up the order first."))
        assertTrue(r.channelAgentStream(threadId).reasoningStreaming)
        r.frame("tool_call", mapOf("toolCallId" to "c1", "toolName" to "shopify__orders_get"))
        assertFalse(r.channelAgentStream(threadId).reasoningStreaming)
        assertEquals(listOf("c1"), open(r.channelAgentStream(threadId)).map { it.toolCallId })
    }

    @Test
    fun theTurnEndingSettlesACallWhoseResultNeverCame() = runTest {
        val r = AgentStreamReducer(null, backgroundScope, Clock { 1_700_000_000_000L })
        r.onMessagesLoaded(threadId, emptyList())
        r.frame("start")
        r.frame("reasoning", mapOf("delta" to "Thinking."))
        r.frame("tool_call", mapOf("toolCallId" to "c1", "toolName" to "a"))
        r.frame("tool_result", mapOf("toolCallId" to "c1", "result" to mapOf("ok" to true)))
        r.frame("tool_call", mapOf("toolCallId" to "c2", "toolName" to "b"))
        r.frame("delta", mapOf("delta" to "Done."))
        r.frame("done")
        val s = r.channelAgentStream(threadId)
        assertFalse(s.reasoningStreaming)
        assertEquals(emptyList(), open(s))
        assertEquals(ToolCallStatus.COMPLETED, s.toolCalls.first { it.toolCallId == "c2" }.status)
    }

    @Test
    fun aTurnEndingInErrorLeavesNothingRunning() = runTest {
        val r = AgentStreamReducer(null, backgroundScope, Clock { 1_700_000_000_000L })
        r.onMessagesLoaded(threadId, emptyList())
        r.frame("start")
        r.frame("tool_call", mapOf("toolCallId" to "c1", "toolName" to "a"))
        r.frame("error", mapOf("code" to "aborted", "message" to "cancelled"))
        val s = r.channelAgentStream(threadId)
        assertEquals(emptyList(), open(s))
        assertEquals(ToolCallStatus.ERROR, s.toolCalls.single().status)
    }

    @Test
    fun aPersistedReplyHasNoRunningCall() {
        val meta = Json.parseToJsonElement(
            """{"toolCalls":[{"toolCallId":"c1","toolName":"x","result":{"ok":true}},
            {"toolCallId":"c2","toolName":"y","status":"running"},{"toolCallId":"c3","toolName":"z","status":"pending"}]}""",
        ) as JsonObject
        val turn = persistedAgentTurn("Hi", meta)
        assertEquals(emptyList(), open(turn))
        assertEquals(ToolCallStatus.COMPLETED, turn.toolCalls.first { it.toolCallId == "c1" }.status)
        assertEquals(ToolCallStatus.ERROR, turn.toolCalls.first { it.toolCallId == "c2" }.status)
        assertFalse(turn.reasoningStreaming)
    }
}
