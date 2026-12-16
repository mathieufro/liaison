// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Boxtal-only orgs, pinned (HB-P4-1 / A55). With only the Boxtal backend ready (the DHL backend is
// registered but has no connection), the quote result, the cached prep offers, a prep_list row's
// quote view, the staged offer and the single-backend failure shapes are the literals captured at
// 5a7e85862a, before combined offers existed. Combined offers, the offer key and the disclosure
// write nothing new here: a Boxtal offer never gains `backend`, a result never gains
// `backend_errors`, a row never gains `selected_backend`.
import { afterEach, describe, expect, it } from "bun:test"
import { boxtalFetch, makeCtx } from "../backends/create-test-kit"
import { BackendsTestAccess } from "../backends/index"
import type { HostFetch } from "../backends/types"
import type { OrderCandidate } from "../orders"
import { buildRow, requotePrepRow } from "../prep"
import { resolveStageOffer } from "../prep-selection"
import { quote } from "../shipment"

afterEach(() => BackendsTestAccess.reset())

const CAPTURE = process.env.PIN_CAPTURE === "1"
const capture = (name: string, v: unknown) => {
  if (CAPTURE) console.log(`@@${name}\n${JSON.stringify(v, null, 2)}`)
}

/** The Boxtal fetch of the create kit, with the cotation answered by `cotation`. */
function cotationFetch(cotation: () => Promise<{ status: number; body: string }>): HostFetch {
  const base = boxtalFetch([]).fetch
  return async (url, o) => {
    if (url.includes("/cotation")) return { headers: {}, ...(await cotation()) }
    return base(url, o)
  }
}

// Captured at 5a7e85862a.
const QUOTE_RESULT = {
  offers: [
    {
      offer_code: "CHRP-Chrono18",
      carrier: "Chronopost",
      carrier_code: "CHRP",
      service: "Chrono 18",
      service_code: "Chrono18",
      price_ht: 7.8,
      price_ttc: 9.36,
      currency: "EUR",
      collection_date: "2026-06-01",
      delivery_date: "2026-06-02",
      insurance_ht: null,
      needs_relay_point: false,
      collection_type: null,
      pickup_at_sender: null,
    },
  ],
}

const PREP_OFFER = {
  carrier: "Chronopost",
  service: "Chrono 18",
  offer_code: "CHRP-Chrono18",
  price_ht_minor: 780,
  price_ttc_minor: 936,
  currency: "EUR",
  delivery_date: "2026-06-02",
  eta_business_days: 1,
  is_pickup_point: false,
}
const PREP_OFFERS = [PREP_OFFER]

const PREP_QUOTE_KEYS = ["document_ref", "id", "input_hash", "offers", "quote_error", "quoted_at"]

const ROW_QUOTE_VIEW = {
  cheapest: PREP_OFFER,
  alternates: [],
  offers: PREP_OFFERS,
  selected_offer_code: "CHRP-Chrono18",
  selected: PREP_OFFER,
  quoted_at: "<ts>",
  stale: false,
}

const STAGE_OFFER = {
  offer_code: "CHRP-Chrono18",
  price_ttc_minor: 936,
  currency: "EUR",
  is_pickup_point: false,
  source: "selected" as const,
}

function candidate(): OrderCandidate {
  return {
    order_key: "doc:doc-1",
    shopify_order_id: null,
    order_name: null,
    order_created_at: null,
    customer: "Acme Corp",
    destination: "US",
    order_tags: [],
    financial_status: null,
    cancelled_at: null,
    line_items: [],
    order_total_minor: null,
    currency: "EUR",
    customer_shipping_minor: null,
    customer_shipping_currency: null,
    recipient: null,
    documents: [],
    goods_invoice: null,
    anchor_ref: "doc-1",
    anchor_kind: "invoice",
    anchor_number: "INV-1",
    no_anchor_reason: null,
    category: "sale",
    status: "to_prepare",
    status_note: null,
    staff_note: null,
    excluded: false,
    proforma_pending_approval_id: null,
    proforma_approval_expired: false,
    state: undefined,
  }
}

describe("a Boxtal-only org keeps today's shapes (pinned at 5a7e85862a)", () => {
  it("quote on the golden draft returns the recorded result", async () => {
    const { ctx } = makeCtx()
    const res = await quote(ctx, { draft_id: "doc-1" })
    capture("quote", res)
    expect(res).toEqual(QUOTE_RESULT)
    expect(Object.keys(res)).toEqual(["offers"])
  })

  it("the prep cache, a prep_list row and the staged offer keep their keys", async () => {
    const { ctx, db } = makeCtx()
    const fallback = { destination_country: "US", parcels: [], category: "sale" as const }
    expect(await requotePrepRow(ctx, "doc-1", fallback)).toEqual({ offers: 1, error: null })
    const stored = db.__all("prep_quote").find((r) => r.document_ref === "doc-1")
    capture("prep_quote", stored)
    expect(stored?.offers).toEqual(PREP_OFFERS)
    expect(Object.keys(stored ?? {}).sort()).toEqual(PREP_QUOTE_KEYS)

    await db.insert("prep_state", { document_ref: "doc-1", selected_offer_code: "CHRP-Chrono18" })
    const state = db.__all("prep_state").find((r) => r.document_ref === "doc-1")
    expect(state?.selected_offer_code).toBe("CHRP-Chrono18")
    const row = buildRow({
      candidate: candidate(),
      cached: undefined,
      cachedQuote: {
        document_ref: "doc-1",
        input_hash: null,
        offers: PREP_OFFERS,
        quoted_at: "<ts>",
        quote_error: null,
      },
      legacyState: { document_ref: "doc-1", selected_offer_code: "CHRP-Chrono18" },
      shipment: null,
      coverage: undefined,
      invoicingAvailable: true,
    })
    capture("row_quote", row.quote)
    expect(row.quote).toEqual(ROW_QUOTE_VIEW)
    expect(Object.keys(row.quote)).toEqual(Object.keys(ROW_QUOTE_VIEW))
    expect("backend_errors" in row).toBe(false)

    const staged = await resolveStageOffer(ctx, "doc-1")
    capture("stage", staged)
    expect(staged).toEqual(STAGE_OFFER)
    expect(Object.keys(staged ?? {})).toEqual(Object.keys(STAGE_OFFER))
  })

  it("a classified Boxtal refusal: no offers and the error, nothing else", async () => {
    const xml =
      '<?xml version="1.0"?><cotation><error>Le code postal du destinataire est invalide.</error></cotation>'
    const { ctx } = makeCtx({ fetch: cotationFetch(async () => ({ status: 200, body: xml })) })
    const res = await quote(ctx, { draft_id: "doc-1" })
    capture("refusal", res)
    expect(res).toEqual({
      offers: [],
      error: {
        code: "cotation_invalid",
        message: "Boxtal v1 cotation error [ERROR]: Boxtal cotation error",
      },
    })
  })

  it("a priced empty answer: no offers and no error", async () => {
    const xml = '<?xml version="1.0"?><cotation><shipment></shipment></cotation>'
    const { ctx } = makeCtx({ fetch: cotationFetch(async () => ({ status: 200, body: xml })) })
    const res = await quote(ctx, { draft_id: "doc-1" })
    capture("empty", res)
    expect(res).toEqual({ offers: [] })
  })

  it("an unclassified throw propagates", async () => {
    const { ctx } = makeCtx({
      fetch: cotationFetch(async () => {
        throw new TypeError("socket hang up")
      }),
    })
    await expect(quote(ctx, { draft_id: "doc-1" })).rejects.toThrow("socket hang up")
  })
})
