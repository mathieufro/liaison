// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The demo's DHL Express answers (P3 T17, S28): a demo org's rates, label purchase, waybill copy,
// tracking and pickup cancel are answered in-process with a label marked DEMO; any other DHL
// request of a demo org is refused, never forwarded. Any other org, another host or a box out of
// demo mode is untouched.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { DemoModeTestAccess } from "~/modules/demo/demo-mode"
import { invalidateDemoMarker, visitorMarker } from "~/modules/demo/demo-org"
import { seedOrgRow } from "~/seed/factories/org/rows"
import { markDemoOrgForTest } from "~/tests/helpers/demo-org"
import { offersFromRates } from "../../../../../../bundled-apps/boxtal/src/backends/dhl/rates"
import { maybeDemoDhlResponse } from "./index"

const DEMO_ORG = crypto.randomUUID()
const NORMAL_ORG = crypto.randomUUID()
const BASE = "https://express.api.dhl.com/mydhlapi/test"

const ask = (orgId: string, url: string, method = "GET", body?: unknown) =>
  maybeDemoDhlResponse({
    orgId,
    url,
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const rateBody = (country: string) => ({
  customerDetails: {
    shipperDetails: { countryCode: "FR", postalCode: "75001", cityName: "Paris" },
    receiverDetails: { countryCode: country, postalCode: "10118", cityName: "New York" },
  },
})

describe("the demo's DHL Express answers", () => {
  beforeAll(async () => {
    for (const [id, name] of [
      [DEMO_ORG, "DHL Demo Org"],
      [NORMAL_ORG, "DHL Normal Org"],
    ] as const) {
      await seedOrgRow({ id, name, slug: `dhl-demo-${id.slice(0, 8)}` })
    }
    await markDemoOrgForTest(DEMO_ORG, visitorMarker(24))
    invalidateDemoMarker()
  })
  afterEach(() => DemoModeTestAccess.set(null))
  afterAll(() => invalidateDemoMarker())

  it("answers a demo org's rates with account-priced products the app's own parser reads", async () => {
    DemoModeTestAccess.set(true)
    const res = await ask(DEMO_ORG, `${BASE}/rates`, "POST", rateBody("US"))
    expect(res?.status).toBe(200)
    const offers = offersFromRates(await res?.json())
    expect(offers.map((o) => o.offer_code)).toEqual(["P", "U"])
    for (const o of offers) {
      expect(o.price_ttc).toBeGreaterThan(0)
      expect(o.backend).toBe("dhl_express")
    }
  })

  it("buys a demo label without DHL: a waybill-shaped number and a PDF that says DEMO", async () => {
    DemoModeTestAccess.set(true)
    const res = await ask(DEMO_ORG, `${BASE}/shipments`, "POST", {
      ...rateBody("US"),
      pickup: { isRequested: true, closeTime: "18:00" },
    })
    expect(res?.status).toBe(201)
    const out: {
      shipmentTrackingNumber: string
      dispatchConfirmationNumber?: string
      documents: Array<{ typeCode: string; content: string }>
    } = JSON.parse((await res?.text()) ?? "{}")
    expect(out.shipmentTrackingNumber).toMatch(/^0\d{9}$/)
    expect(out.dispatchConfirmationNumber).toMatch(/DEMO$/)
    const label = out.documents.find((d) => d.typeCode === "label")
    const pdf = Buffer.from(label?.content ?? "", "base64").toString("latin1")
    expect(pdf.startsWith("%PDF-")).toBe(true)
    expect(pdf).toContain("DEMO LABEL")
  })

  it("answers the waybill copy, tracking without a checkpoint, and a pickup cancel", async () => {
    DemoModeTestAccess.set(true)
    const image = await ask(DEMO_ORG, `${BASE}/shipments/0123456789/get-image?typeCode=waybill`)
    expect(image?.status).toBe(200)
    const track = await ask(
      DEMO_ORG,
      `${BASE}/tracking?shipmentTrackingNumber=0123456789&shipmentTrackingNumber=0987654321`,
    )
    const shipments: { shipments: Array<{ shipmentTrackingNumber: string; events: unknown[] }> } =
      JSON.parse((await track?.text()) ?? "{}")
    expect(shipments.shipments.map((s) => [s.shipmentTrackingNumber, s.events.length])).toEqual([
      ["0123456789", 0],
      ["0987654321", 0],
    ])
    const cancel = await ask(DEMO_ORG, `${BASE}/pickups/PRG20261216DEMO`, "DELETE")
    expect(cancel?.status).toBe(200)
  })

  it("refuses, never forwards, any other DHL request of a demo org", async () => {
    DemoModeTestAccess.set(true)
    const res = await ask(DEMO_ORG, `${BASE}/address-validate?type=delivery&countryCode=US`)
    expect(res?.status).toBe(404)
    expect(await res?.text()).toContain("This demo answers DHL Express")
  })

  it("leaves a normal org, another host, and a box out of demo mode alone", async () => {
    DemoModeTestAccess.set(true)
    expect(await ask(NORMAL_ORG, `${BASE}/rates`, "POST", rateBody("US"))).toBeNull()
    expect(await ask(DEMO_ORG, "https://api.example.com/rates", "POST")).toBeNull()
    DemoModeTestAccess.set(false)
    expect(await ask(DEMO_ORG, `${BASE}/rates`, "POST", rateBody("US"))).toBeNull()
  })
})
