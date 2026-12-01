// SPDX-License-Identifier: FSL-1.1-ALv2
//
// One check for the seller's VAT number wherever issuing is decided: the editor of a draft, an
// issue card and a month-end run's card.
import { describe, expect, it } from "bun:test"
import { ISSUER_VAT_ID_NOTE, issuerLacksVatId, issuerVatIdNote } from "./issuer-vat-note"
import { runCardLines, summarizeInvoiceIssue } from "./summarizers"

describe("issuerLacksVatId", () => {
  it("holds for an invoice or credit note of an EU issuer whose profile has no VAT number", () => {
    for (const type of ["invoice", "credit_note"]) {
      expect(issuerLacksVatId(type, { country: "FR", vat_id: null })).toBe(true)
      expect(issuerLacksVatId(type, { country: "DE", vat_id: "  " })).toBe(true)
      expect(issuerLacksVatId(type, { country_code: "IT" })).toBe(true)
    }
  })

  it("is silent with a VAT number, outside the EU, for other types and with no issuer", () => {
    expect(issuerLacksVatId("invoice", { country: "FR", vat_id: "FR12345678901" })).toBe(false)
    expect(issuerLacksVatId("invoice", { country: "US", vat_id: null })).toBe(false)
    expect(issuerLacksVatId("invoice", { country: "GB", vat_id: null })).toBe(false)
    expect(issuerLacksVatId("quote", { country: "FR", vat_id: null })).toBe(false)
    expect(issuerLacksVatId("invoice", null)).toBe(false)
    expect(issuerVatIdNote("invoice", { country: "FR" })).toBe(ISSUER_VAT_ID_NOTE)
    expect(issuerVatIdNote("invoice", { country: "FR", vat_id: "FR1" })).toBeNull()
  })
})

describe("a month-end run card", () => {
  const row = { customer: "Buyer SAS", total_minor: "144000", currency: "EUR" }

  it("says once, calmly, that the issuer profile has no VAT number", () => {
    const lines = runCardLines([
      { ...row, issuer_vat_missing: true },
      { ...row, customer: "Other SARL", issuer_vat_missing: true },
    ])
    expect(lines.filter((l) => l === ISSUER_VAT_ID_NOTE)).toHaveLength(1)
    expect(lines.at(-1)).toBe(ISSUER_VAT_ID_NOTE)
  })

  it("says nothing when the issuer has one", () => {
    expect(runCardLines([row])).not.toContain(ISSUER_VAT_ID_NOTE)
  })
})

describe("an invoice's issue card", () => {
  const draft = {
    id: "d-1",
    type: "invoice",
    status: "draft",
    currency: "EUR",
    counterparty_name: "Buyer SAS",
    grand_total_minor: "144000",
    lines: [],
  }

  it("carries the note when the card's read found no VAT number on the issuer profile", async () => {
    const card = await summarizeInvoiceIssue({ draft_id: "d-1" }, undefined, {
      context: { ...draft, issuer_vat_missing: true },
    })
    expect(card.lines).toContain(ISSUER_VAT_ID_NOTE)
  })

  it("says nothing otherwise", async () => {
    const card = await summarizeInvoiceIssue({ draft_id: "d-1" }, undefined, { context: draft })
    expect(card.lines).not.toContain(ISSUER_VAT_ID_NOTE)
  })
})
