// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.approvals

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * An approval's summary lines as a reviewer reads them (web `readableSummaryLines`,
 * apps/web/src/lib/approval-summary-lines.ts): instructions a summarizer wrote for the agent
 * ("— your reply MUST ...:" and the bullets under it) are dropped, a line that is a whole JSON
 * object reads as one "key: value" line per field, and a line whose only value is a record id
 * says "a record" ("N items") instead of the id.
 */
object SummaryLines {
    /** How many lines a Home card shows under its title (the web's attention row). */
    const val CARD_LINES: Int = 3

    private val AGENT_DIRECTIVE = Regex("—\\s*your reply (?:MUST|should)\\b", RegexOption.IGNORE_CASE)
    private const val UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
    private val BARE_IDS = Regex("^(\\s*(?:[^:]{1,80}:\\s*)?)($UUID(?:,\\s*$UUID)*)\\s*$", RegexOption.IGNORE_CASE)
    private val ID_SUFFIX = Regex("[\\s_]ids?(?=:)", RegexOption.IGNORE_CASE)

    fun readable(lines: List<String>): List<String> {
        val out = mutableListOf<String>()
        var inAgentBlock = false
        for (line in lines) {
            if (AGENT_DIRECTIVE.containsMatchIn(line)) {
                inAgentBlock = true
                continue
            }
            if (inAgentBlock && line.trimStart().startsWith("•")) continue
            inAgentBlock = false
            out += expandJsonObject(line) ?: listOf(line)
        }
        return out.map(::withoutBareIds)
    }

    /** The lines a Home card shows: [readable], blank ones out, at most [CARD_LINES]. */
    fun card(lines: List<String>): List<String> = readable(lines).filter { it.isNotBlank() }.take(CARD_LINES)

    private fun withoutBareIds(line: String): String {
        val m = BARE_IDS.matchEntire(line) ?: return line
        val field = m.groupValues[1]
        val n = m.groupValues[2].split(",").size
        return field.replaceFirst(ID_SUFFIX, "") + if (n == 1) "a record" else "$n items"
    }

    private fun expandJsonObject(line: String): List<String>? {
        val trimmed = line.trim()
        if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null
        val parsed = runCatching { Json.parseToJsonElement(trimmed) }.getOrNull() as? JsonObject ?: return null
        if (parsed.isEmpty()) return null
        val entries = parsed.entries.toList()
        val out = entries.take(7).map { (k, v) -> "$k: ${compact(v)}".take(200) }.toMutableList()
        if (entries.size > 7) out += "(and ${entries.size - 7} more fields)"
        return out
    }

    private fun compact(value: kotlinx.serialization.json.JsonElement): String = when {
        value is JsonNull -> "(none)"
        value is JsonPrimitive -> value.content
        else -> value.toString()
    }
}
