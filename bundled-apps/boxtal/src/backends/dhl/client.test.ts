// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL Express HTTP client: the host adds the credentials (basic auth of the connection), the
// client never builds an Authorization header; the DHL headers, the base URL per environment, the
// per-operation time budgets, problem+json errors, the quota meter asked before any request, and
// the account number redacted from every error a caller may print.
import { describe, expect, it } from "bun:test"
import type { HostFetch } from "../types"
import {
  createDhlClient,
  DHL_API_VERSION,
  DhlApiError,
  DhlNotSentError,
  DhlQuotaError,
  DhlTransportError,
  readDhlConnection,
  redactAccount,
} from "./client"
import type { DhlCallKind, QuotaMeter } from "./quota-meter"

type FetchOpts = NonNullable<Parameters<HostFetch>[1]>

interface Recorded {
  url: string
  opts: FetchOpts
}

type Reply =
  | { status: number; body: string; headers?: Record<string, string> }
  | { throws: unknown }

function recordingFetch(replies: Reply[] = []): { fetch: HostFetch; calls: Recorded[] } {
  const calls: Recorded[] = []
  const queue = [...replies]
  const fetch: HostFetch = async (url, opts) => {
    calls.push({ url, opts: opts ?? {} })
    const next = queue.shift() ?? { status: 200, body: "{}" }
    if ("throws" in next) throw next.throws
    return { status: next.status, headers: next.headers ?? {}, body: next.body }
  }
  return { fetch, calls }
}

function meter(opts: { refuse?: string; throws?: unknown } = {}) {
  const seen: DhlCallKind[] = []
  let exhausted = 0
  const untils: Array<number | undefined> = []
  const m: QuotaMeter = {
    before: async (kind) => {
      seen.push(kind)
      if (opts.throws) throw opts.throws
      return opts.refuse ? { allowed: false, message: opts.refuse } : { allowed: true }
    },
    exhausted: async (untilMs) => {
      exhausted++
      untils.push(untilMs)
    },
  }
  return { meter: m, seen, exhaustedCount: () => exhausted, untils }
}

const ACCOUNT = "123456789"
/** The account as a whole number (B-8: a longer number that contains its digits is another number). */
const ACCOUNT_RUN = new RegExp(`(?<!\\d)${ACCOUNT}(?!\\d)`)

function client(
  fetch: HostFetch,
  m: QuotaMeter = meter().meter,
  extra: { sourcePlatform?: "shopify" | null; environment?: "test" | "production" } = {},
) {
  return createDhlClient({
    fetch,
    environment: extra.environment ?? "test",
    accountNumber: ACCOUNT,
    meter: m,
    appVersion: "0.26.0-very-long-suffix",
    sourcePlatform: extra.sourcePlatform ?? null,
  })
}

const PROBLEM_400 = JSON.stringify({
  instance: "/expressapi/shipments",
  detail:
    "998: ShipTimeStamp is not well formatted.(Expected Sample Format : '2010-02-11T17:10:09 GMT+01:00')",
  title: "Bad request",
  message: "Bad request",
  status: "400",
})
const PROBLEM_422 = JSON.stringify({
  instance: "expressapi/shipments",
  detail: "#/content/packages/0/identifiers/0: extraneous key [dataIdentifier] is not permitted",
  title: "Validation error",
  message: "Unprocessable Entity",
  status: "422",
})
const PROBLEM_500 = JSON.stringify({
  instance: "/expressapi/shipments",
  detail: "999: Process failure occurred. Process ID associated for that transaction (1234567890)",
  title: "Internal Server Error",
  message: "Internal Server Error",
  code: "500",
})
const PROBLEM_MULTI = JSON.stringify({
  instance: "/expressapi/shipments?validateDataOnly=true",
  detail: "Multiple problems found, see Additional Details",
  title: "Bad request",
  message: "Bad request",
  additionalDetails: [
    "7127: The sellerDetails/postalAddress/countryCode value provided is invalid.",
    "400104: The provided Shipment Identification Number is invalid.",
  ],
})

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p
  } catch (e) {
    return e
  }
  throw new Error("expected a throw")
}

/** The error `p` rejects with, checked to be a `cls`. */
async function rejects<T>(
  cls: abstract new (...args: never[]) => T,
  p: Promise<unknown>,
): Promise<T> {
  const e = await caught(p)
  if (!(e instanceof cls)) throw new Error(`expected ${cls.name}, got ${String(e)}`)
  return e
}

