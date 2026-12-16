// SPDX-License-Identifier: FSL-1.1-ALv2
//
// import_shipments by waybill number: a DHL Express shipment made outside
// Liaison becomes a shipment row from one all-checkpoints tracking read and the waybill copy
// (get-image, typeCode=waybill). The label is never fetched: DHL does not serve it again, the row
// keeps no label file and the result says so. Boxtal's import is untouched (import.test.ts).
import { afterEach, describe, expect, it } from "bun:test"
import TRACKING_ALL from "./backends/dhl/__fixtures__/tracking/tracking-all-checkpoints.json"
import { DhlBackendTestAccess } from "./backends/dhl/index"
import type { HostFetch } from "./backends/types"
import type { BoxtalToolCtx } from "./ctx"
import { importShipments } from "./import"
import { createMockDb } from "./test-db"

afterEach(() => DhlBackendTestAccess.reset())

const AWB = "9356579890"

const WAYBILL_ANSWER = JSON.stringify({
  documents: [{ typeCode: "waybill", encodingFormat: "PDF", content: "JVBERi0xLjQK" }],
})

function makeCtx(
  opts: {
    seedShipment?: Array<Record<string, unknown>>
    dhlConnected?: boolean
    trackingStatus?: number
    /** The tracking answer's shipper and receiver countries. */
    route?: { from: string; to: string }
    /** The org's ship-from country. */
    senderCountry?: string
  } = {},
) {
  const db = createMockDb({
    seed: {
      shipment: opts.seedShipment ?? [],
      app_config: opts.senderCountry
        ? [{ id: "cfg-1", key: "sender_address", value: { countryIsoCode: opts.senderCountry } }]
        : [],
    },
  })
  const route = opts.route
  const tracking = route
    ? {
        shipments: TRACKING_ALL.shipments.map((sh) => ({
          ...sh,
          shipperDetails: { postalAddress: { countryCode: route.from } },
          receiverDetails: { postalAddress: { countryCode: route.to } },
        })),
      }
    : TRACKING_ALL
  const urls: URL[] = []
  const fetch: HostFetch = async (url) => {
    const u = new URL(url)
    urls.push(u)
    const reply = (status: number, body: string) => ({ status, headers: {}, body })
    if (u.pathname.endsWith("/tracking")) {
      if (opts.trackingStatus === 404) {
        return reply(404, JSON.stringify({ title: "Not found", detail: "No data found" }))
      }
      return reply(200, JSON.stringify(tracking))
    }
    if (u.pathname.endsWith("/get-image")) {
      // DHL does not serve a label again: a label request is refused here, so an import
      // that asked for one fails this test.
      if (u.searchParams.get("typeCode") !== "waybill") {
        return reply(400, JSON.stringify({ detail: "typeCode label is not served" }))
      }
      return reply(200, WAYBILL_ANSWER)
    }
    return reply(404, "{}")
  }
  const imported: Array<{ filename: string; targetEntityId: string }> = []
  let seq = 0
  const files_importAttachment = async (args: string) => {
    const parsed: unknown = JSON.parse(args)
    const field = (k: string) =>
      typeof parsed === "object" && parsed !== null && k in parsed
        ? String((parsed as Record<string, unknown>)[k])
        : ""
    imported.push({ filename: field("filename"), targetEntityId: field("targetEntityId") })
    seq++
    return JSON.stringify({ id: `file-${seq}` })
  }
  const connected = opts.dhlConnected ?? true
  const ctx: BoxtalToolCtx = {
    orgId: "org-1",
    db,
    fetch,
    config: { get: async () => null, has: async () => false },
    executeTool: async (target) => {
      throw new Error(`no ${target}`)
    },
    files_importAttachment,
    connections: {
      boxtal: {
        getSettings: async () => ({ values: { environment: "sandbox" }, missing: [] }),
      },
      dhl_express: {
        getSettings: async () =>
          connected
            ? { values: { environment: "test", accountNumber: "123456789" }, missing: [] }
            : {
                values: {},
                missing: ["apiKey", "apiSecret", "accountNumber", "environment"],
              },
      },
    },
  }
  return { ctx, db, urls, imported }
}

async function shipmentRows(ctx: BoxtalToolCtx) {
  return (await ctx.db.findMany("shipment", {})) as Array<Record<string, unknown>>
}

