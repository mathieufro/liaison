// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL party mapping (A14) and the create preflight (S25, field limits, edges 15-16, A32): a
// private receiver without a company gets their full name as `companyName` (not a refusal);
// every limit row names its party and field; more than 5 parcels refuse.
import { describe, expect, it } from "bun:test"
import type { CarrierAddress, CreateRequest } from "../types"
import { dhlParty, splitLines } from "./address"
import { contentDescriptionOf, DHL_MAX_PIECES_PER_CREATE, dhlPreflight } from "./preflight"

const SHIPPER: CarrierAddress = {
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
    street: "Rue de Rivoli",
    number: "10",
    postalCode: "75001",
    countryIsoCode: "FR",
  },
}

const RECEIVER: CarrierAddress = {
  type: "RESIDENTIAL",
  contact: { email: "ann@example.com", phone: "+12125550100", lastName: "Lee", firstName: "Ann" },
  location: {
    city: "New York",
    state: "NY",
    street: "350 5th Ave",
    postalCode: "10118",
    countryIsoCode: "US",
  },
}

const PARCEL = { weight: 1, length: 30, width: 20, height: 10 }

function request(patch: Partial<CreateRequest> = {}): CreateRequest {
  return {
    offer_code: "P",
    from: SHIPPER,
    to: RECEIVER,
    parcels: [PARCEL],
    declared: { total: 100, currency: "EUR" },
    customs: {
      attach: true,
      reason: "SALE",
      articles: [
        {
          description: "Touchpad",
          quantity: 1,
          unitWeight: 0.5,
          unitValue: { value: 100, currency: "EUR" },
          originCountry: "FR",
          tariffNumber: "851762",
        },
      ],
    },
    content_code: null,
    external_id: "#1001",
    label_format: "PDF_A4",
    // A customs-declarable DHL create carries the shipper EORI (A15).
    registration: {
      shipper_vat: null,
      shipper_eori: "FR12345678900012",
      sdt: null,
      receiver_vat: null,
    },
    ...patch,
  }
}

function withReceiver(patch: {
  contact?: Partial<CarrierAddress["contact"]>
  location?: Partial<CarrierAddress["location"]>
  additionalInformation?: string
}): CreateRequest {
  return request({
    to: {
      ...RECEIVER,
      contact: { ...RECEIVER.contact, ...patch.contact },
      location: { ...RECEIVER.location, ...patch.location },
      ...(patch.additionalInformation
        ? { additionalInformation: patch.additionalInformation }
        : {}),
    },
  })
}

function refusal(req: CreateRequest): { code: string; message: string } | null {
  const r = dhlPreflight(req)
  return r.ok ? null : { code: r.error.code, message: r.error.message }
}

describe("dhlParty", () => {
  it("a private receiver without a company: companyName = full name (A14), not a refusal", () => {
    const party = dhlParty(RECEIVER)
    expect(party.contactInformation).toEqual({
      phone: "+12125550100",
      email: "ann@example.com",
      companyName: "Ann Lee",
      fullName: "Ann Lee",
    })
    expect(party.typeCode).toBe("private")
    expect(party.postalAddress).toEqual({
      postalCode: "10118",
      cityName: "New York",
      countryCode: "US",
      provinceCode: "NY",
      addressLine1: "350 5th Ave",
    })
    expect(dhlPreflight(request())).toEqual({ ok: true, value: undefined })
  })

  it("a business keeps its company; the street number leads the first line", () => {
    const party = dhlParty(SHIPPER)
    expect(party.contactInformation.companyName).toBe("Fabrikam SAS")
    expect(party.contactInformation.fullName).toBe("Claire Martin")
    expect(party.typeCode).toBe("business")
    expect(party.postalAddress.addressLine1).toBe("10 Rue de Rivoli")
    expect(party.postalAddress.provinceCode).toBeUndefined()
  })

  it("long streets split at 45 on word bounds, empty lines omitted", () => {
    const street = "Building C, Floor 4, Industrial Park of the Northern Riverside, Gate 7"
    const party = dhlParty({ ...RECEIVER, location: { ...RECEIVER.location, street } })
    const lines = [party.postalAddress.addressLine1, party.postalAddress.addressLine2]
    expect(lines.every((l) => (l ?? "").length <= 45)).toBe(true)
    expect(lines.join(" ")).toBe(street)
    expect(party.postalAddress.addressLine3).toBeUndefined()
    expect(splitLines("   ")).toEqual([])
  })
})

