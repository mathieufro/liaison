// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.markdown

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** S10 / P5 checklist 16: opening and closing writes nothing; an edit rewrites only its block. */
class MarkdownDocumentTest {
    @Test
    fun aNewPageHasOneEmptyParagraphToTypeIn() {
        // P8 walk: a new knowledge page showed no place to type its body.
        val doc = MarkdownDocument.open("").editable()
        val para = doc.visibleBlocks.single()
        assertEquals(BlockKind.PARAGRAPH, para.kind)
        assertEquals("", doc.markdown(), "left empty it writes nothing")
        assertEquals("Hello", doc.setText(para.id, 0, "Hello").markdown().trimEnd())
        val full = MarkdownDocument.open("Body\n")
        assertTrue(full.editable() === full, "a page with text is left as it is")
    }

    @Test
    fun twoHundredStoredBodiesRoundTripByteForByte() {
        assertEquals(200, StoredBodies.STORED_BODIES.size)
        val changed = StoredBodies.STORED_BODIES.withIndex().filter { (_, body) ->
            MarkdownBlocks.split(body).joinToString("") { it.raw } != body || MarkdownDocument.open(body).markdown() != body
        }.map { it.index }
        assertEquals(emptyList(), changed)
    }

    @Test
    fun theWebsFixturesOpenInTheRichEditor() {
        val source = StoredBodies.STORED_BODIES.filter { MarkdownDocument.open(it).opensInSource }
        assertEquals(emptyList(), source)
    }

    @Test
    fun eachConstructIsReadAsItsBlock() {
        fun kinds(id: String) = MarkdownBlocks.split(StoredBodies.CONSTRUCTS.first { it.first == id }.second).map { it.kind }.filter { it != BlockKind.BLANK }
        assertEquals(listOf(BlockKind.HEADING, BlockKind.HEADING, BlockKind.HEADING), kinds("heading"))
        assertEquals(listOf(BlockKind.SETEXT_HEADING, BlockKind.SETEXT_HEADING), kinds("setext"))
        assertEquals(listOf(BlockKind.LIST), kinds("nested"))
        assertEquals(listOf(BlockKind.LIST, BlockKind.LIST, BlockKind.LIST), kinds("bullet-loose"))
        assertEquals(listOf(BlockKind.TABLE), kinds("table"))
        assertEquals(listOf(BlockKind.TABLE), kinds("table-verbatim"))
        assertEquals(listOf(BlockKind.CODE), kinds("code-fence"))
        assertEquals(listOf(BlockKind.HTML, BlockKind.PARAGRAPH, BlockKind.HTML), kinds("html-block"))
        assertEquals(listOf(BlockKind.PARAGRAPH), kinds("html-inline"))
        assertEquals(listOf(BlockKind.PARAGRAPH, BlockKind.DEFINITION), kinds("ref-link"))
        assertEquals(listOf(BlockKind.PARAGRAPH, BlockKind.RULE, BlockKind.PARAGRAPH), kinds("rule"))
        assertEquals(listOf(BlockKind.PARAGRAPH, BlockKind.PARAGRAPH), kinds("crlf"))
        assertEquals(listOf(BlockKind.PARAGRAPH), kinds("autolink"))
    }

    @Test
    fun theSlashFixturesAreReadAsTheirBlock() {
        val expected = mapOf(
            "text" to BlockKind.PARAGRAPH, "heading1" to BlockKind.HEADING, "heading2" to BlockKind.HEADING, "heading3" to BlockKind.HEADING,
            "taskList" to BlockKind.LIST, "bulletList" to BlockKind.LIST, "orderedList" to BlockKind.LIST, "quote" to BlockKind.QUOTE,
            "callout" to BlockKind.CALLOUT, "codeBlock" to BlockKind.CODE, "table" to BlockKind.TABLE, "divider" to BlockKind.RULE,
        )
        for ((key, md) in StoredBodies.SLASH_FIXTURES) {
            val doc = MarkdownDocument.open(md)
            assertEquals(md, doc.markdown(), key)
            assertEquals(listOf(expected[key]), doc.visibleBlocks.map { it.kind }, key)
        }
    }

    @Test
    fun typingInBlockTwoLeavesEveryOtherBlockByteEqual() {
        val blocks = listOf(
            "# Title ~x~  ",
            "First paragraph with a ++mark++.",
            "| a |  b |\n|---|---|\n| 1 |  2 |",
            "- loose\n\n- list",
            "Logo ![logo](https://example.com/logo.png \"Logo\") end.",
        )
        val doc = MarkdownDocument.open(blocks.joinToString("\n\n"))
        val para = doc.visibleBlocks[1]
        val edited = doc.setText(para.id, 0, para.segments!![0].text + " More")
        assertEquals(listOf(blocks[0], "First paragraph with a ++mark++. More", *blocks.drop(2).toTypedArray()).joinToString("\n\n"), edited.markdown())
        assertFalse(edited.untouched)
        assertTrue(doc.untouched)
    }

