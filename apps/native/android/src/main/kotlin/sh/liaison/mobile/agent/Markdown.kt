// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp

/** One block of an agent's Markdown answer. */
internal sealed interface MdBlock {
    data class Paragraph(val text: String) : MdBlock

    data class Heading(val level: Int, val text: String) : MdBlock

    data class Bullet(val marker: String, val text: String) : MdBlock

    data class Code(val text: String) : MdBlock

    data class Quote(val text: String) : MdBlock
}

/**
 * A small Markdown reader for agent answers, safe on a stream: an unclosed fence or
 * emphasis mid-stream renders as text until its end arrives. Links open only an https
 * address (charter: never a scheme the app does not trust); everything else is text.
 */
internal object Md {
    private val heading = Regex("^(#{1,6})\\s+(.*)$")
    private val bullet = Regex("^\\s*([-*+]|\\d+[.)])\\s+(.*)$")

    fun blocks(source: String): List<MdBlock> {
        val out = mutableListOf<MdBlock>()
        val para = StringBuilder()
        fun flush() {
            if (para.isNotBlank()) out += MdBlock.Paragraph(para.toString().trim())
            para.clear()
        }
        val lines = source.replace("\r\n", "\n").split('\n')
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            if (line.trimStart().startsWith("```")) {
                flush()
                val code = StringBuilder()
                i++
                while (i < lines.size && !lines[i].trimStart().startsWith("```")) {
                    if (code.isNotEmpty()) code.append('\n')
                    code.append(lines[i])
                    i++
                }
                out += MdBlock.Code(code.toString())
                i++
                continue
            }
            val h = heading.matchEntire(line)
            val b = bullet.matchEntire(line)
            when {
                line.isBlank() -> flush()
                h != null -> {
                    flush()
                    out += MdBlock.Heading(h.groupValues[1].length, h.groupValues[2])
                }
                b != null -> {
                    flush()
                    val m = b.groupValues[1]
                    out += MdBlock.Bullet(if (m[0].isDigit()) m else "•", b.groupValues[2])
                }
                line.startsWith(">") -> {
                    flush()
                    out += MdBlock.Quote(line.removePrefix(">").trim())
                }
                else -> {
                    if (para.isNotEmpty()) para.append('\n')
                    para.append(line)
                }
            }
            i++
        }
        flush()
        return out
    }

    /**
     * Inline spans: **bold**, *italic* / _italic_, `code`, [label](https://...). One pass by
     * index (never a copy of the rest per character): a long answer costs its length.
     */
    fun inline(text: String, codeBackground: Color, linkColor: Color): AnnotatedString = buildAnnotatedString {
        var i = 0
        val n = text.length
        while (i < n) {
            val c = text[i]
            when {
                text.startsWith("**", i) && text.indexOf("**", i + 2) > i + 2 -> {
                    val end = text.indexOf("**", i + 2)
                    withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(text, i + 2, end) }
                    i = end + 2
                }
                c == '`' && text.indexOf('`', i + 1) > i + 1 -> {
                    val end = text.indexOf('`', i + 1)
                    withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = codeBackground)) { append(text, i + 1, end) }
                    i = end + 1
                }
                (c == '*' || c == '_') && n - i > 2 && !text[i + 1].isWhitespace() && text.indexOf(c, i + 1) > i + 1 -> {
                    val end = text.indexOf(c, i + 1)
                    withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(text, i + 1, end) }
                    i = end + 1
                }
                c == '[' -> {
                    val close = text.indexOf("](", i)
                    val paren = if (close > i) text.indexOf(')', close) else -1
                    if (close > i && paren > close) {
                        val label = text.substring(i + 1, close)
                        val url = text.substring(close + 2, paren).trim()
                        if (url.startsWith("https://")) {
                            withLink(LinkAnnotation.Url(url, TextLinkStyles(SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline)))) { append(label) }
                        } else {
                            append(label)
                        }
                        i = paren + 1
                    } else {
                        append('[')
                        i++
                    }
                }
                else -> {
                    // Plain text up to the next character that may open a span, in one append.
                    var j = i + 1
                    while (j < n && text[j] !in SPAN_OPENERS) j++
                    append(text, i, j)
                    i = j
                }
            }
        }
    }

    private val SPAN_OPENERS = charArrayOf('*', '`', '_', '[')
}

