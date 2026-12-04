// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.markdown

/**
 * One editable piece of a block: the structure before it ([prefix]: `## `, `- [ ] `,
 * `   1. `, `> `), the inline text the person edits ([text], lines joined with `\n`), and
 * what closes it ([suffix]: its line ending). A [fixed] piece (a fence line, a setext
 * underline, a callout's `> [!NOTE]`) is kept and never offered for editing.
 */
data class MdSegment(val prefix: String, val text: String, val suffix: String, val fixed: Boolean = false) {
    val isTaskItem: Boolean get() = TASK.containsMatchIn(prefix)
    val isChecked: Boolean get() = TASK.find(prefix)?.groupValues?.get(1)?.let { it == "x" || it == "X" } == true

    /** The list marker (`-`, `*`, `1.`), null for a piece that is not a list item. */
    val listMarker: String? get() = MarkdownBlocks.LIST_ITEM.find(prefix)?.groupValues?.get(2)

    /** Nesting depth of a list item, from its indentation (two columns a level). */
    val depth: Int get() = MarkdownBlocks.indentOf(prefix) / 2

    internal companion object {
        val TASK = Regex("\\[([ xX])] $")
    }
}

/**
 * A block of a page as the editor holds it: the source it was read from ([source]), and,
 * for a block the editor can change, its pieces ([segments]; null for a block kept as it
 * is: a table, raw HTML, an embedded file, a definition). [edited] turns on at the first
 * change; until then the block is written back as [source], byte for byte.
 */
data class EditorBlock(
    val id: Long,
    val kind: BlockKind,
    val source: String,
    val segments: List<MdSegment>?,
    val edited: Boolean = false,
    /** The line ending this block writes when edited (`\r\n` when it was read with them). */
    val newline: String = "\n",
) {
    val locked: Boolean get() = segments == null

    /** A paragraph the person emptied or added and left empty: it writes nothing. */
    val isEmptyParagraph: Boolean get() = kind == BlockKind.PARAGRAPH && edited && segments.orEmpty().all { it.text.isBlank() }
    val headingLevel: Int? get() = MdBlock(kind, MarkdownBlocks.lines(source)).headingLevel
    val calloutType: String? get() = MdBlock(kind, MarkdownBlocks.lines(source)).calloutType

    /** The markdown this block writes: its source until edited, else its pieces. */
    fun markdown(): String {
        val segs = segments
        if (!edited || segs == null) return source
        if (kind == BlockKind.CODE && segs.size == 3) {
            val (open, body, close) = segs
            val bodyText = if (body.text.isEmpty()) "" else body.text.replace("\n", newline) + newline
            return open.prefix + open.suffix + bodyText + close.prefix + close.suffix
        }
        return segs.joinToString("") { it.prefix + it.text.replace("\n", newline) + it.suffix }
    }
}

/** Where the caret goes after an edit: a block's piece and an offset in its text. */
data class EditorFocus(val blockId: Long, val segment: Int, val caret: Int)

/**
 * A page body as the native editor edits it (S10, plan risk "Editor on phone"): its
 * blocks, each tied to its source. An untouched page writes back the stored text byte
 * for byte ([markdown] == the text it was opened with); an edit rewrites only the pieces
 * of the block it touched. Immutable: every edit answers a new document (Compose state
 * and SwiftUI value semantics).
 *
 * [opensInSource]: the body holds source the editor cannot tie to its blocks
 * ([BlockKind.UNSUPPORTED]); the page opens in source mode (the whole text, as written),
 * as the web's `PageTextEditor` does when its editor cannot write a body back.
 */
