// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shared

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import sh.liaison.core.markdown.BlockKind
import sh.liaison.core.markdown.EditorBlock
import sh.liaison.core.markdown.InlineTokens
import sh.liaison.core.markdown.MarkdownDocument
import sh.liaison.core.markdown.MarkdownInline
import sh.liaison.core.markdown.MdInline
import sh.liaison.core.markdown.MdSegment
import sh.liaison.core.markdown.TokenKind
import sh.liaison.mobile.R

/**
 * What a page body's tokens resolve to and open, from the host surface: a page's title as
 * THIS reader may see it (null: "Page you cannot open", no title, nothing to tap), and what
 * a tap on a mention, a page link, a web link or an embedded file does.
 */
class MarkdownLinks(
    val pageTitle: (String) -> String? = { null },
    val onOpenPage: (String) -> Unit = {},
    val onOpenMention: (String) -> Unit = {},
    val onOpenLink: (String) -> Unit = {},
    val onOpenFile: (String) -> Unit = {},
)

/** The chip labels the tokens fall back to (web `PageLinkLabels`, `kernel.editor.fileToken`). */
class MarkdownLabels(val pageUnavailable: String, val file: String, val remoteImage: String)

@Composable
fun markdownLabels(): MarkdownLabels = MarkdownLabels(
    pageUnavailable = stringResource(R.string.kernel_editor_pageUnavailable),
    file = stringResource(R.string.kernel_editor_fileToken),
    remoteImage = stringResource(R.string.kernel_editor_remoteImage),
)

/**
 * A page body read (web `MarkdownContent` / the document reader): headings, paragraphs,
 * lists with tickable boxes ([onToggleTask]: the host saves the edit), quotes, callouts,
 * code, tables, rules. Raw HTML is shown as its text, never as markup; a web image is never
 * loaded. [file] draws an embedded file (an image thumb, a card); null: a chip.
 */
@Composable
fun MarkdownView(
    markdown: String,
    links: MarkdownLinks,
    modifier: Modifier = Modifier,
    onToggleTask: ((MarkdownDocument, Long, Int) -> Unit)? = null,
    file: (@Composable (String) -> Unit)? = null,
) {
    val doc = remember(markdown) { MarkdownDocument.open(markdown) }
    val labels = markdownLabels()
    Column(modifier.fillMaxWidth().testTag(SharedTags.MARKDOWN), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        for (b in doc.visibleBlocks) {
            ReadBlock(b, links, labels, file, onToggle = onToggleTask?.let { t -> { index: Int -> t(doc, b.id, index) } })
        }
    }
}

/** One block as a reader sees it (also the locked blocks of the editor). */
@Composable
internal fun ReadBlock(b: EditorBlock, links: MarkdownLinks, labels: MarkdownLabels, file: (@Composable (String) -> Unit)?, onToggle: ((Int) -> Unit)?) {
    val body = MaterialTheme.typography.bodyLarge
    when (b.kind) {
        BlockKind.HEADING, BlockKind.SETEXT_HEADING -> {
            val text = b.segments!!.first().text.replace('\n', ' ').trimEnd('#', ' ')
            MdText(
                inline(text, links, labels),
                links,
                style = headingStyle(b.headingLevel ?: 1),
                modifier = Modifier.fillMaxWidth().semantics { heading() }.testTag(SharedTags.block(b.id)),
            )
        }
        BlockKind.PARAGRAPH -> MdText(inline(b.segments!!.first().text, links, labels), links, style = body, modifier = Modifier.fillMaxWidth().testTag(SharedTags.block(b.id)))
        BlockKind.LIST -> Column(Modifier.fillMaxWidth().testTag(SharedTags.block(b.id)), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            b.segments!!.forEachIndexed { i, seg -> ListLine(b, i, seg, links, labels, onToggle) }
        }
        BlockKind.QUOTE, BlockKind.CALLOUT -> {
            val callout = b.kind == BlockKind.CALLOUT
            val lines = b.segments!!.filterNot { it.fixed }.joinToString("\n") { it.text }
            Row(
                Modifier.fillMaxWidth().height(IntrinsicSize.Min)
                    .then(if (callout) Modifier.background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(10.dp)) else Modifier)
                    .testTag(SharedTags.block(b.id)),
            ) {
                Box(Modifier.width(if (callout) 0.dp else 3.dp).fillMaxHeight().background(MaterialTheme.colorScheme.outlineVariant))
                MdText(
                    inline(lines, links, labels),
                    links,
                    style = body,
                    color = if (callout) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = if (callout) 10.dp else 2.dp),
                )
            }
        }
        BlockKind.CODE -> Mono(b.segments!![1].text, b.id)
        BlockKind.RULE -> HorizontalDivider(Modifier.padding(vertical = 6.dp).testTag(SharedTags.block(b.id)))
        BlockKind.TABLE -> TableBlock(b, links, labels)
        BlockKind.FILE -> Column(Modifier.fillMaxWidth().testTag(SharedTags.block(b.id)), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val tokens = InlineTokens.find(b.source).filter { it.kind == TokenKind.FILE }
            // The text around the files, if any, reads as a paragraph after them.
            val rest = tokens.foldRight(b.source) { t, acc -> acc.removeRange(t.start, t.end) }.trim()
            val ids = tokens.map { it.ref }
            for (id in ids) if (file != null) file(id) else MdText(inline(InlineTokens.fileToken(id), links, labels), links, style = body)
            if (rest.isNotBlank()) MdText(inline(rest, links, labels), links, style = body)
        }
        BlockKind.HTML, BlockKind.DEFINITION, BlockKind.UNSUPPORTED -> Mono(b.source.trimEnd('\n', '\r'), b.id, muted = true)
        BlockKind.BLANK -> Unit
    }
}

