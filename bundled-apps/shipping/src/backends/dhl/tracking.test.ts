// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL tracking (S22, C2): AWBs in chunks of 200 per `GET /tracking` (the latest checkpoint only),
// a chunk refused for its size halved down to 25 then left for the next run, events mapped to the
// nine neutral statuses with an unknown code changing nothing, an exhausted quota sending nothing,
// and the import by AWB (parity row 32): tracking from the first event, the waybill copy, and a
// result that says the label is not retrievable (A8).
import { afterEach, describe, expect, it } from "bun:test"
import { createMockDb } from "../../test-db"
import type { CarrierCtx, HostFetch } from "../types"
import TRACKING_ALL from "./__fixtures__/tracking/tracking-all-checkpoints.json"
import TRACKING_NINE from "./__fixtures__/tracking/tracking-nine-statuses.json"
import { createDhlClient, DhlQuotaError } from "./client"
import { DhlBackendTestAccess, dhlBackend } from "./index"
import { DHL_TRACKING_CHUNK, dhlTrackMany, statusOfEventCode } from "./tracking"

afterEach(() => DhlBackendTestAccess.reset())

type Reply = { status: number; body: string }

function recorder(reply: (url: URL) => Reply) {
  const urls: URL[] = []
  const fetch: HostFetch = async (url) => {
    const u = new URL(url)
    urls.push(u)
    const r = reply(u)
    return { status: r.status, headers: {}, body: r.body }
  }
  return { fetch, urls }
}

function client(fetch: HostFetch, allowed = true) {
  return createDhlClient({
    fetch,
    environment: "test",
    accountNumber: "123456789",
    meter: {
      before: async () =>
        allowed ? { allowed: true } : { allowed: false, message: "daily API quota reached" },
      exhausted: async () => {},
    },
    appVersion: "0.0.0",
    sourcePlatform: null,
  })
}

/** An answer naming every AWB asked, each delivered. */
function answerAll(u: URL): Reply {
  const awbs = u.searchParams.getAll("shipmentTrackingNumber")
  return {
    status: 200,
    body: JSON.stringify({
      shipments: awbs.map((awb) => ({
        shipmentTrackingNumber: awb,
        events: [{ date: "2026-12-16", time: "10:00:00", typeCode: "OK" }],
      })),
    }),
  }
}

const awbs = (n: number) => Array.from({ length: n }, (_, i) => String(1000000000 + i))

describe("chunks (S22)", () => {
  it("201 live AWBs: 2 GETs (200 + 1), each AWB answered in order", async () => {
    const r = recorder(answerAll)
    const list = awbs(201)
    const out = await dhlTrackMany(client(r.fetch), list)
    expect(r.urls.map((u) => u.searchParams.getAll("shipmentTrackingNumber").length)).toEqual([
      DHL_TRACKING_CHUNK,
      1,
    ])
    expect(out.map((t) => t.tracking_number)).toEqual(list)
    expect(out.every((t) => t.tracking_status === "DELIVERED")).toBe(true)
  })

  it("the poll asks the latest checkpoint only, at shipment level", async () => {
    const r = recorder(answerAll)
    await dhlTrackMany(client(r.fetch), awbs(1))
    expect(r.urls[0]?.pathname).toBe("/mydhlapi/test/tracking")
    expect(r.urls[0]?.searchParams.get("trackingView")).toBe("last-checkpoint")
    expect(r.urls[0]?.searchParams.get("levelOfDetail")).toBe("shipment")
  })

  it("a 414 on the first chunk: halved, 100 + 100 + 1", async () => {
    let first = true
    const r = recorder((u) => {
      if (first) {
        first = false
        return { status: 414, body: "" }
      }
      return answerAll(u)
    })
    const out = await dhlTrackMany(client(r.fetch), awbs(201))
    expect(r.urls.map((u) => u.searchParams.getAll("shipmentTrackingNumber").length)).toEqual([
      200, 100, 100, 1,
    ])
    expect(out.filter((t) => t.tracking_status === "DELIVERED")).toHaveLength(201)
  })

  it("a chunk still refused at 25 is left for the next run (skipped, not untracked)", async () => {
    const r = recorder(() => ({ status: 414, body: "" }))
    const out = await dhlTrackMany(client(r.fetch), awbs(50))
    expect(r.urls.map((u) => u.searchParams.getAll("shipmentTrackingNumber").length)).toEqual([
      50, 25, 25,
    ])
    expect(out.every((t) => "skipped" in t && t.skipped === true)).toBe(true)
  })

  it("an AWB missing from the answer reads as no status", async () => {
    const r = recorder(() => ({ status: 200, body: JSON.stringify({ shipments: [] }) }))
    const [t] = await dhlTrackMany(client(r.fetch), ["1234567890"])
    expect(t).toMatchObject({ tracking_number: "1234567890", tracking_status: null })
  })

  it("an exhausted quota sends nothing and throws (the pass stops)", async () => {
    const r = recorder(answerAll)
    await expect(dhlTrackMany(client(r.fetch, false), awbs(3))).rejects.toBeInstanceOf(
      DhlQuotaError,
    )
    expect(r.urls).toHaveLength(0)
  })
})

