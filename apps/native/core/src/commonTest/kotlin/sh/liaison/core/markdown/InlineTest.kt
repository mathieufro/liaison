// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.markdown

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Tokens, the edit fields' display maps, the reader's inline runs, the suggestion triggers. */
class InlineTest {
    private val page = "0b9a3c5e-1d2f-4a6b-8c7d-9e0f1a2b3c4d"
    private val user = "kernel:user:6f1c2a90-3b1d-4c2e-9f00-1a2b3c4d5e6f"

    @Test
    fun tokensInEveryFormTheWebReads() {
        val text = "Ask @[Amina Cherif]($user), see [](knowledge:document:$page), [Plan](knowledge:document:$page), " +
            "@[Q3 [draft] Plan](knowledge:document:$page) and ![](liaison-file:$page) or [@[Ticket](tickets:ticket:t1)](tickets:ticket:t1)."
        val found = InlineTokens.find(text)
        assertEquals(
            listOf(TokenKind.MENTION, TokenKind.PAGE_LINK, TokenKind.PAGE_LINK, TokenKind.PAGE_LINK, TokenKind.FILE, TokenKind.MENTION),
            found.map { it.kind },
        )
        assertEquals("Amina Cherif", found[0].label)
        assertEquals(user, found[0].ref)
        assertEquals(page, found[1].ref)
        assertEquals("tickets:ticket:t1", found[5].ref)
    }

    @Test
    fun noTokenInCodeOrForAPlaceholderRef() {
        assertEquals(emptyList(), InlineTokens.find("`@[A](kernel:user:u1)` and @[B](user:none) and @[C](https://x.y)"))
        // An image of a page reference is an image, not a page link.
        assertTrue(InlineTokens.find("![x](knowledge:document:$page)").none { it.kind == TokenKind.PAGE_LINK })
    }

    @Test
    fun chipTextAsTheWeb() {
        assertEquals("@Amina", InlineTokens.chipText(user, "Amina"))
        assertEquals("#ticket-6507", InlineTokens.chipText("tickets:ticket:t1", "#ticket-6507"))
        assertEquals("#Project", InlineTokens.chipText("projects:project:p1", "@Project"))
        assertEquals("@[A \\[b\\]](kernel:user:u1)", InlineTokens.mentionToken("A [b]", "kernel:user:u1"))
    }

    @Test
    fun theFieldShowsChipsAndMapsOffsets() {
        val stored = "Hi @[Amina]($user) see [](knowledge:document:$page)!"
        val d = TokenDisplay(stored, { if (it == page) "Returns" else null }, "Page link", "Image or file")
        assertEquals("Hi @Amina see Returns!", d.shown)
        assertEquals(listOf(3 until 9, 14 until 21), d.chipRanges)
        // Around and inside the first token.
        assertEquals(3, d.toShown(3))
        assertEquals(9, d.toShown(5))
        assertEquals(stored.indexOf(" see"), d.toStored(9))
        assertEquals(stored.indexOf(" see"), d.toStored(5))
        assertEquals(stored.length, d.toStored(d.shown.length))
        assertEquals(d.shown.length, d.toShown(stored.length))
        val unknown = TokenDisplay("[](knowledge:document:$page)", { null }, "Page link", "File")
        assertEquals("Page link", unknown.shown)
    }

    @Test
    fun aDeleteThatCutsIntoATokenRemovesAllOfIt() {
        val before = "Hi @[Amina]($user) there"
        val cut = before.removeRange(before.indexOf(") there"), before.indexOf(") there") + 1)
        val (fixed, caret) = TokenDisplay.repair(before, cut)
        assertEquals("Hi  there", fixed)
        assertEquals(3, caret)
        // Typing next to a token keeps it.
        val typed = "$before!"
        assertEquals(typed to typed.length, TokenDisplay.repair(before, typed))
    }

    @Test
    fun inlineRuns() {
        val runs = MarkdownInline.parse("This is **bold**, _italic_, ~~struck~~, ++under++ and `co*de*` text.")
        val styled = runs.filterIsInstance<MdInline.Text>().associate { it.text to it.marks }
        assertEquals(MdInline.BOLD, styled["bold"])
        assertEquals(MdInline.ITALIC, styled["italic"])
        assertEquals(MdInline.STRIKE, styled["struck"])
        assertEquals(MdInline.UNDERLINE, styled["under"])
        assertEquals(MdInline.CODE, styled["co*de*"])
        assertEquals("Not *bold*, a _name_ and 1. item", plain("Not \\*bold\\*, a \\_name\\_ and 1\\. item"))
        assertEquals("Fish & chips © 2026 <tag>", plain("Fish &amp; chips &copy; 2026 &lt;tag&gt;"))
        assertEquals("snake_case_name", plain("snake_case_name"))
    }

