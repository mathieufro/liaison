// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.markdown

/**
 * The tokens a page body stores in its text, holding an id and nothing else (web
 * `@liaison/shared` knowledge-tokens.ts, `shell/markdown-content.tsx`, `page-link-view.ts`):
 *
 * - a mention: `@[Label](kernel:user:<id>)` (any entity ref), also wrapped as
 *   `[@[Label](ref)]` or `[@[Label](ref)](ref)` as agents write it;
 * - a page link: `[](knowledge:document:<uuid>)`; a labelled `[Label](knowledge:document:<uuid>)`
 *   or `@[Label](knowledge:document:<uuid>)` reads as the same link, its label never shown;
 * - a file or image: `![](liaison-file:<uuid>)` (alt text allowed).
 *
 * The editor shows each as one atom (a chip): the caret never lands inside one, and a
 * delete that touches one removes all of it ([TokenDisplay.repair]).
 */
enum class TokenKind { MENTION, PAGE_LINK, FILE }

/** One token found in a text: its kind, its [start, end) in the text, and what it names. */
data class InlineToken(val kind: TokenKind, val start: Int, val end: Int, val ref: String, val label: String) {
    val length: Int get() = end - start
}

object InlineTokens {
    const val UUID: String = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"

    /** A CommonMark label: escapes, any character but a bracket, brackets balanced two deep. */
    private const val LABEL = "(?:\\\\.|[^\\[\\]\\\\]|\\[(?:\\\\.|[^\\[\\]\\\\]|\\[(?:\\\\.|[^\\[\\]\\\\])*])*])*"
    private const val MENTION_LABEL = "(?:\\\\.|[^\\]\\\\])+"

    private val PAGE_REF = Regex("@?\\[$LABEL]\\(knowledge:document:($UUID)\\)")
    private val FILE_REF = Regex("!\\[(?:\\\\.|[^\\[\\]\\\\]|\\[(?:\\\\.|[^\\[\\]\\\\])*])*]\\(liaison-file:($UUID)\\)")
    private val LINK_WRAPPED_MENTION = Regex("\\[@\\[($MENTION_LABEL)]\\(([^)\\s]+)\\)]\\(([^)\\s]+)\\)")
    private val WRAPPED_MENTION = Regex("\\[@\\[($MENTION_LABEL)]\\(([^)\\s]+)\\)]")
    private val MENTION = Regex("@\\[($MENTION_LABEL)]\\(([^)\\s]+)\\)")

    /** `kernel:user:<id>`, `user:<id>`, `agent:<id>`, `thread:<id>`, `<app>:<type>:<id>` (web mention-format). */
    private val MENTION_REF = Regex("^(?:(?:user|agent|thread):[A-Za-z0-9_-]+|[a-z][a-z0-9_-]*:[a-z][a-z0-9_]*:[A-Za-z0-9_-]+)$")
    private val PLACEHOLDER_ID = Regex("^(?:none|null|undefined|nil|unknown|uuid|id|n/a|-|<[^>]*>)$", RegexOption.IGNORE_CASE)
    private val UUID_ONLY = Regex("^$UUID$")

    fun pageToken(id: String): String = "[](knowledge:document:$id)"

    fun fileToken(id: String): String = "![](liaison-file:$id)"

    /** The mention token for [label] and [ref]; brackets and backslashes in the label escaped. */
    fun mentionToken(label: String, ref: String): String = "@[${label.replace(Regex("[\\[\\]\\\\]")) { "\\" + it.value }}]($ref)"

    fun isPageId(id: String): Boolean = UUID_ONLY.matches(id)

    /** A ref a mention may hold: an entity, never a placeholder id a model made up. */
    fun isMentionRef(ref: String): Boolean = MENTION_REF.matches(ref) && !PLACEHOLDER_ID.matches(ref.substringAfterLast(':'))

    /** "@" for people, agents and approvals, "#" for everything else (shared `mentionPrefix`). */
    fun mentionPrefix(ref: String): String = when {
        ref.startsWith("user:") || ref.startsWith("agent:") || ref.startsWith("kernel:user:") || ref.startsWith("kernel:approval_request:") -> "@"
        else -> "#"
    }

    /** The chip's text: the prefix and the label, unless the label carries it already (shared `mentionChipLabel`). */
    fun chipText(ref: String, label: String): String {
        val prefix = mentionPrefix(ref)
        if (label.startsWith(prefix)) return label
        val bare = if (prefix == "#" && label.startsWith("@")) label.drop(1) else label
        return prefix + bare
    }

    /**
     * Every token in [text], in order, never overlapping. Code spans are skipped (a token
     * written inside backticks is code, not a link), as the web reader does.
     */
    fun find(text: String): List<InlineToken> {
        if (!text.contains("](")) return emptyList()
        val code = codeSpans(text)
        val out = ArrayList<InlineToken>()
        var i = 0
        while (i < text.length) {
            val span = code.firstOrNull { i >= it.first && i < it.last }
            if (span != null) {
                i = span.last
                continue
            }
            val c = text[i]
            if (c != '@' && c != '[' && c != '!') {
                i++
                continue
            }
            val token = tokenAt(text, i)
            if (token == null) {
                i++
                continue
            }
            out += token
            i = token.end
        }
        return out
    }

