// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The prep selection keyed by (seller, code): the row view and staging pick the offer of the
// stored seller, a selection without a seller matches by code, and the prep cache keeps the seller
// and the disclosure only while several backends quoted (A55).
import { afterEach, describe, expect, it } from "bun:test"
import { FakeRefusal, fakeBackend, makeCtx, OFFER, OUTCOME } from "./backends/create-test-kit"
import { BackendsTestAccess } from "./backends/index"
import type { NeutralCarrierError } from "./backends/types"
import { requotePrepRow } from "./prep"
import { matchesOfferKey, pickSelectedOffer, resolveStageOffer } from "./prep-selection"

afterEach(() => BackendsTestAccess.reset())

const BOXTAL = { offer_code: "P", price_ttc_minor: 100, currency: "EUR" }
const DHL = { offer_code: "P", price_ttc_minor: 200, currency: "EUR", backend: "dhl_express" }
const FALLBACK = { destination_country: "US", parcels: [], category: "sale" as const }

describe("pickSelectedOffer and matchesOfferKey", () => {
  it("the stored seller picks its offer; an offer with no seller is Boxtal's", () => {
    expect(pickSelectedOffer([BOXTAL, DHL], "P", false, "dhl_express")).toBe(DHL)
    expect(pickSelectedOffer([DHL, BOXTAL], "P", false, "boxtal")).toBe(BOXTAL)
    expect(pickSelectedOffer([BOXTAL], "P", false, "dhl_express")).toBeNull()
  })

  it("a key without a seller matches by code; a stale quote voids the choice", () => {
    expect(pickSelectedOffer([BOXTAL, DHL], "P", false)).toBe(BOXTAL)
    expect(matchesOfferKey(DHL, "P", null)).toBe(true)
    expect(pickSelectedOffer([BOXTAL, DHL], "P", true, "dhl_express")).toBeNull()
  })
})

describe("resolveStageOffer and the prep cache", () => {
  it("staging returns the selected seller's offer and its backend", async () => {
    const { ctx, db } = makeCtx()
    await db.insert("prep_quote", { document_ref: "doc-1", offers: [BOXTAL, DHL] })
    await db.insert("prep_state", {
      document_ref: "doc-1",
      selected_offer_code: "P",
      selected_backend: "dhl_express",
    })
    expect(await resolveStageOffer(ctx, "doc-1")).toEqual({
      offer_code: "P",
      price_ttc_minor: 200,
      currency: "EUR",
      is_pickup_point: false,
      source: "selected",
      backend: "dhl_express",
    })
  })

  it("several backends: the cache keeps each offer's seller and the disclosure, cleared later", async () => {
    let dhlFails = true
    BackendsTestAccess.set([
      fakeBackend("boxtal", [OUTCOME]),
      fakeBackend("dhl_express", [OUTCOME], [], {
        quote: async () => {
          if (dhlFails) throw new FakeRefusal("quota")
          return [
            {
              ...OFFER,
              offer_code: "DHL-P",
              backend: "dhl_express",
              seller_label: "DHL Express direct",
            },
          ]
        },
        classifyError: (err: unknown): NeutralCarrierError | null =>
          err instanceof FakeRefusal
            ? { kind: "quota", code: "carrier_quota", message: "over quota" }
            : null,
      }),
    ])
    const { ctx, db } = makeCtx()
    await requotePrepRow(ctx, "doc-1", FALLBACK)
    const first = db.__all("prep_quote")[0]
    expect(first?.offers).toMatchObject([
      { offer_code: "CHRP-Chrono18", backend: "boxtal", seller_label: "via Boxtal" },
    ])
    expect(first?.backend_errors).toEqual([
      { backend: "dhl_express", code: "carrier_quota", message: "over quota" },
    ])
    dhlFails = false
    await requotePrepRow(ctx, "doc-1", FALLBACK)
    const second = db.__all("prep_quote")[0]
    expect(second?.backend_errors).toBeNull()
    expect(second?.offers).toHaveLength(2)
  })
})
