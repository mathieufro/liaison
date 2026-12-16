// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A DHL row's detail view (`get_shipment` `carrier`, S17, S18, S21-S23): built from the row, its
// carrier_details and the day's pickup row with no carrier call beyond the one tracking read; the
// customs line agrees with the print pack's Paperless Trade decision; DDP terms, the pickup state,
// the scheduled check times; a tracking read refused for the daily allowance or a lost connection
// still returns the view, saying why tracking is paused. Boxtal rows never get the view and
// `search` names the seller only for non-Boxtal rows (A46).
import { afterEach, describe, expect, it } from "bun:test"
import { boxtalBackend } from "./backends/boxtal/index"
import { makeCtx } from "./backends/create-test-kit"
import { DhlBackendTestAccess, dhlBackend } from "./backends/dhl/index"
import { BackendsTestAccess } from "./backends/index"
import type { HostFetch } from "./backends/types"
import { PICKUP_ENTITY } from "./pickup"
import { getShipment } from "./reads"
import { searchHandler } from "./search"

afterEach(() => {
  BackendsTestAccess.reset()
  DhlBackendTestAccess.reset()
})

const AWB = "1103733901"
const ROW_ID = "5a1e0000-0000-4000-8000-0000000000d1"
const DCN = "PRG201220123456"
const NOW = Date.UTC(2026, 11, 16, 9, 0, 0)

const DHL_ROW = {
  id: ROW_ID,
  document_ref: "doc-1",
  link_state: "created",
  order_status: "CONFIRMED",
  tracking_status: "ANNOUNCED",
  carrier_backend: "dhl_express",
  carrier_order_id: AWB,
  boxtal_order_id: null,
  tracking_number: AWB,
  offer_code: "P",
  external_id: "#1001",
  recipient_summary: "Acme Corp",
  polled_at: "2026-12-16T08:00:00.000Z",
  queue_facts: null,
  carrier_details: {
    label_file_ids: ["file-l1"],
    piece_ids: ["JD014600003828296413"],
    pickup_id: "p1",
    requested_documents: ["waybill"],
    plt: { requested: true, accepted: true },
    terms: { incoterm: "DDP", insured_value: { value: 500, currency: "EUR" } },
    warnings: ["Remote area surcharge"],
  },
}

const BOXTAL_ROW = {
  id: "b0000000-0000-4000-8000-000000000001",
  boxtal_order_id: "ORD-1",
  order_status: "CONFIRMED",
  tracking_status: "SHIPPED",
  tracking_number: "BX1",
  offer_code: "CHRP-Chrono18",
  recipient_summary: "Bob",
  external_id: "#1002",
}

function trackingAnswer(lastCode = "AF"): string {
  return JSON.stringify({
    shipments: [
      {
        shipmentTrackingNumber: AWB,
        events: [
          { date: "2026-12-15", time: "10:00:00", GMTOffset: "+01:00", typeCode: "PU" },
          { date: "2026-12-16", time: "06:30:00", GMTOffset: "+01:00", typeCode: lastCode },
        ],
      },
    ],
  })
}

function harness(
  opts: {
    row?: Record<string, unknown>
    boxtalRow?: Record<string, unknown>
    pickup?: Record<string, unknown> | null
    dhlConnected?: boolean
    quotaSpent?: boolean
    lastCode?: string
  } = {},
) {
  BackendsTestAccess.set([boxtalBackend, dhlBackend])
  DhlBackendTestAccess.setNow(() => NOW)
  const requests: string[] = []
  const fetch: HostFetch = async (url) => {
    requests.push(url)
    if (url.includes("/tracking"))
      return { status: 200, headers: {}, body: trackingAnswer(opts.lastCode) }
    return { status: 200, headers: {}, body: "" }
  }
  const { ctx, db } = makeCtx({ fetch })
  db.__seed("shipment", [
    { ...DHL_ROW, ...opts.row },
    { ...BOXTAL_ROW, ...opts.boxtalRow },
  ])
  if (opts.pickup !== null) {
    db.__seed(PICKUP_ENTITY, [
      {
        id: "p1",
        backend: "dhl_express",
        pickup_date: "2026-12-16",
        status: "requested",
        dispatch_confirmation_number: DCN,
        shipment_ids: [ROW_ID],
        ...opts.pickup,
      },
    ])
  }
  if (opts.quotaSpent) {
    db.__seed("carrier_quota_usage", [
      {
        id: "q1",
        backend: "dhl_express",
        day: "2026-12-16",
        calls_rates: 0,
        calls_other: 0,
        exhausted_until: "2026-12-17T00:00:00.000Z",
      },
    ])
  }
  const boxtal = {
    getSettings: async () => ({ values: { environment: "sandbox" }, missing: [] as string[] }),
  }
  const dhl = {
    getSettings: async () => ({
      values: { environment: "test", accountNumber: "123456789" },
      missing: [] as string[],
    }),
  }
  ctx.connections = opts.dhlConnected === false ? { boxtal } : { boxtal, dhl_express: dhl }
  return { ctx, requests }
}

