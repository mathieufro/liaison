// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A DHL row is found by its AWB wherever a tool takes a carrier id, and `cancel_shipment` on it is
// a local void (S23, D9, B2-5): no request to `/shipments`, the row CANCELLED with its label kept
// and marked void, the day's pickup released. Reads come from the row and its stored files; the
// queues read the row's own backend for the carrier family and cite the AWB.
import { afterEach, describe, expect, it } from "bun:test"
import { PICKUP_ENTITY } from "../pickup"
import { printPack } from "../print-pack"
import { readyList, stuckList } from "../queues"
import { getDocuments, getShipment, track } from "../reads"
import { cancelShipment, cancelShipmentPreflight } from "../shipment"
import { summarizeCancelShipment } from "../summarizers"
import { boxtalBackend } from "./boxtal/index"
import { makeCtx } from "./create-test-kit"
import { DhlBackendTestAccess, dhlBackend } from "./dhl/index"
import { BackendsTestAccess } from "./index"
import type { HostFetch } from "./types"

afterEach(() => {
  BackendsTestAccess.reset()
  DhlBackendTestAccess.reset()
})

const AWB = "1103733901"
const ROW_ID = "5a1e0000-0000-4000-8000-0000000000d1"
const DCN = "PRG201220123456"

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
  queue_facts: null,
  carrier_details: {
    label_file_ids: ["file-l1"],
    pickup_id: "p1",
    label_format: "PDF_A4",
    requested_documents: [],
  },
}

function trackingAnswer(code: string) {
  return JSON.stringify({
    shipments: [
      {
        shipmentTrackingNumber: AWB,
        events: [
          { date: "2026-12-16", time: "09:00:00", GMTOffset: "+01:00", typeCode: "PU" },
          { date: "2026-12-17", time: "11:30:00", GMTOffset: "+01:00", typeCode: code },
        ],
      },
    ],
  })
}

function harness(
  opts: { row?: Record<string, unknown>; trackCode?: string; boxtal?: boolean } = {},
) {
  BackendsTestAccess.set(opts.boxtal === false ? [dhlBackend] : [boxtalBackend, dhlBackend])
  DhlBackendTestAccess.setNow(() => Date.UTC(2026, 11, 16, 9, 0, 0))
  const requests: Array<{ url: string; method: string }> = []
  const fetch: HostFetch = async (url, o) => {
    requests.push({ url, method: o?.method ?? "GET" })
    if (url.includes("/tracking"))
      return { status: 200, headers: {}, body: trackingAnswer(opts.trackCode ?? "OK") }
    return { status: 200, headers: {}, body: "" }
  }
  const { ctx, db } = makeCtx({ fetch })
  db.__seed("shipment", [{ ...DHL_ROW, ...opts.row }])
  db.__seed(PICKUP_ENTITY, [
    {
      id: "p1",
      backend: "dhl_express",
      pickup_date: "2026-12-16",
      status: "requested",
      dispatch_confirmation_number: DCN,
      shipment_ids: [ROW_ID],
      close_time: "18:00",
    },
  ])
  const dhlConn = {
    getSettings: async () => ({
      values: { environment: "test", accountNumber: "123456789" },
      missing: [] as string[],
    }),
  }
  ctx.connections =
    opts.boxtal === false
      ? { dhl_express: dhlConn }
      : {
          boxtal: {
            getSettings: async () => ({
              values: { environment: "sandbox" },
              missing: [] as string[],
            }),
          },
          dhl_express: dhlConn,
        }
  const row = () => db.__all("shipment").find((r) => r.id === ROW_ID)
  return { ctx, db, requests, row }
}

describe("cancel_shipment on a DHL row is a local void (S23)", () => {
  it("no request to /shipments; CANCELLED, label kept and void, the pickup released (discriminator)", async () => {
    const h = harness()
    const out = await cancelShipment(h.ctx, { id: AWB })
    expect(out).toEqual({ order_status: "CANCELLED", local_void: true, pickup_cancelled: true })
    expect(h.requests.filter((r) => r.url.includes("/shipments"))).toHaveLength(0)
    // The only DHL call: the pickup cancel of the last shipment on it.
    expect(h.requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      `DELETE /mydhlapi/test/pickups/${DCN}`,
    ])
    const row = h.row()
    expect(row?.order_status).toBe("CANCELLED")
    expect(row?.carrier_details).toMatchObject({ label_void: true, label_file_ids: ["file-l1"] })
    expect(h.db.__all(PICKUP_ENTITY)[0]?.status).toBe("cancelled")
  })

  it("by the row id too", async () => {
    const h = harness()
    const out = await cancelShipment(h.ctx, { id: ROW_ID })
    expect(out.order_status).toBe("CANCELLED")
    expect(h.row()?.order_status).toBe("CANCELLED")
  })

  it("a dispatched DHL row is refused, nothing written", async () => {
    const h = harness({ row: { tracking_status: "IN_TRANSIT" } })
    const out = await cancelShipment(h.ctx, { id: AWB })
    expect(out.error?.code).toBe("already_dispatched")
    expect(h.requests).toHaveLength(0)
    expect(h.row()?.order_status).toBe("CONFIRMED")
  })

  it("an already voided row is a no-op success", async () => {
    const h = harness({ row: { order_status: "CANCELLED" } })
    const out = await cancelShipment(h.ctx, { id: AWB })
    expect(out.order_status).toBe("CANCELLED")
    expect(h.requests).toHaveLength(0)
  })

  it("preflight: a DHL row passes with no call; an unknown id on a DHL-only org is not found", async () => {
    const h = harness({ boxtal: false })
    expect(await cancelShipmentPreflight(h.ctx, { id: AWB })).toEqual({ ok: true })
    const miss = await cancelShipmentPreflight(h.ctx, { id: "9999999999" })
    expect("error" in miss && miss.error.code).toBe("shipment_not_found")
    expect("error" in miss && miss.error.message).not.toContain("Boxtal")
    expect(h.requests).toHaveLength(0)
  })
})

