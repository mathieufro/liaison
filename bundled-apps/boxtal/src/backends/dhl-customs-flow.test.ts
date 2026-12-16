// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL customs through create_shipment (S18 part, S27, A11, A15, A30): a USD invoice is declared
// in USD with the org's VAT and EORI and the invoice number, even without an EUR rate, while the
// same invoice through Boxtal keeps today's FX refusal verbatim; a missing EORI refuses a
// customs-declarable create before anything is sent (and says so on the prep row) but never an
// EU one; an EUR-entered customs override on a foreign-currency invoice cannot reach DHL; a lane
// without customs declares the invoice goods value (B2 H1).
import { afterEach, describe, expect, it } from "bun:test"
import type { BoxtalToolCtx } from "../ctx"
import {
  CreateBudgetTestAccess,
  createShipment,
  createShipmentPreflight,
  shipmentDraftSetCustomsPersist,
} from "../shipment"
import { boxtalBackend } from "./boxtal/index"
import { INVOICE, makeCtx, RECIPIENT_ADDRESS } from "./create-test-kit"
import { DhlBackendTestAccess, dhlBackend } from "./dhl/index"
import { DHL_INPUT, dhlHarness, shipmentRow, TEST_EORI } from "./dhl-create-test-kit"
import { BackendsTestAccess } from "./index"

afterEach(() => {
  BackendsTestAccess.reset()
  DhlBackendTestAccess.reset()
  CreateBudgetTestAccess.reset()
})

const ISSUER = {
  id: "ip-1",
  legal_name: "Fabrikam SAS",
  country: "FR",
  vat_id: "FR40123456789",
  siret: "12345678900012",
}

type Invoice = typeof INVOICE & Record<string, unknown>

/** The invoice reads (documents_get / search) and the issuer profile list, scripted. */
function invoicingTool(invoice: Invoice): BoxtalToolCtx["executeTool"] {
  return async (target) => {
    if (target === "invoicing:documents_search") return { status: "completed", result: [invoice] }
    if (target === "invoicing:settings_issuer_profile_list")
      return { status: "completed", result: { items: [ISSUER] } }
    return { status: "completed", result: invoice }
  }
}

const USD_INVOICE: Invoice = {
  ...INVOICE,
  currency: "USD",
  number: "INV-2026-0042",
  issued_at: "2026-12-10 09:00:00+00",
  issuer_profile_id: "ip-1",
  type: "invoice",
}

function bodyOf(h: ReturnType<typeof dhlHarness>, i = 0): Record<string, unknown> {
  const raw = h.calls.shipments[i]?.body
  if (!raw) throw new Error(`no POST ${i}`)
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== "object" || parsed === null) throw new Error("body")
  return { ...parsed }
}

function get(v: unknown, ...path: string[]): unknown {
  let cur = v
  for (const k of path) {
    if (typeof cur !== "object" || cur === null || !(k in cur)) return undefined
    cur = Object.entries(cur).find(([key]) => key === k)?.[1]
  }
  return cur
}

// Today's Boxtal refusal for a non-EUR invoice without a rate (A30: verbatim).
const BOXTAL_FX_REFUSAL =
  "This invoice is in the invoice currency and Boxtal declares in EUR, but no conversion rate could be derived " +
  "(the invoice has no linked Shopify order, or the order carries no EUR total). Set each " +
  "article's value in EUR with shipment_draft_set_customs (patch.unitValue, a number) before " +
  "creating the shipment. sending the invoice figure unconverted would over-declare the parcel at customs."

