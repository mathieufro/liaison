// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL customs (S18 part, S27, A11, A15): a customs-declarable body carries the export declaration
// in the invoice currency (lines, invoice number and date, reason), the declared value is the sum
// of the line totals in that currency (no FX), the org's registration numbers (VAT, EOR, SDT for
// the destination) and the buyer's VAT when known; a domestic or intra-EU body carries none of
// it. A customs-declarable request without the shipper EORI is refused before any call.
import { describe, expect, it } from "bun:test"
import { carrierReferenceOf } from "../rows"
import type { CreateRequest } from "../types"
import { createBody } from "./create"
import { exportDeclarationOf, exportReasonTypeOf, registrationNumbersOf } from "./customs"
import { dhlPreflight } from "./preflight"

const NOW = Date.UTC(2026, 11, 16, 9, 0, 0)
const OPTS = { accountNumber: "123456789", nowMs: NOW }

const REGISTRATION = {
  shipper_vat: "FR40123456789",
  shipper_eori: "FR12345678900012",
  sdt: null,
  receiver_vat: null,
}

function request(patch: Partial<CreateRequest> = {}): CreateRequest {
  return {
    offer_code: "P",
    from: {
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
    },
    to: {
      type: "BUSINESS",
      contact: {
        email: "ops@acme.example",
        phone: "+12125550100",
        company: "Acme Corp",
        lastName: "Lee",
        firstName: "Ann",
      },
      location: {
        city: "New York",
        state: "NY",
        street: "350 5th Ave",
        postalCode: "10118",
        countryIsoCode: "US",
      },
    },
    parcels: [{ weight: 2, length: 30, width: 20, height: 10 }],
    // The Boxtal figure (EUR, converted): the DHL body never reads it on a declarable route.
    declared: { total: 330, currency: "EUR" },
    customs: {
      attach: true,
      reason: "SALE",
      articles: [
        {
          description: "Touchpad",
          quantity: 3,
          unitWeight: 0.5,
          unitValue: { value: 110, currency: "EUR" },
          invoiceUnitValue: { value: 120, currency: "USD" },
          originCountry: "FR",
          tariffNumber: "851762",
        },
        {
          description: "Cable",
          quantity: 2,
          unitWeight: 0.1,
          unitValue: { value: 9.2, currency: "EUR" },
          invoiceUnitValue: { value: 10, currency: "USD" },
          originCountry: "CN",
          tariffNumber: "854442",
        },
      ],
      anchor: {
        kind: "invoice",
        number: "INV-2026-0042",
        date: "2026-12-10",
        pdfBase64: async () => null,
      },
    },
    content_code: null,
    external_id: "#1001",
    label_format: "PDF_A4",
    carrier_reference: carrierReferenceOf("#1001", "3f2a9c41-7d0e-4b6a-9f00-123456789abc"),
    registration: REGISTRATION,
    ...patch,
  }
}

function to(country: string, extra: Partial<CreateRequest["to"]["location"]> = {}) {
  const base = request().to
  return {
    ...base,
    location: {
      city: "City",
      street: "1 Main St",
      postalCode: "12345",
      countryIsoCode: country,
      ...extra,
    },
  }
}

