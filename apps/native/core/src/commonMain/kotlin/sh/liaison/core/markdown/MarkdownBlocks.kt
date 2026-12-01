// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.markdown

/**
 * The top-level blocks of a stored page body, each holding the exact source it was read
 * from: joining every block's [MdBlock.raw] gives the text back byte for byte (line
 * endings, trailing spaces, blank lines and all). The native editor ties each block it
 * shows to that source, so a save writes an untouched block as it was read and only the
 * blocks the person edited are written again (web `editor/source-map.ts`, S10).
 *
 * The split follows CommonMark's block rules for what Knowledge stores (headings, setext
 * headings, paragraphs, lists, quotes and callouts, fences, GFM tables, HTML blocks,
 * rules, link and footnote definitions). It is a reader for the editor, not a renderer:
 * where it is unsure it says so ([BlockKind.UNSUPPORTED]) and the page opens as text.
 */
enum class BlockKind {
    /** One or more empty lines between blocks. */
    BLANK,
    PARAGRAPH,

    /** `# Title` (one line). */
    HEADING,

    /** A paragraph underlined with `===` or `---`. */
    SETEXT_HEADING,

    /** Bullet, numbered and task lists, nested items included (one block per tight run). */
    LIST,
    QUOTE,

    /** `> [!NOTE]` and its quoted body (web `callout.ts`). */
    CALLOUT,

    /** A fenced code block. */
    CODE,

    /** A GFM table: drawn, kept byte for byte, edited as text only. */
    TABLE,

    /** Raw HTML: never drawn as HTML, kept byte for byte. */
    HTML,

    /** `---`, `***`, `___`. */
    RULE,

    /** `[ref]: url` and `[^1]: note` lines. */
    DEFINITION,

    /** A paragraph holding an embedded file or image (`![](liaison-file:<id>)`). */
    FILE,

    /**
     * Source the native editor cannot tie to blocks it can edit safely (an unclosed fence,
     * an indented code block, a list item continued after a blank line): the page opens in
     * source mode, as the web's does when its editor cannot write a body back.
     */
    UNSUPPORTED,
}

/** One line of source and the line ending that closed it ("" on a last line without one). */
data class MdLine(val text: String, val eol: String) {
    val raw: String get() = text + eol
    val isBlank: Boolean get() = text.isBlank()
}

/** A top-level block: its kind and the source it was read from. */
data class MdBlock(val kind: BlockKind, val lines: List<MdLine>) {
    val raw: String get() = lines.joinToString("") { it.raw }

    /** The callout's type (NOTE, TIP, ...) for [BlockKind.CALLOUT]; null otherwise. */
    val calloutType: String?
        get() = if (kind == BlockKind.CALLOUT) MarkdownBlocks.CALLOUT_HEAD.find(lines.first().text)?.groupValues?.get(1)?.uppercase() else null

    /** 1..6 for headings, null otherwise. */
    val headingLevel: Int?
        get() = when (kind) {
            BlockKind.HEADING -> MarkdownBlocks.ATX.find(lines.first().text)?.groupValues?.get(1)?.length
            BlockKind.SETEXT_HEADING -> if (lines.last().text.trim().startsWith("=")) 1 else 2
            else -> null
        }
}

object MarkdownBlocks {
    internal val ATX = Regex("^ {0,3}(#{1,6})(?:[ \\t]+|$)")
    private val FENCE = Regex("^( {0,3})(`{3,}|~{3,})(.*)$")
    private val RULE = Regex("^ {0,3}(?:(?:\\*[ \\t]*){3,}|(?:-[ \\t]*){3,}|(?:_[ \\t]*){3,})$")
    private val SETEXT = Regex("^ {0,3}(?:=+|-+)[ \\t]*$")
    internal val LIST_ITEM = Regex("^([ \\t]*)([-*+]|\\d{1,9}[.)])([ \\t]+|$)")
    private val QUOTE = Regex("^ {0,3}>")
    internal val CALLOUT_HEAD = Regex("^ {0,3}> ?\\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)][ \\t]*$", RegexOption.IGNORE_CASE)
    private val DEFINITION = Regex("^ {0,3}\\[(?:\\\\.|[^\\]\\\\])+]:")
    private val TABLE_DELIMITER = Regex("^ {0,3}\\|?[ \\t]*:?-+:?[ \\t]*(?:\\|[ \\t]*:?-+:?[ \\t]*)*\\|?[ \\t]*$")

