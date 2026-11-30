// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlin.test.Test
import kotlin.test.assertEquals

class PersistedTurnTest {
    private fun meta(raw: String) = Json.parseToJsonElement(raw) as JsonObject

    @Test
    fun aLandedReplyKeepsItsTimelineAndToolCalls() {
        val turn = persistedAgentTurn(
            "Done.",
            meta(
                """{"turnId":"t1","reasoning":"r","toolCalls":[{"toolCallId":"c1","toolName":"mail__reply","status":"completed"}],
                "timeline":[{"kind":"reasoning","text":"r"},{"kind":"tool","toolCallId":"c1"},{"kind":"text","text":"Done."}]}""",
            ),
        )
        assertEquals(AgentStreamPhase.COMPLETE, turn.state)
        assertEquals("t1", turn.turnId)
        assertEquals(ToolCallStatus.COMPLETED, turn.toolCalls.single().status)
        assertEquals(listOf("reasoning", "tool", "text"), turn.timeline.map { it::class.simpleName!!.lowercase() })
    }

    @Test
    fun aReplyWithoutATimelineDrawsToolsThenItsText() {
        val turn = persistedAgentTurn("Hi", meta("""{"toolCalls":[{"toolCallId":"c1","toolName":"x"}]}"""))
        assertEquals(listOf<TimelineEntry>(TimelineEntry.Tool("c1"), TimelineEntry.Text("Hi")), turn.timeline)
        assertEquals(persistedAgentTurn("Hi", null).timeline, listOf<TimelineEntry>(TimelineEntry.Text("Hi")))
    }
}