describe("export declaration (S18, S27)", () => {
  it("FR->US on a USD invoice: lines and declared value in USD, never the EUR figure", () => {
    const body = createBody(request(), OPTS)
    expect(body.content.declaredValue).toBe(380)
    expect(body.content.declaredValueCurrency).toBe("USD")
    const decl = body.content.exportDeclaration
    expect(decl).toBeDefined()
    expect(decl?.lineItems).toEqual([
      {
        number: 1,
        description: "Touchpad",
        price: 120,
        quantity: { value: 3, unitOfMeasurement: "PCS" },
        commodityCodes: [{ typeCode: "outbound", value: "851762" }],
        exportReasonType: "commercial_purpose_or_sale",
        manufacturerCountry: "FR",
        weight: { netValue: 1.5, grossValue: 1.5 },
      },
      {
        number: 2,
        description: "Cable",
        price: 10,
        quantity: { value: 2, unitOfMeasurement: "PCS" },
        commodityCodes: [{ typeCode: "outbound", value: "854442" }],
        exportReasonType: "commercial_purpose_or_sale",
        manufacturerCountry: "CN",
        weight: { netValue: 0.2, grossValue: 0.2 },
      },
    ])
    expect(decl?.invoice).toEqual({ number: "INV-2026-0042", date: "2026-12-10" })
    expect(decl?.exportReasonType).toBe("commercial_purpose_or_sale")
  })

  it("the shipper carries VAT and EOR issued by its country (A11)", () => {
    const body = createBody(request(), OPTS)
    expect(body.customerDetails.shipperDetails.registrationNumbers).toEqual([
      { typeCode: "VAT", number: "FR40123456789", issuerCountryCode: "FR" },
      { typeCode: "EOR", number: "FR12345678900012", issuerCountryCode: "FR" },
    ])
    expect(body.customerDetails.receiverDetails.registrationNumbers).toBeUndefined()
  })

  it("FR->GB with a GB SDT entry adds SDT issued by GB", () => {
    const body = createBody(
      request({
        to: to("GB"),
        registration: { ...REGISTRATION, sdt: "GB123456789" },
      }),
      OPTS,
    )
    expect(body.customerDetails.shipperDetails.registrationNumbers).toContainEqual({
      typeCode: "SDT",
      number: "GB123456789",
      issuerCountryCode: "GB",
    })
  })

  it("the buyer's VAT from the anchor document goes on the receiver", () => {
    const body = createBody(
      request({ to: to("CH"), registration: { ...REGISTRATION, receiver_vat: "CHE123456789" } }),
      OPTS,
    )
    expect(body.customerDetails.receiverDetails.registrationNumbers).toEqual([
      { typeCode: "VAT", number: "CHE123456789", issuerCountryCode: "CH" },
    ])
  })

  it("B3 L3: the buyer's VAT issuer is its prefix, not the ship-to country; XI is GB", () => {
    const de = createBody(
      request({ to: to("US"), registration: { ...REGISTRATION, receiver_vat: "DE123456789" } }),
      OPTS,
    )
    expect(de.customerDetails.receiverDetails.registrationNumbers).toEqual([
      { typeCode: "VAT", number: "DE123456789", issuerCountryCode: "DE" },
    ])
    const xi = createBody(
      request({ to: to("US"), registration: { ...REGISTRATION, receiver_vat: "XI123456789" } }),
      OPTS,
    )
    expect(xi.customerDetails.receiverDetails.registrationNumbers).toEqual([
      { typeCode: "VAT", number: "XI123456789", issuerCountryCode: "GB" },
    ])
  })

  it("a return puts the org's numbers on the org's side (the receiver)", () => {
    const req = request()
    const numbers = registrationNumbersOf({ ...req, from: req.to, to: req.from, is_return: true })
    expect(numbers.shipper).toEqual([])
    expect(numbers.receiver.map((n) => n.typeCode)).toEqual(["VAT", "EOR"])
  })

  it("FR->DE (not declarable): no export declaration, no registration numbers (edge 14)", () => {
    const req = request({
      to: to("DE"),
      declared: { total: 380, currency: "USD" },
      customs: { ...request().customs, attach: false },
    })
    expect(exportDeclarationOf(req)).toBeNull()
    const body = createBody(req, OPTS)
    expect(body.content.exportDeclaration).toBeUndefined()
    expect(body.content.isCustomsDeclarable).toBe(false)
    expect(body.content.declaredValue).toBe(380)
    expect(body.content.declaredValueCurrency).toBe("USD")
    expect(body.customerDetails.shipperDetails.registrationNumbers).toBeUndefined()
  })

  it("maps the customs reason: repair and return -> return, gift -> gift (DT-13)", () => {
    expect(exportReasonTypeOf("SALE")).toBe("commercial_purpose_or_sale")
    expect(exportReasonTypeOf("REPAIR")).toBe("return")
    expect(exportReasonTypeOf("RETURN")).toBe("return")
    expect(exportReasonTypeOf("GIFT")).toBe("gift")
    const repair = createBody(
      request({ customs: { ...request().customs, reason: "REPAIR" } }),
      OPTS,
    )
    expect(repair.content.exportDeclaration?.exportReasonType).toBe("return")
  })

  it("an article without an invoice figure declares its unit value as is", () => {
    const req = request()
    const [first] = req.customs.articles
    if (!first) throw new Error("fixture")
    const { invoiceUnitValue: _drop, ...plain } = first
    const decl = exportDeclarationOf({ ...req, customs: { ...req.customs, articles: [plain] } })
    expect(decl?.lineItems[0]?.price).toBe(110)
    expect(decl?.currency).toBe("EUR")
  })
})

describe("EORI guard (A15)", () => {
  it("a customs-declarable request without the shipper EORI is refused, naming the setting", () => {
    const refused = dhlPreflight(request({ registration: { ...REGISTRATION, shipper_eori: null } }))
    expect(refused).toEqual({
      ok: false,
      error: {
        kind: "validation",
        code: "shipper_eori_required",
        message:
          "DHL Express needs the shipper EORI for customs: set it in Shipping settings (shipper_eori)",
      },
    })
  })

  it("no registration at all on a declarable request is the same refusal", () => {
    const refused = dhlPreflight(request({ registration: undefined }))
    expect(refused.ok ? null : refused.error.code).toBe("shipper_eori_required")
  })

  it("FR->DE without the EORI passes (domestic and EU never need it)", () => {
    const req = request({
      to: to("DE"),
      customs: { ...request().customs, attach: false },
      registration: { ...REGISTRATION, shipper_eori: null },
    })
    expect(dhlPreflight(req)).toEqual({ ok: true, value: undefined })
  })
})
