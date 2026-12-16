// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The interception point: a demo org's DHL Express traffic never leaves the box.
//
// The sandbox fetch bridge asks this once per outbound call, after the demo
// Boxtal responder. On a deployment that is not the demo instance the whole
// cost is one boolean read. On the demo instance, for an org carrying the demo
// marker, the DHL Express host is a closed door: rates, a label purchase (a
// specimen label marked DEMO), the waybill copy, tracking (no checkpoint yet)
// and a pickup cancel are answered here; anything else is refused. Nothing is
// forwarded, so no DHL label is ever bought and no courier is ever booked.
//
// Anything that is not a demo org's DHL request declines (null), and the bridge
// goes on exactly as before.
import { isDemoModeEnabled } from "~/modules/demo/demo-mode"
import { loadDemoOrg } from "~/modules/demo/demo-org"
import { demoLabelPdf } from "../boxtal/responder"
import { isDhlHost } from "./sentinel"

export interface DemoDhlRequest {
  orgId: string
  url: string
  method: string
  body: string | undefined
}

/** The MyDHL API base paths (test and production environments). */
const BASES = ["/mydhlapi/test", "/mydhlapi"] as const

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function isoDay(now: Date, days: number): string {
  return new Date(now.getTime() + days * 86_400_000).toISOString().slice(0, 10)
}

function record(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? { ...v } : null
}

/** The receiver country of a rates or shipment body, "" when unreadable. */
function receiverCountry(body: string | undefined): string {
  try {
    const parsed: unknown = JSON.parse(body ?? "")
    const details = record(record(parsed)?.customerDetails)
    const receiver = record(details?.receiverDetails)
    const postal = record(receiver?.postalAddress)
    const code = receiver?.countryCode ?? postal?.countryCode
    return typeof code === "string" ? code.toUpperCase() : ""
  } catch {
    return ""
  }
}

/** One DHL product as the rates answer carries it, priced on the account (BILLC). */
function product(code: string, name: string, price: number, now: Date, days: number) {
  const tax = Math.round(price * 0.2 * 100) / 100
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
          { typeCode: "STTXA", price: tax },
          { typeCode: "SPRQT", price: Math.round((price - tax) * 100) / 100 },
        ],
      },
    ],
    detailedPriceBreakdown: [
      {
        currencyType: "BILLC",
        priceCurrency: "EUR",
        breakdown: [{ name, price: Math.round((price - tax) * 100) / 100 }],
      },
    ],
    pickupCapabilities: { localCutoffDateAndTime: `${isoDay(now, 0)}T17:00:00` },
    deliveryCapabilities: {
      estimatedDeliveryDateAndTime: `${isoDay(now, days)}T18:00:00`,
      totalTransitDays: String(days),
    },
  }
}

/** Ten digits, the shape of a DHL waybill number; never a real one (it starts with 0). */
function demoAwb(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] ?? 0
  return `0${String(n % 1_000_000_000).padStart(9, "0")}`
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64")
}

/** Answer one request to the DHL Express host for a demo org. Never forwards it. */
export function answerDemoDhl(
  method: string,
  url: URL,
  body: string | undefined,
  now: Date = new Date(),
): Response {
  const m = method.toUpperCase()
  const base = BASES.find((b) => url.pathname.startsWith(`${b}/`))
  const path = base ? url.pathname.slice(base.length) : ""
  if (m === "POST" && path === "/rates") {
    const domestic = receiverCountry(body) === "FR"
    return json({
      products: [
        product("P", "EXPRESS WORLDWIDE", domestic ? 31.2 : 58.8, now, domestic ? 1 : 3),
        product("U", "EXPRESS WORLDWIDE EU", domestic ? 27.6 : 44.4, now, domestic ? 1 : 2),
      ],
    })
  }
  if (m === "POST" && path === "/shipments") {
    const awb = demoAwb()
    let pickup = false
    try {
      pickup = record(record(JSON.parse(body ?? ""))?.pickup)?.isRequested === true
    } catch {
      pickup = false
    }
    return json(
      {
        shipmentTrackingNumber: awb,
        trackingUrl: "",
        packages: [{ referenceNumber: 1, trackingNumber: `JD0${awb}` }],
        documents: [
          { imageFormat: "PDF", content: base64(demoLabelPdf(`DHL-${awb}`)), typeCode: "label" },
        ],
        ...(pickup
          ? { dispatchConfirmationNumber: `PRG${isoDay(now, 0).replace(/-/g, "")}DEMO` }
          : {}),
      },
      201,
    )
  }
  const image = /^\/shipments\/([^/]+)\/get-image$/.exec(path)
  if (m === "GET" && image) {
    const awb = decodeURIComponent(image[1] ?? "")
    return json({
      documents: [
        {
          shipmentTrackingNumber: awb,
          typeCode: "waybill",
          encodingFormat: "PDF",
          content: base64(demoLabelPdf(`DHL-${awb}`)),
        },
      ],
    })
  }
  if (m === "GET" && path === "/tracking") {
    // Booked, never handed to a courier: no checkpoint yet.
    return json({
      shipments: url.searchParams
        .getAll("shipmentTrackingNumber")
        .map((awb) => ({ shipmentTrackingNumber: awb, status: "Success", events: [] })),
    })
  }
  if (m === "DELETE" && /^\/pickups\/[^/]+$/.test(path)) {
    return new Response(null, { status: 200 })
  }
  return json(
    {
      instance: url.pathname,
      title: "Not available in the demo",
      status: "404",
      detail:
        "This demo answers DHL Express rates, label purchases, tracking and pickup cancels only.",
    },
    404,
  )
}

/**
 * The fixture answer for this request, or null when this box, this org or this
 * host is none of the demo's business.
 */
export async function maybeDemoDhlResponse(request: DemoDhlRequest): Promise<Response | null> {
  if (!isDemoModeEnabled()) return null
  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return null
  }
  if (!isDhlHost(url.hostname)) return null
  const { marker } = await loadDemoOrg(request.orgId)
  if (!marker) return null
  return answerDemoDhl(request.method, url, request.body)
}
