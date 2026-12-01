// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { amountWords, personReason } from "./failure-words"

describe("a month-end row's failure in a person's words", () => {
  it("names a known refusal plainly, never the agent's next step", () => {
    const r = personReason(
      "buyer_vat_id_required",
      "This buyer looks like a BUSINESS. Next step: call invoicing__vat_lookup with legal_name 'X'.",
    )
    expect(r).toContain("VAT number")
    expect(r).not.toContain("__")
  })
  it("keeps an unknown refusal's first sentence when a person can read it", () => {
    expect(personReason("other", "The period is closed. Reopen it first.")).toBe(
      "The period is closed",
    )
  })
  it("drops an unknown refusal written for the agent", () => {
    expect(
      personReason("other", "Next step: call invoicing__drafts_update with patch.lines."),
    ).toBe("it needs a fix before it can be issued")
  })
  it("writes an amount with its currency", () => {
    expect(amountWords("176400", "EUR")).toBe("1,764.00 EUR")
    expect(amountWords(null, "EUR")).toBeNull()
  })
})
