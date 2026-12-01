// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.markdown

/** What a suggestion list under the caret is for. */
enum class SuggestTrigger {
    /** `/`: the blocks menu (web `slash.ts`). */
    SLASH,

    /** `@`: people to mention and pages to link (web `page-trigger.ts`, mention picker). */
    AT,

    /** `[[`: pages to link. */
    BRACKETS,
}

/** The trigger being typed in a piece's text: what follows it, and where it starts ([from], the trigger's first character). */
data class SuggestQuery(val trigger: SuggestTrigger, val text: String, val from: Int, val to: Int)

/**
 * Which suggestion list the caret opens, and what picking a row writes. The phone shows
 * the list as a bar above the keyboard; the text field keeps the focus and the caret.
 * Never inside a token, a code span, or an address (`ana@site.example`, `a/b`, `24/11`).
 */
object EditorSuggest {
    /** `/` at the start or after a space, then up to 24 letters, digits, spaces or dashes. */
    private val SLASH = Regex("(?:^|\\s)/([\\p{L}\\p{N}][\\p{L}\\p{N} -]{0,23}|)$")

    /** `@` at the start of a word, then up to 40 characters, the first not a space. */
    private val AT = Regex("(?:^|[\\s(])@((?:[^\\s@][^@\\n]{0,39})?)$")

    /** `[[` at the start of a word, then up to 40 characters without a bracket. */
    private val BRACKETS = Regex("(?:^|[\\s(])\\[\\[([^\\[\\]\\n]{0,40})$")

    /**
     * The query at [caret] in [text] (a piece's stored text), or null. [slash]: the editor
     * offers the blocks menu (a page body: yes; a comment: no).
     */
    fun queryAt(text: String, caret: Int, slash: Boolean = true): SuggestQuery? {
        if (caret < 0 || caret > text.length) return null
        if (InlineTokens.find(text).any { caret > it.start && caret < it.end }) return null
        if (InlineTokens.codeSpans(text).any { caret > it.first && caret < it.last }) return null
        val line = text.substring(0, caret).substringAfterLast('\n')
        val lineStart = caret - line.length
        BRACKETS.find(line)?.let { m ->
            val q = m.groupValues[1]
            return SuggestQuery(SuggestTrigger.BRACKETS, q, lineStart + line.length - q.length - 2, caret)
        }
        AT.find(line)?.let { m ->
            val q = m.groupValues[1]
            return SuggestQuery(SuggestTrigger.AT, q, lineStart + line.length - q.length - 1, caret)
        }
        if (slash) {
            SLASH.find(line)?.let { m ->
                val q = m.groupValues[1]
                return SuggestQuery(SuggestTrigger.SLASH, q, lineStart + line.length - q.length - 1, caret)
            }
        }
        return null
    }

    /** [text] with the query replaced by [token] and a space; the caret after the space. */
    fun complete(text: String, query: SuggestQuery, token: String): Pair<String, Int> {
        val inserted = "$token "
        val next = text.substring(0, query.from) + inserted + text.substring(query.to)
        return next to (query.from + inserted.length)
    }

    /** [text] without the `/query` typed (a block was picked from the menu); the caret where it was. */
    fun dropQuery(text: String, query: SuggestQuery): Pair<String, Int> =
        (text.substring(0, query.from) + text.substring(query.to)) to query.from

    /** A person or agent mention picked for [query]. */
    fun mention(text: String, query: SuggestQuery, label: String, ref: String): Pair<String, Int> =
        complete(text, query, InlineTokens.mentionToken(label, ref))

    /** A page link picked for [query]: the bare token, never its title (web page-link.ts). */
    fun pageLink(text: String, query: SuggestQuery, pageId: String): Pair<String, Int>? =
        if (InlineTokens.isPageId(pageId)) complete(text, query, InlineTokens.pageToken(pageId)) else null
}

/** The blocks of the `/` menu, in the web's order (web `SLASH_BLOCKS`). */
enum class SlashKey(val key: String, val hint: String) {
    TEXT("text", ""),
    HEADING1("heading1", "#"),
    HEADING2("heading2", "##"),
    HEADING3("heading3", "###"),
    TASK_LIST("taskList", "[ ]"),
    BULLET_LIST("bulletList", "-"),
    ORDERED_LIST("orderedList", "1."),
    QUOTE("quote", ">"),
    CALLOUT("callout", "> [!NOTE]"),
    CODE_BLOCK("codeBlock", "```"),
    TABLE("table", ""),
    DIVIDER("divider", "---"),
    IMAGE("image", ""),
    FILE("file", ""),
    LINK_TO_PAGE("linkToPage", "@"),
}

object SlashMenu {
    /** What a block that is added (not a conversion of the current one) writes (web SLASH_FIXTURES, empty). */
    fun inserts(key: SlashKey): String? = when (key) {
        SlashKey.TABLE -> "|     |     |     |\n| --- | --- | --- |\n|     |     |     |\n|     |     |     |"
        SlashKey.DIVIDER -> "---"
        else -> null
    }

    /** Whether picking [key] turns the current block into another kind ([MarkdownDocument.convert]). */
    fun converts(key: SlashKey): Boolean = key.ordinal <= SlashKey.CODE_BLOCK.ordinal

    /**
     * The blocks whose name or search words hold every word typed, those whose name starts
     * with it first; all of them for an empty query (web `slashBlocks`). [files]: the host
     * can pick an image or file; [pages]: the editor links pages. [words] gives a block's
     * localized title and search words.
     */
    fun filter(query: String, files: Boolean, pages: Boolean, words: (SlashKey) -> Pair<String, String>): List<SlashKey> {
        val shown = SlashKey.entries.filter {
            when (it) {
                SlashKey.IMAGE, SlashKey.FILE -> files
                SlashKey.LINK_TO_PAGE -> pages
                else -> true
            }
        }
        val typed = fold(query).trim()
        if (typed.isEmpty()) return shown
        val parts = typed.split(Regex("\\s+"))
        return shown.mapNotNull { k ->
            val (title, extra) = words(k)
            val name = fold(title)
            val hay = "$name ${fold(extra)} ${k.key.lowercase()}"
            if (parts.all { hay.contains(it) }) k to (if (name.startsWith(typed)) 0 else 1) else null
        }.sortedBy { it.second }.map { it.first }
    }

    /** Lower case, without accents or dashes: "Élément" finds "element", "to-do" finds "todo". */
    fun fold(s: String): String {
        val sb = StringBuilder(s.length)
        for (c in s.lowercase()) {
            if (c == '-') continue
            sb.append(ACCENTS[c] ?: c)
        }
        return sb.toString()
    }

    private val ACCENTS: Map<Char, Char> = buildMap {
        fun accents(base: Char, all: String) = all.forEach { put(it, base) }
        accents('a', "àáâãäåā")
        accents('c', "çćč")
        accents('e', "èéêëēė")
        accents('i', "ìíîïī")
        accents('n', "ñń")
        accents('o', "òóôõöøō")
        accents('u', "ùúûüū")
        accents('y', "ýÿ")
        accents('s', "šś")
        accents('z', "žźż")
    }
}
