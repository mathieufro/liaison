// SPDX-License-Identifier: FSL-1.1-ALv2
//
// reconcile-tracking with DHL Express (S22, D7, A31, A33, M3, m13): live DHL rows are polled in
// one batched pass (200 AWBs per GET, each row at most every 2 h, none once the quota is spent);
// an uncertain DHL create settles from its document stash (zero DHL calls) or by its unique
// reference (never adopting when several free shipments carry it); a created row's leftover stash
// is drained; a Boxtal-only org's run makes no DHL-only read.
import { afterEach, describe, expect, it } from "bun:test"
import { stuckList } from "../queues"
import { reconcileTracking } from "../reconcile-tracking"
import { boxtalBackend } from "./boxtal/index"
import { makeCtx } from "./create-test-kit"
import { DhlBackendTestAccess, dhlBackend } from "./dhl/index"
import { BackendsTestAccess } from "./index"
import { carrierReferenceOf } from "./rows"
import type { HostFetch } from "./types"

afterEach(() => {
  BackendsTestAccess.reset()
  DhlBackendTestAccess.reset()
})

const NOW = Date.now()
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const HOUR = 60 * 60 * 1000

type Answer = { status: number; body: string }

function harness(
  opts: { byReference?: string[]; dhl?: boolean; tracking?: (awbs: string[]) => Answer } = {},
) {
  BackendsTestAccess.set(opts.dhl === false ? [boxtalBackend] : [boxtalBackend, dhlBackend])
  DhlBackendTestAccess.setNow(() => NOW)
  const dhlUrls: URL[] = []
  const fetch: HostFetch = async (url) => {
    const u = new URL(url)
    if (u.host !== "express.api.dhl.com") return { status: 404, headers: {}, body: "{}" }
    dhlUrls.push(u)
    if (u.searchParams.has("shipmentReference")) {
      const shipments = (opts.byReference ?? []).map((awb) => ({
        shipmentTrackingNumber: awb,
        events: [],
      }))
      return {
        status: shipments.length ? 200 : 404,
        headers: {},
        body: JSON.stringify({ shipments }),
      }
    }
    const awbs = u.searchParams.getAll("shipmentTrackingNumber")
    const a = opts.tracking?.(awbs) ?? {
      status: 200,
      body: JSON.stringify({
        shipments: awbs.map((awb) => ({
          shipmentTrackingNumber: awb,
          events: [{ date: "2026-12-16", time: "10:00:00", GMTOffset: "+01:00", typeCode: "OK" }],
        })),
      }),
    }
    return { status: a.status, headers: {}, body: a.body }
  }
  const imported: string[] = []
  const { ctx, db } = makeCtx({
    fetch,
    uuidIds: true,
    extra: {
      files_importAttachment: async (args) => {
        imported.push(args)
        return JSON.stringify({ id: `file-${imported.length}` })
      },
    },
  })
  ctx.connections = {
    ...(opts.dhl === false
      ? {}
      : {
          dhl_express: {
            getSettings: async () => ({
              values: { environment: "test", accountNumber: "123456789" },
              missing: [] as string[],
            }),
          },
        }),
    boxtal: {
      getSettings: async () => ({ values: { environment: "sandbox" }, missing: [] as string[] }),
    },
  }
  const reads: string[] = []
  const findMany = db.findMany.bind(db)
  db.findMany = async (entity, o) => {
    reads.push(entity)
    return findMany(entity, o)
  }
  return { ctx, db, dhlUrls, imported, reads }
}

let seq = 0
function rowId(): string {
  seq++
  return `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`
}

function liveRow(awb: string, extra: Record<string, unknown> = {}) {
  return {
    id: rowId(),
    link_state: "created",
    order_status: "CONFIRMED",
    tracking_status: "ANNOUNCED",
    carrier_backend: "dhl_express",
    carrier_order_id: awb,
    tracking_number: awb,
    polled_at: null,
    created_at: ago(5 * HOUR),
    ...extra,
  }
}