@Composable
private fun ListLine(b: EditorBlock, i: Int, seg: MdSegment, links: MarkdownLinks, labels: MarkdownLabels, onToggle: ((Int) -> Unit)?) {
    val marker = seg.listMarker
    Row(Modifier.fillMaxWidth().padding(start = (seg.depth * 16).dp), verticalAlignment = Alignment.Top) {
        when {
            seg.isTaskItem -> {
                val label = if (seg.text.isBlank()) stringResource(R.string.kernel_editor_checkboxEmpty) else stringResource(R.string.kernel_editor_checkboxLabel, MarkdownInline.plainText(seg.text, links.pageTitle, labels.pageUnavailable, labels.file))
                Checkbox(
                    checked = seg.isChecked,
                    onCheckedChange = onToggle?.let { t -> { _: Boolean -> t(i) } },
                    modifier = Modifier.padding(end = 4.dp).testTag(SharedTags.task(b.id, i)).semantics { contentDescription = label },
                )
            }
            marker == null -> Box(Modifier.width(20.dp))
            marker[0].isDigit() -> Text(marker, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.widthIn(min = 24.dp).padding(end = 6.dp))
            else -> Text("•", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.width(20.dp)) // native-i18n-ignore: list bullet glyph
        }
        MdText(
            inline(seg.text, links, labels),
            links,
            style = MaterialTheme.typography.bodyLarge.let { if (seg.isChecked) it.copy(color = MaterialTheme.colorScheme.onSurfaceVariant) else it },
            modifier = Modifier.weight(1f).padding(top = if (seg.isTaskItem) 12.dp else 0.dp),
        )
    }
}

@Composable
private fun Mono(text: String, id: Long, muted: Boolean = false) {
    Surface(shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth().testTag(SharedTags.block(id))) {
        Text(
            text,
            style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
            color = if (muted) MaterialTheme.colorScheme.onSurfaceVariant else Color.Unspecified,
            modifier = Modifier.horizontalScroll(rememberScrollState()).padding(12.dp),
            softWrap = false,
        )
    }
}

/** A GFM table, drawn read-only, first column first, scrolling sideways (its text edits in source mode). */
@Composable
private fun TableBlock(b: EditorBlock, links: MarkdownLinks, labels: MarkdownLabels) {
    val rows = remember(b.source) {
        b.source.lines().filter { it.isNotBlank() }.mapIndexedNotNull { i, line -> if (i == 1) null else cells(line) }
    }
    Surface(shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.surfaceContainerLow, modifier = Modifier.fillMaxWidth().testTag(SharedTags.block(b.id))) {
        Column(Modifier.horizontalScroll(rememberScrollState()).padding(4.dp)) {
            rows.forEachIndexed { r, cells ->
                Row {
                    for (c in cells) {
                        MdText(
                            inline(c, links, labels),
                            links,
                            style = MaterialTheme.typography.bodyMedium.let { if (r == 0) it.copy(fontWeight = FontWeight.SemiBold) else it },
                            modifier = Modifier.widthIn(min = 72.dp, max = 220.dp).padding(horizontal = 10.dp, vertical = 8.dp),
                        )
                    }
                }
                if (r == 0) HorizontalDivider()
            }
        }
    }
}

/** A table row's cells: split on unescaped pipes, the outer pipes dropped. */
internal fun cells(line: String): List<String> {
    val out = ArrayList<String>()
    val cur = StringBuilder()
    var i = 0
    val t = line.trim()
    while (i < t.length) {
        val c = t[i]
        if (c == '\\' && i + 1 < t.length && t[i + 1] == '|') {
            cur.append('|')
            i += 2
            continue
        }
        if (c == '|') {
            out += cur.toString().trim()
            cur.clear()
        } else {
            cur.append(c)
        }
        i++
    }
    out += cur.toString().trim()
    if (t.startsWith("|")) out.removeAt(0)
    if (t.endsWith("|") && out.isNotEmpty()) out.removeAt(out.size - 1)
    return out
}

