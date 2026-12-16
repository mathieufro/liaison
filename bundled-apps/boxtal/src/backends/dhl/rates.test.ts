// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL rates as neutral offers (S16, A10): one offer per product priced for the shipper account
// (`BILLC`), pre-tax = total minus `STTXA`, a product without an account price skipped, an
// empty product list = no DHL offer. The request carries only schema keys and never a
// credential. The connection check (A9, A34): one rates call on the sender lane, an export lane
// asked once when the sender lane has no account price, deferred without a sender.
import { afterEach, describe, expect, it } from "bun:test"
import { createMockDb } from "../../test-db"
import type { CarrierAddress, CarrierCtx, HostFetch, QuoteRequest } from "../types"
import RATES_200 from "./__fixtures__/rates/rates-200-nondoc.json"
import { DHL_PLUGIN_VERSION, DhlBackendTestAccess, dhlBackend } from "./index"
import { DhlNoAccountPriceError } from "./local-errors"
import { offersFromRates, ratesBody } from "./rates"

afterEach(() => DhlBackendTestAccess.reset())

type Reply = { status: number; body: string }

function recordingFetch(replies: Reply[]) {
  const calls: Array<{ url: string; opts: NonNullable<Parameters<HostFetch>[1]> }> = []
  const queue = [...replies]
  const fetch: HostFetch = async (url, opts) => {
    calls.push({ url, opts: opts ?? {} })
    const next = queue.shift() ?? { status: 500, body: "{}" }
    return { status: next.status, headers: {}, body: next.body }
  }
  return { fetch, calls }
}

function ctxWith(fetch: HostFetch): CarrierCtx {
  return {
    fetch,
    connections: {
      dhl_express: {
        getSettings: async () => ({
          values: { environment: "test", accountNumber: "123456789" },
          missing: [] as string[],
        }),
      },
    },
    db: createMockDb(),
  }
}

/** The published answer with a tax line on the account price (ttc 157.95, tax 26.33). */
function withTax(tax: number): unknown {
  const copy = structuredClone(RATES_200)
  for (const b of copy.products[0]?.totalPriceBreakdown ?? []) {
    for (const p of b.priceBreakdown) if (p.typeCode === "STTXA") p.price = tax
  }
  return copy
}

function withoutBillc(): unknown {
  const copy = structuredClone(RATES_200)
  for (const p of copy.products)
    p.totalPrice = p.totalPrice.filter((t) => t.currencyType !== "BILLC")
  return copy
}

const REQ: QuoteRequest = {
  from: { country: "FR", postalCode: "75001", city: "Paris", type: "entreprise" },
  to: { country: "US", postalCode: "10118", city: "New York", type: "particulier", state: "NY" },
  parcels: [{ weight: 1.5, length: 30, width: 20, height: 10 }],
  customs_declarable: true,
  declared_invoice: { value: 100, currency: "EUR" },
}

const RATES_KEYS = [
  "customerDetails",
  "accounts",
  "productCode",
  "localProductCode",
  "valueAddedServices",
  "productsAndServices",
  "payerCountryCode",
  "plannedShippingDateAndTime",
  "unitOfMeasurement",
  "isCustomsDeclarable",
  "monetaryAmount",
  "requestAllValueAddedServices",
  "estimatedDeliveryDate",
  "getAdditionalInformation",
  "returnStandardProductsOnly",
  "nextBusinessDay",
  "productTypeCode",
  "packages",
]
const ADDRESS_KEYS = [
  "postalCode",
  "cityName",
  "countryCode",
  "provinceCode",
  "addressLine1",
  "addressLine2",
  "addressLine3",
  "countyName",
]