describe("DHL client: credentials and headers", () => {
  it("every call carries the host basic-auth object and no Authorization header", async () => {
    const { fetch, calls } = recordingFetch()
    const c = client(fetch)
    await c.request({ method: "POST", path: "/rates", body: { a: 1 } })
    await c.request({ method: "GET", path: "/shipments/123/tracking" })
    await c.request({ method: "DELETE", path: "/pickups/PRG1", query: { requestorName: "x" } })
    expect(calls).toHaveLength(3)
    for (const call of calls) {
      expect(call.opts.auth).toEqual({
        connection: "dhl_express",
        scheme: "basic",
        fields: ["apiKey", "apiSecret"],
      })
      const keys = Object.keys(call.opts.headers ?? {}).map((k) => k.toLowerCase())
      expect(keys).not.toContain("authorization")
    }
  })

  it("the base URL follows the environment", async () => {
    const test = recordingFetch()
    await client(test.fetch).request({ method: "POST", path: "/rates", body: {} })
    const prod = recordingFetch()
    await client(prod.fetch, meter().meter, { environment: "production" }).request({
      method: "POST",
      path: "/rates",
      body: {},
    })
    expect(test.calls[0]?.url).toBe("https://express.api.dhl.com/mydhlapi/test/rates")
    expect(prod.calls[0]?.url).toBe("https://express.api.dhl.com/mydhlapi/rates")
  })

  it("query values are encoded, arrays repeated, undefined dropped", async () => {
    const { fetch, calls } = recordingFetch()
    await client(fetch).request({
      method: "GET",
      path: "/tracking",
      query: { shipmentTrackingNumber: ["1", "2"], trackingView: "last-checkpoint", x: undefined },
    })
    expect(calls[0]?.url).toBe(
      "https://express.api.dhl.com/mydhlapi/test/tracking?shipmentTrackingNumber=1&shipmentTrackingNumber=2&trackingView=last-checkpoint",
    )
  })

  it("sends x-version, JSON types and the 3PV headers; never Message-Reference-Date", async () => {
    const { fetch, calls } = recordingFetch()
    await client(fetch).request({ method: "POST", path: "/rates", body: { a: 1 } })
    const h = calls[0]?.opts.headers ?? {}
    expect(h["x-version"]).toBe(DHL_API_VERSION)
    expect(DHL_API_VERSION).toBe("3.3.1")
    expect(h["Content-Type"]).toBe("application/json")
    expect(h.Accept).toBe("application/json")
    expect(h["Plugin-Name"]).toBe("Liaison")
    expect(h["Plugin-Version"]).toBe("0.26.0-very-lon")
    expect(h["Shipping-System-Platform-Name"]).toBe("Liaison")
    expect(h["Shipping-System-Platform-Version"]).toBe("0.26.0-very-lon")
    expect("Message-Reference-Date" in h).toBe(false)
    expect("Webstore-Platform-Name" in h).toBe(false)
    expect(calls[0]?.opts.body).toBe('{"a":1}')
  })

  it("Message-Reference is a fresh UUIDv4 per call, 1-36 chars", async () => {
    const { fetch, calls } = recordingFetch()
    const c = client(fetch)
    for (let i = 0; i < 5; i++) await c.request({ method: "GET", path: "/x" })
    const refs = calls.map((x) => x.opts.headers?.["Message-Reference"] ?? "")
    expect(new Set(refs).size).toBe(5)
    for (const r of refs) {
      expect(r.length).toBeGreaterThanOrEqual(1)
      expect(r.length).toBeLessThanOrEqual(36)
      expect(r).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    }
  })

  it("Webstore-Platform-Name is Shopify only for a Shopify order, with no version", async () => {
    const shop = recordingFetch()
    await client(shop.fetch, meter().meter, { sourcePlatform: "shopify" }).request({
      method: "POST",
      path: "/shipments",
      body: {},
    })
    const h = shop.calls[0]?.opts.headers ?? {}
    expect(h["Webstore-Platform-Name"]).toBe("Shopify")
    expect("Webstore-Platform-Version" in h).toBe(false)
  })
})