function orphan(extra: Record<string, unknown> = {}) {
  const id = rowId()
  return {
    id,
    document_ref: "doc-1",
    external_id: "#1001",
    link_state: "create_uncertain",
    order_status: "PENDING",
    tracking_status: null,
    carrier_backend: "dhl_express",
    carrier_order_id: null,
    boxtal_order_id: null,
    created_at: ago(HOUR),
    carrier_details: { reference: carrierReferenceOf("#1001", id) },
    ...extra,
  }
}

const trackingGets = (urls: URL[]) =>
  urls.filter(
    (u) => u.pathname.endsWith("/tracking") && u.searchParams.has("shipmentTrackingNumber"),
  )

describe("the batched poll (S22)", () => {
  it("201 live DHL rows: 2 GETs (200 + 1), every row updated", async () => {
    const h = harness()
    const rows = Array.from({ length: 201 }, (_, i) => liveRow(String(5000000000 + i)))
    h.db.__seed("shipment", rows)
    await reconcileTracking(h.ctx)
    const gets = trackingGets(h.dhlUrls)
    expect(gets.map((u) => u.searchParams.getAll("shipmentTrackingNumber").length)).toEqual([
      200, 1,
    ])
    expect(gets[0]?.searchParams.get("trackingView")).toBe("last-checkpoint")
    expect(h.db.__all("shipment").every((r) => r.tracking_status === "DELIVERED")).toBe(true)
    expect(h.db.__all("shipment").every((r) => typeof r.polled_at === "string")).toBe(true)
  })

  it("a row polled 1 h ago is skipped, one polled 3 h ago is asked", async () => {
    const h = harness()
    h.db.__seed("shipment", [
      liveRow("5000000001", { polled_at: ago(HOUR) }),
      liveRow("5000000002", { polled_at: ago(3 * HOUR) }),
    ])
    await reconcileTracking(h.ctx)
    const gets = trackingGets(h.dhlUrls)
    expect(gets.flatMap((u) => u.searchParams.getAll("shipmentTrackingNumber"))).toEqual([
      "5000000002",
    ])
  })

  it("an exhausted quota: zero DHL calls, nothing written", async () => {
    const h = harness()
    h.db.__seed("carrier_quota_usage", [
      {
        id: "q1",
        backend: "dhl_express",
        day: new Date(NOW).toISOString().slice(0, 10),
        calls_rates: 0,
        calls_other: 0,
        exhausted_until: new Date(NOW + HOUR).toISOString(),
      },
    ])
    h.db.__seed("shipment", [liveRow("5000000003")])
    await reconcileTracking(h.ctx)
    expect(h.dhlUrls).toHaveLength(0)
    expect(h.db.__all("shipment")[0]?.polled_at).toBeNull()
  })
})

describe("the poll never undoes a concurrent void (P3 final M1)", () => {
  it("a void committed while trackMany runs: the row stays CANCELLED", async () => {
    let onGet: () => Promise<void> = async () => {}
    const h = harness({
      tracking: (awbs) => {
        void onGet()
        return {
          status: 200,
          body: JSON.stringify({
            shipments: awbs.map((awb) => ({
              shipmentTrackingNumber: awb,
              events: [
                { date: "2026-12-16", time: "10:00:00", GMTOffset: "+01:00", typeCode: "PL" },
              ],
            })),
          }),
        }
      },
    })
    const row = liveRow("5000000010")
    h.db.__seed("shipment", [row])
    onGet = async () => {
      await h.db.update("shipment", row.id, { order_status: "CANCELLED" })
    }
    await reconcileTracking(h.ctx)
    const after = h.db.__all("shipment")[0]
    expect(after?.order_status).toBe("CANCELLED")
    expect(after?.tracking_status).toBe("IN_TRANSIT")
  })
})

describe("a fresh AWB DHL does not know yet (P3 final L1)", () => {
  it("a tracking 404 reads as not yet tracked: the row is stamped, not failed", async () => {
    const h = harness({
      tracking: () => ({
        status: 404,
        body: JSON.stringify({ title: "Not Found", status: 404, detail: "No data found" }),
      }),
    })
    h.db.__seed("shipment", [liveRow("5000000011")])
    const out = await reconcileTracking(h.ctx)
    expect(out.failed).toBe(0)
    const after = h.db.__all("shipment")[0]
    expect(after?.tracking_status).toBe("ANNOUNCED")
    expect(typeof after?.polled_at).toBe("string")
  })
})