@Composable
private fun headingStyle(level: Int): TextStyle = when (level) {
    1 -> MaterialTheme.typography.headlineSmall
    2 -> MaterialTheme.typography.titleLarge
    3 -> MaterialTheme.typography.titleMedium
    else -> MaterialTheme.typography.titleSmall
}

/** The chip style of tokens: a soft container, never an alarm colour. */
@Composable
internal fun chipStyle(): SpanStyle = SpanStyle(
    color = MaterialTheme.colorScheme.onSecondaryContainer,
    background = MaterialTheme.colorScheme.secondaryContainer,
    fontWeight = FontWeight.Medium,
)

private const val TAP = "md.tap"

/** Marks [content] as a tappable `kind:payload` (a link, a mention, a page, a file). */
private fun AnnotatedString.Builder.tap(kind: String, payload: String, content: AnnotatedString.Builder.() -> Unit) {
    pushStringAnnotation(TAP, "$kind:$payload")
    content()
    pop()
}

/** What tapping a `kind:payload` mark does. */
private fun open(mark: String, links: MarkdownLinks) {
    val payload = mark.substringAfter(':')
    when (mark.substringBefore(':')) {
        "link" -> links.onOpenLink(payload)
        "mention" -> links.onOpenMention(payload)
        "page" -> links.onOpenPage(payload)
        "file" -> links.onOpenFile(payload)
    }
}

/**
 * Text whose links, mentions, page links and files open on a tap. TalkBack reaches each of
 * them as a custom action named by its text (the text itself stays one reading node).
 */
@Composable
internal fun MdText(text: AnnotatedString, links: MarkdownLinks, modifier: Modifier = Modifier, style: TextStyle = MaterialTheme.typography.bodyLarge, color: Color = Color.Unspecified) {
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    val marks = remember(text) { text.getStringAnnotations(TAP, 0, text.length) }
    val tapModifier = if (marks.isEmpty()) {
        Modifier
    } else {
        Modifier
            .pointerInput(text, links) {
                detectTapGestures { pos ->
                    val at = layout?.getOffsetForPosition(pos) ?: return@detectTapGestures
                    text.getStringAnnotations(TAP, at, at).firstOrNull()?.let { open(it.item, links) }
                }
            }
            .semantics {
                customActions = marks.map { m -> CustomAccessibilityAction(text.text.substring(m.start, m.end)) { open(m.item, links); true } }
            }
    }
    Text(text, style = style, color = color, onTextLayout = { layout = it }, modifier = modifier.then(tapModifier))
}

/** A block's inline markdown as styled text, links and chips that call [links]. */
@Composable
internal fun inline(text: String, links: MarkdownLinks, labels: MarkdownLabels): AnnotatedString {
    val chip = chipStyle()
    val linkColor = MaterialTheme.colorScheme.primary
    val code = MaterialTheme.colorScheme.surfaceContainerHighest
    return remember(text, links, labels, chip, linkColor, code) {
        buildAnnotatedString {
            for (run in MarkdownInline.parse(text)) {
                when (run) {
                    is MdInline.Text -> {
                        val style = SpanStyle(
                            fontWeight = if (run.marks and MdInline.BOLD != 0) FontWeight.Bold else null,
                            fontStyle = if (run.marks and MdInline.ITALIC != 0) FontStyle.Italic else null,
                            fontFamily = if (run.marks and MdInline.CODE != 0) FontFamily.Monospace else null,
                            background = if (run.marks and MdInline.CODE != 0) code else Color.Unspecified,
                            textDecoration = TextDecoration.combine(
                                listOfNotNull(
                                    if (run.marks and MdInline.STRIKE != 0) TextDecoration.LineThrough else null,
                                    if (run.marks and MdInline.UNDERLINE != 0 || run.href != null) TextDecoration.Underline else null,
                                ),
                            ),
                            color = if (run.href != null) linkColor else Color.Unspecified,
                        )
                        val href = run.href
                        if (href != null) tap("link", href) { withStyle(style) { append(run.text) } } else withStyle(style) { append(run.text) }
                    }
                    is MdInline.Mention -> tap("mention", run.ref) { withStyle(chip) { append(InlineTokens.chipText(run.ref, run.label)) } }
                    is MdInline.PageLink -> {
                        val title = links.pageTitle(run.id)
                        if (title != null) {
                            tap("page", run.id) { withStyle(chip) { append(title) } }
                        } else {
                            withStyle(chip.copy(fontStyle = FontStyle.Italic)) { append(labels.pageUnavailable) }
                        }
                    }
                    is MdInline.FileRef -> tap("file", run.id) { withStyle(chip) { append(labels.file) } }
                    is MdInline.RemoteImage -> withStyle(SpanStyle(fontStyle = FontStyle.Italic, color = linkColor.copy(alpha = 0.7f))) { append(labels.remoteImage) }
                    MdInline.LineBreak -> append("\n")
                }
            }
        }
    }
}