    /** The token starting exactly at [i], if any. */
    fun tokenAt(text: String, i: Int): InlineToken? {
        if (text.startsWith("![", i)) {
            FILE_REF.matchAt(text, i)?.let { return InlineToken(TokenKind.FILE, i, it.range.last + 1, it.groupValues[1], "") }
            return null
        }
        PAGE_REF.matchAt(text, i)?.let { m ->
            // `[x](knowledge:document:..)` preceded by `!` is an image, never a page link.
            if (i > 0 && text[i - 1] == '!' && text[i] == '[') return null
            return InlineToken(TokenKind.PAGE_LINK, i, m.range.last + 1, m.groupValues[1], "")
        }
        for (re in listOf(LINK_WRAPPED_MENTION, WRAPPED_MENTION, MENTION)) {
            val m = re.matchAt(text, i) ?: continue
            val ref = m.groupValues[2]
            if (!isMentionRef(ref)) return null
            return InlineToken(TokenKind.MENTION, i, m.range.last + 1, ref, unescape(m.groupValues[1]))
        }
        return null
    }

    internal fun unescape(label: String): String = label.replace(Regex("\\\\([\\[\\]\\\\])"), "$1")

    /** Code spans of [text] as [start, end) ranges: a run of N backticks closed by the next run of N. */
    internal fun codeSpans(text: String): List<IntRange> {
        if (!text.contains('`')) return emptyList()
        val runs = ArrayList<Pair<Int, Int>>()
        var i = 0
        while (i < text.length) {
            if (text[i] != '`') {
                i++
                continue
            }
            var j = i
            while (j < text.length && text[j] == '`') j++
            runs += i to (j - i)
            i = j
        }
        val out = ArrayList<IntRange>()
        var k = 0
        while (k < runs.size) {
            val (at, len) = runs[k]
            val close = (k + 1 until runs.size).firstOrNull { runs[it].second == len }
            if (close == null) {
                k++
                continue
            }
            out += at..(runs[close].first + len)
            k = close + 1
        }
        return out
    }
}

/**
 * How an edit field shows its stored text: each token as its chip text (`@Amina Cherif`,
 * a page's title, "Image or file"). [toShown] maps a stored offset to the shown one and
 * [toStored] back; an offset inside a token lands at its end. The platform text fields
 * (a Compose VisualTransformation, a SwiftUI attributed text) are built on these maps.
 *
 * [pageTitle] answers the title this reader may see for a page id (null: the neutral
 * [pageFallback], as the web's "Page you cannot open" / "Page link").
 */
class TokenDisplay(
    val stored: String,
    pageTitle: (String) -> String?,
    pageFallback: String,
    fileLabel: String,
) {
    val tokens: List<InlineToken> = InlineTokens.find(stored)
    val shown: String
    private val starts: IntArray
    private val lengths: IntArray

    init {
        val sb = StringBuilder()
        val s = IntArray(tokens.size)
        val l = IntArray(tokens.size)
        var at = 0
        tokens.forEachIndexed { k, t ->
            sb.append(stored, at, t.start)
            val label = when (t.kind) {
                TokenKind.MENTION -> InlineTokens.chipText(t.ref, t.label)
                TokenKind.PAGE_LINK -> pageTitle(t.ref)?.takeIf { it.isNotBlank() } ?: pageFallback
                TokenKind.FILE -> fileLabel
            }
            s[k] = sb.length
            l[k] = label.length
            sb.append(label)
            at = t.end
        }
        sb.append(stored, at, stored.length)
        shown = sb.toString()
        starts = s
        lengths = l
    }

    /** The shown ranges of the chips, in token order ([start, end)). */
    val chipRanges: List<IntRange> get() = tokens.indices.map { starts[it] until starts[it] + lengths[it] }

    fun toShown(offset: Int): Int {
        var delta = 0
        tokens.forEachIndexed { k, t ->
            if (offset <= t.start) return (offset - delta).coerceIn(0, shown.length)
            if (offset < t.end) return starts[k] + lengths[k]
            delta += t.length - lengths[k]
        }
        return (offset - delta).coerceIn(0, shown.length)
    }

    fun toStored(offset: Int): Int {
        var delta = 0
        tokens.forEachIndexed { k, t ->
            if (offset <= starts[k]) return (offset + delta).coerceIn(0, stored.length)
            if (offset < starts[k] + lengths[k]) return t.end
            delta += t.length - lengths[k]
        }
        return (offset + delta).coerceIn(0, stored.length)
    }

    companion object {
        /**
         * [after] as an edit of [before] may leave it, with every token the edit cut into
         * removed whole: a backspace after a chip deletes the chip, never one character of
         * its stored text. Answers the repaired text and where the caret goes.
         */
        fun repair(before: String, after: String): Pair<String, Int> {
            var head = 0
            val max = minOf(before.length, after.length)
            while (head < max && before[head] == after[head]) head++
            var tail = 0
            while (tail < max - head && before[before.length - 1 - tail] == after[after.length - 1 - tail]) tail++
            val removedFrom = head
            val removedTo = before.length - tail
            val caret = after.length - tail
            if (removedTo <= removedFrom) return after to caret
            // Tokens the edit cut into without covering them whole.
            val cut = InlineTokens.find(before).filter { t -> t.start < removedTo && t.end > removedFrom && !(t.start >= removedFrom && t.end <= removedTo) }
            if (cut.isEmpty()) return after to caret
            val from = minOf(removedFrom, cut.minOf { it.start })
            val to = maxOf(removedTo, cut.maxOf { it.end })
            val inserted = after.substring(head, caret)
            val fixed = before.substring(0, from) + inserted + before.substring(to)
            return fixed to (from + inserted.length)
        }
    }
}