describe("a pickup cancel a killed run left half done (P3 final L4)", () => {
  it("cancelling for 20 minutes: failed and reported; a 2-minute one is left alone", async () => {
    const events: Array<{ entity: string; action: string; data?: unknown }> = []
    const h = harness()
    h.ctx.emit = async (e) => {
      events.push(e)
    }
    h.db.__seed("carrier_pickup", [
      {
        id: "pk-old",
        backend: "dhl_express",
        pickup_date: "2026-12-16",
        status: "cancelling",
        dispatch_confirmation_number: "PRG201220123456",
        shipment_ids: [],
        released_ids: [],
        created_at: ago(5 * HOUR),
        cancelling_at: ago(20 * 60 * 1000),
      },
      {
        id: "pk-new",
        backend: "dhl_express",
        pickup_date: "2026-12-17",
        status: "cancelling",
        dispatch_confirmation_number: "PRG201220654321",
        shipment_ids: [],
        released_ids: [],
        created_at: ago(5 * HOUR),
        cancelling_at: ago(2 * 60 * 1000),
      },
    ])
    await reconcileTracking(h.ctx)
    const byId = new Map(h.db.__all("carrier_pickup").map((r) => [r.id, r.status]))
    expect(byId.get("pk-old")).toBe("failed")
    expect(byId.get("pk-new")).toBe("cancelling")
    const failed = events.filter((e) => e.entity === "pickup" && e.action === "failed")
    expect(failed).toHaveLength(1)
    expect(JSON.stringify(failed[0]?.data)).toContain("MyDHL+")
    expect(JSON.stringify(failed[0]?.data)).toContain("PRG201220123456")
  })

  it("a Boxtal-only org reads no pickup row", async () => {
    const h = harness({ dhl: false })
    await reconcileTracking(h.ctx)
    expect(h.reads).not.toContain("carrier_pickup")
  })
})

describe("orphan settle of an uncertain DHL create (A31, A33, M3)", () => {
  it("one shipment under its unique reference: adopted, AWB in carrier_order_id, label not retrievable", async () => {
    const h = harness({ byReference: ["7700000001"] })
    const row = orphan()
    h.db.__seed("shipment", [row])
    await reconcileTracking(h.ctx)
    const lookup = h.dhlUrls.find((u) => u.searchParams.has("shipmentReference"))
    expect(lookup?.searchParams.get("shipmentReference")).toBe(carrierReferenceOf("#1001", row.id))
    expect(lookup?.searchParams.get("shipmentReference")).not.toBe("#1001")
    expect(lookup?.searchParams.get("shipmentReferenceType")).toBe("CU")
    const after = h.db.__all("shipment")[0]
    expect(after).toMatchObject({
      link_state: "created",
      carrier_order_id: "7700000001",
      boxtal_order_id: null,
    })
    expect(String(detailsOf(after).label_missing_reason)).toContain("does not serve this label")
  })

  it("two free shipments under the reference: nothing adopted, the stuck list says why (discriminator)", async () => {
    const h = harness({ byReference: ["7700000001", "7700000002"] })
    h.db.__seed("shipment", [orphan()])
    await reconcileTracking(h.ctx)
    const after = h.db.__all("shipment")[0]
    expect(after?.link_state).toBe("create_uncertain")
    expect(after?.carrier_order_id ?? null).toBeNull()
    const { rows } = await stuckList(h.ctx)
    expect(rows[0]?.family).toBe("create_orphan")
    expect(rows[0]?.reason).toContain("several DHL shipments carry this reference")
  })

  it("two shipments, one held by a sibling row: the other is adopted", async () => {
    const h = harness({ byReference: ["7700000001", "7700000002"] })
    h.db.__seed("shipment", [
      orphan(),
      liveRow("7700000001", { order_status: "CANCELLED", tracking_status: "ANNOUNCED" }),
    ])
    await reconcileTracking(h.ctx)
    const adopted = h.db.__all("shipment").find((r) => r.link_state === "created" && r.external_id)
    expect(adopted?.carrier_order_id).toBe("7700000002")
  })

  it("a stashed row: adopted from the stash with its label imported, zero DHL calls", async () => {
    const h = harness({ byReference: ["7700000009"] })
    const row = orphan()
    h.db.__seed("shipment", [row])
    h.db.__seed("carrier_document_stash", [
      {
        id: "st1",
        shipment_id: row.id,
        backend: "dhl_express",
        carrier_order_id: "7700000005",
        piece_ids: [],
        documents: [
          {
            kind: "label",
            filename: "dhl-label-7700000005.pdf",
            mimeType: "application/pdf",
            bytesBase64: "JVBERi0xLjQK",
          },
        ],
        created_at: ago(HOUR),
      },
    ])
    await reconcileTracking(h.ctx)
    expect(h.dhlUrls).toHaveLength(0)
    const after = h.db.__all("shipment")[0]
    expect(after).toMatchObject({ link_state: "created", carrier_order_id: "7700000005" })
    expect(detailsOf(after).label_file_ids).toEqual(["file-1"])
    expect(h.db.__all("carrier_document_stash")).toHaveLength(0)
  })
})

