// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull

/**
 * The live view of one agent turn, as the web's message store keeps it
 * (apps/web/src/modules/threads/message-store.ts, `AgentStreamState`).
 */
enum class AgentStreamPhase { IDLE, STREAMING, COMPLETE, ERROR }

enum class ToolCallStatus { PENDING, RUNNING, COMPLETED, ERROR }

data class ToolCallState(
    val toolCallId: String,
    val toolName: String,
    val args: JsonElement? = null,
    val result: JsonElement? = null,
    val status: ToolCallStatus,
    val summary: String? = null,
    val readOnly: Boolean? = null,
    val appLabel: String? = null,
    val runningLabel: String? = null,
    val runningLabelKey: String? = null,
    /** The result's card, resolved by the server (never rebuilt here). */
    val card: JsonObject? = null,
    /** A failed call of a tool that declares a card: `{ pill: { label, labelKey? } }`. */
    val cardError: JsonObject? = null,
)

/** One entry of a turn's chronological timeline: a reasoning run, a text run, or a tool call. */
sealed interface TimelineEntry {
    val itemId: String?

    data class Reasoning(val text: String, override val itemId: String? = null) : TimelineEntry

    data class Text(val text: String, override val itemId: String? = null) : TimelineEntry

    data class Tool(val toolCallId: String, override val itemId: String? = null) : TimelineEntry
}

/** `message` is the server's text (the UI localizes known notices); null: say "failed". */
data class AgentStreamError(val message: String?, val code: String?)

data class AgentStreamState(
    val state: AgentStreamPhase = AgentStreamPhase.IDLE,
    val content: String = "",
    val reasoning: String = "",
    /** True while reasoning deltas arrive; off once the answer begins. */
    val reasoningStreaming: Boolean = false,
    val toolCalls: List<ToolCallState> = emptyList(),
    val timeline: List<TimelineEntry> = emptyList(),
    val error: AgentStreamError? = null,
    /** Epoch ms of the last frame, 0 while idle (what a "stuck" label keys off). */
    val lastActivityAt: Long = 0,
    /** The reply thread this turn answers in, null for a channel turn. */
    val replyRootId: String? = null,
    val turnId: String? = null,
    /** The person's message this turn answers (`askId ?: turnId` names the row). */
    val askId: String? = null,
    /** The seq of the last frame drawn, 0 before any or from a server that sends none. */
    val lastSeq: Long = 0,
    /**
     * Replies of this turn's agent that landed without naming the turn (the outbox's copy):
     * stored, but not drawn while this block is the turn's view.
     */
    val heldReplyIds: List<String> = emptyList(),
) {
    companion object {
        val IDLE = AgentStreamState()
    }
}

/**
 * Which block: the turn an agent is answering in a thread (`replacedTurnId` null), or a
 * turn a newer turn of the same agent replaced while it still runs.
 */
data class StreamKey(val threadId: String, val agentId: String?, val replacedTurnId: String? = null)

/** One run of [AgentStreamReducer.liveStreams]. */
data class LiveAgentStream(val agentId: String?, val stream: AgentStreamState, val replaced: Boolean)

/**
 * A persisted message as far as the stream cares (from a `kernel:message:create` event or a
 * page of `GET /api/threads/:id/messages`).
 */
data class LandedMessage(
    val id: String?,
    val authorType: String?,
    val authorAgentId: String?,
    val turnId: String?,
    val content: String?,
    /** The row carries the turn's timeline: it is the full reply, even unnamed. */
    val carriesTimeline: Boolean = false,
) {
    companion object {
        fun fromJson(data: JsonObject): LandedMessage {
            val metadata = data["metadata"] as? JsonObject
            val timeline = metadata?.get("timeline") as? JsonArray
            return LandedMessage(
                id = data.str("id"),
                authorType = data.str("authorType"),
                authorAgentId = data.str("authorAgentId"),
                turnId = metadata?.str("turnId")?.ifEmpty { null },
                content = data.str("content"),
                carriesTimeline = timeline != null && timeline.isNotEmpty(),
            )
        }
    }
}

// --- JSON helpers mirroring the web's `typeof x === "string"` checks ---

internal fun JsonObject.str(key: String): String? =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

internal fun JsonObject.nonEmptyStr(key: String): String? = str(key)?.ifEmpty { null }

internal fun JsonObject.num(key: String): Double? =
    (this[key] as? JsonPrimitive)?.takeIf { !it.isString && it !is JsonNull }?.doubleOrNull?.takeIf { it.isFinite() }

internal fun JsonObject.bool(key: String): Boolean? =
    (this[key] as? JsonPrimitive)?.takeIf { !it.isString && it !is JsonNull }?.booleanOrNull

/**
 * A persisted turn has ended: a call it recorded without a final status (an older row, a turn
 * cut short) is settled, completed when it holds a result and failed otherwise, so a reloaded
 * answer never shows a stage still in progress.
 */
internal fun List<ToolCallState>.settled(): List<ToolCallState> = map { call ->
    if (call.status != ToolCallStatus.RUNNING && call.status != ToolCallStatus.PENDING) {
        call
    } else {
        call.copy(status = if (call.result != null && call.result !is JsonNull) ToolCallStatus.COMPLETED else ToolCallStatus.ERROR)
    }
}

internal fun parseToolCalls(element: JsonElement?): List<ToolCallState>? {
    val array = element as? JsonArray ?: return null
    return array.mapNotNull { item ->
        val o = item as? JsonObject ?: return@mapNotNull null
        ToolCallState(
            toolCallId = o.str("toolCallId") ?: return@mapNotNull null,
            toolName = o.str("toolName") ?: "",
            args = o["args"],
            result = o["result"],
            status = when (o.str("status")) {
                "pending" -> ToolCallStatus.PENDING
                "completed" -> ToolCallStatus.COMPLETED
                "error" -> ToolCallStatus.ERROR
                else -> ToolCallStatus.RUNNING
            },
            summary = o.nonEmptyStr("summary"),
            readOnly = o.bool("readOnly"),
            appLabel = o.nonEmptyStr("appLabel"),
            runningLabel = o.nonEmptyStr("runningLabel"),
            runningLabelKey = o.nonEmptyStr("runningLabelKey"),
            card = o["card"] as? JsonObject,
            cardError = o["cardError"] as? JsonObject,
        )
    }
}

internal fun parseTimeline(element: JsonElement?): List<TimelineEntry>? {
    val array = element as? JsonArray ?: return null
    return array.mapNotNull { item ->
        val o = item as? JsonObject ?: return@mapNotNull null
        val itemId = o.nonEmptyStr("itemId")
        when (o.str("kind")) {
            "reasoning" -> TimelineEntry.Reasoning(o.str("text") ?: "", itemId)
            "text" -> TimelineEntry.Text(o.str("text") ?: "", itemId)
            "tool" -> o.str("toolCallId")?.let { TimelineEntry.Tool(it, itemId) }
            else -> null
        }
    }
}
