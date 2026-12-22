// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * The one-line preview a mail list shows for a message or conversation.
 *
 * Built from the text part when there is one, else from the HTML part rendered
 * to text (never the markup itself). A text part can still carry markup a sender
 * left in it: an HTML comment opener (`<!--`, often never closed), or a whole
 * HTML document sent as text/plain. Those read as noise in a list, so a text
 * part that looks like HTML is rendered too, comment markers are dropped and
 * whitespace collapses to one line.
 */
import { htmlToText } from "./html-to-text"

const SNIPPET_MAX = 200
// A text part that is really an HTML document (a sender's text/plain copy of it).
const HTML_DOCUMENT_RE = /<(?:!doctype|html|head|body|table|div|p|br|span)\b/i
const COMMENT_MARKER_RE = /<!--|-->/g

/** The list preview of a message: plain words on one line, at most `max` characters. */
export function mailSnippet(
  text: string | null | undefined,
  html: string | null | undefined,
  max: number = SNIPPET_MAX,
): string {
  const fromText = text ? plainPreview(text) : ""
  const preview = fromText || (html ? htmlToText(html, { singleLine: true }) : "")
  return preview.slice(0, max)
}

/** A stored preview cleaned the same way (rows written before previews were built here). */
export function cleanMailSnippet(snippet: string | null | undefined): string | null {
  if (snippet == null) return null
  return plainPreview(snippet)
}

function plainPreview(text: string): string {
  const body = HTML_DOCUMENT_RE.test(text) ? htmlToText(text, { singleLine: true }) : text
  return body.replace(COMMENT_MARKER_RE, " ").replace(/\s+/g, " ").trim()
}
