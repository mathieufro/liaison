// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The chat dock rule, as a test (hoisted from mail-conversations.scenario.test.ts): the dock's
// collapsed bar floats over the main panel's bottom right corner. A partial overlap is intended
// and the layout is never moved for it; an action is only broken when the bar hides ALL of it.
// So every action is asserted "not fully covered": some spot inside it is, for a real pointer,
// the action itself.
import type { Locator, Page } from "@playwright/test"
import { expect } from "../_boxtal-fixtures"

/** A spot inside the element, relative to its box, where a pointer reaches the element itself,
 *  or null when something else (the dock's bar) covers every spot tried. */
export async function uncoveredSpot(target: Locator): Promise<{ x: number; y: number } | null> {
  return target.evaluate((el) => {
    const r = el.getBoundingClientRect()
    // A grid inset past the element's rounding.
    for (const fy of [0.5, 0.25, 0.75]) {
      for (const fx of [0.5, 0.25, 0.1, 0.75, 0.9]) {
        const hit = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy)
        if (hit && el.contains(hit)) return { x: r.width * fx, y: r.height * fy }
      }
    }
    return null
  })
}

/**
 * Asserts the action is not fully covered by the chat dock's bar. The action is first brought
 * into view the way a person would scroll to it (centred where its container allows), so what is
 * measured is the best place it can be reached from, not wherever the page happened to rest.
 */
export async function expectNotFullyCoveredByDock(
  page: Page,
  target: Locator,
  name: string,
): Promise<void> {
  await expect(target, `${name} is visible`).toBeVisible({ timeout: 15_000 })
  await expect(page.locator("[data-dock-bar]"), "the chat dock's bar is on screen").toBeVisible({
    timeout: 15_000,
  })
  await target.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }))
  // The dock settles its position after a scroll or a resize.
  await page.waitForTimeout(300)
  expect(await uncoveredSpot(target), `${name} is fully covered by the chat dock`).not.toBeNull()
}

/** Clicks an action at a spot the dock's bar does not cover (asserting there is one). */
export async function clickUncovered(page: Page, target: Locator, name: string): Promise<void> {
  await expectNotFullyCoveredByDock(page, target, name)
  await expect(target, `${name} is enabled`).toBeEnabled({ timeout: 15_000 })
  const spot = await uncoveredSpot(target)
  expect(spot, `${name} is fully covered by the chat dock`).not.toBeNull()
  if (spot) await target.click({ position: spot })
}
