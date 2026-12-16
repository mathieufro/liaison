// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL returns (S24, D10, A7): a return label is bought on our account (shipper account = the
// connection's, the payer) with our own customs document; a return from outside the sender
// country needs Import Express on the account and is refused before any call when it is off.
// A return declares `return` as its export reason, anchors on the sale invoice (INV) or the
// return proforma (PNV), books no pickup, and never asks DHL's own return invoice template.
import { describe, expect, it } from "bun:test"
import { createMockDb } from "../../test-db"
import type { CarrierCtx, CreateRequest, HostFetch } from "../types"
import { createBody } from "./create"
import { dhlBackend } from "./index"
import { withPaperlessTrade } from "./plt"
import { dhlOffer } from "./rates.testutil"

const NOW = Date.UTC(2026, 11, 16, 9, 0, 0)
const OPTS = { accountNumber: "123456789", nowMs: NOW }

type Party = CreateRequest["from"]

const ORG: Party = {
  type: "BUSINESS",
  contact: {
    email: "ship@fabrikam.example",
    phone: "+33123456789",
    company: "Fabrikam SAS",
    lastName: "Martin",
    firstName: "Claire",
  },
  location: {
    city: "Paris",
    street: "10 Rue de Rivoli",
    postalCode: "75001",
    countryIsoCode: "FR",
  },
}

type Country = "US" | "CH" | "DE" | "FR"

function customer(country: Country): Party {
  const location =
    country === "US"
      ? {
          city: "New York",
          state: "NY",
          street: "350 5th Ave",
          postalCode: "10118",
          countryIsoCode: "US",
        }
      : country === "CH"
        ? { city: "Geneva", street: "Rue du Rhone 1", postalCode: "1204", countryIsoCode: "CH" }
        : country === "DE"
          ? {
              city: "Berlin",
              street: "Unter den Linden 1",
              postalCode: "10117",
              countryIsoCode: "DE",
            }
          : { city: "Lyon", street: "1 Place Bellecour", postalCode: "69002", countryIsoCode: "FR" }
  return {
    type: "BUSINESS",
    contact: {
      email: "ops@acme.example",
      phone: "+12125550100",
      company: "Acme Corp",
      lastName: "Lee",
      firstName: "Ann",
    },
    location,
  }
}

/** A return as create_shipment builds it: the customer ships, we receive. */
function returnRequest(from: Country, patch: Partial<CreateRequest> = {}): CreateRequest {
  const declarable = from === "US" || from === "CH"
  return {
    offer_code: "P",
    is_return: true,
    from: customer(from),
    to: ORG,
    parcels: [{ weight: 2, length: 30, width: 20, height: 10 }],
    declared: { total: 240, currency: "USD" },
    customs: {
      attach: declarable,
      reason: "RETURN",
      articles: [
        {
          description: "Touchpad",
          quantity: 2,
          unitWeight: 0.5,
          unitValue: { value: 110, currency: "EUR" },
          invoiceUnitValue: { value: 120, currency: "USD" },
          originCountry: "FR",
          tariffNumber: "851762",
        },
      ],
      anchor: {
        kind: "invoice",
        number: "INV-2026-0042",
        date: "2026-12-10",
        pdfBase64: async () => "JVBERi0xLjQK",
      },
    },
    registration: {
      shipper_vat: "FR40123456789",
      shipper_eori: "FR12345678900012",
      sdt: null,
      receiver_vat: null,
    },
    content_code: null,
    external_id: "#1001",
    label_format: "PDF_A4",
    // The published rates list WY on every product.
    offer: dhlOffer(120, 20),
    ...patch,
  }
}

function ctxWith(importExpress: boolean | null) {
  const urls: string[] = []
  const fetch: HostFetch = async (url) => {
    urls.push(url)
    return { status: 500, headers: {}, body: "{}" }
  }
  const db = createMockDb()
  if (importExpress !== null) {
    db.__seed("app_config", [
      { id: "cfg-ie", key: "dhl_import_express_enabled", value: importExpress },
    ])
  }
  const ctx: CarrierCtx = {
    fetch,
    connections: {
      dhl_express: {
        getSettings: async () => ({
          values: { environment: "test", accountNumber: "123456789" },
          missing: [] as string[],
        }),
      },
    },
    db,
  }
  return { ctx, urls }
}

function preflightOf(ctx: CarrierCtx, req: CreateRequest) {
  const preflight = dhlBackend.preflight
  if (!preflight) throw new Error("preflight missing")
  return preflight(ctx, req)
}

