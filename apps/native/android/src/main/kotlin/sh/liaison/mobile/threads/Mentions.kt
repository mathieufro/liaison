// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import sh.liaison.core.markdown.InlineTokens

/*
 * Mentions on the wire are `@[Label](user:<id>)`, `@[Label](agent:<id>)`,
 * `@[Label](thread:<id>)` or `@[Label](<app>:<entityType>:<id>)` (web mention-format.ts).
 * The composer keeps the wire text and shows each mention as `@Label`; a message shows
 * them as chips.
 */

/** One piece of a message's text: plain text, or a mention shown as a chip. */
sealed interface TextPart {
    data class Plain(val text: String) : TextPart

    data class Mention(val label: String, val ref: String) : TextPart
}

/** What the "@" being typed asks for: the query after "@" and where the token starts. */
data class MentionQuery(val query: String, val start: Int, val end: Int)

/** A mention the picker offers: a person or an agent. */
data class MentionCandidate(val id: String, val label: String, val kind: String, val secondary: String? = null)

object Mentions {
    private val WIRE = Regex("""@\[((?:[^\]\\]|\\.)+)]\(([^)]+)\)""")
    private val SAFE_ID = Regex("^[A-Za-z0-9_-]+$")

    fun parts(text: String): List<TextPart> {
        val out = mutableListOf<TextPart>()
        var at = 0
        for (m in WIRE.findAll(text)) {
            if (m.range.first > at) out += TextPart.Plain(text.substring(at, m.range.first))
            out += TextPart.Mention(unescape(m.groupValues[1]), m.groupValues[2])
            at = m.range.last + 1
        }
        if (at < text.length) out += TextPart.Plain(text.substring(at))
        return out
    }

    /** The text a person reads (a preview, Copy text): mentions as the chip reads them (`@Name`, `#ticket-1`). */
    fun plain(text: String): String = parts(text).joinToString("") { p ->
        when (p) {
            is TextPart.Plain -> p.text
            is TextPart.Mention -> InlineTokens.chipText(p.ref, p.label)
        }
    }

    /**
     * The "@" token the caret is in, when it is one: "@" at the start or after a space,
     * then no space up to the caret, and not inside an existing mention.
     */
    fun queryAt(text: String, caret: Int): MentionQuery? {
        if (caret < 1 || caret > text.length) return null
        if (WIRE.findAll(text).any { caret > it.range.first && caret <= it.range.last }) return null
        var i = caret - 1
        while (i >= 0) {
            val c = text[i]
            if (c == '@') {
                if (i > 0 && !text[i - 1].isWhitespace()) return null
                val q = text.substring(i + 1, caret)
                return if (q.length <= 40) MentionQuery(q, i, caret) else null
            }
            if (c.isWhitespace()) return null
            i--
        }
        return null
    }

    /** The wire form of a picked person or agent; null for an id the server would refuse. */
    fun wire(candidate: MentionCandidate): String? {
        if (!SAFE_ID.matches(candidate.id)) return null
        val type = if (candidate.kind == "agent") "agent" else "user"
        val label = candidate.label.replace(Regex("""[\]\\]""")) { "\\" + it.value }
        return "@[$label]($type:${candidate.id})"
    }

    /** [text] with [query] replaced by [candidate]'s mention and a space; the new caret. */
    fun insert(text: String, query: MentionQuery, candidate: MentionCandidate): Pair<String, Int>? {
        val wire = wire(candidate) ?: return null
        val inserted = "$wire "
        val next = text.substring(0, query.start) + inserted + text.substring(query.end)
        return next to (query.start + inserted.length)
    }

    /**
     * How the composer shows its wire text: each mention as `@Label`. [toShown] maps a
     * wire offset to the shown one, [toWire] back (a caret inside a mention lands at its
     * end), for a Compose VisualTransformation.
     */
    class Display(val wire: String) {
        val shown: String
        private val spans: List<Triple<IntRange, Int, Int>> // wire range, shown start, shown length

        init {
            val sb = StringBuilder()
            val list = mutableListOf<Triple<IntRange, Int, Int>>()
            var at = 0
            for (m in WIRE.findAll(wire)) {
                sb.append(wire, at, m.range.first)
                val label = "@" + unescape(m.groupValues[1])
                list += Triple(m.range, sb.length, label.length)
                sb.append(label)
                at = m.range.last + 1
            }
            sb.append(wire.substring(at))
            shown = sb.toString()
            spans = list
        }

        /** The shown ranges of the mentions (for the chip style). */
        val mentionRanges: List<IntRange> get() = spans.map { (_, start, len) -> start until start + len }

        fun toShown(offset: Int): Int {
            var delta = 0
            for ((range, start, len) in spans) {
                if (offset <= range.first) break
                if (offset <= range.last) return start + len
                delta += (range.last - range.first + 1) - len
            }
            return (offset - delta).coerceIn(0, shown.length)
        }

        fun toWire(offset: Int): Int {
            var delta = 0
            for ((range, start, len) in spans) {
                if (offset <= start) break
                if (offset < start + len) return range.last + 1
                delta += (range.last - range.first + 1) - len
            }
            return (offset + delta).coerceIn(0, wire.length)
        }
    }

    private fun unescape(label: String): String = label.replace(Regex("""\\([\]\\])"""), "$1")
}
