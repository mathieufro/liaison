// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import {
  creditsDepletedNote,
  MANAGED_ON_WEB,
  nativeAppPurchaseLine,
  refusalContent,
} from "~/modules/agent/runtime/native-app-copy"

// The scoped purchase words (S14): a plan, a top-up, a checkout or a billing page.
const PURCHASE = /\b(purchase|buy|top[- ]?up|upgrade|checkout|billing page|settings\/billing)\b/i
const LINK_OR_PRICE = /https?:\/\/|\/settings\/|[$€£]\s?\d/

describe("agent turns from the phone apps carry no purchase guidance (S14)", () => {
  it("adds the managed-on-the-web line to a native turn's context only", () => {
    const line = nativeAppPurchaseLine(true)
    expect(line).toContain("workspace admin can manage this on the web")
    expect(line).not.toMatch(LINK_OR_PRICE)
    expect(nativeAppPurchaseLine(false)).toBeNull()
  })

  it("rewrites a native turn's credit refusal with no link or price", () => {
    const text = refusalContent("Out of agent usage", true, true)
    expect(text).toBe(`Out of agent usage. ${MANAGED_ON_WEB}`)
    expect(text).not.toMatch(LINK_OR_PRICE)
    expect(refusalContent("Usage is paused until the open invoice is paid.", true, true)).toBe(
      `Usage is paused until the open invoice is paid. ${MANAGED_ON_WEB}`,
    )
    // A web turn, or a refusal that paying would not cure, keeps its own words.
    expect(refusalContent("Out of agent usage", true, false)).toBe("Out of agent usage")
    expect(refusalContent("Model not available", false, true)).toBe("Model not available")
    expect(refusalContent(undefined, false, false)).toBe("Out of agent usage")
  })

  it("says the credits ran out mid-reply without telling a phone user to buy any", () => {
    expect(creditsDepletedNote(true)).not.toMatch(PURCHASE)
    expect(creditsDepletedNote(true)).not.toMatch(LINK_OR_PRICE)
    expect(creditsDepletedNote(true)).toContain(MANAGED_ON_WEB)
    expect(creditsDepletedNote(false)).toMatch(/Purchase more credits/)
  })
})