describe("stash drain (A31 step 3, B2 L2)", () => {
  function stash(shipmentId: string, kinds: Array<"label" | "waybill">) {
    return {
      id: `st-${shipmentId}`,
      shipment_id: shipmentId,
      backend: "dhl_express",
      carrier_order_id: "5000000010",
      piece_ids: [],
      documents: kinds.map((kind) => ({
        kind,
        filename: `dhl-${kind}.pdf`,
        mimeType: "application/pdf",
        bytesBase64: "JVBERi0xLjQK",
      })),
      created_at: ago(10 * 60 * 1000),
    }
  }

  it("a CONFIRMED row with a stash and no file ids: files stored, stash gone", async () => {
    const h = harness()
    const row = liveRow("5000000010", { polled_at: ago(HOUR) })
    h.db.__seed("shipment", [row])
    h.db.__seed("carrier_document_stash", [stash(row.id, ["label"])])
    await reconcileTracking(h.ctx)
    expect(detailsOf(h.db.__all("shipment")[0]).label_file_ids).toEqual(["file-1"])
    expect(h.db.__all("carrier_document_stash")).toHaveLength(0)
  })

  it("labels already stored: the leftover stash is dropped, nothing imported again", async () => {
    const h = harness()
    const row = liveRow("5000000010", {
      polled_at: ago(HOUR),
      carrier_details: { label_file_ids: ["file-old"] },
    })
    h.db.__seed("shipment", [row])
    h.db.__seed("carrier_document_stash", [stash(row.id, ["label"])])
    await reconcileTracking(h.ctx)
    expect(h.imported).toHaveLength(0)
    expect(h.db.__all("carrier_document_stash")).toHaveLength(0)
  })
})

describe("a Boxtal-only org (m13)", () => {
  it("makes no DHL-only read: no stash query, no DHL call", async () => {
    const h = harness({ dhl: false })
    h.db.__seed("shipment", [
      {
        id: rowId(),
        link_state: "created",
        order_status: "CONFIRMED",
        tracking_status: "DELIVERED",
        boxtal_order_id: "ord-1",
      },
    ])
    await reconcileTracking(h.ctx)
    expect(h.reads).not.toContain("carrier_document_stash")
    expect(h.dhlUrls).toHaveLength(0)
  })

  it("with DHL ready the same run drains stashes (the read the Boxtal-only run must not make)", async () => {
    const h = harness()
    await reconcileTracking(h.ctx)
    expect(h.reads).toContain("carrier_document_stash")
  })
})

function detailsOf(row: Record<string, unknown> | undefined): Record<string, unknown> {
  const d = row?.carrier_details
  const out: Record<string, unknown> = {}
  if (typeof d === "object" && d !== null) for (const [k, v] of Object.entries(d)) out[k] = v
  return out
}
