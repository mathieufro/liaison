// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Test-only DHL Express (MyDHL API) mock. Stands in for `express.api.dhl.com` only; every other
// host goes to the wrapped fetch. It records every call (method, URL, path, body, and of the
// Authorization header only its scheme and a SHA-256 of its value: the credential itself is
// never recorded or returned) and answers from the mode the `_test/dhl` routes set:
//
//   ok           rates, a create with one label and the waybill, tracking, image, pickup cancel
//   no_label     a create answered 201 with the AWB but no label document
//   plt_refused  a create carrying WY refused with DHL's Paperless Trade lane problem, one without accepted
//   auth_401     every call answered 401 (bad key or secret)
//   quota_429    every call answered 429 (daily quota)
//   server_5xx   every call answered 500
import { createHash } from "node:crypto"

export const DHL_MOCK_HOST = "express.api.dhl.com"

export type DhlMockMode =
  | "ok"
  | "no_label"
  | "plt_refused"
  | "auth_401"
  | "quota_429"
  | "server_5xx"

export const DHL_MOCK_MODES: readonly DhlMockMode[] = [
  "ok",
  "no_label",
  "plt_refused",
  "auth_401",
  "quota_429",
  "server_5xx",
]

export interface DhlMockRecord {
  method: string
  url: string
  path: string
  body: string | null
  /** The Authorization scheme the host added ("Basic"), null when the request had none. */
  authorizationScheme: string | null
  /** SHA-256 of the Authorization value, so a test can tell two credentials apart unseen. */
  authorizationSha256: string | null
}

const records: DhlMockRecord[] = []
let mode: DhlMockMode = "ok"
let awbSeq = 0

export function dhlMockHandlesHost(hostname: string): boolean {
  return hostname.toLowerCase() === DHL_MOCK_HOST
}

export function setDhlMockMode(next: DhlMockMode): void {
  mode = next
}

export function dhlMockRequests(): DhlMockRecord[] {
  return [...records]
}

export function resetDhlMock(): void {
  records.length = 0
  mode = "ok"
  awbSeq = 0
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function problem(status: number, title: string, detail: string, instance: string): Response {
  return new Response(JSON.stringify({ instance, title, detail, status: String(status) }), {
    status,
    headers: { "content-type": "application/problem+json" },
  })
}

/** A one-page PDF, enough for the label import and the print pack. */
const PDF_BASE64 = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 288 432] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
  "latin1",
).toString("base64")

function day(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
}

function product(code: string, name: string, price: number) {
  return {
    productName: name,
    productCode: code,
    localProductCode: code,
    networkTypeCode: "TD",
    isCustomerAgreement: false,
    totalPrice: [{ currencyType: "BILLC", priceCurrency: "EUR", price }],
    totalPriceBreakdown: [
      {
        currencyType: "BILLC",
        priceCurrency: "EUR",
        priceBreakdown: [
          { typeCode: "STTXA", price: 0 },
          { typeCode: "SPRQT", price },
        ],
      },
    ],
    detailedPriceBreakdown: [
      {
        currencyType: "BILLC",
        priceCurrency: "EUR",
        breakdown: [
          { name, price },
          { name: "PAPERLESS TRADE", serviceCode: "WY", localServiceCode: "WY" },
        ],
      },
    ],
    pickupCapabilities: { localCutoffDateAndTime: `${day(0)}T23:59:00` },
    deliveryCapabilities: {
      estimatedDeliveryDateAndTime: `${day(3)}T18:00:00`,
      totalTransitDays: "3",
    },
  }
}

function nextAwb(): string {
  awbSeq++
  return String(9_000_000_000 + awbSeq)
}

function answer(method: string, url: URL, body: string | null): Response {
  const instance = url.pathname
  if (mode === "auth_401") return problem(401, "Unauthorized", "Invalid credentials", instance)
  if (mode === "quota_429")
    return problem(429, "Too Many Requests", "Daily quota reached", instance)
  if (mode === "server_5xx")
    return problem(500, "Internal Server Error", "Process failure", instance)
  const path = url.pathname.replace(/^\/mydhlapi(\/test)?/, "")
  if (method === "POST" && path === "/rates") {
    return json({ products: [product("P", "EXPRESS WORLDWIDE", 84.5)] })
  }
  if (method === "POST" && path === "/shipments") {
    if (mode === "plt_refused" && body?.includes('"WY"')) {
      return problem(
        422,
        "Unprocessable Entity",
        "The requested product(s) (P) not available based on your search criteria. Paperless Trade (WY) not available on this lane.",
        instance,
      )
    }
    const awb = nextAwb()
    const documents =
      mode === "no_label"
        ? []
        : [
            { imageFormat: "PDF", content: PDF_BASE64, typeCode: "label" },
            { imageFormat: "PDF", content: PDF_BASE64, typeCode: "waybillDoc" },
          ]
    return json(
      {
        shipmentTrackingNumber: awb,
        packages: [{ referenceNumber: 1, trackingNumber: `JD01${awb}` }],
        documents,
        shipmentCharges: [{ currencyType: "BILLC", priceCurrency: "EUR", price: 84.5 }],
      },
      201,
    )
  }
  const image = /^\/shipments\/([^/]+)\/get-image$/.exec(path)
  if (method === "GET" && image) {
    return json({
      documents: [
        {
          shipmentTrackingNumber: decodeURIComponent(image[1] ?? ""),
          typeCode: "waybill",
          encodingFormat: "PDF",
          content: PDF_BASE64,
        },
      ],
    })
  }
  if (method === "GET" && path === "/tracking") {
    return json({
      shipments: url.searchParams
        .getAll("shipmentTrackingNumber")
        .map((awb) => ({ shipmentTrackingNumber: awb, status: "Success", events: [] })),
    })
  }
  if (method === "DELETE" && /^\/pickups\/[^/]+$/.test(path))
    return new Response(null, { status: 200 })
  return problem(404, "Not Found", "The DHL mock does not answer this request", instance)
}

type FetchInput = Parameters<typeof fetch>[0]
type FetchInit = Parameters<typeof fetch>[1]
/** What the mock forwards a non-DHL request to: only the call shape of `fetch`. */
type ForwardFetch = (input: FetchInput, init?: FetchInit) => Promise<Response>

export function makeDhlMockFetch(realFetch: ForwardFetch = fetch): typeof fetch {
  return (async (input: FetchInput, init?: FetchInit): Promise<Response> => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return realFetch(input, init)
    }
    if (!dhlMockHandlesHost(parsed.hostname)) return realFetch(input, init)
    const headers = new Headers(init?.headers)
    const method = (init?.method ?? "GET").toUpperCase()
    const body = typeof init?.body === "string" ? init.body : null
    const authorization = headers.get("authorization")
    records.push({
      method,
      url,
      path: parsed.pathname,
      body,
      authorizationScheme: authorization ? (authorization.split(/\s+/)[0] ?? null) : null,
      authorizationSha256: authorization
        ? createHash("sha256").update(authorization).digest("hex")
        : null,
    })
    return answer(method, parsed, body)
  }) as typeof fetch
}
