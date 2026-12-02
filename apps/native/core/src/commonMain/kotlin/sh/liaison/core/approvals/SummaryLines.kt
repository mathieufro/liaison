// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.approvals

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** One part of a summary line: the platform's own words, or text quoted from outside. */
data class SummaryLinePart(val text: String, val quoted: Boolean)

/**
 * An approval's summary lines as a reviewer reads them (web `readableSummaryLines`,
 * apps/web/src/lib/approval-summary-lines.ts): instructions a summarizer wrote for the agent
 * ("— your reply MUST ...:" and the bullets under it) are dropped, a line that is a whole JSON
 * object reads as one "key: value" line per field, and a line whose only value is a record id
 * says "a record" ("N items") instead of the id. Outside text a summarizer quotes inside the
 * `<external-content source="untrusted">` fence (the agent reads the same lines and must take it
 * as data) is shown without the tags, set apart from the platform's words ([quotedParts],
 * [displayLines]).
 */
object SummaryLines {
    /** How many lines a Home card shows under its title (the web's attention row). */
    const val CARD_LINES: Int = 3

    private val AGENT_DIRECTIVE = Regex("—\\s*your reply (?:MUST|should)\\b", RegexOption.IGNORE_CASE)
    private const val UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
    private val BARE_IDS = Regex("^(\\s*(?:[^:]{1,80}:\\s*)?)($UUID(?:,\\s*$UUID)*)\\s*$", RegexOption.IGNORE_CASE)
    private val ID_SUFFIX = Regex("[\\s_]ids?(?=:)", RegexOption.IGNORE_CASE)
    private val FENCE_OPEN = Regex("<\\s*external-content(?:\\s+source=\"[a-z]+\")?\\s*>", RegexOption.IGNORE_CASE)
    private val FENCE_CLOSE = Regex("<\\s*/\\s*external-content\\s*>", RegexOption.IGNORE_CASE)
    private val ESCAPED_FENCE_TAG = Regex("&lt;(\\s*/?\\s*external-content)", RegexOption.IGNORE_CASE)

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

    /** The lines a Home card shows: [displayLines], blank ones out, at most [CARD_LINES]. */
    fun card(lines: List<String>): List<String> = displayLines(lines).filter { it.isNotBlank() }.take(CARD_LINES)

    /** A line split into the platform's words and the outside text it quotes (tags removed). */
    fun quotedParts(line: String): List<SummaryLinePart> {
        if (!FENCE_OPEN.containsMatchIn(line)) return listOf(SummaryLinePart(line, quoted = false))
        val parts = mutableListOf<SummaryLinePart>()
        var rest = line
        while (true) {
            val open = FENCE_OPEN.find(rest) ?: break
            val before = rest.substring(0, open.range.first)
            if (before.isNotBlank()) parts += SummaryLinePart(before.trimEnd(), quoted = false)
            rest = rest.substring(open.range.last + 1)
            val close = FENCE_CLOSE.find(rest)
            val inside = if (close != null) rest.substring(0, close.range.first) else rest
            val quote = inside.trim().replace(ESCAPED_FENCE_TAG, "<$1")
            if (quote.isNotEmpty()) parts += SummaryLinePart(quote, quoted = true)
            rest = if (close != null) rest.substring(close.range.last + 1) else ""
        }
        if (rest.isNotBlank()) parts += SummaryLinePart(rest.trim(), quoted = false)
        return parts
    }

    /**
     * [readable] lines as plain text for a card that draws one text per line: a quoted part goes
     * on lines of its own between typographic quotes, never with the fence tags.
     */
    fun displayLines(lines: List<String>): List<String> =
        readable(lines).map { line ->
            quotedParts(line).joinToString("\n") { if (it.quoted) "“${it.text}”" else it.text }
        }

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