    /** An HTML block start: a tag name then a space, `>`, `/>` or the line's end; comments, `<?`, `<!X`. */
    private val HTML_START = Regex("^ {0,3}(?:<!--|<\\?|<![A-Za-z]|<!\\[CDATA\\[|</?[A-Za-z][A-Za-z0-9-]*(?:[ \\t>]|/>|$))")

    /** Block tags that may interrupt a paragraph (CommonMark HTML block type 6, the common ones). */
    private val HTML_INTERRUPT = Regex(
        "^ {0,3}</?(?:address|article|aside|blockquote|details|dialog|div|dl|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|td|th|thead|tr|ul)(?:[ \\t>]|/>|$)",
        RegexOption.IGNORE_CASE,
    )
    private val FILE_TOKEN = Regex("!\\[(?:\\\\.|[^\\[\\]\\\\])*]\\(liaison-file:${InlineTokens.UUID}\\)")

    /** [source] as lines, each with its own ending (`\n` or `\r\n`); joining them gives [source]. */
    fun lines(source: String): List<MdLine> {
        if (source.isEmpty()) return emptyList()
        val out = ArrayList<MdLine>()
        var start = 0
        while (start < source.length) {
            val nl = source.indexOf('\n', start)
            if (nl < 0) {
                out += MdLine(source.substring(start), "")
                break
            }
            val crlf = nl > start && source[nl - 1] == '\r'
            out += MdLine(source.substring(start, if (crlf) nl - 1 else nl), if (crlf) "\r\n" else "\n")
            start = nl + 1
        }
        return out
    }

    /** The blocks of [source]; `split(s).joinToString("") { it.raw } == s` always. */
    fun split(source: String): List<MdBlock> {
        val lines = lines(source)
        val out = ArrayList<MdBlock>()
        var i = 0
        while (i < lines.size) {
            val (kind, end) = blockAt(lines, i)
            out += MdBlock(kind, lines.subList(i, end).toList())
            i = end
        }
        return out
    }

    /** The kind of the block starting at line [i], and the index after its last line. */
    private fun blockAt(lines: List<MdLine>, i: Int): Pair<BlockKind, Int> {
        val line = lines[i].text
        if (lines[i].isBlank) {
            var j = i
            while (j < lines.size && lines[j].isBlank) j++
            return BlockKind.BLANK to j
        }
        FENCE.find(line)?.let { fence ->
            val mark = fence.groupValues[2]
            // A backtick fence's info string may not hold a backtick.
            if (mark[0] == '`' && fence.groupValues[3].contains('`')) return@let
            val close = Regex("^ {0,3}${Regex.escape(mark[0].toString())}{${mark.length},}[ \\t]*$")
            var j = i + 1
            while (j < lines.size) {
                if (close.matches(lines[j].text)) return BlockKind.CODE to j + 1
                j++
            }
            return BlockKind.UNSUPPORTED to lines.size
        }
        if (ATX.containsMatchIn(line)) return BlockKind.HEADING to i + 1
        if (RULE.matches(line)) return BlockKind.RULE to i + 1
        if (isTableStart(lines, i)) {
            var j = i + 2
            while (j < lines.size && !lines[j].isBlank && lines[j].text.contains('|')) j++
            return BlockKind.TABLE to j
        }
        if (HTML_START.containsMatchIn(line)) return BlockKind.HTML to untilBlank(lines, i)
        if (QUOTE.containsMatchIn(line)) {
            val kind = if (CALLOUT_HEAD.matches(line)) BlockKind.CALLOUT else BlockKind.QUOTE
            var j = i + 1
            while (j < lines.size && !lines[j].isBlank && (QUOTE.containsMatchIn(lines[j].text) || !interrupts(lines, j))) j++
            // A lazy line (no `>`) belongs to the quote but is not one the editor can keep apart.
            val lazy = (i + 1 until j).any { !QUOTE.containsMatchIn(lines[it].text) }
            return (if (lazy) BlockKind.UNSUPPORTED else kind) to j
        }
        if (LIST_ITEM.containsMatchIn(line) && indentOf(line) < 4) return list(lines, i)
        if (indentOf(line) >= 4) return BlockKind.UNSUPPORTED to untilBlank(lines, i)
        if (DEFINITION.containsMatchIn(line)) {
            var j = i + 1
            while (j < lines.size && !lines[j].isBlank && indentOf(lines[j].text) >= 1 && !interrupts(lines, j)) j++
            return BlockKind.DEFINITION to j
        }
        // A paragraph, maybe a setext heading.
        var j = i + 1
        while (j < lines.size && !lines[j].isBlank) {
            if (SETEXT.matches(lines[j].text)) return BlockKind.SETEXT_HEADING to j + 1
            if (interrupts(lines, j)) break
            j++
        }
        val kind = if ((i until j).any { FILE_TOKEN.containsMatchIn(lines[it].text) }) BlockKind.FILE else BlockKind.PARAGRAPH
        return kind to j
    }