describe("DHL client: budgets", () => {
  it("timeoutMs per operation: rates 15 s, shipments 30 s, GET 10 s, DELETE 10 s", async () => {
    const { fetch, calls } = recordingFetch()
    const c = client(fetch)
    await c.request({ method: "POST", path: "/rates", body: {} })
    await c.request({ method: "POST", path: "/shipments", body: {} })
    await c.request({ method: "GET", path: "/shipments/1/tracking" })
    await c.request({ method: "DELETE", path: "/pickups/PRG1" })
    expect(calls.map((x) => x.opts.timeoutMs)).toEqual([15_000, 30_000, 10_000, 10_000])
  })

  it("a caller deadline lowers the hint; a spent deadline sends nothing", async () => {
    const { fetch, calls } = recordingFetch()
    let now = 1_000
    const c = createDhlClient({
      fetch,
      environment: "test",
      accountNumber: ACCOUNT,
      meter: meter().meter,
      appVersion: "1",
      sourcePlatform: null,
      now: () => now,
    })
    await c.request({ method: "POST", path: "/shipments", body: {}, deadline: { atMs: 13_000 } })
    expect(calls[0]?.opts.timeoutMs).toBe(12_000)
    now = 13_000
    await rejects(
      DhlNotSentError,
      c.request({ method: "POST", path: "/shipments", body: {}, deadline: { atMs: 13_000 } }),
    )
    expect(calls).toHaveLength(1)
  })
})

describe("DHL client: quota meter", () => {
  it("asks the meter before each request: rates for POST /rates, other otherwise", async () => {
    const m = meter()
    const { fetch } = recordingFetch()
    const c = client(fetch, m.meter)
    await c.request({ method: "POST", path: "/rates", body: {} })
    await c.request({ method: "GET", path: "/rates" })
    await c.request({ method: "POST", path: "/shipments", body: {} })
    expect(m.seen).toEqual(["rates", "other", "other"])
  })

  it("a meter refusal makes no fetch call and raises DhlQuotaError", async () => {
    const m = meter({ refuse: "DHL Express rates unavailable: daily API quota reached" })
    const { fetch, calls } = recordingFetch()
    const err = await rejects(
      DhlQuotaError,
      client(fetch, m.meter).request({ method: "POST", path: "/rates" }),
    )
    expect(err.message).toBe("DHL Express rates unavailable: daily API quota reached")
    expect(calls).toHaveLength(0)
  })

  it("a meter that throws makes no fetch call and raises DhlNotSentError", async () => {
    const m = meter({ throws: new Error(`db down for account ${ACCOUNT}`) })
    const { fetch, calls } = recordingFetch()
    const err = await rejects(
      DhlNotSentError,
      client(fetch, m.meter).request({ method: "GET", path: "/x" }),
    )
    expect(String(err.cause)).not.toMatch(ACCOUNT_RUN)
    expect(calls).toHaveLength(0)
  })

  it("429 tells the meter once and raises DhlApiError", async () => {
    const m = meter()
    const { fetch } = recordingFetch([{ status: 429, body: "" }])
    const err = await rejects(
      DhlApiError,
      client(fetch, m.meter).request({ method: "POST", path: "/rates" }),
    )
    expect(err.status).toBe(429)
    expect(m.exhaustedCount()).toBe(1)
    expect(m.untils).toEqual([undefined])
  })

  it("429 with Retry-After (seconds or a date) tells the meter when to resume (B-5)", async () => {
    const now = Date.UTC(2026, 11, 16, 9, 0, 0)
    for (const [value, until] of [
      ["120", now + 120_000],
      [new Date(now + 600_000).toUTCString(), now + 600_000],
      ["soon", undefined],
    ] as const) {
      const m = meter()
      const { fetch } = recordingFetch([
        { status: 429, body: "", headers: { "Retry-After": value } },
      ])
      const c = createDhlClient({
        fetch,
        environment: "test",
        accountNumber: ACCOUNT,
        meter: m.meter,
        appVersion: "1",
        sourcePlatform: null,
        now: () => now,
      })
      await rejects(DhlApiError, c.request({ method: "POST", path: "/rates" }))
      expect(m.untils).toEqual([until])
    }
  })
})

