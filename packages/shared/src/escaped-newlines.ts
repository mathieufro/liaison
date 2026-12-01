// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A model sometimes writes its line breaks as the two characters `\` `n` (a JSON
// escape doubled on the way into a tool call), so a note or reply it wrote shows
// "\n\n- point" to the reader. Text an agent hands to the product passes here.

/** A `\n`, `\r\n` or `\t` escape not itself escaped by a preceding backslash. */
const ESCAPE_RE = /(?<!\\)\\(r\\n|n|t)/g

/**
 * `text` with escaped line breaks and tabs made real, when it holds no real line
 * break: a text that already breaks its lines wrote any `\n` left in it on purpose.
 */
export function unescapeLiteralNewlines(text: string): string {
  if (text.includes("\n") || !text.includes("\\")) return text
  return text.replace(ESCAPE_RE, (_m, esc: string) => (esc === "t" ? "\t" : "\n"))
}
