// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, test } from "bun:test"
import { cleanMailSnippet, mailSnippet } from "./mail-snippet"

describe("mailSnippet", () => {
  test("a text part opened by an unclosed HTML comment previews its words", () => {
    const text = "<!--\n\nArrow - Email\n\n96\n\nEbook sur l’adoption de l’IA pour les entreprises."
    expect(mailSnippet(text, "<html><body>x</body></html>")).toBe(
      "Arrow - Email 96 Ebook sur l’adoption de l’IA pour les entreprises.",
    )
  })

  test("an HTML-only message previews its rendered text, never the markup", () => {
    const html =
      "<html><head><style>p{color:red}</style></head><body><p>Hello &amp; welcome</p><p>Second line</p></body></html>"
    expect(mailSnippet("", html)).toBe("Hello & welcome Second line")
    expect(mailSnippet(null, html)).toBe("Hello & welcome Second line")
  })

  test("a text part that is an HTML document is rendered", () => {
    expect(mailSnippet("<div>Order <b>#3743</b> placed</div>", null)).toBe("Order #3743 placed")
  })

  test("plain text keeps its angle-bracket links and is capped", () => {
    expect(mailSnippet("See <https://example.com/a> now", null)).toBe(
      "See <https://example.com/a> now",
    )
    expect(mailSnippet("a".repeat(300), null)).toHaveLength(200)
  })

  test("a stored preview with comment markers is cleaned; null stays null", () => {
    expect(cleanMailSnippet("<!--\n\nArrow - Email")).toBe("Arrow - Email")
    expect(cleanMailSnippet(null)).toBeNull()
  })
})
