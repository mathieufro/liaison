// SPDX-License-Identifier: FSL-1.1-ALv2
//
// combineOffers: one cheapest-first list across backends with the seller on every offer (S29),
// Boxtal's resold DHL hidden while DHL direct is ready (A12), every failed backend disclosed
// (HB-P4-8, edge 22), the address refusal first when nobody priced (C3), and a single backend
// left exactly as it answered (A55).
import { describe, expect, it } from "bun:test"
import type { NeutralOffer } from "../backends/types"
import { type BackendAnswer, combineOffers } from "./combine"

function offer(
  code: string,
  carrier: string,
  carrierCode: string,
  price: number,
  extra: Partial<NeutralOffer> = {},
): NeutralOffer {
  return {
    offer_code: code,
    carrier,
    carrier_code: carrierCode,
    service: "Standard",
    service_code: "Standard",
    price_ht: price,
    price_ttc: price * 1.2,
    currency: "EUR",
    collection_date: "2026-12-16",
    delivery_date: "2026-12-18",
    insurance_ht: null,
    needs_relay_point: false,
    collection_type: "COMPANY",
    pickup_at_sender: true,
    ...extra,
  }
}

const dhlOffer = (code: string, price: number, extra: Partial<NeutralOffer> = {}) =>
  offer(code, "DHL Express", "DHL", price, {
    backend: "dhl_express",
    seller_label: "DHL Express direct",
    ...extra,
  })

const boxtal = (offers: NeutralOffer[]): BackendAnswer => ({
  backend: "boxtal",
  seller: "Boxtal",
  offers,
})
const dhl = (offers: NeutralOffer[]): BackendAnswer => ({
  backend: "dhl_express",
  seller: "DHL Express",
  offers,
})

const MULTI = { multi: true, hideBoxtalDhl: true }

describe("combineOffers", () => {
  it("S29: DHL 30 + Boxtal 25 and 40 -> 25, 30, 40, each with its seller", () => {
    const res = combineOffers(
      [
        boxtal([
          offer("UPSE-Standard", "UPS", "UPSE", 25),
          offer("FEDX-Priority", "FedEx", "FEDX", 40),
        ]),
        dhl([dhlOffer("P", 30)]),
      ],
      MULTI,
    )
    expect(res.error).toBeUndefined()
    expect(res.backend_errors).toEqual([])
    expect(res.offers.map((o) => [o.offer_code, o.price_ht, o.backend, o.seller_label])).toEqual([
      ["UPSE-Standard", 25, "boxtal", "via Boxtal"],
      ["P", 30, "dhl_express", "DHL Express direct"],
      ["FEDX-Priority", 40, "boxtal", "via Boxtal"],
    ])
  })

  it("equal prices: the shorter transit first, then the earlier delivery", () => {
    const res = combineOffers(
      [
        boxtal([
          offer("UPSE-Standard", "UPS", "UPSE", 30, { transit_days: 3 }),
          offer("FEDX-Priority", "FedEx", "FEDX", 30, { delivery_date: "2026-12-17" }),
        ]),
        dhl([dhlOffer("P", 30, { transit_days: 1 })]),
      ],
      MULTI,
    )
    expect(res.offers.map((o) => o.offer_code)).toEqual(["P", "UPSE-Standard", "FEDX-Priority"])
  })

  it("A12: a Boxtal DHLE offer is hidden while DHL direct is ready, shown when re-enabled", () => {
    const answers = [
      boxtal([
        offer("DHLE-ExpressWorldwide", "DHL Express", "DHLE", 20),
        offer("UPSE-Standard", "UPS", "UPSE", 25),
      ]),
      dhl([dhlOffer("P", 30)]),
    ]
    const hidden = combineOffers(answers, MULTI)
    expect(hidden.offers.map((o) => o.offer_code)).toEqual(["UPSE-Standard", "P"])
    const shown = combineOffers(answers, { multi: true, hideBoxtalDhl: false })
    expect(shown.offers.map((o) => [o.offer_code, o.seller_label])).toEqual([
      ["DHLE-ExpressWorldwide", "via Boxtal"],
      ["UPSE-Standard", "via Boxtal"],
      ["P", "DHL Express direct"],
    ])
  })

  it("edge 22: DHL over quota beside Boxtal offers -> Boxtal offers and the disclosure", () => {
    const res = combineOffers(
      [
        boxtal([offer("UPSE-Standard", "UPS", "UPSE", 25)]),
        {
          backend: "dhl_express",
          seller: "DHL Express",
          error: {
            code: "carrier_quota",
            message: "DHL Express: daily quota reached.",
            kind: "quota",
          },
        },
      ],
      MULTI,
    )
    expect(res.error).toBeUndefined()
    expect(res.offers.map((o) => o.offer_code)).toEqual(["UPSE-Standard"])
    expect(res.backend_errors).toEqual([
      {
        backend: "dhl_express",
        code: "carrier_quota",
        message: "DHL Express: daily quota reached.",
      },
    ])
  })

  it("a backend that priced nothing is disclosed too", () => {
    const res = combineOffers([boxtal([offer("UPSE-Standard", "UPS", "UPSE", 25)]), dhl([])], MULTI)
    expect(res.backend_errors).toEqual([
      {
        backend: "dhl_express",
        code: "no_offers",
        message: "DHL Express returned no offer for this shipment.",
      },
    ])
  })

  it("both fail: the address refusal is the error, both are disclosed", () => {
    const res = combineOffers(
      [
        {
          backend: "boxtal",
          seller: "Boxtal",
          error: { code: "cotation_error", message: "Boxtal timed out.", kind: "upstream" },
        },
        {
          backend: "dhl_express",
          seller: "DHL Express",
          error: { code: "address_refused", message: "DHL Express: postal code.", kind: "address" },
        },
      ],
      MULTI,
    )
    expect(res.offers).toEqual([])
    expect(res.error).toEqual({ code: "address_refused", message: "DHL Express: postal code." })
    expect(res.backend_errors.map((e) => e.backend)).toEqual(["boxtal", "dhl_express"])
  })

  it("a single backend: input order, no key added, no disclosure", () => {
    const offers = [
      offer("UPSE-Standard", "UPS", "UPSE", 40),
      offer("FEDX-Priority", "FedEx", "FEDX", 25),
    ]
    const res = combineOffers([boxtal(offers)], { multi: false, hideBoxtalDhl: false })
    expect(res.offers).toEqual(offers)
    expect(res.offers.every((o) => !("backend" in o) && !("seller_label" in o))).toBe(true)
    expect(res.backend_errors).toEqual([])
    expect("error" in res).toBe(false)
    const failed = combineOffers(
      [{ backend: "boxtal", seller: "Boxtal", error: { code: "cotation_invalid", message: "no" } }],
      { multi: false, hideBoxtalDhl: false },
    )
    expect(failed).toEqual({
      offers: [],
      backend_errors: [],
      error: { code: "cotation_invalid", message: "no" },
    })
    expect(combineOffers([boxtal([])], { multi: false, hideBoxtalDhl: false })).toEqual({
      offers: [],
      backend_errors: [],
    })
  })
})
