// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import sh.liaison.core.contract.GetSecretRequestData
import sh.liaison.core.contract.ListApprovalsDataItem
import sh.liaison.core.contract.ListAttentionItemsDataItemsItem
import sh.liaison.core.contract.ListThreadMessagesDataItem
import sh.liaison.core.contract.PostThreadMessageData

/**
 * For Swift: JSON across the boundary. Swift reads a Kotlin `JsonElement` as its JSON text
 * and hands JSON text back; nothing here interprets the content.
 */
object SwiftJson {
    private val json = Json { ignoreUnknownKeys = true }

    /** The JSON text of [element], null for none. */
    fun text(element: JsonElement?): String? = element?.toString()

    // Kotlin/Native hands a JsonObject or JsonArray to Swift as an NSDictionary / NSArray, so
    // Swift reading a `Map<String, JsonElement>` field as `[String: JsonElement]` traps on the
    // first nested object or array (P8 walk: Home crashed on an approval whose payload held a
    // list). Swift reads those fields as JSON text through the functions below, never directly.

    /** An approval's `currentPayload` as JSON object text. */
    fun approvalPayload(item: ListApprovalsDataItem): String = JsonObject(item.currentPayload).toString()

    /** A secret request's `target` as JSON object text. */
    fun secretTarget(request: GetSecretRequestData): String = JsonObject(request.target).toString()

    /** A listed message's `metadata` as JSON object text, null for none. */
    fun listedMessageMetadata(message: ListThreadMessagesDataItem): String? = message.metadata?.let { JsonObject(it).toString() }

    /** A posted message's `metadata` as JSON object text, null for none. */
    fun postedMessageMetadata(message: PostThreadMessageData): String? = message.metadata?.let { JsonObject(it).toString() }

    /** An attention item's `metadata` as JSON object text, null for none. */
    fun attentionMetadata(item: ListAttentionItemsDataItemsItem): String? = item.metadata?.let { JsonObject(it).toString() }

    /** A tool call's result card as JSON object text, null for none. */
    fun toolCard(call: ToolCallState): String? = call.card?.toString()

    /** [text] parsed as a JSON object, null when it is not one. */
    fun parseObject(text: String): JsonObject? = runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull()

    /**
     * [text] parsed as any JSON value (an approval field edited in Swift), null when it is not
     * JSON. One value, never a map Swift would index: an edited list or object must not cross
     * inside `[String: JsonElement]` (see above).
     */
    fun parseValue(text: String): JsonElement? = runCatching { json.parseToJsonElement(text) }.getOrNull()
}

/**
 * For Swift: an [AgentStreamReducer] on the main thread whose stream-state snapshots come
 * from a plain closure (the snapshot's `data` object as JSON text, or null). The UI-test
 * build drives scripted turns through it and the unit tests replay recorded frames, so both
 * run the same reducer the live session runs.
 */
object SwiftAgentStreams {
    fun reducer(snapshot: (threadId: String) -> String?): AgentStreamReducer =
        AgentStreamReducer(
            source = StreamStateSource { threadId -> snapshot(threadId)?.let(SwiftJson::parseObject) },
            scope = MainScope(),
            clock = Clock { kotlin.time.Clock.System.now().toEpochMilliseconds() },
        )

    /**
     * Seeds (or, with [replace], reseeds) a thread's live turns on the main thread, as the
     * reducer's confinement requires: a suspend call made from Swift would run on another
     * thread. [done] runs on the main thread once the snapshot was applied (or failed).
     */
    fun seed(reducer: AgentStreamReducer, threadId: String, replace: Boolean, done: () -> Unit) {
        CoroutineScope(Dispatchers.Main).launch {
            try {
                reducer.seed(threadId, replace)
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
            } finally {
                done()
            }
        }
    }

    /**
     * Asks the server, on the main thread, whether a thread's quiet live turns still run: a
     * turn whose end was lost (a dropped socket) ends instead of staying "Generating".
     */
    fun reconcile(reducer: AgentStreamReducer, threadId: String, done: () -> Unit) {
        CoroutineScope(Dispatchers.Main).launch {
            try {
                reducer.reconcileWithServer(threadId)
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
            } finally {
                done()
            }
        }
    }

    /** One `agent_stream` frame given as JSON text; a frame that is not an object is ignored. */
    fun handle(reducer: AgentStreamReducer, action: String, dataJson: String) {
        val data = SwiftJson.parseObject(dataJson) ?: return
        reducer.handle(action, data)
    }

    /** A persisted agent message (its content and `metadata` as JSON text) drawn as an ended turn. */
    fun persistedTurn(content: String?, metadataJson: String?, turnId: String?): AgentStreamState =
        persistedAgentTurn(content, metadataJson?.let(SwiftJson::parseObject), turnId)
}