describe("import_shipments by waybill number", () => {
  it("one row from tracking and the waybill copy, no label file, the result says why", async () => {
    DhlBackendTestAccess.setNow(() => Date.UTC(2026, 11, 16, 9, 0, 0))
    const { ctx, urls, imported } = makeCtx()
    const res = await importShipments(ctx, { ids: [AWB], backend: "dhl_express" })

    expect(res.imported).toBe(1)
    expect(res.failed).toBe(0)
    expect(res.notice).toBe(
      "DHL Express: import by waybill number; the label itself cannot be fetched again",
    )
    expect(res.rows[0]).toMatchObject({
      id: AWB,
      outcome: "imported",
      order_status: "CONFIRMED",
      tracking_status: "DELIVERED",
      message: "label not retrievable from DHL: print it from MyDHL+",
      waybill_file_ids: ["file-1"],
    })
    // The events the tracking read listed, oldest first (no events column exists: the result
    // carries them).
    expect(res.rows[0]?.events?.map((e) => e.status)).toEqual([
      "SHIPPED",
      "IN_TRANSIT",
      "DELIVERED",
    ])

    const rows = await shipmentRows(ctx)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      carrier_backend: "dhl_express",
      carrier_order_id: AWB,
      tracking_number: AWB,
      order_status: "CONFIRMED",
      tracking_status: "DELIVERED",
      link_state: "created",
      kind: "outbound",
      created_by: "user",
    })
    expect(rows[0]?.boxtal_order_id ?? null).toBeNull()
    const details = rows[0]?.carrier_details as Record<string, unknown>
    expect(details.document_file_ids).toEqual({ waybill: ["file-1"] })
    expect(details.label_file_ids).toEqual([])
    expect(String(details.label_missing_reason)).toContain("not retrievable")
    expect(imported).toEqual([
      { filename: `dhl-waybill-${AWB}-1.pdf`, targetEntityId: String(rows[0]?.id) },
    ])

    // Two DHL calls: every checkpoint, then the waybill dated by the first event.
    expect(urls.map((u) => u.pathname)).toEqual([
      "/mydhlapi/test/tracking",
      `/mydhlapi/test/shipments/${AWB}/get-image`,
    ])
    expect(urls[0]?.searchParams.get("trackingView")).toBe("all-checkpoints")
    const image = urls[1]
    expect(image?.searchParams.get("typeCode")).toBe("waybill")
    expect(image?.searchParams.get("shipperAccountNumber")).toBe("123456789")
    expect(image?.searchParams.get("pickupYearAndMonth")).toBe("2026-11")
    expect(urls.some((u) => u.searchParams.get("typeCode") === "label")).toBe(false)
  })

  it("a second import updates the same row: no duplicate, no second waybill file", async () => {
    const { ctx, imported } = makeCtx()
    await importShipments(ctx, { ids: [AWB], backend: "dhl_express" })
    const again = await importShipments(ctx, { ids: [AWB], backend: "dhl_express" })
    expect(again.updated).toBe(1)
    expect(again.imported).toBe(0)
    expect(again.rows[0]).toMatchObject({ outcome: "updated", waybill_file_ids: ["file-1"] })
    expect(await shipmentRows(ctx)).toHaveLength(1)
    expect(imported).toHaveLength(1)
  })

  it("a row Liaison bought keeps its label, its void and its details", async () => {
    const { ctx, imported } = makeCtx({
      seedShipment: [
        {
          id: "s1",
          carrier_backend: "dhl_express",
          carrier_order_id: AWB,
          link_state: "created",
          order_status: "CANCELLED",
          tracking_status: "SHIPPED",
          carrier_details: {
            label_file_ids: ["label-1"],
            document_file_ids: { waybill: ["wb-1"] },
            label_void: true,
            label_missing_reason: null,
          },
        },
      ],
    })
    const res = await importShipments(ctx, { ids: [AWB], backend: "dhl_express" })
    expect(res.rows[0]).toMatchObject({ outcome: "updated", order_status: "CANCELLED" })
    // Its label is stored: nothing to print from MyDHL+.
    expect(res.rows[0]?.message).toBeUndefined()
    const [row] = await shipmentRows(ctx)
    expect(row).toMatchObject({ order_status: "CANCELLED", tracking_status: "DELIVERED" })
    expect(row?.carrier_details).toEqual({
      label_file_ids: ["label-1"],
      document_file_ids: { waybill: ["wb-1"] },
      label_void: true,
      label_missing_reason: null,
    })
    expect(imported).toHaveLength(0)
  })

  it("a parcel already in Liaison through Boxtal is not imported twice, nor asked of DHL", async () => {
    const boxtalRow = {
      id: "b1",
      carrier_backend: "boxtal",
      boxtal_order_id: "ord-1",
      tracking_number: AWB,
      order_status: "CONFIRMED",
      tracking_status: "IN_TRANSIT",
    }
    const { ctx, urls, imported } = makeCtx({ seedShipment: [{ ...boxtalRow }] })
    const res = await importShipments(ctx, { ids: [AWB], backend: "dhl_express" })
    expect(res).toMatchObject({ imported: 0, updated: 0, failed: 0 })
    expect(res.rows[0]).toMatchObject({ id: AWB, outcome: "exists" })
    expect(res.rows[0]?.message).toContain("bought through Boxtal")
    expect(await shipmentRows(ctx)).toEqual([boxtalRow])
    expect(urls).toHaveLength(0)
    expect(imported).toHaveLength(0)
  })

  it("an Import Express return (shipper abroad, receiver at the ship-from country) is a return", async () => {
    const { ctx } = makeCtx({ route: { from: "US", to: "FR" }, senderCountry: "FR" })
    await importShipments(ctx, { ids: [AWB], backend: "dhl_express" })
    const [row] = await shipmentRows(ctx)
    expect(row?.kind).toBe("return")
  })

  it("an outbound waybill, or one whose route DHL does not say, stays outbound", async () => {
    for (const route of [{ from: "FR", to: "US" }, undefined]) {
      const { ctx } = makeCtx({ route, senderCountry: "FR" })
      await importShipments(ctx, { ids: [AWB], backend: "dhl_express" })
      const [row] = await shipmentRows(ctx)
      expect(row?.kind).toBe("outbound")
    }
  })

  it("an AWB DHL does not know is not_found, nothing written", async () => {
    const { ctx } = makeCtx({ trackingStatus: 404 })
    const res = await importShipments(ctx, { ids: [AWB], backend: "dhl_express" })
    expect(res.failed).toBe(1)
    expect(res.rows[0]).toMatchObject({ id: AWB, outcome: "not_found" })
    expect(res.rows[0]?.message).not.toContain("Boxtal")
    expect(await shipmentRows(ctx)).toHaveLength(0)
  })

  it("DHL not connected: dhl_not_connected and no call", async () => {
    const { ctx, urls } = makeCtx({ dhlConnected: false })
    const res = await importShipments(ctx, { ids: [AWB], backend: "dhl_express" })
    expect(res.error?.code).toBe("dhl_not_connected")
    expect(res.rows).toEqual([])
    expect(urls).toHaveLength(0)
  })
})
