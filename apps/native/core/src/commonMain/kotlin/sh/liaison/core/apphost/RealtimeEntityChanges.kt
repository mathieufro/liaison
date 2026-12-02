// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import sh.liaison.core.realtime.RealtimeEvent

/**
 * A frame's entity-change subscriptions over the realtime socket's events (web
 * entity-changes.ts): each event as `{ key, app, entity, action, data, actorId }`, a resync as
 * one `{ key: "*", action: "resync", resync: true }`, delivered in batches after [debounceMs]
 * of quiet (0: each event alone). The keys a frame may watch are already limited to its app's
 * and the kernel's ([FrameCallState.appEntityKeys]).
 */
class RealtimeEntityChanges(
    private val events: Flow<RealtimeEvent>,
    private val scope: CoroutineScope,
) : EntityChangeSource {
    override fun subscribe(keys: List<String>, debounceMs: Long?, onEvents: (JsonArray) -> Unit): () -> Unit {
        val wait = (debounceMs ?: DEFAULT_DEBOUNCE_MS).coerceIn(0, 10_000)
        val pending = mutableListOf<JsonObject>()
        var flush: Job? = null
        val job = scope.launch {
            events.mapNotNull(::eventOf).filter { e -> matches(keys, (e["key"] as JsonPrimitive).content) }.map { e ->
                if (wait == 0L) {
                    onEvents(JsonArray(listOf(e)))
                } else {
                    pending += e
                    if (flush?.isActive != true) {
                        flush = scope.launch {
                            delay(wait)
                            val batch = pending.toList()
                            pending.clear()
                            if (batch.isNotEmpty()) onEvents(JsonArray(batch))
                        }
                    }
                }
            }.collect {}
        }
        return {
            job.cancel()
            flush?.cancel()
        }
    }

    companion object {
        const val DEFAULT_DEBOUNCE_MS: Long = 150

        private val RESYNC = buildJsonObject {
            put("key", "*")
            put("app", "*")
            put("entity", "*")
            put("action", "resync")
            put("data", JsonNull)
            put("resync", true)
        }

        /** A pattern is a key, or `<prefix>*`; the resync reaches every subscription. */
        fun matches(patterns: List<String>, key: String): Boolean =
            key == "*" || patterns.any { p -> if (p.endsWith("*")) key.startsWith(p.dropLast(1)) else p == key }

        fun eventOf(event: RealtimeEvent): JsonObject? = when (event) {
            is RealtimeEvent.Event -> buildJsonObject {
                val p = event.payload
                put("key", "${p.app}:${p.entity}")
                put("app", p.app)
                put("entity", p.entity)
                put("action", p.action)
                put("data", p.data ?: JsonNull)
                put("actorId", p.actorId?.let(::JsonPrimitive) ?: JsonNull)
            }
            RealtimeEvent.ResyncRequired -> RESYNC
            else -> null
        }
    }
}
