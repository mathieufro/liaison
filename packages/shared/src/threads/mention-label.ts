// SPDX-License-Identifier: FSL-1.1-ALv2
//
// How a mention reads, on every surface: the web chip, the editor, search hits,
// push bodies, chat-list previews. The sigil comes from what the mention points
// at, never from the one stored in the markup: a ticket mentioned as
// `@[ticket-73482013](tickets:ticket:<id>)` reads "#ticket-73482013" everywhere.
// The native apps port the same rule (core `InlineTokens.kt`, iOS `ChatText.swift`).

/** "@" for people, agents and approvals, "#" for everything else. */
export function mentionPrefix(ref: string): "@" | "#" {
  if (ref.startsWith("user:") || ref.startsWith("agent:")) return "@"
  if (ref.startsWith("kernel:user:")) return "@"
  if (ref.startsWith("kernel:approval_request:")) return "@"
  return "#"
}

/**
 * A mention's text, unescaped: the prefix plus the label, unless the label
 * already carries it. A ticket's handle is written "#ticket-6507", and
 * `@[#ticket-6507](tickets:ticket:...)` must not read "##ticket-6507". A label
 * written `@Project` under a "#" ref drops its "@", so it never reads "#@Project".
 */
export function mentionChipLabel(ref: string, label: string): string {
  const prefix = mentionPrefix(ref)
  if (label.startsWith(prefix)) return label
  const bare = prefix === "#" && label.startsWith("@") ? label.slice(1) : label
  return `${prefix}${bare}`
}
