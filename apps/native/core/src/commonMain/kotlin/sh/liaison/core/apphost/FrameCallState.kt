// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * What the host knows about one frame, for the limits of its typed calls (web
 * `FrameCallState`, isolated-app.tsx): the file ids its own results showed it, and its
 * manifest's record types.
 */
class FrameCallState(
    entities: Iterable<String> = emptyList(),
    clock: () -> Long = ::appHostNowMs,
) {
    val entities: Set<String> = entities.toSet()

    /** The person's taps in this frame (`openExternal`, followed links). */
    val gestures: UserGestures = UserGestures(clock)
    private val files = LinkedHashSet<String>()

    val seenFiles: Set<String> get() = files

    /** Remember every id-shaped string of a result (bounded), as files this frame was shown. */
    fun noteSeenIds(value: JsonElement?, depth: Int = 0) {
        if (value == null || depth > 8 || files.size >= MAX_SEEN_FILES) return
        when (value) {
            is JsonPrimitive -> if (value.isString && FramePaths.isFileId(value.content)) files += value.content
            is JsonArray -> value.take(500).forEach { noteSeenIds(it, depth + 1) }
            is JsonObject -> value.values.take(200).forEach { noteSeenIds(it, depth + 1) }
        }
    }

    companion object {
        const val MAX_SEEN_FILES: Int = 2_000

        /** The keys an app may watch: its own (`<app>:...`) and the kernel's (`kernel:...`). */
        fun appEntityKeys(app: String, keys: List<String>): List<String> =
            keys.filter { it.startsWith("$app:") || it.startsWith("kernel:") }
    }
}

/**
 * Kernel acts only a person may take (web framework/person-only-actions.ts): an app's frame
 * runs tools with the person's token, so a direct run would count as the person's click.
 */
object PersonOnly {
    data class Tool(val app: String, val tool: String, val action: String)

    /** Kept equal to the web's `PERSON_ONLY_TOOLS` by `AppHostDispatchTest`. */
    val TOOLS: List<Tool> = listOf(
        Tool("kernel", "contacts_address_verify", "verify a contact's address"),
    )

    /** The person-only act a tool run of `app:tool` would be, or null. */
    fun tool(app: String, tool: String): Tool? =
        TOOLS.firstOrNull { it.app.equals(app, ignoreCase = true) && it.tool.equals(tool, ignoreCase = true) }

    /**
     * The person-only act a frame `fetch` to its own route would run, or null: the route form
     * of a tool run (`/api/apps/<app>/tools/<tool>`).
     */
    fun route(method: String, normalisedPath: String): Tool? {
        if (method.equals("GET", ignoreCase = true)) return null
        val segments = normalisedPath.substringBefore('?').split('/').filter { it.isNotEmpty() }
        if (segments.size == 5 && segments[0] == "api" && segments[1] == "apps" && segments[3].equals("tools", true)) {
            return tool(segments[2], segments[4])
        }
        return null
    }

    fun refusal(tool: Tool): String =
        "An app cannot ${tool.action}. Only a person can, from Liaison's own page, or by approving the agent's request."
}
