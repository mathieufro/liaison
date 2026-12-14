// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import kotlinx.serialization.json.JsonObject

/**
 * The turn a persisted agent message carries (its `metadata`: `timeline`, `toolCalls`,
 * `reasoning`), as an ended [AgentStreamState]: the native apps draw a landed reply with the
 * same block they drew live, so an ended turn becomes the persisted message in place with
 * no flash (web MessageRow -> AgentTurnBlock with `metadata`).
 *
 * A message with no timeline gets one text run of its [content] after its tool calls.
 */
fun persistedAgentTurn(content: String?, metadata: JsonObject?, turnId: String? = null): AgentStreamState {
    val text = content.orEmpty()
    val toolCalls = parseToolCalls(metadata?.get("toolCalls")).orEmpty().settled()
    val reasoning = metadata?.str("reasoning").orEmpty()
    val timeline = parseTimeline(metadata?.get("timeline"))?.takeIf { it.isNotEmpty() }
        ?: buildList {
            if (reasoning.isNotEmpty()) add(TimelineEntry.Reasoning(reasoning))
            toolCalls.forEach { add(TimelineEntry.Tool(it.toolCallId)) }
            if (text.isNotEmpty()) add(TimelineEntry.Text(text))
        }
    return AgentStreamState(
        state = AgentStreamPhase.COMPLETE,
        content = text,
        reasoning = reasoning,
        toolCalls = toolCalls,
        timeline = timeline,
        turnId = turnId ?: metadata?.nonEmptyStr("turnId"),
    )
}