describe("tools find a DHL row by its AWB", () => {
  it("print_pack serves the stored label", async () => {
    const h = harness()
    const out = await printPack(h.ctx, { shipment_id: AWB })
    expect(out.error?.code).not.toBe("not_found")
    expect(out.label?.file_id).toBeTruthy()
    expect(h.requests.filter((r) => r.url.includes("/shipments"))).toHaveLength(0)
  })

  it("track reads DHL tracking for the AWB and refreshes the row", async () => {
    const h = harness({ trackCode: "OK" })
    const out = await track(h.ctx, { id: AWB })
    expect(out.tracking_status).toBe("DELIVERED")
    expect(out.recipient_summary).toBe("Acme Corp")
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0]?.url).toContain(`shipmentTrackingNumber=${AWB}`)
    expect(h.row()?.tracking_status).toBe("DELIVERED")
  })

  it("get_shipment: CONFIRMED with the latest status, one tracking read, its backend named", async () => {
    const h = harness({ trackCode: "WC" })
    const out = await getShipment(h.ctx, { id: AWB })
    expect(out).toMatchObject({
      order_status: "CONFIRMED",
      tracking_status: "OUT_FOR_DELIVERY",
      tracking_number: AWB,
      carrier_backend: "dhl_express",
    })
    expect(h.requests).toHaveLength(1)
  })

  it("get_shipment keeps a voided row CANCELLED", async () => {
    const h = harness({ row: { order_status: "CANCELLED" } })
    const out = await getShipment(h.ctx, { id: AWB })
    expect(out.order_status).toBe("CANCELLED")
    expect(h.row()?.order_status).toBe("CANCELLED")
  })

  it("get_documents lists the stored files, no carrier call", async () => {
    const h = harness()
    const out = await getDocuments(h.ctx, { id: AWB })
    expect(out.error).toBeUndefined()
    expect(out.generating).toBe(false)
    expect(out.files).toEqual([{ kind: "label", file_id: "file-l1" }])
    expect(h.requests).toHaveLength(0)
  })
})

describe("queues read the row's backend", () => {
  it("the stuck list cites the AWB", async () => {
    const h = harness({ row: { tracking_status: "EXCEPTION", external_id: null } })
    const { rows } = await stuckList(h.ctx)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.boxtal_order_id).toBe(AWB)
    expect(rows[0]?.order_ref).toBe(AWB)
  })

  it("the ready list asks the document rules with family dhl for a row without queue facts", async () => {
    const h = harness()
    const asked: string[] = []
    const executeTool = h.ctx.executeTool
    h.ctx.executeTool = async (target, args) => {
      if (target === "kernel:document_rules_match") {
        asked.push(JSON.stringify(args))
        return { status: "completed", result: { matches: [] } }
      }
      return executeTool(target, args)
    }
    await readyList(h.ctx)
    expect(asked.some((a) => a.includes('"carrier_family":"dhl"'))).toBe(true)
  })
})

describe("the cancel card (S23)", () => {
  const DHL_LINE = "DHL has no cancel API: this voids the label here only."
  it("names the void and the label to destroy for a DHL row", async () => {
    const s = await summarizeCancelShipment({ id: AWB }, undefined, {
      context: { recipient_summary: "Acme Corp", carrier_backend: "dhl_express" },
    })
    expect(s.lines.join("\n")).toContain(DHL_LINE)
    expect(s.lines.join("\n")).toContain("Destroy the printed label")
  })
  it("absent for a Boxtal row", async () => {
    const s = await summarizeCancelShipment({ id: "ord-9" }, undefined, {
      context: { recipient_summary: "Acme Corp" },
    })
    expect(s.lines.join("\n")).not.toContain("DHL")
  })
})
