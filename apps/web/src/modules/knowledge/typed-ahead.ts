// SPDX-License-Identifier: FSL-1.1-ALv2
//
// KEYS TYPED WHILE ONE EDITOR HANDS OVER TO ANOTHER.
//
// A folder's first text is typed in the folder's own editor; once its page exists, the page
// view takes over with its own editor. Between the first editor leaving and the second taking
// the focus, no field holds the caret: the keys typed then reached the page body and were lost
// ("What we promise customers." saved as "What we customers."). While the hand-over runs, the
// keys that reach no field are held here and typed into the new editor once it has the focus.

/** How long keys are held at most: a page view that never opens gives the keyboard back. */
const HOLD_LIMIT_MS = 10_000

let held: string[] | null = null
let onKey: ((e: KeyboardEvent) => void) | null = null
let limit: ReturnType<typeof setTimeout> | undefined

const isField = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))

/**
 * Start holding the keys that reach no field (the editor typed in is about to leave).
 * `before`: text the leaving editor showed at its end that its markdown drops (the space
 * just typed: markdown is trimmed, so "What we " handed over as "What we" and the next
 * word ran into it, "wepromise"); it is typed into the new editor ahead of the held keys.
 */
export function holdTypedKeys(before = ""): void {
  if (held) return
  const keys: string[] = [...before]
  held = keys
  onKey = (e) => {
    if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
    // A key that reaches a field is that field's.
    if (isField(e.target)) return
    if (e.key.length === 1) keys.push(e.key)
    else if (e.key === "Backspace" && keys.length > 0) keys.pop()
    else return
    e.preventDefault()
  }
  document.addEventListener("keydown", onKey, true)
  limit = setTimeout(() => void takeTypedKeys(), HOLD_LIMIT_MS)
}

/** The spaces a field shows at the end of its text (a no-break space counts as one). */
export function trailingSpaces(text: string): string {
  return (/[ \u00a0]+$/.exec(text)?.[0] ?? "").replace(/\u00a0/g, " ")
}

/** Stop holding; answers the keys held meanwhile, as text ("" when none, or not holding). */
export function takeTypedKeys(): string {
  clearTimeout(limit)
  limit = undefined
  if (onKey) document.removeEventListener("keydown", onKey, true)
  onKey = null
  const text = held?.join("") ?? ""
  held = null
  return text
}
