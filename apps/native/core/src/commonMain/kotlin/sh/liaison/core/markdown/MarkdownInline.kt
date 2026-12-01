// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.markdown

/** A piece of a block's text as a reader sees it. */
sealed interface MdInline {
    /** Text with its marks; [href] set on a link the reader may open (https, http, mailto). */
    data class Text(val text: String, val marks: Int = 0, val href: String? = null) : MdInline

    data class Mention(val label: String, val ref: String) : MdInline

    data class PageLink(val id: String) : MdInline

    data class FileRef(val id: String) : MdInline

    /** An image from another site: never loaded (no tracking pixel, web `raw-image.ts`); drawn as a neutral chip. */
    data class RemoteImage(val alt: String) : MdInline

    data object LineBreak : MdInline

    companion object {
        const val BOLD: Int = 1
        const val ITALIC: Int = 2
        const val STRIKE: Int = 4
        const val UNDERLINE: Int = 8
        const val CODE: Int = 16
    }
}

/**
 * Reads a block's inline markdown into [MdInline] runs: emphasis (`**`, `__`, `*`, `_`),
 * `~~strike~~`, `++underline++`, code spans, links and autolinks, the page tokens
 * ([InlineTokens]), escapes and the common entities. Soft line breaks read as a space,
 * hard ones (two trailing spaces or a backslash) as a [MdInline.LineBreak]. Raw inline HTML
 * reads as its text, never as markup.
 */
object MarkdownInline {
    private val LINK = Regex("\\[((?:\\\\.|[^\\[\\]\\\\]|\\[(?:\\\\.|[^\\[\\]\\\\])*])*)]\\(\\s*<?([^\\s)>]*)>?(?:\\s+\"[^\"]*\")?\\s*\\)")
    private val IMAGE = Regex("!\\[((?:\\\\.|[^\\[\\]\\\\])*)]\\(\\s*<?([^\\s)>]*)>?(?:\\s+\"[^\"]*\")?\\s*\\)")
    private val AUTOLINK = Regex("<((?:https?://|mailto:)[^\\s<>]+)>")
    private val BARE_URL = Regex("https?://[^\\s<]+")
    private val ENTITY = Regex("&(#\\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z]{2,8});")
    private val ENTITIES = mapOf(
        "amp" to "&", "lt" to "<", "gt" to ">", "quot" to "\"", "apos" to "'", "nbsp" to " ",
        "copy" to "©", "reg" to "®", "trade" to "™", "hellip" to "…", "mdash" to "—",
        "ndash" to "–", "euro" to "€", "laquo" to "«", "raquo" to "»",
    )
    private const val PUNCT = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"

    fun parse(text: String): List<MdInline> {
        val out = ArrayList<MdInline>()
        parseInto(text, 0, null, out)
        return merge(out)
    }

    fun isSafeHref(href: String): Boolean {
        val h = href.lowercase()
        return h.startsWith("https://") || h.startsWith("http://") || h.startsWith("mailto:")
    }

    /** The plain text a reader sees (search, accessibility, a copied paragraph). */
    fun plainText(text: String, pageTitle: (String) -> String?, pageFallback: String, fileLabel: String): String =
        parse(text).joinToString("") {
            when (it) {
                is MdInline.Text -> it.text
                is MdInline.Mention -> InlineTokens.chipText(it.ref, it.label)
                is MdInline.PageLink -> pageTitle(it.id) ?: pageFallback
                is MdInline.FileRef -> fileLabel
                is MdInline.RemoteImage -> it.alt
                MdInline.LineBreak -> "\n"
            }
        }