describe("get_shipment carrier view of a DHL row", () => {
  it("the facts from the row, no call beyond the one tracking read", async () => {
    const h = harness()
    const out = await getShipment(h.ctx, { id: AWB })
    expect(h.requests).toHaveLength(1)
    expect(out.carrier).toMatchObject({
      seller: "dhl_express",
      service: "Express Worldwide",
      awb: AWB,
      pieces: [{ id: "JD014600003828296413", dims: null, weight: null }],
      documents: [{ kind: "label", file_id: "file-l1" }],
      customs: { electronic: true },
      terms: { incoterm: "DDP", insured_value: { value: 500, currency: "EUR" } },
      pickup: { state: "booked", date: "2026-12-16", dcn: DCN },
      warnings: ["Remote area surcharge"],
      last_checked_at: "2026-12-16T08:00:00.000Z",
      next_check_at: "2026-12-16T10:00:00.000Z",
      label_void: false,
      waybill_missing: true,
      connection_missing: false,
      tracking_paused_until: null,
    })
    expect(out.carrier?.tracking_url).toContain(AWB)
  })

  it("tracking checkpoints newest first", async () => {
    const out = await getShipment(harness().ctx, { id: AWB })
    const ats = (out.carrier?.events ?? []).map((e) => e.at)
    expect(ats.length).toBe(2)
    expect(Date.parse(ats[0] ?? "")).toBeGreaterThan(Date.parse(ats[1] ?? ""))
  })

  it("Paperless Trade refused -> paper copies in the print pack, with the reason", async () => {
    const h = harness({
      row: {
        carrier_details: { ...DHL_ROW.carrier_details, plt: { requested: true, accepted: false } },
      },
    })
    const out = await getShipment(h.ctx, { id: AWB })
    expect(out.carrier?.customs).toEqual({
      electronic: false,
      paper_copies: 3,
      reason: "DHL did not take the invoice electronically on this lane",
    })
  })

  it("no customs (plt absent) -> no customs line", async () => {
    const { plt: _plt, ...rest } = DHL_ROW.carrier_details
    const out = await getShipment(harness({ row: { carrier_details: rest } }).ctx, { id: AWB })
    expect(out.carrier?.customs).toBeNull()
  })

  for (const [status, state] of [
    ["failed", "failed"],
    ["cancelled", "cancelled"],
  ] as const) {
    it(`pickup row ${status} -> pickup ${state}, no dispatch number`, async () => {
      const out = await getShipment(harness({ pickup: { status } }).ctx, { id: AWB })
      expect(out.carrier?.pickup).toEqual({ state, date: "2026-12-16" })
    })
  }

  it("a delivered parcel -> no next check", async () => {
    const out = await getShipment(harness({ lastCode: "OK" }).ctx, { id: AWB })
    expect(out.tracking_status).toBe("DELIVERED")
    expect(out.carrier?.next_check_at).toBeNull()
  })

  it("the day's DHL allowance used -> the view, tracking paused until 00:00 UTC", async () => {
    const h = harness({ quotaSpent: true })
    const out = await getShipment(h.ctx, { id: AWB })
    expect(h.requests).toHaveLength(0)
    expect(out.carrier?.tracking_paused_until).toBe("2026-12-17T00:00:00.000Z")
    expect(out.carrier?.events).toEqual([])
    expect(out.carrier?.awb).toBe(AWB)
  })

  it("the DHL connection gone -> the view, connection missing, no call", async () => {
    const h = harness({ dhlConnected: false })
    const out = await getShipment(h.ctx, { id: AWB })
    expect(h.requests).toHaveLength(0)
    expect(out.carrier?.connection_missing).toBe(true)
    expect(out.carrier?.documents).toEqual([{ kind: "label", file_id: "file-l1" }])
  })
})

describe("Boxtal rows read as before (A46)", () => {
  it("search names the seller only on the DHL row", async () => {
    const h = harness()
    const res = await searchHandler({ query: "" }, h.ctx)
    const dhl = res.results.find((r) => r.id === ROW_ID)
    const boxtal = res.results.find((r) => r.id === BOXTAL_ROW.id)
    expect(dhl?.attributes.carrier_backend).toBe("dhl_express")
    expect(boxtal && "carrier_backend" in boxtal.attributes).toBe(false)
  })
})

describe("ready rows: the reference line", () => {
  it("a DHL row's reference is its AWB, named by its seller; a Boxtal row has no seller key", async () => {
    const { readyList } = await import("./queues")
    const h = harness({
      boxtalRow: { tracking_status: null, boxtal_shipment_ref: "BXREF-1" },
    })
    const { rows } = await readyList(h.ctx)
    const dhl = rows.find((r) => r.id === ROW_ID)
    const boxtal = rows.find((r) => r.id === BOXTAL_ROW.id)
    expect(dhl?.shipment_ref).toBe(AWB)
    expect(dhl?.carrier_backend).toBe("dhl_express")
    expect(boxtal?.shipment_ref).toBe("BXREF-1")
    expect(boxtal && "carrier_backend" in boxtal).toBe(false)
  })
})
