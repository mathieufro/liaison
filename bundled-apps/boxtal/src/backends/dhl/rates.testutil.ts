// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Test support: the published DHL rates answer re-priced (account total and its tax line), and
// the offer DHL's mapping makes of it. Imported only by `*.test.ts`.
import type { NeutralOffer } from "../types"
import RATES_200 from "./__fixtures__/rates/rates-200-nondoc.json"
import { offersFromRates } from "./rates"

/** The rates answer with the account (BILLC) total `ttc` and tax `tax`, in `currency`. */
export function ratesAnswer(ttc: number, tax: number, currency = "EUR"): unknown {
  const copy = structuredClone(RATES_200)
  for (const p of copy.products) {
    for (const t of p.totalPrice)
      if (t.currencyType === "BILLC") {
        t.price = ttc
        t.priceCurrency = currency
      }
    for (const b of p.totalPriceBreakdown)
      if (b.currencyType === "BILLC") {
        b.priceCurrency = currency
        for (const item of b.priceBreakdown) if (item.typeCode === "STTXA") item.price = tax
      }
  }
  return copy
}

/** The DHL offer (through the real mapping) for that answer. */
export function dhlOffer(ttc: number, tax: number, currency = "EUR"): NeutralOffer {
  const [offer] = offersFromRates(ratesAnswer(ttc, tax, currency))
  if (!offer) throw new Error("no DHL offer mapped")
  return offer
}