    @Test
    fun linksOpenOnlySafeAddresses() {
        val runs = MarkdownInline.parse("[site](https://example.com) [bad](javascript:alert(1)) <https://a.example> https://b.example/x.")
        val links = runs.filterIsInstance<MdInline.Text>().filter { it.href != null }.map { it.text to it.href }
        assertEquals(listOf("site" to "https://example.com", "https://a.example" to "https://a.example", "https://b.example/x" to "https://b.example/x"), links)
        val image = MarkdownInline.parse("Logo: ![logo](https://example.com/logo.png) here.")
        assertTrue(image.any { it is MdInline.RemoteImage && it.alt == "logo" })
        val entity = MarkdownInline.parse("[Client](mail:conversation:c1)")
        assertEquals(listOf<MdInline>(MdInline.Mention("Client", "mail:conversation:c1")), entity)
    }

    @Test
    fun breaks() {
        val runs = MarkdownInline.parse("Line one  \nline two\\\nline three\nsoft")
        assertEquals(2, runs.count { it == MdInline.LineBreak })
        assertEquals("Line one\nline two\nline three soft", plain("Line one  \nline two\\\nline three\nsoft"))
    }

    @Test
    fun suggestionTriggers() {
        assertEquals(SuggestQuery(SuggestTrigger.SLASH, "", 0, 1), EditorSuggest.queryAt("/", 1))
        assertEquals(SuggestQuery(SuggestTrigger.SLASH, "head", 4, 9), EditorSuggest.queryAt("Hey /head", 9))
        assertNull(EditorSuggest.queryAt("a/b", 3))
        assertNull(EditorSuggest.queryAt("24/11", 5))
        assertNull(EditorSuggest.queryAt("https://x/y", 11))
        assertNull(EditorSuggest.queryAt("/", 1, slash = false))
        assertEquals(SuggestQuery(SuggestTrigger.AT, "ami", 4, 8), EditorSuggest.queryAt("Ask @ami", 8))
        assertNull(EditorSuggest.queryAt("ana@site.example", 16))
        assertEquals(SuggestQuery(SuggestTrigger.BRACKETS, "Ret", 4, 9), EditorSuggest.queryAt("See [[Ret", 9))
        assertNull(EditorSuggest.queryAt("`/code", 6))
        // Never inside a token.
        val token = "@[A](kernel:user:u1)"
        assertNull(EditorSuggest.queryAt(token, 3))
    }

    @Test
    fun pickingARowWritesItsToken() {
        val q = EditorSuggest.queryAt("Ask @ami now", 8)!!
        assertEquals("Ask @[Amina Cherif]($user)  now" to 4 + "@[Amina Cherif]($user) ".length, EditorSuggest.mention("Ask @ami now", q, "Amina Cherif", user))
        val p = EditorSuggest.queryAt("See [[Ret", 9)!!
        assertEquals("See [](knowledge:document:$page) " to "See [](knowledge:document:$page) ".length, EditorSuggest.pageLink("See [[Ret", p, page))
        assertNull(EditorSuggest.pageLink("See [[Ret", p, "not-a-uuid"))
        val s = EditorSuggest.queryAt("Hey /head", 9)!!
        assertEquals("Hey " to 4, EditorSuggest.dropQuery("Hey /head", s))
    }

    @Test
    fun slashMenuFiltersAsTheWeb() {
        val fr = mapOf(SlashKey.HEADING1 to ("Titre 1" to "titre h1 grand"), SlashKey.TASK_LIST to ("Liste de tâches" to "à faire case"), SlashKey.DIVIDER to ("Séparateur" to "ligne"))
        fun words(k: SlashKey) = fr[k] ?: (k.key to "")
        assertEquals(SlashKey.entries.filter { it != SlashKey.IMAGE && it != SlashKey.FILE }, SlashMenu.filter("", files = false, pages = true, words = ::words))
        assertEquals(listOf(SlashKey.DIVIDER), SlashMenu.filter("separ", files = true, pages = true, words = ::words))
        assertEquals(listOf(SlashKey.TASK_LIST), SlashMenu.filter("tache", files = true, pages = true, words = ::words))
        assertEquals(listOf(SlashKey.TASK_LIST), SlashMenu.filter("a faire", files = true, pages = true, words = ::words))
        assertTrue(SlashMenu.filter("", files = true, pages = false, words = ::words).none { it == SlashKey.LINK_TO_PAGE })
    }

    private fun plain(md: String) = MarkdownInline.plainText(md, { null }, "Page link", "File")
}