class MarkdownDocument private constructor(
    val blocks: List<EditorBlock>,
    private val nextId: Long,
    /** The text it was opened with. */
    val original: String,
) {
    val opensInSource: Boolean get() = blocks.any { it.kind == BlockKind.UNSUPPORTED }

    /** Nothing changed since it was opened. */
    val untouched: Boolean get() = markdown() == original

    /** The page's markdown: untouched blocks as read, edited ones from their pieces. */
    fun markdown(): String {
        // A paragraph emptied or added and left empty writes nothing, nor the blank line around it.
        val kept = ArrayList<EditorBlock>()
        for (b in blocks) {
            if (b.isEmptyParagraph) continue
            if (b.kind == BlockKind.BLANK && kept.lastOrNull()?.kind == BlockKind.BLANK) continue
            kept += b
        }
        if (kept.firstOrNull()?.kind == BlockKind.BLANK && blocks.first().kind != BlockKind.BLANK) kept.removeAt(0)
        if (kept.lastOrNull()?.kind == BlockKind.BLANK && blocks.last().kind != BlockKind.BLANK) kept.removeAt(kept.size - 1)
        val sb = StringBuilder()
        kept.forEachIndexed { k, b ->
            val md = b.markdown()
            // A block added after one that ended the text without a newline starts on its own line.
            if (k > 0 && sb.isNotEmpty() && !sb.endsWith("\n") && md.isNotEmpty()) sb.append(kept[k - 1].newline)
            sb.append(md)
        }
        // The last block written ends as the text did (an edit at the end never adds a line end).
        if (kept.isNotEmpty() && kept.last() !== blocks.last() && !original.endsWith("\n") && sb.endsWith("\n")) {
            sb.setLength(sb.length - kept.last().newline.length.coerceAtMost(sb.length))
        }
        return sb.toString()
    }

    fun block(id: Long): EditorBlock? = blocks.firstOrNull { it.id == id }

    /** The blocks a reader sees (blank runs left out). */
    val visibleBlocks: List<EditorBlock> get() = blocks.filter { it.kind != BlockKind.BLANK }

    /**
     * The document an editor shows: an empty one (a new page) gets one empty paragraph to type
     * in, which writes nothing while it stays empty. Without it a new page had no place to type.
     */
    fun editable(): MarkdownDocument = if (visibleBlocks.isEmpty()) insertParagraphAfter(blocks.lastOrNull()?.id, "").first else this

    // ---- edits ------------------------------------------------------------------------

    /** Sets the text of piece [index] of block [id] (a no-op for a locked block or a fixed piece). */
    fun setText(id: Long, index: Int, text: String): MarkdownDocument = change(id) { b ->
        val segs = b.segments ?: return@change b
        val seg = segs.getOrNull(index) ?: return@change b
        if (seg.fixed || seg.text == text) return@change b
        b.copy(segments = segs.replace(index, seg.copy(text = text)), edited = true)
    }

    /** Ticks or unticks the task item at piece [index] (web: the box ticks in place). */
    fun toggleTask(id: Long, index: Int): MarkdownDocument = change(id) { b ->
        val segs = b.segments ?: return@change b
        val seg = segs.getOrNull(index)?.takeIf { it.isTaskItem } ?: return@change b
        val next = seg.prefix.replace(MdSegment.TASK, if (seg.isChecked) "[ ] " else "[x] ")
        b.copy(segments = segs.replace(index, seg.copy(prefix = next)), edited = true)
    }

    /**
     * A new list item after piece [index] (Enter in an item): same indentation and marker,
     * the next number for a numbered list, an unticked box for a task list. Answers the
     * document and the new piece's index.
     */
    fun insertItemAfter(id: Long, index: Int, text: String = ""): Pair<MarkdownDocument, Int> {
        var at = -1
        val doc = change(id) { b ->
            val segs = b.segments ?: return@change b
            val seg = segs.getOrNull(index) ?: return@change b
            val m = MarkdownBlocks.LIST_ITEM.find(seg.prefix) ?: return@change b
            val indent = m.groupValues[1]
            val marker = m.groupValues[2]
            val gap = m.groupValues[3].ifEmpty { " " }
            val nextMarker = if (marker[0].isDigit()) "${(marker.dropLast(1).toLongOrNull() ?: 0) + 1}${marker.last()}" else marker
            val box = if (seg.isTaskItem) "[ ] " else ""
            val nl = b.newline
            // The item it follows now ends its line, whatever it ended with before.
            val before = seg.copy(suffix = nl)
            val added = MdSegment("$indent$nextMarker$gap$box", text, seg.suffix)
            at = index + 1
            b.copy(segments = segs.replace(index, before).toMutableList().apply { add(index + 1, added) }, edited = true)
        }
        return doc to at
    }

    /** Removes piece [index] of a list (Backspace in an empty item); the block goes when it was the last. */
    fun removeItem(id: Long, index: Int): MarkdownDocument {
        val b = block(id) ?: return this
        val segs = b.segments ?: return this
        if (segs.size <= 1) return removeBlock(id)
        val removed = segs[index]
        val rest = segs.toMutableList().apply { removeAt(index) }
        // The new last piece ends as the removed last one did.
        if (index == segs.size - 1) rest[rest.size - 1] = rest.last().copy(suffix = removed.suffix)
        return change(id) { it.copy(segments = rest, edited = true) }
    }

    /** Removes block [id] and the blank line that set it apart. */
    fun removeBlock(id: Long): MarkdownDocument {
        val k = blocks.indexOfFirst { it.id == id }
        if (k < 0) return this
        val list = blocks.toMutableList()
        list.removeAt(k)
        when {
            k < list.size && list[k].kind == BlockKind.BLANK && (k == 0 || list[k - 1].kind == BlockKind.BLANK) -> list.removeAt(k)
            k == list.size && k > 0 && list[k - 1].kind == BlockKind.BLANK -> list.removeAt(k - 1)
            k > 0 && k < list.size && list[k - 1].kind == BlockKind.BLANK && list[k].kind == BlockKind.BLANK -> list.removeAt(k)
        }
        // The text ended with the removed block: the block now last ends where it did (web
        // `spliceMarkdown`: blocks deleted at the end leave no blank line behind).
        val removed = blocks[k].markdown()
        if (list.isNotEmpty() && list.drop(k).all { it.kind == BlockKind.BLANK } && !removed.endsWith("\n")) {
            while (list.isNotEmpty() && list.last().kind == BlockKind.BLANK) list.removeAt(list.size - 1)
            if (list.isNotEmpty()) list[list.size - 1] = trimEnd(list.last())
        }
        return MarkdownDocument(list, nextId, original)
    }

    /**
     * Inserts [markdown] (one or more blocks) after block [afterId] (null: at the start),
     * set apart by blank lines. Answers the document and the id of the first block added.
     */
    fun insertAfter(afterId: Long?, markdown: String): Pair<MarkdownDocument, Long> {
        var id = nextId
        val added = toBlocks(markdown.trimEnd('\n', '\r'), newlineOf(original)) { id++ }.map { it.copy(edited = false) }
        if (added.isEmpty()) return this to -1
        val k = if (afterId == null) -1 else blocks.indexOfFirst { it.id == afterId }
        val list = blocks.toMutableList()
        val nl = newlineOf(original)
        val insert = ArrayList<EditorBlock>()
        val prev = list.getOrNull(k)
        // One more line end makes the blank line ([markdown] ends a last block's line itself).
        if (prev != null && prev.kind != BlockKind.BLANK) insert += EditorBlock(id++, BlockKind.BLANK, nl, null, newline = nl)
        insert += added
        val next = list.getOrNull(k + 1)
        if (next != null && next.kind != BlockKind.BLANK) insert += EditorBlock(id++, BlockKind.BLANK, nl, null, newline = nl)
        // The last added block ends its line when something follows it.
        if (next != null) {
            val last = insert.indexOfLast { it.kind != BlockKind.BLANK }
            val lb = insert[last]
            if (!lb.source.endsWith("\n")) insert[last] = lb.copy(source = lb.source + nl, segments = lb.segments?.let { s -> s.replace(s.size - 1, s.last().copy(suffix = nl)) })
        }
        list.addAll(k + 1, insert)
        return MarkdownDocument(list, id, original) to added.first().id
    }

    /** A new, empty-or-[text] paragraph after block [afterId] (Enter at the end of a paragraph or heading). */
    fun insertParagraphAfter(afterId: Long?, text: String): Pair<MarkdownDocument, Long> {
        val nl = newlineOf(original)
        val k = if (afterId == null) -1 else blocks.indexOfFirst { it.id == afterId }
        var id = nextId
        val para = EditorBlock(id++, BlockKind.PARAGRAPH, text, listOf(MdSegment("", text, "")), edited = true, newline = nl)
        val list = blocks.toMutableList()
        val insert = ArrayList<EditorBlock>()
        val prev = list.getOrNull(k)
        if (prev != null && prev.kind != BlockKind.BLANK) insert += EditorBlock(id++, BlockKind.BLANK, nl, null, newline = nl)
        val next = list.getOrNull(k + 1)
        insert += if (next != null) para.copy(source = text + nl, segments = listOf(MdSegment("", text, nl))) else para
        if (next != null && next.kind != BlockKind.BLANK) insert += EditorBlock(id++, BlockKind.BLANK, nl, null, newline = nl)
        list.addAll(k + 1, insert)
        return MarkdownDocument(list, id, original) to para.id
    }

    /**
     * Enter at [caret] in piece [index] of block [id]: a list item or a quote line goes on
     * in a new item or line (an empty one ends the list or quote: a paragraph follows); a
     * paragraph or a heading goes on in a new paragraph. Answers null where Enter is a
     * line break of the text itself (a code block).
     */
    fun splitAt(id: Long, index: Int, caret: Int): Pair<MarkdownDocument, EditorFocus>? {
        val b = block(id) ?: return null
        val segs = b.segments ?: return null
        val seg = segs.getOrNull(index) ?: return null
        if (seg.fixed || b.kind == BlockKind.CODE) return null
        val at = caret.coerceIn(0, seg.text.length)
        val before = seg.text.substring(0, at)
        val after = seg.text.substring(at)
        return when (b.kind) {
            BlockKind.LIST, BlockKind.QUOTE, BlockKind.CALLOUT -> {
                if (seg.text.isBlank()) {
                    val cut = if (segs.count { !it.fixed } <= 1 && b.kind != BlockKind.CALLOUT) removeBlockKeepingPlace(id) else removeItem(id, index) to id
                    val (doc, anchor) = cut
                    val (withPara, pid) = doc.insertParagraphAfter(anchor, "")
                    withPara to EditorFocus(pid, 0, 0)
                } else {
                    val withBefore = setText(id, index, before)
                    if (b.kind == BlockKind.LIST) {
                        val (doc, k) = withBefore.insertItemAfter(id, index, after)
                        doc to EditorFocus(id, k, 0)
                    } else {
                        val doc = withBefore.change(id) { blk ->
                            val segs = blk.segments!!
                            val cur = segs[index]
                            val added = MdSegment(QUOTE_PREFIX.find(cur.prefix)?.value ?: "> ", after, cur.suffix)
                            blk.copy(segments = segs.replace(index, cur.copy(suffix = blk.newline)).toMutableList().apply { add(index + 1, added) }, edited = true)
                        }
                        doc to EditorFocus(id, index + 1, 0)
                    }
                }
            }
            else -> {
                val (doc, pid) = setText(id, index, before).insertParagraphAfter(id, after)
                doc to EditorFocus(pid, 0, 0)
            }
        }
    }

    /** Removes block [id]; answers the document and the id of the block before it (null: none). */
    private fun removeBlockKeepingPlace(id: Long): Pair<MarkdownDocument, Long?> {
        val k = blocks.indexOfFirst { it.id == id }
        val before = blocks.take(k.coerceAtLeast(0)).lastOrNull { it.kind != BlockKind.BLANK }?.id
        return removeBlock(id) to before
    }

    /**
     * Turns block [id] into another kind from the `/` menu (web `SLASH_BLOCKS.run`): its text
     * becomes a heading, a list item, a task, a quote, a callout or a code block. A divider,
     * a table or a page link is added after it instead ([SlashMenu.inserts]).
     */
    fun convert(id: Long, key: SlashKey): MarkdownDocument {
        val b = block(id) ?: return this
        val segs = b.segments ?: return this
        val text = segs.filterNot { it.fixed }.joinToString(" ") { it.text.replace('\n', ' ') }.trim()
        val nl = b.newline
        val tail = if (b.markdown().endsWith("\n")) nl else ""
        val md = when (key) {
            SlashKey.TEXT -> text
            SlashKey.HEADING1 -> "# $text"
            SlashKey.HEADING2 -> "## $text"
            SlashKey.HEADING3 -> "### $text"
            SlashKey.TASK_LIST -> "- [ ] $text"
            SlashKey.BULLET_LIST -> "- $text"
            SlashKey.ORDERED_LIST -> "1. $text"
            SlashKey.QUOTE -> "> $text"
            SlashKey.CALLOUT -> "> [!NOTE]$nl> $text"
            SlashKey.CODE_BLOCK -> "```$nl$text$nl```"
            else -> return this
        }
        val replaced = toBlocks(md + tail, nl) { b.id }.firstOrNull { it.kind != BlockKind.BLANK }
            ?: EditorBlock(b.id, BlockKind.PARAGRAPH, "", listOf(MdSegment("", "", tail)), newline = nl)
        return change(id) { replaced.copy(id = b.id, edited = true) }
    }

    internal fun change(id: Long, f: (EditorBlock) -> EditorBlock): MarkdownDocument {
        var changed = false
        val list = blocks.map { b ->
            if (b.id != id) b else f(b).also { if (it !== b) changed = true }
        }
        return if (changed) MarkdownDocument(list, nextId, original) else this
    }

    companion object {
        fun open(markdown: String): MarkdownDocument {
            var id = 1L
            val blocks = toBlocks(markdown, newlineOf(markdown)) { id++ }
            return MarkdownDocument(blocks, id, markdown)
        }

        private fun newlineOf(text: String): String = if (text.contains("\r\n")) "\r\n" else "\n"

        private fun toBlocks(markdown: String, docNewline: String, nextId: () -> Long): List<EditorBlock> =
            MarkdownBlocks.split(markdown).map { blk ->
                val nl = if (blk.raw.contains("\r\n")) "\r\n" else if (blk.raw.contains("\n")) "\n" else docNewline
                EditorBlock(nextId(), blk.kind, blk.raw, segmentsOf(blk), newline = nl)
            }

        private val ATX_PREFIX = Regex("^ {0,3}#{1,6}(?:[ \\t]+|$)")
        private val ITEM_PREFIX = Regex("^[ \\t]*(?:[-*+]|\\d{1,9}[.)])(?:[ \\t]+(?:\\[[ xX]] )?|$)")
        private val QUOTE_PREFIX = Regex("^ {0,3}> ?")

        /** The pieces of [blk], or null when the editor keeps it as it is. */
        internal fun segmentsOf(blk: MdBlock): List<MdSegment>? {
            val lines = blk.lines
            return when (blk.kind) {
                BlockKind.PARAGRAPH -> listOf(joined(lines, ""))
                BlockKind.HEADING -> lines.first().let { l ->
                    val p = ATX_PREFIX.find(l.text)!!.value
                    listOf(MdSegment(p, l.text.substring(p.length), l.eol))
                }
                BlockKind.SETEXT_HEADING -> listOf(joined(lines.dropLast(1), ""), lines.last().let { MdSegment(it.text, "", it.eol, fixed = true) })
                BlockKind.LIST -> lines.map { l ->
                    val p = ITEM_PREFIX.find(l.text)?.value ?: l.text.takeWhile { it == ' ' || it == '\t' }
                    MdSegment(p, l.text.substring(p.length), l.eol)
                }
                BlockKind.QUOTE -> lines.map { l ->
                    val p = QUOTE_PREFIX.find(l.text)!!.value
                    MdSegment(p, l.text.substring(p.length), l.eol)
                }
                BlockKind.CALLOUT -> listOf(lines.first().let { MdSegment(it.text, "", it.eol, fixed = true) }) +
                    lines.drop(1).map { l ->
                        val p = QUOTE_PREFIX.find(l.text)!!.value
                        MdSegment(p, l.text.substring(p.length), l.eol)
                    }
                BlockKind.CODE -> {
                    val open = lines.first()
                    val close = lines.last()
                    val body = lines.subList(1, lines.size - 1)
                    listOf(
                        MdSegment(open.text, "", open.eol, fixed = true),
                        MdSegment("", body.joinToString("\n") { it.text }, ""),
                        MdSegment(close.text, "", close.eol, fixed = true),
                    )
                }
                else -> null
            }
        }

        /** Lines as one piece: their text joined with `\n`, the last line's ending as its suffix. */
        private fun joined(lines: List<MdLine>, prefix: String): MdSegment =
            MdSegment(prefix, lines.joinToString("\n") { it.text }, lines.lastOrNull()?.eol ?: "")

        /** [b] without the line ending that closed it. */
        private fun trimEnd(b: EditorBlock): EditorBlock {
            val source = b.source.removeSuffix("\n").removeSuffix("\r")
            val segs = b.segments?.let { s -> s.replace(s.size - 1, s.last().copy(suffix = "")) }
            return b.copy(source = source, segments = segs)
        }

        private fun <T> List<T>.replace(index: Int, value: T): List<T> = toMutableList().also { it[index] = value }
    }
}
