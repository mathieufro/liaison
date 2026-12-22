// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The optional fields the DHL backend needs on the neutral request types never reach Boxtal: a
// create carrying every one of them posts the same bytes as without them (the frozen pre-seam
// body), and a quote carrying the customs flag and the invoice-currency value hits the same
// cotation URL.
import { describe, expect, it } from "bun:test"
import { createBoxtalBackend } from "./boxtal/index"
import type {
  CarrierAddress,
  CarrierCtx,
  CreateRequest,
  HostFetch,
  NeutralOffer,
  QuoteRequest,
} from "./types"

// The `domestic` and `customs` bodies frozen in boxtal/boxtal-backend.test.ts.
const FROZEN_DOMESTIC =
  '{"shippingOfferCode":"UPSE-Standard","insured":false,"labelType":"PDF_A4","shipment":{"packages":[{"weight":3,"length":40,"width":30,"height":20,"value":{"value":29.97,"currency":"EUR"}}],"fromAddress":{"type":"BUSINESS","contact":{"email":"ship@example.com","phone":"+33100000000","company":"Example SAS","lastName":"Martin","firstName":"Lea"},"location":{"city":"Paris","number":"10","street":"rue de Rivoli","postalCode":"75001","countryIsoCode":"FR"}},"toAddress":{"type":"RESIDENTIAL","contact":{"email":"e@example.de","phone":"+4930000000","lastName":"Schmidt","firstName":"Anna"},"location":{"city":"Berlin","street":"Unter den Linden 1","postalCode":"10117","countryIsoCode":"DE"}},"content":{"id":"content:v1:50110","description":""},"externalId":"#1002"}}'

const FROZEN_CUSTOMS =
  '{"shippingOfferCode":"UPSE-Standard","insured":false,"labelType":"PDF_10x15","shipment":{"packages":[{"weight":3,"length":40,"width":30,"height":20,"value":{"value":214.885,"currency":"EUR"}},{"weight":1,"length":20,"width":20,"height":10,"value":{"value":214.885,"currency":"EUR"}}],"fromAddress":{"type":"BUSINESS","contact":{"email":"ship@example.com","phone":"+33100000000","company":"Example SAS","lastName":"Martin","firstName":"Lea"},"location":{"city":"Paris","number":"10","street":"rue de Rivoli","postalCode":"75001","countryIsoCode":"FR"}},"toAddress":{"type":"RESIDENTIAL","contact":{"email":"c@example.org","phone":"+15550100","lastName":"Doe","firstName":"Jo"},"location":{"city":"Austin","state":"TX","street":"1 Main St","postalCode":"73301","countryIsoCode":"US"},"additionalInformation":"Gate 2"},"content":{"id":"content:v1:50110","description":""},"externalId":"#1001","customsDeclaration":{"reason":"SALE","articles":[{"description":"Musical instrument controller with a very long description that ","quantity":2,"unitWeight":1.2,"unitValue":{"value":199.9,"currency":"EUR"},"originCountry":"FR","tariffNumber":"920790"},{"description":"Cable","quantity":3,"unitWeight":0,"unitValue":{"value":9.99,"currency":"EUR"},"originCountry":""}]}},"expectedTakingOverDate":"2026-12-20"}'

const COTATION_XML = `<?xml version="1.0"?><cotation><shipment>
  <offer><mode>COM</mode><operator><code>UPSE</code><label>UPS</label></operator><service><code>Standard</code><label>Standard</label></service><price><currency>EUR</currency><tax-exclusive>7.80</tax-exclusive><tax-inclusive>9.36</tax-inclusive></price><collection><date>2026-06-01</date></collection><delivery><date>2026-06-02</date><type><code>DELIVERY</code></type></delivery></offer>
</shipment></cotation>`

function recordingCtx(): { ctx: CarrierCtx; calls: Array<{ url: string; body?: string }> } {
  const calls: Array<{ url: string; body?: string }> = []
  const fetch: HostFetch = async (url, opts) => {
    calls.push({ url, body: opts?.body })
    if (url.includes("cotation")) return { status: 200, headers: {}, body: COTATION_XML }
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({
        status: 200,
        timestamp: "t",
        content: { id: "ord_1", status: "PENDING" },
      }),
    }
  }
  const connections = {
    boxtal: {
      getSettings: async () => ({ values: { environment: "sandbox" }, missing: [] as string[] }),
    },
  }
  return { ctx: { fetch, connections }, calls }
}