describe("Import Express (S24, A34)", () => {
  it("DE->FR return with Import Express off: refused naming the country, zero fetch", async () => {
    const { ctx, urls } = ctxWith(null)
    const out = await preflightOf(ctx, returnRequest("DE"))
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.error).toMatchObject({ kind: "validation", code: "dhl_return_needs_import_express" })
    expect(out.error.message).toBe(
      "DHL Express: this return starts outside FR; it needs Import Express on your DHL account (ask DHL, then enable it in Shipping settings)",
    )
    expect(urls).toHaveLength(0)
  })

  it("CH->FR return with Import Express on: accepted", async () => {
    const { ctx } = ctxWith(true)
    expect((await preflightOf(ctx, returnRequest("CH"))).ok).toBe(true)
  })

  // P4 T12 supersedes A38: a US sender has no time-zone rule, and a return then plans the next
  // business day at 12:00 GMT+00:00 instead of being refused (UNVERIFIED against DHL until T18).
  it("US->FR return: Import Express off refused; on -> accepted, planned in GMT+00:00", async () => {
    const off = ctxWith(false)
    const refused = await preflightOf(off.ctx, returnRequest("US"))
    expect(refused.ok ? null : refused.error.code).toBe("dhl_return_needs_import_express")
    const on = ctxWith(true)
    expect((await preflightOf(on.ctx, returnRequest("US"))).ok).toBe(true)
    expect(on.urls).toHaveLength(0)
    expect(createBody(returnRequest("US"), OPTS).plannedShippingDateAndTime).toMatch(
      /^\d{4}-\d{2}-\d{2}T12:00:00 GMT\+00:00$/,
    )
  })

  it("FR->FR return: no Import Express needed", async () => {
    const { ctx } = ctxWith(false)
    expect((await preflightOf(ctx, returnRequest("FR"))).ok).toBe(true)
  })

  it("an outbound create to DE never reads as a return", async () => {
    const { ctx } = ctxWith(false)
    const outbound = returnRequest("DE", { is_return: false })
    expect((await preflightOf(ctx, { ...outbound, from: ORG, to: customer("DE") })).ok).toBe(true)
  })
})

describe("the return body (S24, A7)", () => {
  it("FR->FR: not declarable (no export reason), our account pays", () => {
    const body = createBody(returnRequest("FR"), OPTS)
    expect(body.content.isCustomsDeclarable).toBe(false)
    expect(body.content.exportDeclaration).toBeUndefined()
    expect(body.accounts).toEqual([{ typeCode: "shipper", number: "123456789" }])
    expect(body.customerDetails.shipperDetails.postalAddress.countryCode).toBe("FR")
    expect(body.customerDetails.receiverDetails.postalAddress.cityName).toBe("Paris")
  })

  it("CH->FR: `return` on the declaration and every line, the org numbers on our (receiver) side", () => {
    const body = createBody(returnRequest("CH"), OPTS)
    const decl = body.content.exportDeclaration
    expect(decl?.exportReasonType).toBe("return")
    expect(decl?.lineItems.map((l) => l.exportReasonType)).toEqual(["return"])
    expect(decl?.invoice).toEqual({ number: "INV-2026-0042", date: "2026-12-10" })
    expect(body.accounts[0]).toEqual({ typeCode: "shipper", number: "123456789" })
    expect(body.customerDetails.receiverDetails.registrationNumbers?.[0]).toMatchObject({
      typeCode: "VAT",
      number: "FR40123456789",
    })
  })

  it("a return books no pickup, even when one is asked", () => {
    const body = createBody(
      returnRequest("CH", {
        pickup: { requested: true, close_time: "18:00", location: null },
      }),
      OPTS,
    )
    expect(body.pickup).toEqual({ isRequested: false })
  })

  it("the return proforma is sent as PNV, the sale invoice as INV", async () => {
    const proforma = returnRequest("CH")
    const anchor = proforma.customs.anchor
    if (!anchor) throw new Error("anchor")
    proforma.customs.anchor = { ...anchor, kind: "proforma", number: "PF-7" }
    const pnv = await withPaperlessTrade(proforma, createBody(proforma, OPTS))
    expect(pnv.body.documentImages?.map((d) => d.typeCode)).toEqual(["PNV"])
    const inv = await withPaperlessTrade(returnRequest("CH"), createBody(returnRequest("CH"), OPTS))
    expect(inv.body.documentImages?.map((d) => d.typeCode)).toEqual(["INV"])
  })

  it("never DHL's own return invoice template, nor a `returns` invoice type", async () => {
    const req = returnRequest("CH")
    const { body } = await withPaperlessTrade(req, createBody(req, OPTS))
    const json = JSON.stringify(body)
    expect(json).not.toContain("RET_COM_INVOICE_A4_01")
    expect(json).not.toContain('"invoiceType"')
  })
})
