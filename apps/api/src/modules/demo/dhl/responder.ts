// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The interception point: a demo org's DHL Express traffic never leaves the box.
//
// The sandbox fetch bridge asks this once per outbound call, after the demo
// Boxtal responder. On a deployment that is not the demo instance the whole
// cost is one boolean read and a string compare per header. On the demo
// instance, for an org carrying the demo marker, the DHL Express host is a
// closed door: a request made with the seeded connection's sentinel key gets
// rates, a label purchase (a specimen label marked DEMO), the waybill copy,
// tracking (checkpoints for the canned waybills) and a pickup cancel; anything
// else, and any other key, is refused. Nothing is forwarded, so no DHL label
// is ever bought and no courier is ever booked.
//
// The sentinel never leaves any box (fixture-credential.ts): out of demo mode
// it is answered for an org holding the demo world and refused for any other.
// Anything else declines (null), and the bridge goes on exactly as before.
import { isDemoModeEnabled } from "~/modules/demo/demo-mode"
import { loadDemoOrg } from "~/modules/demo/demo-org"
import { fixtureConnectionOf, fixtureRefusal } from "~/modules/demo/fixture-credential"
import { demoLabelPdf } from "../boxtal/responder"
import { DEMO_DHL_AWBS, isDhlHost } from "./sentinel"

export interface DemoDhlRequest {
  orgId: string
  url: string
  method: string
  body: string | undefined
  /** The request's headers after the host wrote the connection's credential. */
  headers?: Record<string, string>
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

/** One checkpoint as DHL's tracking answer carries it, `hoursAgo` before now (UTC). */
function checkpoint(now: Date, hoursAgo: number, typeCode: string, description: string) {
  const at = new Date(now.getTime() - hoursAgo * 3_600_000).toISOString()
  return {
    date: at.slice(0, 10),
    time: at.slice(11, 19),
    GMTOffset: "+00:00",
    typeCode,
    description,
    serviceArea: [{ code: "CDG", description: "Paris-FR" }],
  }
}

/** The canned waybills' checkpoints, oldest first; none for any other waybill. */
function cannedEvents(awb: string, now: Date) {
  const picked = [
    checkpoint(now, 50, "PU", "Shipment picked up"),
    checkpoint(now, 40, "PL", "Processed at Paris, France"),
    checkpoint(now, 30, "AF", "Arrived at DHL facility in Leipzig, Germany"),
  ]
  if (awb === DEMO_DHL_AWBS.inTransit) {
    return [...picked, checkpoint(now, 3, "WC", "Shipment is out with courier for delivery")]
  }
  if (awb === DEMO_DHL_AWBS.exception) {
    return [...picked, checkpoint(now, 20, "DM", "Shipment damaged, the sender will be contacted")]
  }
  if (awb === DEMO_DHL_AWBS.delivered) {
    return [
      ...picked,
      checkpoint(now, 8, "WC", "Shipment is out with courier for delivery"),
      checkpoint(now, 4, "OK", "Delivered"),
    ]
  }
  return []
}

/** A demo org's DHL request made with any key but the seeded sentinel: refused, never sent. */
function foreignKeyRefusal(url: URL): Response {
  return json(
    {
      instance: url.pathname,
      title: "Not available in the demo",
      status: 403,
      detail:
        "On the demo, DHL Express answers the demo's own connection only: this key is never sent to DHL.",
    },
    403,
  )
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
    // A canned waybill has checkpoints; any other is booked and not yet handed to a courier.
    return json({
      shipments: url.searchParams.getAll("shipmentTrackingNumber").map((awb) => ({
        shipmentTrackingNumber: awb,
        status: "Success",
        events: cannedEvents(awb, now),
      })),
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
  const fixture = fixtureConnectionOf(request.url, request.headers) === "dhl"
  if (!isDemoModeEnabled() && !fixture) return null
  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return null
  }
  if (!isDhlHost(url.hostname)) return null
  const { marker } = await loadDemoOrg(request.orgId)
  if (!marker) return fixture ? fixtureRefusal("dhl") : null
  if (!fixture) return foreignKeyRefusal(url)
  return answerDemoDhl(request.method, url, request.body)
}