describe("dhlPreflight: each limit names its field", () => {
  const rows: Array<[string, CreateRequest, RegExp]> = [
    ["no street", withReceiver({ location: { street: "" } }), /receiver addressLine1 is required/],
    [
      "more than 3 lines",
      withReceiver({
        location: { street: "x ".repeat(80) },
        additionalInformation: "y ".repeat(30),
      }),
      /receiver address needs more than 3 lines/,
    ],
    [
      "a word over 45",
      withReceiver({ location: { street: "A".repeat(46) } }),
      /receiver addressLine1 is longer than 45/,
    ],
    ["city over 45", withReceiver({ location: { city: "C".repeat(46) } }), /receiver cityName/],
    ["no city", withReceiver({ location: { city: " " } }), /receiver cityName is required/],
    [
      "postal over 12",
      withReceiver({ location: { postalCode: "1".repeat(13) } }),
      /receiver postalCode/,
    ],
    [
      "US without state",
      withReceiver({ location: { state: "" } }),
      /receiver provinceCode is required for US/,
    ],
    [
      "state over 35",
      withReceiver({ location: { state: "S".repeat(36) } }),
      /receiver provinceCode is longer/,
    ],
    ["no phone", withReceiver({ contact: { phone: "" } }), /receiver phone is required/],
    [
      "phone over 70",
      withReceiver({ contact: { phone: "1".repeat(71) } }),
      /receiver phone is longer/,
    ],
    [
      "email over 70",
      withReceiver({ contact: { email: `${"e".repeat(70)}@x` } }),
      /receiver email/,
    ],
    [
      "no name",
      withReceiver({ contact: { firstName: "", lastName: "" } }),
      /receiver fullName is required/,
    ],
    [
      "name over 255",
      withReceiver({ contact: { firstName: "N".repeat(200), lastName: "M".repeat(60) } }),
      /receiver fullName is longer/,
    ],
    [
      "company over 100",
      withReceiver({ contact: { company: "Q".repeat(101) } }),
      /receiver companyName is longer than 100/,
    ],
    [
      "shipper phone",
      request({ from: { ...SHIPPER, contact: { ...SHIPPER.contact, phone: "" } } }),
      /shipper phone is required/,
    ],
    [
      "sender country without a time-zone rule",
      request({ from: { ...SHIPPER, location: { ...SHIPPER.location, countryIsoCode: "BR" } } }),
      /sender country BR/,
    ],
    [
      "declared value 0 (edge 16)",
      request({ declared: { total: 0, currency: "EUR" } }),
      /declared value is 0/,
    ],
    [
      "parcel without weight",
      request({ parcels: [{ ...PARCEL, weight: 0 }] }),
      /parcel 1 has no weight/,
    ],
    ["reference over 35", request({ carrier_reference: "R".repeat(36) }), /shipment reference/],
    [
      "registration over 35",
      request({
        registration: {
          shipper_vat: "V".repeat(36),
          shipper_eori: null,
          sdt: null,
          receiver_vat: null,
        },
      }),
      /shipper_vat number is longer than 35/,
    ],
  ]
  for (const [name, req, message] of rows) {
    it(name, () => {
      const r = refusal(req)
      expect(r?.code).toBe("dhl_field_invalid")
      expect(r?.message).toMatch(/^DHL Express: /)
      expect(r?.message).toMatch(message)
    })
  }

  const article = request().customs.articles[0]
  if (!article) throw new Error("fixture article missing")
  const customsRows: Array<[string, Partial<typeof article>, RegExp]> = [
    ["no HS code (edge 15)", { tariffNumber: undefined }, /"Touchpad" has no HS code/],
    ["no origin (edge 15)", { originCountry: "" }, /"Touchpad" has no country of origin/],
    ["HS over 18", { tariffNumber: "1".repeat(19) }, /HS code is longer than 18/],
    ["description over 512", { description: "D".repeat(513) }, /description is longer than 512/],
    ["line without weight", { unitWeight: 0 }, /has no weight/],
  ]
  for (const [name, patch, message] of customsRows) {
    it(name, () => {
      const req = request()
      req.customs.articles = [{ ...article, ...patch }]
      expect(refusal(req)?.message).toMatch(message)
    })
  }

  it("a customs line without HS passes when no declaration is attached (intra-EU)", () => {
    const req = request()
    req.customs = {
      ...req.customs,
      attach: false,
      articles: [{ ...article, tariffNumber: undefined }],
    }
    expect(dhlPreflight(req).ok).toBe(true)
  })

  it(`${DHL_MAX_PIECES_PER_CREATE} parcels pass, ${DHL_MAX_PIECES_PER_CREATE + 1} -> dhl_too_many_pieces`, () => {
    const parcels = (n: number) => Array.from({ length: n }, () => PARCEL)
    expect(dhlPreflight(request({ parcels: parcels(5) })).ok).toBe(true)
    const r = refusal(request({ parcels: parcels(6) }))
    expect(r?.code).toBe("dhl_too_many_pieces")
    expect(r?.message).toMatch(/split it into several shipments/)
  })

  it("the content description is at most 70 characters and never starts with a space", () => {
    const req = request()
    req.customs.articles = Array.from({ length: 9 }, (_, i) => ({
      ...article,
      description: ` Item number ${i}`,
    }))
    const d = contentDescriptionOf(req)
    expect(d.length).toBeLessThanOrEqual(70)
    expect(d).toMatch(/^[^\s]/)
  })
})

describe("dhlPreflight: a sender country without a time-zone rule (P4 T12)", () => {
  const brazil = {
    ...SHIPPER,
    location: { ...SHIPPER.location, countryIsoCode: "BR", state: "SP" },
  }

  it("a return from it passes (planned next business day 12:00 GMT+00:00)", () => {
    expect(dhlPreflight(request({ from: brazil, is_return: true }))).toEqual({
      ok: true,
      value: undefined,
    })
  })

  it("an outbound from it is still refused", () => {
    const out = dhlPreflight(request({ from: brazil }))
    expect(out.ok).toBe(false)
    expect(JSON.stringify(out)).toContain("sender country BR")
  })
})
