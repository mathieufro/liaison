// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.cache

import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.ListThreadMessagesDataItem
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.server.SessionScope

/**
 * Keeps one server + org + user's cache in step with its socket (S16, S17). Events the server
 * already filtered for this user patch rows where the frame carries the row (a message
 * created, edited or deleted); everything else marks the collection it touches stale so
 * the next read refetches:
 *
 * - `kernel:message:create` inserts the message (when the frame names its thread and
 *   creation time), and marks the thread list and the attention feed stale (last message,
 *   unread count, mentions), as the web does (`attention-invalidation`).
 * - `kernel:message:update` patches content, edit time, mentions and metadata of a cached
 *   message; `kernel:message:delete` removes it.
 * - `kernel:thread:*` marks the thread list stale; `delete`, or an update that archives,
 *   removes the row. `kernel:participant:remove` of this user removes the thread.
 * - `kernel:approval_request:*` marks approvals and attention stale; any other app's
 *   `attention*` entity marks attention stale.
 * - `visibility:invalidate` marks the named threads' messages and the list stale.
 * - `sync` ([RealtimeEvent.ResyncRequired]) marks every collection of this server + org
 *   stale: rows stay for offline reads, freshness goes.
 *
 * A frame for another org is ignored.
 */
class CacheInvalidator(
    private val cache: LiaisonCache,
    /** Whose cache this keeps: a `participant:remove` of its user drops the thread. */
    val scope: SessionScope,
) {
    private val orgId: String get() = scope.orgId
    private val userId: String get() = scope.userId

    /** Applies every event [events] emits until the flow completes or is cancelled. */
    suspend fun consume(events: Flow<RealtimeEvent>) {
        events.collect { apply(it) }
    }

    fun apply(event: RealtimeEvent) {
        when (event) {
            is RealtimeEvent.ResyncRequired -> cache.invalidateAll(scope)
            is RealtimeEvent.VisibilityInvalidate -> {
                event.threadIds.forEach { cache.invalidate(scope, CacheCollection.ThreadMessages(it)) }
                cache.invalidate(scope, CacheCollection.Threads)
            }
            is RealtimeEvent.Event -> applyEvent(event)
            else -> Unit
        }
    }

    private fun applyEvent(event: RealtimeEvent.Event) {
        val p = event.payload
        if (p.orgId != null && p.orgId != orgId) return
        val data = p.data as? JsonObject
        if (p.app != "kernel") {
            if (p.entity.startsWith("attention")) cache.invalidate(scope, CacheCollection.Attention)
            return
        }
        when (p.entity) {
            "message" -> applyMessage(p.action, data, p.entityId)
            "thread" -> applyThread(p.action, data, p.entityId)
            "participant" -> {
                val threadId = data.string("threadId")
                if (p.action == "remove" && data.string("userId") == userId && threadId != null) {
                    cache.removeThread(scope, threadId)
                }
                cache.invalidate(scope, CacheCollection.Threads)
            }
            "approval_request" -> {
                cache.invalidate(scope, CacheCollection.Approvals)
                cache.invalidate(scope, CacheCollection.Attention)
            }
            else -> if (p.entity.startsWith("attention")) cache.invalidate(scope, CacheCollection.Attention)
        }
    }

    private fun applyMessage(action: String, data: JsonObject?, entityId: String?) {
        val messageId = data.string("id") ?: entityId
        val threadId = data.string("threadId")
        when (action) {
            "create" -> {
                val message = data?.let(::messageFromFrame)
                if (message != null) {
                    cache.putMessage(scope, message)
                } else if (threadId != null) {
                    cache.invalidate(scope, CacheCollection.ThreadMessages(threadId))
                }
                cache.invalidate(scope, CacheCollection.Threads)
                cache.invalidate(scope, CacheCollection.Attention)
            }
            "update" -> {
                val cached = messageId?.let { cache.message(scope, it) }
                val patched = if (cached != null && data != null) patch(cached, data) else null
                when {
                    patched != null -> cache.putMessage(scope, patched)
                    threadId != null -> cache.invalidate(scope, CacheCollection.ThreadMessages(threadId))
                }
            }
            "delete" -> {
                if (messageId != null) cache.deleteMessage(scope, messageId)
                cache.invalidate(scope, CacheCollection.Threads)
            }
            else -> if (threadId != null) cache.invalidate(scope, CacheCollection.ThreadMessages(threadId))
        }
    }

    private fun applyThread(action: String, data: JsonObject?, entityId: String?) {
        val threadId = data.string("id") ?: entityId
        val archived = (data?.get("isArchived") as? JsonPrimitive)?.booleanOrNull == true
        if (threadId != null && (action == "delete" || action == "archive" || archived)) {
            cache.removeThread(scope, threadId)
        }
        cache.invalidate(scope, CacheCollection.Threads)
    }

    /**
     * The message a `message:create` frame carries, as the list read would return it, or
     * null when the frame lacks what a row needs (id, thread, creation time) or does not
     * decode: the thread is then refetched instead.
     */
    private fun messageFromFrame(data: JsonObject): ListThreadMessagesDataItem? {
        if (data.string("id") == null || data.string("threadId") == null || data.string("createdAt") == null) return null
        val withDefaults = buildJsonObject {
            put("attachments", JsonArray(emptyList()))
            put("reactions", JsonArray(emptyList()))
            put("replyAuthors", JsonArray(emptyList()))
            put("replyCount", JsonPrimitive(0))
            put("alsoInChannel", JsonPrimitive(false))
            put("authorType", JsonPrimitive("user"))
            put("authorId", JsonPrimitive(""))
            put("content", JsonPrimitive(""))
            data.forEach { (k, v) -> if (v !is JsonNull) put(k, v) }
        }
        return decodeMessage(withDefaults)
            // A mention shape this build does not know: keep the message, drop the mentions.
            ?: decodeMessage(JsonObject(withDefaults - "mentions"))
    }

    private fun patch(cached: ListThreadMessagesDataItem, data: JsonObject): ListThreadMessagesDataItem? {
        val known = listOf("content", "editedAt", "mentions", "metadata", "deletedAt")
        if (known.none { it in data }) return null
        val base = ContractJson.encodeToJsonElement(ListThreadMessagesDataItem.serializer(), cached) as JsonObject
        val merged = JsonObject(base + known.mapNotNull { k -> data[k]?.let { k to it } })
        return decodeMessage(merged)
    }

    private fun decodeMessage(json: JsonElement): ListThreadMessagesDataItem? =
        try {
            ContractJson.decodeFromJsonElement(ListThreadMessagesDataItem.serializer(), json)
        } catch (_: SerializationException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }

    private fun JsonObject?.string(key: String): String? =
        (this?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content
}