    @Test
    fun anEditKeepsTokensAndOddSpellingsOfItsOwnBlock() {
        val body = "See [](knowledge:document:0b9a3c5e-1d2f-4a6b-8c7d-9e0f1a2b3c4d) and *star* __under__  \nnext"
        val doc = MarkdownDocument.open(body)
        val b = doc.visibleBlocks.single()
        assertEquals("$body Done", doc.setText(b.id, 0, b.segments!![0].text + " Done").markdown())
    }

    @Test
    fun crlfBlocksStayCrlfWhenEdited() {
        val doc = MarkdownDocument.open("First line\r\nsecond line\r\n\r\nNext paragraph")
        val first = doc.visibleBlocks[0]
        assertEquals("First line\nsecond line", first.segments!![0].text)
        val out = doc.setText(first.id, 0, "First line\nsecond line!").markdown()
        assertEquals("First line\r\nsecond line!\r\n\r\nNext paragraph", out)
    }

    @Test
    fun aTaskTicksInPlace() {
        val doc = MarkdownDocument.open("Intro\n\n- [ ] a\n- [x] b\n\nEnd")
        val list = doc.visibleBlocks[1]
        assertTrue(list.segments!![0].isTaskItem)
        assertFalse(list.segments!![0].isChecked)
        val once = doc.toggleTask(list.id, 0).toggleTask(list.id, 1)
        assertEquals("Intro\n\n- [x] a\n- [ ] b\n\nEnd", once.markdown())
    }

    @Test
    fun enterInAnItemAddsTheNextItem() {
        val doc = MarkdownDocument.open("1. first\n   - inner a\n2. second")
        val list = doc.visibleBlocks.single()
        val (afterLast, at) = doc.insertItemAfter(list.id, 2, "third")
        assertEquals(3, at)
        assertEquals("1. first\n   - inner a\n2. second\n3. third", afterLast.markdown())
        val (nested, _) = doc.insertItemAfter(list.id, 1, "inner b")
        assertEquals("1. first\n   - inner a\n   - inner b\n2. second", nested.markdown())
        val tasks = MarkdownDocument.open("- [x] done")
        val (t, _) = tasks.insertItemAfter(tasks.visibleBlocks.single().id, 0, "next")
        assertEquals("- [x] done\n- [ ] next", t.markdown())
    }

    @Test
    fun removingItemsAndBlocks() {
        val doc = MarkdownDocument.open("- a\n- b\n- c\n\nEnd")
        val list = doc.visibleBlocks[0]
        assertEquals("- a\n- b\n\nEnd", doc.removeItem(list.id, 2).markdown())
        assertEquals("- a\n- c\n\nEnd", doc.removeItem(list.id, 1).markdown())
        assertEquals("End", doc.removeBlock(list.id).markdown())
        val middle = MarkdownDocument.open("One\n\nTwo\n\nThree")
        assertEquals("One\n\nThree", middle.removeBlock(middle.visibleBlocks[1].id).markdown())
        assertEquals("One\n\nTwo", middle.removeBlock(middle.visibleBlocks[2].id).markdown())
    }

    @Test
    fun blocksAddedAreSetApartByBlankLines() {
        val doc = MarkdownDocument.open("One\n\nTwo")
        val (atEnd, id) = doc.insertAfter(doc.visibleBlocks[1].id, "---")
        assertEquals("One\n\nTwo\n\n---", atEnd.markdown())
        assertEquals(BlockKind.RULE, atEnd.block(id)!!.kind)
        val (between, _) = doc.insertAfter(doc.visibleBlocks[0].id, "---")
        assertEquals("One\n\n---\n\nTwo", between.markdown())
        val (atStart, _) = doc.insertAfter(null, "# Title")
        assertEquals("# Title\n\nOne\n\nTwo", atStart.markdown())
        val (table, _) = MarkdownDocument.open("Text").let { it.insertAfter(it.visibleBlocks[0].id, SlashMenu.inserts(SlashKey.TABLE)!!) }
        assertEquals("Text\n\n" + StoredBodies.SLASH_FIXTURES["table"], table.markdown())
    }

    @Test
    fun theSlashMenuConvertsTheBlock() {
        val doc = MarkdownDocument.open("Intro\n\nCall the carrier\n\nEnd")
        val b = doc.visibleBlocks[1]
        assertEquals("Intro\n\n- [ ] Call the carrier\n\nEnd", doc.convert(b.id, SlashKey.TASK_LIST).markdown())
        assertEquals("Intro\n\n## Call the carrier\n\nEnd", doc.convert(b.id, SlashKey.HEADING2).markdown())
        assertEquals("Intro\n\n> [!NOTE]\n> Call the carrier\n\nEnd", doc.convert(b.id, SlashKey.CALLOUT).markdown())
        assertEquals("Intro\n\n```\nCall the carrier\n```\n\nEnd", doc.convert(b.id, SlashKey.CODE_BLOCK).markdown())
        val last = MarkdownDocument.open("Heads up")
        assertEquals("> Heads up", last.convert(last.visibleBlocks[0].id, SlashKey.QUOTE).markdown())
        // An empty block becomes an empty heading the person types into.
        val empty = MarkdownDocument.open("Intro\n\n/\n\nEnd").let { d ->
            val p = d.visibleBlocks[1]
            d.setText(p.id, 0, "").convert(p.id, SlashKey.HEADING1)
        }
        val h = empty.visibleBlocks[1]
        assertEquals(BlockKind.HEADING, h.kind)
        assertEquals("# ", h.segments!![0].prefix)
        assertEquals("Intro\n\n# Big\n\nEnd", empty.setText(h.id, 0, "Big").markdown())
    }