    private fun parseInto(s: String, marks: Int, href: String?, out: MutableList<MdInline>) {
        val buf = StringBuilder()
        fun flush() {
            if (buf.isNotEmpty()) out += MdInline.Text(buf.toString(), marks, href)
            buf.clear()
        }
        var i = 0
        while (i < s.length) {
            val c = s[i]
            // Escapes and hard breaks.
            if (c == '\\' && i + 1 < s.length) {
                val n = s[i + 1]
                if (n == '\n') {
                    flush(); out += MdInline.LineBreak; i += 2; continue
                }
                if (n in PUNCT) {
                    buf.append(n); i += 2; continue
                }
            }
            if (c == '\n' || (c == '\r' && i + 1 < s.length && s[i + 1] == '\n')) {
                val hard = buf.endsWith("  ")
                if (hard) {
                    while (buf.endsWith(" ")) buf.setLength(buf.length - 1)
                    flush(); out += MdInline.LineBreak
                } else {
                    while (buf.endsWith(" ")) buf.setLength(buf.length - 1)
                    buf.append(' ')
                }
                i += if (c == '\r') 2 else 1
                while (i < s.length && s[i] == ' ') i++
                continue
            }
            if (c == '`') {
                var j = i
                while (j < s.length && s[j] == '`') j++
                val len = j - i
                val close = findRun(s, j, len)
                if (close >= 0) {
                    flush()
                    var code = s.substring(j, close).replace('\n', ' ')
                    if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.isNotBlank()) code = code.substring(1, code.length - 1)
                    out += MdInline.Text(code, marks or MdInline.CODE, href)
                    i = close + len
                    continue
                }
                buf.append(s, i, j); i = j; continue
            }
            if (c == '@' || c == '[' || c == '!') {
                val token = InlineTokens.tokenAt(s, i)
                if (token != null && (token.kind != TokenKind.PAGE_LINK || !(i > 0 && s[i - 1] == '!'))) {
                    flush()
                    out += when (token.kind) {
                        TokenKind.MENTION -> MdInline.Mention(token.label, token.ref)
                        TokenKind.PAGE_LINK -> MdInline.PageLink(token.ref)
                        TokenKind.FILE -> MdInline.FileRef(token.ref)
                    }
                    i = token.end
                    continue
                }
            }
            if (c == '!' && i + 1 < s.length && s[i + 1] == '[') {
                val m = IMAGE.matchAt(s, i)
                if (m != null) {
                    flush(); out += MdInline.RemoteImage(InlineTokens.unescape(m.groupValues[1])); i = m.range.last + 1; continue
                }
            }
            if (c == '[') {
                val m = LINK.matchAt(s, i)
                if (m != null) {
                    flush()
                    val url = m.groupValues[2]
                    val label = m.groupValues[1]
                    when {
                        InlineTokens.isMentionRef(url) -> out += MdInline.Mention(InlineTokens.unescape(label), url)
                        href == null && isSafeHref(url) -> parseInto(label, marks, url, out)
                        else -> parseInto(label, marks, href, out)
                    }
                    i = m.range.last + 1
                    continue
                }
            }
            if (c == '<') {
                val m = AUTOLINK.matchAt(s, i)
                if (m != null) {
                    flush(); out += MdInline.Text(m.groupValues[1], marks, href ?: m.groupValues[1]); i = m.range.last + 1; continue
                }
            }
            if (c == 'h' && href == null && (i == 0 || !s[i - 1].isLetterOrDigit())) {
                val m = BARE_URL.matchAt(s, i)
                if (m != null) {
                    val url = m.value.trimEnd('.', ',', ';', ':', '!', '?', ')', '\'', '"')
                    flush(); out += MdInline.Text(url, marks, url); i += url.length; continue
                }
            }
            if (c == '&') {
                val m = ENTITY.matchAt(s, i)
                val decoded = m?.let { entity(it.groupValues[1]) }
                if (m != null && decoded != null) {
                    buf.append(decoded); i = m.range.last + 1; continue
                }
            }
            val delim = delimiterAt(s, i)
            if (delim != null) {
                val (mark, len) = delim
                val close = closing(s, i + len, s.substring(i, i + len))
                if (close >= 0) {
                    flush()
                    parseInto(s.substring(i + len, close), marks or mark, href, out)
                    i = close + len
                    continue
                }
            }
            buf.append(c)
            i++
        }
        flush()
    }

    /** The emphasis delimiter opening at [i]: its mark and its length. */
    private fun delimiterAt(s: String, i: Int): Pair<Int, Int>? {
        val c = s[i]
        val next = s.getOrNull(i + 1)
        fun opens(len: Int): Boolean {
            val after = s.getOrNull(i + len) ?: return false
            return !after.isWhitespace()
        }
        return when {
            c == '*' && next == '*' && opens(2) -> MdInline.BOLD to 2
            c == '_' && next == '_' && opens(2) && !leftIsWord(s, i) -> MdInline.BOLD to 2
            c == '~' && next == '~' && opens(2) -> MdInline.STRIKE to 2
            c == '+' && next == '+' && opens(2) -> MdInline.UNDERLINE to 2
            c == '*' && opens(1) -> MdInline.ITALIC to 1
            c == '_' && opens(1) && !leftIsWord(s, i) -> MdInline.ITALIC to 1
            else -> null
        }
    }

    private fun leftIsWord(s: String, i: Int): Boolean = i > 0 && s[i - 1].isLetterOrDigit()

    /** Where [delim] closes after [from]: not after a space, `_` not before a letter, not inside a code span. */
    private fun closing(s: String, from: Int, delim: String): Int {
        var j = from
        while (j <= s.length - delim.length) {
            val ch = s[j]
            if (ch == '\\') {
                j += 2; continue
            }
            if (ch == '`') {
                var k = j
                while (k < s.length && s[k] == '`') k++
                val close = findRun(s, k, k - j)
                j = if (close >= 0) close + (k - j) else k
                continue
            }
            if (s.startsWith(delim, j) && j > from && !s[j - 1].isWhitespace()) {
                val after = s.getOrNull(j + delim.length)
                // `**` is not closed by the first half of a `***` run's tail, nor `*` by `**`.
                val longer = delim.length == 1 && after == delim[0]
                val wordAfter = delim[0] == '_' && after != null && after.isLetterOrDigit()
                if (!longer && !wordAfter) return j
                if (longer) {
                    j += 2; continue
                }
            }
            j++
        }
        return -1
    }

    /** The start of the next run of exactly [len] backticks from [from], or -1. */
    private fun findRun(s: String, from: Int, len: Int): Int {
        var j = from
        while (j < s.length) {
            if (s[j] != '`') {
                j++; continue
            }
            var k = j
            while (k < s.length && s[k] == '`') k++
            if (k - j == len) return j
            j = k
        }
        return -1
    }

    private fun entity(name: String): String? {
        if (name.startsWith("#")) {
            val code = if (name.length > 1 && (name[1] == 'x' || name[1] == 'X')) name.substring(2).toIntOrNull(16) else name.substring(1).toIntOrNull()
            if (code == null || code == 0 || code > 0x10FFFF) return null
            return if (code < 0x10000) code.toChar().toString() else {
                val v = code - 0x10000
                charArrayOf((0xD800 + (v shr 10)).toChar(), (0xDC00 + (v and 0x3FF)).toChar()).concatToString()
            }
        }
        return ENTITIES[name]
    }

    /** Adjacent text runs with the same marks and link, joined. */
    private fun merge(runs: List<MdInline>): List<MdInline> {
        val out = ArrayList<MdInline>()
        for (r in runs) {
            val last = out.lastOrNull()
            if (r is MdInline.Text && last is MdInline.Text && last.marks == r.marks && last.href == r.href) {
                out[out.size - 1] = MdInline.Text(last.text + r.text, r.marks, r.href)
            } else {
                out += r
            }
        }
        return out
    }
}