const org: CarrierAddress = {
  type: "BUSINESS",
  contact: {
    email: "ship@example.com",
    phone: "+33100000000",
    company: "Example SAS",
    lastName: "Martin",
    firstName: "Lea",
  },
  location: {
    city: "Paris",
    number: "10",
    street: "rue de Rivoli",
    postalCode: "75001",
    countryIsoCode: "FR",
  },
}
const eu: CarrierAddress = {
  type: "RESIDENTIAL",
  contact: { email: "e@example.de", phone: "+4930000000", lastName: "Schmidt", firstName: "Anna" },
  location: {
    city: "Berlin",
    street: "Unter den Linden 1",
    postalCode: "10117",
    countryIsoCode: "DE",
  },
}
const cust: CarrierAddress = {
  type: "RESIDENTIAL",
  contact: { email: "c@example.org", phone: "+15550100", lastName: "Doe", firstName: "Jo" },
  location: {
    city: "Austin",
    state: "TX",
    street: "1 Main St",
    postalCode: "73301",
    countryIsoCode: "US",
  },
  additionalInformation: "Gate 2",
}
const controller = {
  description:
    "Musical instrument controller with a very long description that exceeds sixty-four chars",
  quantity: 2,
  unitWeight: 1.2,
  unitValue: { value: 199.9, currency: "EUR" },
  originCountry: "FR",
  tariffNumber: "920790",
}
const cable = {
  description: "Cable",
  quantity: 3,
  unitWeight: 0,
  unitValue: { value: 9.99, currency: "EUR" },
  originCountry: "",
}

const BASE: CreateRequest = {
  offer_code: "UPSE-Standard",
  from: org,
  to: eu,
  parcels: [{ weight: 3, length: 40, width: 30, height: 20 }],
  declared: { total: 29.97, currency: "EUR" },
  customs: { attach: false, reason: "SALE", articles: [cable] },
  content_code: "50110",
  external_id: "#1002",
  label_format: "PDF_A4",
}

const OFFER: NeutralOffer = {
  offer_code: "UPSE-Standard",
  carrier: "UPS",
  carrier_code: "UPSE",
  service: "Standard",
  service_code: "Standard",
  price_ht: 7.8,
  price_ttc: 9.36,
  currency: "EUR",
  collection_date: null,
  delivery_date: null,
  insurance_ht: null,
  needs_relay_point: false,
  collection_type: "COMPANY",
  pickup_at_sender: true,
  local_offer_code: "P",
  vas_available: ["WY", "DD"],
  transit_days: 2,
  pickup_cutoff: "17:00",
  seller_label: "DHL Express",
}

const CUSTOMS_BASE: CreateRequest = {
  offer_code: "UPSE-Standard",
  from: org,
  to: cust,
  parcels: [
    { weight: 3, length: 40, width: 30, height: 20 },
    { weight: 1, length: 20, width: 20, height: 10 },
  ],
  declared: { total: 2 * 199.9 + 3 * 9.99, currency: "EUR" },
  customs: { attach: true, reason: "SALE", articles: [controller, cable] },
  content_code: "50110",
  external_id: "#1001",
  label_format: "PDF_10x15",
  collection_date: "2026-12-20",
}

/** `base` with every optional field the DHL backend reads set. */
const withEveryAddition = (base: CreateRequest): CreateRequest => ({
  ...base,
  carrier_reference: "#1002 #0123456789a",
  deadline_ms: 30_000,
  is_return: false,
  insured: true,
  offer: OFFER,
  source_platform: "shopify",
  pickup: { requested: true, close_time: "18:00", location: "reception" },
  registration: {
    shipper_vat: "FR00000000000",
    shipper_eori: "FR0000000000000",
    sdt: null,
    receiver_vat: null,
  },
  customs: {
    ...base.customs,
    articles: base.customs.articles.map((a) => ({
      ...a,
      invoiceUnitValue: { value: a.unitValue.value * 1.1, currency: "USD" },
    })),
    anchor: {
      kind: "invoice",
      number: "INV-1",
      date: "2026-12-16",
      pdfBase64: async () => "JVBERi0=",
    },
  },
})

describe("A27 additions never reach Boxtal", () => {
  for (const [name, base, frozen] of [
    ["domestic", BASE, FROZEN_DOMESTIC],
    ["customs", CUSTOMS_BASE, FROZEN_CUSTOMS],
  ] as const) {
    it(`a create carrying every new optional field posts the frozen body (${name})`, async () => {
      const plain = recordingCtx()
      await createBoxtalBackend().create(plain.ctx, base)
      const extended = recordingCtx()
      await createBoxtalBackend().create(extended.ctx, withEveryAddition(base))
      expect(plain.calls[0]?.body).toBe(frozen)
      expect(extended.calls[0]?.body).toBe(frozen)
    })
  }

  it("a quote with the customs flag and invoice-currency value hits the same cotation URL", async () => {
    const q: QuoteRequest = {
      from: { country: "FR", postalCode: "75001", city: "Paris", type: "entreprise" },
      to: { country: "US", postalCode: "73301", city: "Austin", type: "particulier", state: "TX" },
      parcels: [{ weight: 3, length: 40, width: 30, height: 20 }],
      content_code: "50110",
      value: 400,
    }
    const plain = recordingCtx()
    await createBoxtalBackend().quote(plain.ctx, q)
    const extended = recordingCtx()
    await createBoxtalBackend().quote(extended.ctx, {
      ...q,
      customs_declarable: true,
      declared_invoice: { value: 432.1, currency: "USD" },
    })
    expect(plain.calls.map((c) => c.url)).toHaveLength(1)
    expect(extended.calls.map((c) => c.url)).toEqual(plain.calls.map((c) => c.url))
  })
})