describe("DHL client: answers", () => {
  it("2xx returns the parsed JSON; an empty body is null", async () => {
    const { fetch } = recordingFetch([
      { status: 200, body: '{"products":[]}' },
      { status: 200, body: "" },
    ])
    const c = client(fetch)
    expect(await c.request({ method: "POST", path: "/rates", body: {} })).toEqual({
      status: 200,
      json: { products: [] },
    })
    expect(await c.request({ method: "DELETE", path: "/pickups/1" })).toEqual({
      status: 200,
      json: null,
    })
  })

  it("2xx that is not JSON: DhlTransportError (outcome unknown)", async () => {
    const { fetch } = recordingFetch([{ status: 201, body: "<html>" }])
    await rejects(DhlTransportError, client(fetch).request({ method: "POST", path: "/shipments" }))
  })

  for (const [name, status, body, expected] of [
    [
      "400",
      400,
      PROBLEM_400,
      {
        status: 400,
        code: "400",
        title: "Bad request",
        detail:
          "998: ShipTimeStamp is not well formatted.(Expected Sample Format : '2010-02-11T17:10:09 GMT+01:00')",
        instance: "/expressapi/shipments",
        additionalDetails: [],
      },
    ],
    [
      "422",
      422,
      PROBLEM_422,
      {
        status: 422,
        code: "422",
        title: "Validation error",
        detail:
          "#/content/packages/0/identifiers/0: extraneous key [dataIdentifier] is not permitted",
        instance: "expressapi/shipments",
        additionalDetails: [],
      },
    ],
    [
      "500 with code instead of status",
      500,
      PROBLEM_500,
      {
        status: 500,
        code: "500",
        title: "Internal Server Error",
        // The process id happens to contain the test account digits: redacted all the same.
        detail:
          "999: Process failure occurred. Process ID associated for that transaction (1234567890)",
        instance: "/expressapi/shipments",
        additionalDetails: [],
      },
    ],
    [
      "multi-problem",
      400,
      PROBLEM_MULTI,
      {
        status: 400,
        code: null,
        title: "Bad request",
        detail: "Multiple problems found, see Additional Details",
        instance: "/expressapi/shipments?validateDataOnly=true",
        additionalDetails: [
          "7127: The sellerDetails/postalAddress/countryCode value provided is invalid.",
          "400104: The provided Shipment Identification Number is invalid.",
        ],
      },
    ],
  ] as const) {
    it(`problem+json ${name} -> DhlApiError fields`, async () => {
      const { fetch } = recordingFetch([{ status, body }])
      const e = await rejects(
        DhlApiError,
        client(fetch).request({ method: "POST", path: "/shipments" }),
      )
      expect({
        status: e.status,
        code: e.code,
        title: e.title,
        detail: e.detail,
        instance: e.instance,
        additionalDetails: e.additionalDetails,
      }).toEqual({ ...expected, additionalDetails: [...expected.additionalDetails] })
      expect(e.messageReference).toMatch(/^[0-9a-f-]{36}$/)
    })
  }

  it("a non-JSON error body becomes the detail, cut to 300", async () => {
    const { fetch } = recordingFetch([{ status: 502, body: "x".repeat(400) }])
    const err = await rejects(DhlApiError, client(fetch).request({ method: "GET", path: "/x" }))
    expect(err.detail).toBe("x".repeat(300))
  })

  it("a fetch throw is DhlTransportError; the 1 MB cut sets responseTooLarge", async () => {
    const { fetch } = recordingFetch([
      { throws: new TypeError("fetch failed") },
      { throws: new Error("Response body exceeds 1000000 bytes") },
    ])
    const c = client(fetch)
    const a = await rejects(DhlTransportError, c.request({ method: "POST", path: "/shipments" }))
    const b = await rejects(DhlTransportError, c.request({ method: "POST", path: "/shipments" }))
    expect(a.responseTooLarge).toBe(false)
    expect(b.responseTooLarge).toBe(true)
  })
})

