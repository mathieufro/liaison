// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A month-end row compared with the last invoice of its schedule: the same lines from one period to
// the next read "Same as", and a change says what changed.
import { describe, expect, test } from "bun:test"
import { linesSignature, type PreviousInvoice, runItemFlags } from "./flags"

const line = (description: string, quantity: string, price: string, rate = 2000) => ({
  description,
  quantity,
  unit_price_minor: price,
  tax_rate_bp: rate,
})

function previous(lines: ReturnType<typeof line>[], net: bigint): PreviousInvoice {
  return {
    period_key: "2026-11",
    net_minor: net,
    lines_signature: linesSignature(lines, "2026-11"),
    payment_status: "paid",
    currency: "EUR",
  }
}

describe("a row compared with the last invoice", () => {
  test("the same schedule line naming its own period, stored in another number form, is the same", () => {
    const prev = previous([line("Support November 2026", "8.000", "18000")], 144000n)
    const flags = runItemFlags(prev, {
      net_minor: 144000n,
      lines_signature: linesSignature([line("Support December 2026", "8", "18000")], "2026-12"),
      period_key: "2026-12",
      currency: "EUR",
    })
    expect(flags).toEqual(["Same as November"])
  })

  test("a changed quantity says which line and from what to what", () => {
    const prev = previous([line("Support November 2026", "8", "18000")], 144000n)
    const [changed] = runItemFlags(prev, {
      net_minor: 180000n,
      lines_signature: linesSignature([line("Support December 2026", "10", "18000")], "2026-12"),
      period_key: "2026-12",
      currency: "EUR",
    })
    expect(changed).toBe(
      'Changed since November: quantity of "Support December 2026" was 8, now 10',
    )
  })

  test("a line added says so and the new amount", () => {
    const prev = previous([line("Retainer November 2026", "1", "150000")], 150000n)
    const [changed] = runItemFlags(prev, {
      net_minor: 170000n,
      lines_signature: linesSignature(
        [line("Retainer December 2026", "1", "150000"), line("Hosting", "1", "20000")],
        "2026-12",
      ),
      period_key: "2026-12",
      currency: "EUR",
    })
    expect(changed).toBe('Changed since November: line added: "Hosting"')
  })

  test("several changes say the amount, the first two and how many more", () => {
    const prev = previous(
      [line("A", "1", "100"), line("B", "1", "100"), line("C", "1", "100")],
      300n,
    )
    const [changed] = runItemFlags(prev, {
      net_minor: 900n,
      lines_signature: linesSignature(
        [line("A", "3", "100"), line("B", "3", "100"), line("C", "3", "100")],
        "2026-12",
      ),
      period_key: "2026-12",
      currency: "EUR",
    })
    expect(changed).toBe(
      'Changed since November: amount was 3.00 EUR, now 9.00 EUR excl.; quantity of "A" was 1, now 3; quantity of "B" was 1, now 3; 1 more line change',
    )
    // A row's flags are stored joined by " · ": a change never splits into two flags.
    expect(changed).not.toContain(" · ")
  })

  test("a price and a VAT rate change name both", () => {
    const prev = previous([line("Licence", "1", "10000", 2000)], 10000n)
    const [changed] = runItemFlags(prev, {
      net_minor: 12000n,
      lines_signature: linesSignature([line("Licence", "1", "12000", 1000)], "2026-12"),
      period_key: "2026-12",
      currency: "EUR",
    })
    expect(changed).toBe(
      'Changed since November: amount was 100.00 EUR, now 120.00 EUR excl.; price of "Licence" was 100.00 EUR, now 120.00 EUR; VAT rate of "Licence" was 20%, now 10%',
    )
  })
})
