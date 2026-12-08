// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/**
 * The messages between an add-on's frame and the native host, shaped exactly as the web host's
 * (apps/web/src/app-frame/protocol.ts): the frame runtime is the same file on every platform.
 *
 * On a phone the frame sits in a host page (`app-host.html`, apps/web/src/app-frame/native-host-page.ts)
 * that relays to native only what parses with protocol.ts and comes from the frame itself. Native
 * parses again here (rule 2 of the 4.7.2 guard: the relay is never trusted alone), with the same
 * shapes; anything else is dropped.
 */
sealed interface FrameMessage {
    data object Ready : FrameMessage

    data object MissingExport : FrameMessage

    data class Call(val id: Long, val method: HostMethod, val args: List<JsonElement>) : FrameMessage

    /** A call to a method outside [HostMethod]: answered unsupported, never run. */
    data class Unsupported(val id: Long, val method: String) : FrameMessage

    data class Subscribe(val subscription: Long, val keys: List<String>, val debounceMs: Long?) : FrameMessage

    data class Unsubscribe(val subscription: Long) : FrameMessage

    /** [empty]: the view drew nothing (host page 1.6+ says so; null from an older page). */
    data class Height(val height: Double, val empty: Boolean? = null) : FrameMessage

    /** An error the frame runtime caught (host API 1.6), counted in [AppHostMetrics.frameErrors]. */
    data class FrameError(val message: String) : FrameMessage

    /**
     * `anchor` (host API 1.6): a place in the frame where the page draws what the frame cannot.
     * [slot]: another app's contribution to one of the frame app's slots (the phone opens it as a
     * pushed screen, D30); [discussion]: the record's discussion (the phone offers it as a
     * "Discussion" action that opens its thread). At most one of the two.
     */
    data class Anchor(
        val id: Long,
        val visible: Boolean,
        val slot: FrameSlotTarget?,
        val discussion: FrameDiscussionTarget? = null,
    ) : FrameMessage

    /** `anchorRemove`: the anchor is gone (its component unmounted). */
    data class AnchorRemove(val id: Long) : FrameMessage

    /** The `@liaison/app-ui` string bridge (`ctx-iframe.ts`): toast and openTab are calls, closeTab chrome. */
    data class Legacy(val method: HostMethod?, val args: List<JsonElement>, val closeTab: Boolean = false) : FrameMessage
}

/** What a discussion anchor names: one record of the frame's own app, by its kind and id. */
data class FrameDiscussionTarget(val entityType: String, val entityId: String)

/** What a slot anchor names: [app]'s contribution [contribution] to [slot], for the record [entityId]. */
data class FrameSlotTarget(val slot: String, val app: String, val contribution: String, val entityId: String?)

object FrameProtocol {
    /** The web's `ANCHOR_NAME` (protocol.ts): a slot, app or contribution name. */
    private val ANCHOR_NAME = Regex("^[A-Za-z0-9][\\w.:-]{0,199}$")

    /** JavaScript's `Number.MAX_SAFE_INTEGER`: an id above it is not one the runtime made. */
    private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
    private const val LEGACY_MAX_CHARS = 10_000

    internal val json = Json { ignoreUnknownKeys = true }