    @Test
    fun lockedBlocksAreKeptAndOfferNoText() {
        val body = "| a | b |\n| - | - |\n| 1 | 2 |\n\n<div>raw</div>\n\n![](liaison-file:0b9a3c5e-1d2f-4a6b-8c7d-9e0f1a2b3c4d)\n\n[docs]: https://example.com"
        val doc = MarkdownDocument.open(body)
        assertEquals(listOf(BlockKind.TABLE, BlockKind.HTML, BlockKind.FILE, BlockKind.DEFINITION), doc.visibleBlocks.map { it.kind })
        assertTrue(doc.visibleBlocks.all { it.locked })
        val t = doc.visibleBlocks[0]
        assertEquals(body, doc.setText(t.id, 0, "x").markdown())
    }

    @Test
    fun codeAndCalloutBodiesEditInsideTheirFixedLines() {
        val doc = MarkdownDocument.open("```ts\nconst a = 1\n```\n\n> [!TIP]\n> Heads up")
        val code = doc.visibleBlocks[0]
        assertTrue(code.segments!![0].fixed)
        val c2 = doc.setText(code.id, 1, "const a = 2\nlog(a)")
        assertEquals("```ts\nconst a = 2\nlog(a)\n```\n\n> [!TIP]\n> Heads up", c2.markdown())
        val callout = doc.visibleBlocks[1]
        assertEquals("TIP", callout.calloutType)
        assertEquals("```ts\nconst a = 1\n```\n\n> [!TIP]\n> Heads up, read", doc.setText(callout.id, 1, "Heads up, read").markdown())
        val emptied = doc.setText(code.id, 1, "")
        assertEquals("```ts\n```\n\n> [!TIP]\n> Heads up", emptied.markdown())
    }

    @Test
    fun whatTheEditorCannotTieToBlocksOpensAsText() {
        assertTrue(MarkdownDocument.open("```\nnever closed").opensInSource)
        assertTrue(MarkdownDocument.open("- item\n\n  continued after a blank line").opensInSource)
        assertTrue(MarkdownDocument.open("    indented code").opensInSource)
        assertTrue(MarkdownDocument.open("> quote\nlazy line").opensInSource)
        assertFalse(MarkdownDocument.open("- [ ] a\n  - [x] b").opensInSource)
    }

    @Test
    fun enterGoesOnInTheRightBlock() {
        val doc = MarkdownDocument.open("# Title\n\n- one\n- two\n\n> said\n\nEnd")
        val h = doc.visibleBlocks[0]
        val (afterTitle, f1) = doc.splitAt(h.id, 0, 7)!!
        assertEquals(doc.markdown(), afterTitle.markdown())
        assertEquals("# Title\n\nIntro\n\n- one\n- two\n\n> said\n\nEnd", afterTitle.setText(f1.blockId, 0, "Intro").markdown())
        val list = doc.visibleBlocks[1]
        val (twoItems, f2) = doc.splitAt(list.id, 0, 2)!!
        assertEquals(EditorFocus(list.id, 1, 0), f2)
        assertEquals("# Title\n\n- on\n- e\n- two\n\n> said\n\nEnd", twoItems.markdown())
        // Enter in an empty last item ends the list: a paragraph follows.
        val (withEmpty, k) = doc.insertItemAfter(list.id, 1, "")
        val (ended, f3) = withEmpty.splitAt(list.id, k, 0)!!
        assertEquals("# Title\n\n- one\n- two\n\nAfter\n\n> said\n\nEnd", ended.setText(f3.blockId, 0, "After").markdown())
        // A paragraph left empty writes nothing.
        assertEquals("# Title\n\n- one\n- two\n\n> said\n\nEnd", ended.markdown())
        val quote = doc.visibleBlocks[2]
        val (q, f4) = doc.splitAt(quote.id, 0, 4)!!
        assertEquals("# Title\n\n- one\n- two\n\n> said\n> more\n\nEnd", q.setText(quote.id, f4.segment, "more").markdown())
        val code = MarkdownDocument.open("```\na\n```")
        assertNull(code.splitAt(code.visibleBlocks[0].id, 1, 1))
    }

    @Test
    fun headingLevels() {
        val doc = MarkdownDocument.open("# One\n\n### Three\n\nTwo\n---")
        assertEquals(listOf(1, 3, 2), doc.visibleBlocks.map { it.headingLevel })
        assertNull(MarkdownDocument.open("text").visibleBlocks[0].headingLevel)
    }
}