describe("event mapping (C2, provisional OPEN-8)", () => {
  it("the hand-built payload: no status before the first scan, then the eight event statuses", async () => {
    const r = recorder(() => ({ status: 200, body: JSON.stringify(TRACKING_NINE) }))
    const list = TRACKING_NINE.shipments.map((s) => s.shipmentTrackingNumber)
    const out = await dhlTrackMany(client(r.fetch), list)
    // ANNOUNCED is the create's own status (C2); no event reads as it.
    expect(out.map((t) => t.tracking_status)).toEqual([
      null,
      "SHIPPED",
      "IN_TRANSIT",
      "OUT_FOR_DELIVERY",
      "FAILED_ATTEMPT",
      "REACHED_DELIVERY_PICKUP_POINT",
      "DELIVERED",
      "RETURNED",
      "EXCEPTION",
    ])
  })

  it("an unknown code changes nothing (no false exception)", () => {
    expect(statusOfEventCode("ZZ")).toBeNull()
    expect(statusOfEventCode("PU")).toBe("SHIPPED")
  })
})

describe("import by AWB (parity row 32, A8)", () => {
  it("tracking from the first event, the waybill copy, and the label said not retrievable", async () => {
    DhlBackendTestAccess.setNow(() => Date.UTC(2026, 11, 16, 9, 0, 0))
    const r = recorder((u) => {
      if (u.pathname.endsWith("/tracking")) {
        return { status: 200, body: JSON.stringify(TRACKING_ALL) }
      }
      return {
        status: 200,
        body: JSON.stringify({
          documents: [{ typeCode: "waybill", encodingFormat: "PDF", content: "JVBERi0xLjQK" }],
        }),
      }
    })
    const ctx: CarrierCtx = {
      fetch: r.fetch,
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
    const importByRef = dhlBackend.importByRef
    if (!importByRef) throw new Error("importByRef missing")
    const out = await importByRef(ctx, { id: "9356579890" })
    expect(out).toMatchObject({ id: "9356579890", order_status: "CONFIRMED" })
    expect(out.import_note).toContain("not retrievable")
    expect(out.documents).toHaveLength(1)
    // The tracking it read rides back (the import writes status and events without a third call).
    expect(out.tracking?.tracking_status).toBe("DELIVERED")
    expect(out.tracking?.events.map((e) => e.status)).toEqual([
      "SHIPPED",
      "IN_TRANSIT",
      "DELIVERED",
    ])
    expect(r.urls).toHaveLength(2)
    expect(r.urls[0]?.searchParams.get("trackingView")).toBe("all-checkpoints")
    const image = r.urls[1]
    expect(image?.pathname).toBe("/mydhlapi/test/shipments/9356579890/get-image")
    expect(image?.searchParams.get("pickupYearAndMonth")).toBe("2026-11")
    expect(image?.searchParams.get("typeCode")).toBe("waybill")
  })
})
