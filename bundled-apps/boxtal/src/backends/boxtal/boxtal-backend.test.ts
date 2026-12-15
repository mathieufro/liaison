// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Boxtal backend over the existing client facade: byte-identical on the wire. The create
// bodies below are FROZEN literals captured from the pre-seam create path (the private
// `buildCreateDraft` of shipment.ts piped through `BoxtalV3Client.createShippingOrder`), so
// any drift in the body (a key, its order, a value) fails here, before and after that old
// path is deleted.
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { BoxtalV1Client } from "../../lib/boxtal-v1-client"
import type { CarrierAddress, CreateRequest, HostFetch, QuoteRequest } from "../types"
import { createBoxtalBackend } from "./index"

const GOLDEN_BODIES = {
  customs:
    '{"shippingOfferCode":"UPSE-Standard","insured":false,"labelType":"PDF_10x15","shipment":{"packages":[{"weight":3,"length":40,"width":30,"height":20,"value":{"value":214.885,"currency":"EUR"}},{"weight":1,"length":20,"width":20,"height":10,"value":{"value":214.885,"currency":"EUR"}}],"fromAddress":{"type":"BUSINESS","contact":{"email":"ship@example.com","phone":"+33100000000","company":"Example SAS","lastName":"Martin","firstName":"Lea"},"location":{"city":"Paris","number":"10","street":"rue de Rivoli","postalCode":"75001","countryIsoCode":"FR"}},"toAddress":{"type":"RESIDENTIAL","contact":{"email":"c@example.org","phone":"+15550100","lastName":"Doe","firstName":"Jo"},"location":{"city":"Austin","state":"TX","street":"1 Main St","postalCode":"73301","countryIsoCode":"US"},"additionalInformation":"Gate 2"},"content":{"id":"content:v1:50110","description":""},"externalId":"#1001","customsDeclaration":{"reason":"SALE","articles":[{"description":"Musical instrument controller with a very long description that ","quantity":2,"unitWeight":1.2,"unitValue":{"value":199.9,"currency":"EUR"},"originCountry":"FR","tariffNumber":"920790"},{"description":"Cable","quantity":3,"unitWeight":0,"unitValue":{"value":9.99,"currency":"EUR"},"originCountry":""}]}},"expectedTakingOverDate":"2026-12-20"}',
  domestic:
    '{"shippingOfferCode":"UPSE-Standard","insured":false,"labelType":"PDF_A4","shipment":{"packages":[{"weight":3,"length":40,"width":30,"height":20,"value":{"value":29.97,"currency":"EUR"}}],"fromAddress":{"type":"BUSINESS","contact":{"email":"ship@example.com","phone":"+33100000000","company":"Example SAS","lastName":"Martin","firstName":"Lea"},"location":{"city":"Paris","number":"10","street":"rue de Rivoli","postalCode":"75001","countryIsoCode":"FR"}},"toAddress":{"type":"RESIDENTIAL","contact":{"email":"e@example.de","phone":"+4930000000","lastName":"Schmidt","firstName":"Anna"},"location":{"city":"Berlin","street":"Unter den Linden 1","postalCode":"10117","countryIsoCode":"DE"}},"content":{"id":"content:v1:50110","description":""},"externalId":"#1002"}}',
  return:
    '{"shippingOfferCode":"UPSE-Standard","insured":false,"labelType":"PDF_A4","shipment":{"packages":[{"weight":3,"length":40,"width":30,"height":20,"value":{"value":429.77,"currency":"EUR"}}],"fromAddress":{"type":"RESIDENTIAL","contact":{"email":"c@example.org","phone":"+15550100","lastName":"Doe","firstName":"Jo"},"location":{"city":"Austin","state":"TX","street":"1 Main St","postalCode":"73301","countryIsoCode":"US"},"additionalInformation":"Gate 2"},"toAddress":{"type":"BUSINESS","contact":{"email":"ship@example.com","phone":"+33100000000","company":"Example SAS","lastName":"Martin","firstName":"Lea"},"location":{"city":"Paris","number":"10","street":"rue de Rivoli","postalCode":"75001","countryIsoCode":"FR"}},"content":{"id":"content:v1:50110","description":""},"externalId":"doc-3","customsDeclaration":{"reason":"RETURN","articles":[{"description":"Musical instrument controller with a very long description that ","quantity":2,"unitWeight":1.2,"unitValue":{"value":199.9,"currency":"EUR"},"originCountry":"FR","tariffNumber":"920790"},{"description":"Cable","quantity":3,"unitWeight":0,"unitValue":{"value":9.99,"currency":"EUR"},"originCountry":""}]}}}',
  no_content:
    '{"shippingOfferCode":"UPSE-Standard","insured":false,"labelType":"PDF_A4","shipment":{"packages":[{"weight":3,"length":40,"width":30,"height":20,"value":{"value":199.9,"currency":"EUR"}},{"weight":1,"length":20,"width":20,"height":10,"value":{"value":199.9,"currency":"EUR"}}],"fromAddress":{"type":"BUSINESS","contact":{"email":"ship@example.com","phone":"+33100000000","company":"Example SAS","lastName":"Martin","firstName":"Lea"},"location":{"city":"Paris","number":"10","street":"rue de Rivoli","postalCode":"75001","countryIsoCode":"FR"}},"toAddress":{"type":"RESIDENTIAL","contact":{"email":"c@example.org","phone":"+15550100","lastName":"Doe","firstName":"Jo"},"location":{"city":"Austin","state":"TX","street":"1 Main St","postalCode":"73301","countryIsoCode":"US"},"additionalInformation":"Gate 2"},"externalId":"#1004","customsDeclaration":{"reason":"GIFT","articles":[{"description":"Musical instrument controller with a very long description that ","quantity":2,"unitWeight":1.2,"unitValue":{"value":199.9,"currency":"EUR"},"originCountry":"FR","tariffNumber":"920790"}]}}}',
  collection_date:
    '{"shippingOfferCode":"UPSE-Standard","insured":false,"labelType":"PDF_A4","shipment":{"packages":[{"weight":1,"length":20,"width":20,"height":10,"value":{"value":29.97,"currency":"EUR"}}],"fromAddress":{"type":"BUSINESS","contact":{"email":"ship@example.com","phone":"+33100000000","company":"Example SAS","lastName":"Martin","firstName":"Lea"},"location":{"city":"Paris","number":"10","street":"rue de Rivoli","postalCode":"75001","countryIsoCode":"FR"}},"toAddress":{"type":"RESIDENTIAL","contact":{"email":"e@example.de","phone":"+4930000000","lastName":"Schmidt","firstName":"Anna"},"location":{"city":"Berlin","street":"Unter den Linden 1","postalCode":"10117","countryIsoCode":"DE"}},"content":{"id":"content:v1:40150","description":""},"externalId":"#1005"},"expectedTakingOverDate":"2026-12-22"}',
} as const