describe("offersFromRates", () => {
  it("one offer per BILLC product, priced pre-tax minus STTXA", () => {
    const [offer, ...rest] = offersFromRates(withTax(26.33))
    expect(rest).toHaveLength(0)
    expect(offer).toMatchObject({
      offer_code: "P",
      local_offer_code: "P",
      carrier: "DHL Express",
      carrier_code: "DHL",
      service: "EXPRESS WORLDWIDE NONDOC",
      price_ttc: 157.95,
      price_ht: 131.62,
      currency: "GBP",
      collection_date: "2022-11-21",
      pickup_cutoff: "19:00",
      delivery_date: "2022-11-24",
      transit_days: 3,
      insurance_ht: null,
      needs_relay_point: false,
      collection_type: "COMPANY",
      pickup_at_sender: true,
      pickup_mode: "pickup",
      backend: "dhl_express",
      seller_label: "DHL Express direct",
    })
    expect(offer?.vas_available).toEqual(expect.arrayContaining(["WY", "DD", "II"]))
  })

  it("the published answer (STTXA 0) and a copy without STTXA give price_ht = ttc", () => {
    expect(offersFromRates(RATES_200)[0]?.price_ht).toBe(157.95)
    const noTax = structuredClone(RATES_200)
    for (const b of noTax.products[0]?.totalPriceBreakdown ?? []) {
      b.priceBreakdown = b.priceBreakdown.filter((p) => p.typeCode !== "STTXA")
    }
    expect(offersFromRates(noTax)[0]?.price_ht).toBe(157.95)
  })

  it("a product without BILLC is skipped; all skipped -> no-account-price refusal", () => {
    const two = structuredClone(RATES_200)
    const second = structuredClone(two.products[0])
    if (second) {
      second.productCode = "U"
      second.productName = "EXPRESS WORLDWIDE EU"
      second.totalPrice = second.totalPrice.filter((t) => t.currencyType !== "BILLC")
      two.products.push(second)
    }
    expect(offersFromRates(two).map((o) => o.offer_code)).toEqual(["P"])
    expect(() => offersFromRates(withoutBillc())).toThrow(DhlNoAccountPriceError)
    expect(dhlBackend.classifyError(new DhlNoAccountPriceError(["X"]), "quote")).toMatchObject({
      kind: "validation",
      code: "carrier_no_account_price",
    })
  })

  it("products: [] -> zero DHL offers (no product on the lane)", () => {
    expect(offersFromRates({ products: [] })).toEqual([])
  })
})

describe("ratesBody", () => {
  it("carries only the schema's keys, the account and the declared value", () => {
    const body = ratesBody(REQ, { accountNumber: "123456789", nowMs: Date.UTC(2026, 11, 16, 9) })
    for (const k of Object.keys(body)) expect(RATES_KEYS).toContain(k)
    for (const party of [body.customerDetails.shipperDetails, body.customerDetails.receiverDetails])
      for (const k of Object.keys(party)) expect(ADDRESS_KEYS).toContain(k)
    expect(body.accounts).toEqual([{ typeCode: "shipper", number: "123456789" }])
    expect(body.isCustomsDeclarable).toBe(true)
    expect(body.monetaryAmount).toEqual([
      { typeCode: "declaredValue", value: 100, currency: "EUR" },
    ])
    expect(body.customerDetails.receiverDetails.provinceCode).toBe("NY")
    expect(body.nextBusinessDay).toBe(true)
    expect(body.unitOfMeasurement).toBe("metric")
  })
  it("a return quote from a sender without a time-zone rule prices the fallback day (P4 T12)", () => {
    const back: QuoteRequest = { ...REQ, from: REQ.to, to: REQ.from, is_return: true }
    const opts = { accountNumber: "123456789", nowMs: Date.UTC(2026, 11, 16, 9) }
    expect(ratesBody(back, opts).plannedShippingDateAndTime).toBe("2026-12-17T12:00:00 GMT+00:00")
    expect(() => ratesBody({ ...back, is_return: false }, opts)).toThrow("sender country US")
  })
})

