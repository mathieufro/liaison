// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { unescapeLiteralNewlines } from "./escaped-newlines"

describe("unescapeLiteralNewlines", () => {
  it("turns a model's escaped line breaks into real ones", () => {
    expect(unescapeLiteralNewlines("Summary:\\n\\n- moved to the 9th\\n- invoice unchanged")).toBe(
      "Summary:\n\n- moved to the 9th\n- invoice unchanged",
    )
    expect(unescapeLiteralNewlines("One\\r\\nTwo\\tthree")).toBe("One\nTwo\tthree")
  })

  it("leaves a text that already has real line breaks as written", () => {
    const text = "Line one\nUse \\n in the pattern"
    expect(unescapeLiteralNewlines(text)).toBe(text)
  })

  it("leaves a doubled backslash, a Windows path and plain text alone", () => {
    expect(unescapeLiteralNewlines("C:\\\\new\\\\file")).toBe("C:\\\\new\\\\file")
    expect(unescapeLiteralNewlines("No breaks here.")).toBe("No breaks here.")
  })
})