const COTATION_XML = readFileSync(
  join(import.meta.dir, "..", "..", "__fixtures__", "boxtal", "cotation-multi.xml"),
  "utf8",
)

interface Call {
  url: string
  method: string
  body?: string
}

/** A recording fetch: the cotation XML for v1, a PENDING order envelope for v3. */
function recordingFetch(): { fetch: HostFetch; calls: Call[] } {
  const calls: Call[] = []
  const fetch: HostFetch = async (url, opts) => {
    calls.push({ url, method: opts?.method ?? "GET", body: opts?.body })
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
  return { fetch, calls }
}

/** A Boxtal connection (RECORD shape) counting its settings reads; `connected:false` = none. */
function connections(state: { connected: boolean; reads: number }) {
  return {
    boxtal: {
      getSettings: async () => {
        state.reads++
        if (!state.connected) throw new Error("connection not found")
        return { values: { environment: "sandbox" }, missing: [] as string[] }
      },
    },
  }
}

function ctxWith(connected = true) {
  const state = { connected, reads: 0 }
  const { fetch, calls } = recordingFetch()
  return { ctx: { fetch, connections: connections(state) }, calls, state }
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
const controller = {
  description:
    "Musical instrument controller with a very long description that exceeds sixty-four chars",
  quantity: 2,
  unitWeight: 1.2,
  unitValue: { value: 199.9, currency: "EUR" },
  originCountry: "FR",
  tariffNumber: "920790",
}
// The caller's mapping (as today's draft -> create draft): absent weight 0, absent origin "".
const cable = {
  description: "Cable",
  quantity: 3,
  unitWeight: 0,
  unitValue: { value: 9.99, currency: "EUR" },
  originCountry: "",
}
const big = { weight: 3, length: 40, width: 30, height: 20 }
const small = { weight: 1, length: 20, width: 20, height: 10 }
const total = (arts: Array<{ quantity: number; unitValue: { value: number } }>) =>
  arts.reduce((s, a) => s + a.quantity * a.unitValue.value, 0)

const REQUESTS: Record<keyof typeof GOLDEN_BODIES, CreateRequest> = {
  customs: {
    offer_code: "UPSE-Standard",
    from: org,
    to: cust,
    parcels: [big, small],
    declared: { total: total([controller, cable]), currency: "EUR" },
    customs: { attach: true, reason: "SALE", articles: [controller, cable] },
    content_code: "50110",
    external_id: "#1001",
    label_format: "PDF_10x15",
    collection_date: "2026-12-20",
  },
  domestic: {
    offer_code: "UPSE-Standard",
    from: org,
    to: eu,
    parcels: [big],
    declared: { total: total([cable]), currency: "EUR" },
    customs: { attach: false, reason: "SALE", articles: [cable] },
    content_code: "50110",
    external_id: "#1002",
    label_format: "PDF_A4",
  },
  return: {
    offer_code: "UPSE-Standard",
    from: cust,
    to: org,
    parcels: [big],
    declared: { total: total([controller, cable]), currency: "EUR" },
    customs: { attach: true, reason: "RETURN", articles: [controller, cable] },
    content_code: "50110",
    external_id: "doc-3",
    label_format: "PDF_A4",
  },
  no_content: {
    offer_code: "UPSE-Standard",
    from: org,
    to: cust,
    parcels: [big, small],
    declared: { total: total([controller]), currency: "EUR" },
    customs: { attach: true, reason: "GIFT", articles: [controller] },
    content_code: null,
    external_id: "#1004",
    label_format: "PDF_A4",
  },
  collection_date: {
    offer_code: "UPSE-Standard",
    from: org,
    to: eu,
    parcels: [small],
    declared: { total: total([cable]), currency: "EUR" },
    customs: { attach: false, reason: "SALE", articles: [cable] },
    content_code: "40150",
    external_id: "#1005",
    label_format: "PDF_A4",
    collection_date: "2026-12-22",
  },
}

const QUOTE: QuoteRequest = {
  from: { country: "FR", postalCode: "75001", city: "Paris", type: "entreprise" },
  to: { country: "US", postalCode: "73301", city: "Austin", type: "particulier", state: "TX" },
  parcels: [{ weight: 3, length: 40, width: 30, height: 20 }],
  content_code: "50110",
  value: 400,
}

describe("Boxtal backend", () => {
  for (const name of Object.keys(GOLDEN_BODIES) as Array<keyof typeof GOLDEN_BODIES>) {
    it(`create posts the frozen pre-seam body (${name})`, async () => {
      const { ctx, calls } = ctxWith()
      const outcome = await createBoxtalBackend().create(ctx, REQUESTS[name])
      expect(calls).toHaveLength(1)
      expect(calls[0]?.method).toBe("POST")
      expect(calls[0]?.body).toBe(GOLDEN_BODIES[name])
      expect(outcome).toEqual({
        carrier_order_id: "ord_1",
        order_status: "PENDING",
        tracking_number: null,
        carrier_shipment_ref: null,
        label: null,
      })
    })
  }

  it("quote hits the same cotation URL as v1.quote on the same input", async () => {
    const direct = recordingFetch()
    const v1 = new BoxtalV1Client({
      fetch: direct.fetch,
      environment: "sandbox",
      connection: "boxtal",
    })
    const expected = await v1.quote(QUOTE)
    const { ctx, calls } = ctxWith()
    const offers = await createBoxtalBackend().quote(ctx, QUOTE)
    expect(calls.map((c) => c.url)).toEqual(direct.calls.map((c) => c.url))
    expect(offers).toEqual(expected)
    expect(offers.length).toBeGreaterThan(0)
  })

  it("cancel issues one DELETE and returns carrier_cancelled", async () => {
    const { ctx, calls } = ctxWith()
    const out = await createBoxtalBackend().cancel(ctx, { id: "ord 9" })
    expect(calls).toEqual([
      {
        url: "https://api.boxtal.build/shipping/v3.1/shipping-order/ord%209",
        method: "DELETE",
        body: undefined,
      },
    ])
    expect(out).toEqual({ kind: "carrier_cancelled", pickupCancelled: false })
  })

  it("carrierFamilyOf reads the operator prefix, then the carrier label", () => {
    const b = createBoxtalBackend()
    expect(b.carrierFamilyOf({ offer_code: "FEDX-InternationalEconomy" })).toBe("fedex")
    expect(b.carrierFamilyOf({ offer_code: "ZZZZ-Express", carrier_name: "DHL Express" })).toBe(
      "dhl",
    )
    expect(b.carrierFamilyOf({ offer_code: "", carrier_name: null })).toBeNull()
  })

  it("the facade is read once per ctx (quote + create + track)", async () => {
    const { ctx, state } = ctxWith()
    const b = createBoxtalBackend()
    await b.quote(ctx, QUOTE)
    await b.create(ctx, REQUESTS.domestic)
    await b.trackMany(ctx, [{ id: "ord_1" }]).catch(() => null)
    expect(state.reads).toBe(1)
  })

  it("not connected: ready() answers boxtal_not_connected, methods throw the getClient error", async () => {
    const { ctx, calls } = ctxWith(false)
    const b = createBoxtalBackend()
    expect(await b.ready(ctx)).toEqual({
      ok: false,
      error: { code: "boxtal_not_connected", message: "Boxtal not connected" },
    })
    const err = await b.cancel(ctx, { id: "o1" }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err instanceof Error ? [err.name, err.message] : null).toEqual([
      "BoxtalConnectionError",
      "Boxtal not connected",
    ])
    expect(calls).toHaveLength(0)
  })

  it("a failed connection read is not cached: the next call reads again", async () => {
    const state = { connected: false, reads: 0 }
    const { fetch } = recordingFetch()
    const ctx = { fetch, connections: connections(state) }
    const b = createBoxtalBackend()
    expect((await b.ready(ctx)).ok).toBe(false)
    state.connected = true
    expect(await b.ready(ctx)).toEqual({ ok: true, value: undefined })
    expect(state.reads).toBe(2)
  })

  // Review B1-2: the memo lives as long as the bundle module. Every executor builds a new ctx
  // (new `connections` and `fetch` objects) per run (sandbox ctx-shim `createCtx`; QuickJS also
  // re-evaluates the bundle per run), so a later run never reuses an earlier run's facade: a
  // disconnect or an environment switch between runs is read afresh.
  it("a new run's connections are read afresh: a disconnect after a connected run is seen", async () => {
    const { fetch } = recordingFetch()
    const b = createBoxtalBackend()
    const first = { connected: true, reads: 0 }
    expect((await b.ready({ fetch, connections: connections(first) })).ok).toBe(true)
    const second = { connected: false, reads: 0 }
    expect(await b.ready({ fetch, connections: connections(second) })).toEqual({
      ok: false,
      error: { code: "boxtal_not_connected", message: "Boxtal not connected" },
    })
    expect([first.reads, second.reads]).toEqual([1, 1])
  })
})