    /** A list: its items and their indented lines, up to a blank line or a line of another block. */
    private fun list(lines: List<MdLine>, i: Int): Pair<BlockKind, Int> {
        var j = i + 1
        var continued = false
        while (j < lines.size) {
            val l = lines[j]
            if (l.isBlank) {
                // A blank line then an indented line: the item goes on (a loose item), which
                // the editor cannot keep apart from its neighbours: the page opens as text.
                var k = j
                while (k < lines.size && lines[k].isBlank) k++
                if (k < lines.size && indentOf(lines[k].text) >= 2) {
                    continued = true
                    j = k + 1
                    continue
                }
                break
            }
            if (LIST_ITEM.containsMatchIn(l.text) || indentOf(l.text) >= 1) {
                j++
                continue
            }
            // A lazy continuation line of the last item, or another block.
            if (interrupts(lines, j)) break
            continued = true
            j++
        }
        return (if (continued) BlockKind.UNSUPPORTED else BlockKind.LIST) to j
    }

    /** Whether line [j] starts a block that ends a paragraph or a lazy continuation. */
    private fun interrupts(lines: List<MdLine>, j: Int): Boolean {
        val t = lines[j].text
        if (ATX.containsMatchIn(t) || FENCE.containsMatchIn(t) || QUOTE.containsMatchIn(t) || RULE.matches(t)) return true
        if (HTML_INTERRUPT.containsMatchIn(t)) return true
        val item = LIST_ITEM.find(t) ?: return false
        if (indentOf(t) >= 4) return false
        val marker = item.groupValues[2]
        // An empty item never interrupts a paragraph; a numbered one only from 1.
        if (t.substring(item.range.last + 1).isBlank()) return false
        return !marker[0].isDigit() || marker.dropLast(1) == "1"
    }

    private fun isTableStart(lines: List<MdLine>, i: Int): Boolean =
        i + 1 < lines.size && lines[i].text.contains('|') && TABLE_DELIMITER.matches(lines[i + 1].text) && lines[i + 1].text.contains('-') &&
            (lines[i + 1].text.contains('|') || lines[i].text.trim().let { it.startsWith("|") || it.endsWith("|") })

    private fun untilBlank(lines: List<MdLine>, i: Int): Int {
        var j = i + 1
        while (j < lines.size && !lines[j].isBlank) j++
        return j
    }

    /** Leading indentation in columns (a tab counts as 4). */
    internal fun indentOf(line: String): Int {
        var n = 0
        for (c in line) {
            when (c) {
                ' ' -> n++
                '\t' -> n += 4 - n % 4
                else -> return n
            }
        }
        return n
    }
}
