// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Builds JSON the way the web tests write object literals. */
fun json(value: Any?): JsonElement = when (value) {
    null -> JsonNull
    is JsonElement -> value
    is String -> JsonPrimitive(value)
    is Number -> JsonPrimitive(value)
    is Boolean -> JsonPrimitive(value)
    is Map<*, *> -> JsonObject(value.entries.associate { (k, v) -> k as String to json(v) })
    is List<*> -> JsonArray(value.map { json(it) })
    else -> error("unsupported $value")
}

fun obj(vararg pairs: Pair<String, Any?>): JsonObject = json(mapOf(*pairs)) as JsonObject

fun obj(map: Map<String, Any?>): JsonObject = json(map) as JsonObject

/** A stream-state source the test scripts; counts its calls, may hold its answer. */
class FakeStreamState(var answer: (String) -> JsonObject?) : StreamStateSource {
    var calls = 0
    var gate: CompletableDeferred<Unit>? = null

    override suspend fun streamState(threadId: String): JsonObject? {
        calls += 1
        gate?.await()
        return answer(threadId)
    }

    companion object {
        /** `{ active: true, ...run, streams: [run] }`, or `{ active: false }`. */
        fun snapshot(run: Map<String, Any?>?): JsonObject =
            if (run == null) obj("active" to false) else obj(run + mapOf("active" to true, "streams" to listOf(run)))
    }
}

/** A message create as the web tests send it. */
fun agentMessage(
    id: String,
    agentId: String?,
    content: String,
    turnId: String? = null,
    timeline: List<Any?>? = null,
): LandedMessage = LandedMessage(
    id = id,
    authorType = "agent",
    authorAgentId = agentId,
    turnId = turnId,
    content = content,
    carriesTimeline = !timeline.isNullOrEmpty(),
)
