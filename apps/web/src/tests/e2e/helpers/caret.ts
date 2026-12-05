// SPDX-License-Identifier: FSL-1.1-ALv2
// The caret at the end of a rich text field, for certain. A click puts the caret where it
// lands and the editor reads that selection a moment later: on a busy machine it read the
// click AFTER the Ctrl+End that followed, so the text went in mid-page (another block than
// the one the test meant, and two writers' edits merged instead of meeting).
import type { Locator, Page } from "@playwright/test"
import { expect } from "../fixtures/test"

/** Whether the selection is collapsed with no text of the field after it. */
function caretAtEnd(field: Locator): Promise<boolean> {
  return field.evaluate((el) => {
    const sel = el.ownerDocument.getSelection()
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed || !sel.focusNode) return false
    if (!el.contains(sel.focusNode)) return false
    const rest = el.ownerDocument.createRange()
    rest.selectNodeContents(el)
    rest.setStart(sel.focusNode, sel.focusOffset)
    return rest.toString().length === 0
  })
}

/** Focus the field and put the caret after its last character. */
export async function caretToEnd(page: Page, field: Locator): Promise<void> {
  await field.click()
  await expect(async () => {
    await page.keyboard.press("ControlOrMeta+End")
    expect(await caretAtEnd(field)).toBe(true)
  }).toPass({ timeout: 10_000 })
}
