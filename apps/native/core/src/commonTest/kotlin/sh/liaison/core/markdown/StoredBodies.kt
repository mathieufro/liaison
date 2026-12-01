// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.markdown

/**
 * The web's round-trip vectors, copied from `apps/web/src/modules/editor/__fixtures__/stored-bodies.ts`
 * (one construct each, then pairs, 200 in all; `SLASH_FIXTURES`). Both ports open and
 * close each without writing a byte. Keep them equal to the web's file.
 */
object StoredBodies {
    val CONSTRUCTS: List<Pair<String, String>> = listOf(
        "heading" to "# Return policy\n\n## Who decides\n\n### Steps",
        "setext" to "Return policy\n=============\n\nWho decides\n-----------",
        "paragraph" to "Customers may return an item within 30 days of delivery.",
        "emphasis" to "This is **bold**, _italic_, ~~struck~~ and `code` text.",
        "underline" to "A ++underlined++ word.",
        "bullet-tight" to "- one\n- two\n- three",
        "bullet-loose" to "- one\n\n- two\n\n- three",
        "nested" to "1. first\n   - inner a\n   - inner b\n2. second",
        "tasks" to "- [ ] check the box\n- [x] ship it",
        "table" to "| Plan | Price |\n| --- | --- |\n| Base | 29 |\n| Team | 99 |",
        "table-verbatim" to "| a | b |\n| - | - |\n| ![x](https://example.com/x.png) | 2 |",
        "code-fence" to "```ts\nconst a = 1\nconsole.log(a)\n```",
        "quote" to "> A quote\n> on two lines",
        "html-block" to "<details>\n<summary>More</summary>\n\nHidden text\n\n</details>",
        "html-inline" to "A <kbd>Ctrl</kbd> key and a <reason>tag</reason>.",
        "ref-link" to "See [the docs][docs].\n\n[docs]: https://example.com/docs",
        "entities" to "Fish &amp; chips &copy; 2026 &lt;tag&gt;",
        "hard-break" to "Line one  \nline two\\\nline three",
        "crlf" to "First line\r\nsecond line\r\n\r\nNext paragraph",
        "trailing-spaces" to "Words with trailing spaces   \n\nAnd more",
        "mention" to "Ask @[Amina Cherif](kernel:user:6f1c2a90-3b1d-4c2e-9f00-1a2b3c4d5e6f) first.",
        "image" to "Logo: ![logo](https://example.com/logo.png) here.",
        "page-link" to "See [](knowledge:document:0b9a3c5e-1d2f-4a6b-8c7d-9e0f1a2b3c4d) for more.",
        "footnote-like" to "A claim[^1].\n\n[^1]: The source.",
        "emoji" to "Done 🎉 and :smile: too.",
        "rule" to "Above\n\n---\n\nBelow",
        "autolink" to "Visit https://example.com/path?a=1 or <https://example.com>.",
        "escapes" to "Not \\*bold\\*, a \\_name\\_ and 1\\. item",
    )

    private fun pairs(): List<String> {
        val out = ArrayList<String>()
        for (i in CONSTRUCTS.indices) for (j in i + 1 until CONSTRUCTS.size) out += "${CONSTRUCTS[i].second}\n\n${CONSTRUCTS[j].second}"
        return out
    }

    val STORED_BODIES: List<String> = (CONSTRUCTS.map { it.second } + pairs()).take(200)

    val SLASH_FIXTURES: Map<String, String> = mapOf(
        "text" to "Plain words",
        "heading1" to "# Big",
        "heading2" to "## Medium",
        "heading3" to "### Small",
        "taskList" to "- [ ] Call the carrier",
        "bulletList" to "- One",
        "orderedList" to "1. First",
        "quote" to "> Said",
        "callout" to "> [!NOTE]\n> Heads up",
        "codeBlock" to "```\nconst a = 1\n```",
        "table" to "|     |     |     |\n| --- | --- | --- |\n|     |     |     |\n|     |     |     |",
        "divider" to "---",
    )
}