    /** The frame's message (already decoded from the relay's JSON), or null when it is not one of ours. */
    fun parse(data: JsonElement): FrameMessage? {
        val obj = data as? JsonObject ?: return null
        val kind = obj.string("kind") ?: return null
        return when (kind) {
            "ready" -> FrameMessage.Ready
            "missingExport" -> FrameMessage.MissingExport
            "call" -> {
                val id = obj.safeInteger("id") ?: return null
                val method = obj.string("method") ?: return null
                val args = obj["args"] as? JsonArray ?: return null
                val known = HostMethod.fromWire(method)
                if (known == null) FrameMessage.Unsupported(id, method.take(100)) else FrameMessage.Call(id, known, args)
            }
            // The host page relays protocol.ts's parsed shape: a call outside the method list
            // arrives as `unsupported` (still answered, so the frame never waits).
            "unsupported" -> {
                val id = obj.safeInteger("id") ?: return null
                val method = obj.string("method") ?: return null
                if (HostMethod.fromWire(method) != null) return null
                FrameMessage.Unsupported(id, method.take(100))
            }
            "subscribe" -> {
                val subscription = obj.safeInteger("subscription") ?: return null
                val keys = obj["keys"] as? JsonArray ?: return null
                val strings = keys.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: return null }
                val debounce = (obj["debounceMs"] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.toLong()
                FrameMessage.Subscribe(subscription, strings, debounce)
            }
            "unsubscribe" -> FrameMessage.Unsubscribe(obj.safeInteger("subscription") ?: return null)
            "height" -> {
                val height = (obj["height"] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull ?: return null
                val empty = (obj["empty"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
                if (height.isFinite()) FrameMessage.Height(height, empty) else null
            }
            "frameError" -> FrameMessage.FrameError(obj.string("message")?.take(500) ?: return null)
            "anchor" -> {
                val id = obj.safeInteger("id") ?: return null
                val visible = (obj["visible"] as? JsonPrimitive)?.takeIf { !it.isString }?.content == "true"
                val slot = if (obj.string("target") == "slot") {
                    val slot = obj.string("slot")?.takeIf { ANCHOR_NAME.matches(it) } ?: return null
                    val app = obj.string("app")?.takeIf { ANCHOR_NAME.matches(it) } ?: return null
                    val contribution = obj.string("contribution")?.takeIf { ANCHOR_NAME.matches(it) } ?: return null
                    FrameSlotTarget(slot, app, contribution, obj.string("entityId")?.take(200))
                } else {
                    null
                }
                // Protocol.ts `parseAnchor`: an identifier-safe kind and an id of 1 to 200 characters.
                val discussion = if (obj.string("target") == "discussion") {
                    val entityType = obj.string("entityType")?.takeIf { ANCHOR_NAME.matches(it) } ?: return null
                    val entityId = obj.string("entityId")?.takeIf { it.isNotEmpty() && it.length <= 200 } ?: return null
                    FrameDiscussionTarget(entityType, entityId)
                } else {
                    null
                }
                FrameMessage.Anchor(id, visible, slot, discussion)
            }
            "anchorRemove" -> FrameMessage.AnchorRemove(obj.safeInteger("id") ?: return null)
            else -> null
        }
    }

    /** The app-ui bridge's own JSON string `{ type, payload }`, read as the matching call. */
    fun parseLegacy(data: String): FrameMessage.Legacy? {
        if (data.length > LEGACY_MAX_CHARS) return null
        val parsed = runCatching { json.parseToJsonElement(data) }.getOrNull() as? JsonObject ?: return null
        val payload = parsed["payload"] as? JsonObject ?: return null
        return when (parsed.string("type")) {
            "toast" -> FrameMessage.Legacy(HostMethod.TOAST, listOf(payload["message"] ?: JsonNull, payload["variant"] ?: JsonNull))
            "openTab" -> FrameMessage.Legacy(
                HostMethod.OPEN_TAB,
                listOf(payload["tabType"] ?: JsonNull, payload["entityId"] ?: JsonNull, payload["label"] ?: JsonNull),
            )
            "closeTab" -> FrameMessage.Legacy(null, emptyList(), closeTab = true)
            else -> null
        }
    }

    // ---- host -> frame -------------------------------------------------------------

    fun result(id: Long, value: JsonElement): JsonObject = buildJsonObject {
        put("kind", "result")
        put("id", id)
        put("ok", true)
        put("value", value)
    }

    fun failure(id: Long, error: String, method: String? = null, code: String? = null): JsonObject = buildJsonObject {
        put("kind", "result")
        put("id", id)
        put("ok", false)
        put("error", error.take(500))
        if (method != null) put("method", method)
        if (code != null) put("code", code.take(80))
    }

    fun entityChange(subscription: Long, events: JsonArray): JsonObject = buildJsonObject {
        put("kind", "entityChange")
        put("subscription", subscription)
        put("events", events)
    }

    fun path(path: String): JsonObject = buildJsonObject {
        put("kind", "path")
        put("path", path)
    }

    fun locale(locale: String): JsonObject = buildJsonObject {
        put("kind", "locale")
        put("locale", locale)
    }

    /** The frame's theme and text size (web protocol.ts `appearance`). */
    fun appearance(theme: String?, fontScale: Double): JsonObject = buildJsonObject {
        put("kind", "appearance")
        put("theme", theme?.let { JsonPrimitive(it) } ?: JsonNull)
        put("fontScale", fontScale)
    }

    fun props(props: Map<String, JsonPrimitive>): JsonObject = buildJsonObject {
        put("kind", "props")
        put("props", JsonObject(frameProps(props)))
    }

    /**
     * The props of a view, for the frame, as the web's `frameProps` (host API 1.6): structured
     * data (strings, numbers, booleans, null, and arrays and objects of them) down to
     * [MAX_PROP_DEPTH] levels and [MAX_PROP_ENTRIES] entries each. An approval panel's `payload`
     * and `viewerScopes` cross with it (P8-F84: primitives only left the month-end panel empty).
     */
    fun frameProps(props: Map<String, JsonElement>): Map<String, JsonElement> =
        buildMap { for ((k, v) in props) frameProp(v, 0)?.let { put(k, it) } }

    private const val MAX_PROP_DEPTH = 8
    private const val MAX_PROP_ENTRIES = 1_000

    private fun frameProp(value: JsonElement, depth: Int): JsonElement? =
        when (value) {
            is JsonPrimitive -> value
            is JsonArray -> if (depth >= MAX_PROP_DEPTH) null else JsonArray(value.take(MAX_PROP_ENTRIES).mapNotNull { frameProp(it, depth + 1) })
            is JsonObject -> if (depth >= MAX_PROP_DEPTH) {
                null
            } else {
                JsonObject(buildMap { for ((k, v) in value.entries.take(MAX_PROP_ENTRIES)) frameProp(v, depth + 1)?.let { put(k, it) } })
            }
        }

    private fun JsonObject.string(key: String): String? =
        (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

    /** A JS safe integer (`Number.isSafeInteger`): integral, within +-2^53-1. */
    private fun JsonObject.safeInteger(key: String): Long? {
        val p = this[key] as? JsonPrimitive ?: return null
        if (p.isString) return null
        val long = p.longOrNull ?: p.doubleOrNull?.takeIf { it.isFinite() && it == kotlin.math.floor(it) }?.toLong() ?: return null
        return long.takeIf { it in -MAX_SAFE_INTEGER..MAX_SAFE_INTEGER }
    }
}