describe("dhlBackend.quote", () => {
  it("posts /rates with the host's basic auth and no credential of its own", async () => {
    const { fetch, calls } = recordingFetch([{ status: 200, body: JSON.stringify(RATES_200) }])
    const offers = await dhlBackend.quote(ctxWith(fetch), REQ)
    expect(offers).toHaveLength(1)
    expect(calls).toHaveLength(1)
    const call = calls[0]
    expect(call?.url).toBe("https://express.api.dhl.com/mydhlapi/test/rates")
    expect(call?.opts.auth).toEqual({
      connection: "dhl_express",
      scheme: "basic",
      fields: ["apiKey", "apiSecret"],
    })
    const headers = Object.keys(call?.opts.headers ?? {}).map((h) => h.toLowerCase())
    expect(headers).not.toContain("authorization")
    expect(call?.opts.headers?.["Plugin-Version"]).toBe(DHL_PLUGIN_VERSION)
  })

  it("the plugin version is the manifest's", async () => {
    const manifest = await Bun.file(`${import.meta.dir}/../../../app.manifest.json`).json()
    expect(DHL_PLUGIN_VERSION).toBe(manifest.version)
  })
})

const SENDER: CarrierAddress = {
  type: "BUSINESS",
  contact: { email: "s@x.example", phone: "+33100000000", lastName: "Doe", firstName: "Jo" },
  location: { city: "Paris", street: "1 Rue A", postalCode: "75001", countryIsoCode: "FR" },
}

const PROBLEM = (status: number, detail: string) => ({
  status,
  body: JSON.stringify({ title: "Bad request", detail, status: String(status) }),
})

describe("dhlBackend.validateConnection", () => {
  const check = (fetch: HostFetch, sender: CarrierAddress | null = SENDER) => {
    const validate = dhlBackend.validateConnection
    if (!validate) throw new Error("validateConnection missing")
    return validate(ctxWith(fetch), { sender })
  }

  it("a BILLC price on the sender lane -> ok after one rates call", async () => {
    const { fetch, calls } = recordingFetch([{ status: 200, body: JSON.stringify(RATES_200) }])
    expect(await check(fetch)).toEqual({ ok: true, value: undefined })
    expect(calls).toHaveLength(1)
    const body = JSON.parse(calls[0]?.opts.body ?? "{}")
    expect(body.customerDetails.receiverDetails.countryCode).toBe("FR")
    expect(body.accounts[0].number).toBe("123456789")
    expect(JSON.stringify(calls[0]?.opts)).not.toMatch(/apiKey"\s*:\s*"[^"]|apiSecret"\s*:\s*"[^"]/)
  })

  it("401 -> carrier_auth", async () => {
    const { fetch } = recordingFetch([PROBLEM(401, "Invalid credentials")])
    const r = await check(fetch)
    expect(r.ok ? null : r.error.code).toBe("carrier_auth")
  })

  it("an account refusal -> carrier_account_invalid at once", async () => {
    const { fetch, calls } = recordingFetch([
      PROBLEM(400, "#/accounts/0/number: The account number is not found or invalid"),
    ])
    const r = await check(fetch)
    expect(r.ok ? null : r.error.code).toBe("carrier_account_invalid")
    expect(calls).toHaveLength(1)
  })

  it("no BILLC on either lane -> carrier_account_invalid after two calls", async () => {
    const { fetch, calls } = recordingFetch([
      { status: 200, body: JSON.stringify(withoutBillc()) },
      { status: 200, body: JSON.stringify({ products: [] }) },
    ])
    const r = await check(fetch)
    expect(r.ok ? null : r.error.code).toBe("carrier_account_invalid")
    expect(calls).toHaveLength(2)
  })

  it("domestic lane without BILLC, export lane with BILLC -> ok after exactly two calls", async () => {
    const { fetch, calls } = recordingFetch([
      { status: 200, body: JSON.stringify(withoutBillc()) },
      { status: 200, body: JSON.stringify(RATES_200) },
    ])
    expect(await check(fetch)).toEqual({ ok: true, value: undefined })
    expect(calls).toHaveLength(2)
    const second = JSON.parse(calls[1]?.opts.body ?? "{}")
    expect(second.customerDetails.receiverDetails.countryCode).toBe("US")
  })

  it("no sender address -> ok, zero rates calls (deferred)", async () => {
    const { fetch, calls } = recordingFetch([])
    expect(await check(fetch, null)).toEqual({ ok: true, value: undefined })
    expect(calls).toHaveLength(0)
  })
})