describe("DHL customs in the invoice currency (S18, S27, A11)", () => {
  it("FR->US USD invoice without a rate: DHL declares USD with VAT, EOR and the invoice (A30)", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({ extra: { executeTool: invoicingTool(USD_INVOICE) } })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error ?? null).toBeNull()
    expect(h.calls.shipments).toHaveLength(1)
    const body = bodyOf(h)
    expect(get(body, "content", "declaredValueCurrency")).toBe("USD")
    expect(get(body, "content", "declaredValue")).toBe(100)
    // B3 L5: the row keeps what DHL was declared, not an EUR sum.
    expect(shipmentRow(h.db)).toMatchObject({ currency: "USD", declared_total: 100 })
    const decl = get(body, "content", "exportDeclaration")
    expect(get(decl, "invoice")).toEqual({ number: "INV-2026-0042", date: "2026-12-10" })
    const lines = get(decl, "lineItems")
    expect(Array.isArray(lines) ? lines[0] : null).toMatchObject({
      price: 100,
      quantity: { value: 1, unitOfMeasurement: "PCS" },
      commodityCodes: [{ typeCode: "outbound", value: "851762" }],
      manufacturerCountry: "FR",
    })
    expect(get(body, "customerDetails", "shipperDetails", "registrationNumbers")).toEqual([
      { typeCode: "VAT", number: "FR40123456789", issuerCountryCode: "FR" },
      { typeCode: "EOR", number: TEST_EORI, issuerCountryCode: "FR" },
    ])
  })

  it("the same invoice through Boxtal alone keeps today's refusal, nothing sent (A30)", async () => {
    const { ctx } = makeCtx({ extra: { executeTool: invoicingTool(USD_INVOICE) } })
    const res = await createShipment(ctx, { ...DHL_INPUT, offer_code: "CHRP-Chrono18" })
    expect(res.error).toEqual({ code: "unresolved_lines", message: BOXTAL_FX_REFUSAL })
  })

  it("with DHL also connected, a Boxtal offer still gets the refusal verbatim, after the re-quote", async () => {
    BackendsTestAccess.set([boxtalBackend, dhlBackend])
    const h = dhlHarness({
      boxtalCotation: true,
      extra: { executeTool: invoicingTool(USD_INVOICE) },
    })
    const res = await createShipment(h.ctx, {
      ...DHL_INPUT,
      offer_code: "CHRP-Chrono18",
      quoted_price_ttc: 9.36,
    })
    expect(res.error).toEqual({ code: "unresolved_lines", message: BOXTAL_FX_REFUSAL })
    expect(h.calls.shipments).toHaveLength(0)
    expect(shipmentRow(h.db)).toBeUndefined()
  })

  it("an EUR-entered customs value on a USD invoice is refused for DHL, naming the line", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({ extra: { executeTool: invoicingTool(USD_INVOICE) } })
    await shipmentDraftSetCustomsPersist(h.ctx, {
      draft_id: "doc-1",
      index: 0,
      patch: { unitValue: 90 },
    })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error?.code).toBe("customs_override_currency")
    expect(res.error?.message).toContain("Tessera touchpad")
    expect(h.calls.shipments).toHaveLength(0)
  })
})

describe("EORI guard (A15)", () => {
  it("FR->US without the shipper EORI: refused before anything is written or sent", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({ eori: null })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error?.code).toBe("shipper_eori_required")
    expect(res.error?.message).toBe(
      "DHL Express needs the shipper EORI for customs: set it in Shipping settings (shipper_eori)",
    )
    expect(h.calls.shipments).toHaveLength(0)
    expect(shipmentRow(h.db)).toBeUndefined()
    // The prep row's actionable line names the setting.
    expect(h.db.__all("prep_quote")[0]?.quote_error).toBe(res.error?.message)
  })

  it("the stage-time preflight refuses it too, so no approval is parked", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({ eori: null })
    const res = await createShipmentPreflight(h.ctx, DHL_INPUT)
    expect("error" in res ? res.error.code : null).toBe("shipper_eori_required")
    // B3 L6: the prep row's line names the setting from stage too.
    expect(h.db.__all("prep_quote")[0]?.quote_error).toBe("error" in res ? res.error.message : "")
  })

  const DE_INVOICE: Invoice = { ...INVOICE, counterparty_country: "DE" }
  const DE_INPUT = {
    ...DHL_INPUT,
    recipient_phone: "+493012345678",
    recipient_address: {
      ...RECIPIENT_ADDRESS,
      phone: "+493012345678",
      street: "Unter den Linden 1",
      city: "Berlin",
      postalCode: "10117",
      countryIsoCode: "DE",
      state: undefined,
    },
  }

  it("FR->DE without the EORI proceeds: one POST, no declaration, the invoice goods value", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({ eori: null, extra: { executeTool: invoicingTool(DE_INVOICE) } })
    const res = await createShipment(h.ctx, DE_INPUT)
    expect(res.error ?? null).toBeNull()
    expect(h.calls.shipments).toHaveLength(1)
    const body = bodyOf(h)
    expect(get(body, "content", "isCustomsDeclarable")).toBe(false)
    expect(get(body, "content", "exportDeclaration")).toBeUndefined()
    expect(get(body, "content", "declaredValue")).toBe(100)
    expect(get(body, "content", "declaredValueCurrency")).toBe("EUR")
    expect(get(body, "customerDetails", "shipperDetails", "registrationNumbers")).toBeUndefined()
  })

  it("FR->FR (B2 H1): a domestic DHL create buys, declaring the invoice goods value", async () => {
    BackendsTestAccess.set([dhlBackend])
    const FR_INVOICE: Invoice = { ...INVOICE, counterparty_country: "FR" }
    const h = dhlHarness({ extra: { executeTool: invoicingTool(FR_INVOICE) } })
    const res = await createShipment(h.ctx, {
      ...DE_INPUT,
      recipient_phone: "+33612345678",
      recipient_address: {
        ...DE_INPUT.recipient_address,
        phone: "+33612345678",
        street: "1 Rue de la Paix",
        city: "Lyon",
        postalCode: "69001",
        countryIsoCode: "FR",
      },
    })
    expect(res.error ?? null).toBeNull()
    expect(h.calls.shipments).toHaveLength(1)
    expect(get(bodyOf(h), "content", "declaredValue")).toBe(100)
    expect(shipmentRow(h.db)).toMatchObject({ order_status: "CONFIRMED" })
  })
})