describe("DHL client: the account number never reaches an error text", () => {
  it("a get-image transport failure naming the account in its URL is redacted everywhere", async () => {
    const url = `https://express.api.dhl.com/mydhlapi/test/shipments/1234567890/get-image?shipperAccountNumber=${ACCOUNT}&typeCode=waybill`
    const { fetch } = recordingFetch([{ throws: new Error(`connect ECONNRESET ${url}`) }])
    const err = await rejects(
      DhlTransportError,
      client(fetch).request({
        method: "GET",
        path: "/shipments/1234567890/get-image",
        query: { shipperAccountNumber: ACCOUNT, typeCode: "waybill" },
      }),
    )
    for (const text of [String(err), err.message, err.url, String(err.cause)]) {
      expect(text).not.toMatch(ACCOUNT_RUN)
    }
    expect(err.url).toContain("shipperAccountNumber=***")
  })

  it("an API error naming the account is redacted in message, detail, title, url, instance and details", async () => {
    const body = JSON.stringify({
      instance: `/expressapi/shipments?shipperAccountNumber=${ACCOUNT}`,
      detail: `Account ${ACCOUNT} is invalid`,
      title: `Bad request for ${ACCOUNT}`,
      additionalDetails: [`#/accounts/0/number ${ACCOUNT} not found`],
      status: "400",
    })
    const { fetch } = recordingFetch([{ status: 400, body }])
    const err = await rejects(
      DhlApiError,
      client(fetch).request({
        method: "POST",
        path: "/shipments",
        query: { shipperAccountNumber: ACCOUNT },
      }),
    )
    expect(err.url).toContain("shipperAccountNumber=***")
    expect(err.title).toBe("Bad request for ***")
    for (const text of [
      String(err),
      err.message,
      err.detail,
      err.title ?? "",
      err.instance ?? "",
      err.url,
      ...err.additionalDetails,
    ]) {
      expect(text).not.toMatch(ACCOUNT_RUN)
    }
    expect(err.detail).toBe("Account *** is invalid")
  })

  it("redactAccount replaces every run of the digits", () => {
    expect(redactAccount(`${ACCOUNT}/${ACCOUNT}`, ACCOUNT)).toBe("***/***")
    expect(redactAccount(`?shipperAccountNumber=${ACCOUNT}&x=1`, ACCOUNT)).toBe(
      "?shipperAccountNumber=***&x=1",
    )
    expect(redactAccount("nothing here", ACCOUNT)).toBe("nothing here")
    expect(redactAccount("123", "")).toBe("123")
  })

  it("redactAccount matches the account as a whole number only (B-8)", () => {
    expect(redactAccount("process 1234567890 failed", ACCOUNT)).toBe("process 1234567890 failed")
    expect(redactAccount("pieces 1203, 31, 312", "31")).toBe("pieces 1203, ***, 312")
  })

  it("a detail with the account across the 300-character cut leaks no digit of it (B-2)", async () => {
    const detail = `${"x".repeat(295)}${ACCOUNT} trailing`
    const { fetch } = recordingFetch([
      { status: 400, body: JSON.stringify({ title: "Bad request", detail, status: "400" }) },
    ])
    const err = await rejects(
      DhlApiError,
      client(fetch).request({ method: "POST", path: "/shipments" }),
    )
    expect(err.detail.length).toBeLessThanOrEqual(300)
    expect(err.detail).not.toMatch(/\d/)
    expect(err.message).not.toMatch(/x\d/)
  })
})

describe("readDhlConnection", () => {
  const conn = (values: Record<string, string>, missing: string[] = []) => ({
    dhl_express: { getSettings: async () => ({ values, missing }) },
  })

  it("reads the environment and the account number (spaces stripped)", async () => {
    const r = await readDhlConnection(conn({ environment: "test", accountNumber: "12 345 678" }))
    expect(r).toEqual({ ok: true, value: { environment: "test", accountNumber: "12345678" } })
  })

  it("reads the environment as the badge spells it (case and spaces do not matter)", async () => {
    for (const [typed, env] of [
      ["Test", "test"],
      [" Production ", "production"],
      ["PRODUCTION", "production"],
    ] as const) {
      const r = await readDhlConnection(conn({ environment: typed, accountNumber: "123456789" }))
      expect(r).toEqual({ ok: true, value: { environment: env, accountNumber: "123456789" } })
    }
  })

  it("not connected", async () => {
    const r = await readDhlConnection({})
    expect(r.ok ? null : r.error.code).toBe("dhl_not_connected")
  })

  it("refuses environment sandbox", async () => {
    const r = await readDhlConnection(conn({ environment: "sandbox", accountNumber: "123456789" }))
    expect(r.ok).toBe(false)
    expect(r.ok ? "" : r.error.message).toContain("sandbox")
  })

  it("refuses an empty account number (empty = unset)", async () => {
    const r = await readDhlConnection(
      conn({ environment: "test", accountNumber: "" }, ["accountNumber"]),
    )
    expect(r.ok).toBe(false)
    expect(r.ok ? "" : r.error.message).toContain("accountNumber")
  })

  it("refuses 13 digits and non-digits", async () => {
    for (const accountNumber of ["1234567890123", "12345A789"]) {
      const r = await readDhlConnection(conn({ environment: "production", accountNumber }))
      expect(r.ok).toBe(false)
      expect(r.ok ? "" : r.error.message).not.toContain(accountNumber)
    }
  })
})