/**
 * The blocks of a growing answer, parsed incrementally: everything before the last paragraph
 * break outside a code fence is closed and kept as parsed; each new delta re-reads only the
 * open tail. A text that does not extend the previous one is parsed afresh.
 */
internal class IncrementalMarkdown {
    private var closedText = ""
    private var closedBlocks: List<MdBlock> = emptyList()

    /** How many characters the last [update] parsed (tests). */
    var lastParsed: Int = 0
        private set

    fun update(text: String): List<MdBlock> {
        if (!text.startsWith(closedText)) {
            closedText = ""
            closedBlocks = emptyList()
        }
        val cut = closedEnd(text)
        if (cut > closedText.length) {
            val newlyClosed = text.substring(closedText.length, cut)
            lastParsed = newlyClosed.length
            closedBlocks = closedBlocks + Md.blocks(newlyClosed)
            closedText = text.substring(0, cut)
        } else {
            lastParsed = 0
        }
        val tail = text.substring(closedText.length)
        lastParsed += tail.length
        return closedBlocks + Md.blocks(tail)
    }

    /** The end of the last "\n\n" after which no code fence is open (0: none). */
    private fun closedEnd(text: String): Int {
        var from = closedText.length
        var open = fenceOpen(closedText)
        var lastCut = closedText.length
        while (true) {
            val brk = text.indexOf("\n\n", from)
            if (brk < 0) return lastCut
            open = open xor (countFences(text, from, brk) % 2 == 1)
            if (!open) lastCut = brk + 2
            from = brk + 2
        }
    }

    private fun fenceOpen(t: String): Boolean = countFences(t, 0, t.length) % 2 == 1

    private fun countFences(t: String, from: Int, to: Int): Int {
        var count = 0
        var i = t.indexOf("```", from)
        while (i in from until to) {
            // A fence opens a line.
            if (i == 0 || t[i - 1] == '\n' || t.substring(t.lastIndexOf('\n', i - 1) + 1, i).isBlank()) count++
            i = t.indexOf("```", i + 3)
        }
        return count
    }
}

/** An agent's answer as Markdown, re-read as its text grows. */
@Composable
fun MarkdownText(text: String, modifier: Modifier = Modifier) {
    val parser = remember { IncrementalMarkdown() }
    val blocks = remember(text) { parser.update(text) }
    val codeBg = MaterialTheme.colorScheme.surfaceContainer
    val link = MaterialTheme.colorScheme.primary
    Column(modifier) {
        blocks.forEachIndexed { i, b ->
            // 8 between the items of one list, 12 between paragraphs and other blocks.
            if (i > 0) Spacer(Modifier.height(if (b is MdBlock.Bullet && blocks[i - 1] is MdBlock.Bullet) 8.dp else 12.dp))
            when (b) {
                is MdBlock.Paragraph -> Text(Md.inline(b.text, codeBg, link), style = MaterialTheme.typography.bodyLarge)
                is MdBlock.Heading -> Text(
                    Md.inline(b.text, codeBg, link),
                    style = if (b.level <= 2) MaterialTheme.typography.titleMedium else MaterialTheme.typography.titleSmall,
                    modifier = Modifier.semantics { heading() },
                )
                is MdBlock.Bullet -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(b.marker, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.width(20.dp))
                    Text(Md.inline(b.text, codeBg, link), style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                }
                is MdBlock.Code -> Mono(b.text)
                is MdBlock.Quote -> Text(
                    Md.inline(b.text, codeBg, link),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainerLow, MaterialTheme.shapes.small).padding(8.dp),
                )
            }
        }
    }
}
