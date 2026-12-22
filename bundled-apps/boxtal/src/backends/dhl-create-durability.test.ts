// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A31 (durable label first) and the create budget: once DHL answered with an AWB no error
// path loses the paid label or buys a second one. The AWB and the label bytes are committed
// (insertNow/updateNow) before any step that can fail; a failed file import keeps the stash and
// print_pack drains it later; failing post-steps still leave the row CONFIRMED with its label; a
// failed persist is retried, and a total loss parks the row (never released) with an attention
// item naming the AWB. The budget is checked before the POST, which gets the time that is left.
import { afterEach, describe, expect, it } from "bun:test"
import { printPack } from "../print-pack"
import { CreateBudgetTestAccess, createShipment } from "../shipment"
import { DhlBackendTestAccess, dhlBackend } from "./dhl/index"
import {
  created,
  DHL_INPUT,
  detailsOf,
  dhlHarness,
  type HarnessOptions,
  shipmentRow,
} from "./dhl-create-test-kit"
import { BackendsTestAccess } from "./index"

afterEach(() => {
  BackendsTestAccess.reset()
  DhlBackendTestAccess.reset()
  CreateBudgetTestAccess.reset()
})

const AWB = "1103733901"

function stashRows(h: ReturnType<typeof dhlHarness>) {
  return h.db.__all("carrier_document_stash")
}

describe("A31: the label survives every failure after the purchase", () => {
  it("(a) a label import that throws once is retried: both labels stored, stash dropped", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({ imports: ["throw"] })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error).toBeUndefined()
    const row = shipmentRow(h.db)
    expect(detailsOf(row).label_file_ids).toEqual(["file-1", "file-2"])
    expect(detailsOf(row).label_missing_reason ?? null).toBeNull()
    expect(stashRows(h)).toHaveLength(0)
    expect(h.calls.shipments).toHaveLength(1)
  })

  it("(b) every import fails: CONFIRMED, stash kept, 'file import pending'; print_pack drains it", async () => {
    BackendsTestAccess.set([dhlBackend])
    let failing = true
    const h = dhlHarness({
      extra: {
        files_importAttachment: async () => {
          if (failing) throw new Error("storage quota exceeded")
          return JSON.stringify({ id: `late-${Math.random().toString(16).slice(2, 8)}` })
        },
      },
    })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error).toBeUndefined()
    expect(res.label_file_id).toBeNull()
    const row = shipmentRow(h.db)
    expect(row).toMatchObject({
      link_state: "created",
      order_status: "CONFIRMED",
      carrier_order_id: AWB,
    })
    expect(detailsOf(row).label_missing_reason).toBe("label stored, file import pending")
    const [stash] = stashRows(h)
    expect(stash?.carrier_order_id).toBe(AWB)
    expect(Array.isArray(stash?.documents) ? stash.documents.length : 0).toBe(2)
    expect(h.events.filter((e) => e.action === "label_lost")).toHaveLength(0)

    failing = false
    const pack = await printPack(h.ctx, { shipment_id: String(row?.id) })
    expect(pack.error).toBeUndefined()
    expect(pack.label?.file_id ?? null).not.toBeNull()
    expect(stashRows(h)).toHaveLength(0)
    expect((detailsOf(shipmentRow(h.db)).label_file_ids as unknown[]).length).toBe(2)
    expect(h.calls.shipments).toHaveLength(1)
    expect(h.calls.getImage).toHaveLength(1) // the waybill copy, never the label
  })

  it("(c) queue facts, draft override and order documents throwing: still CONFIRMED with its labels", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness()
    const executeTool = h.ctx.executeTool
    // The invoice reads behind the queue facts and the order documents fail; the merge still works.
    h.ctx.executeTool = async (target, args) => {
      if (target === "kernel:files_merge_pdfs") return executeTool(target, args)
      if (h.calls.shipments.length > 0) throw new Error("invoicing unavailable")
      return executeTool(target, args)
    }
    const update = h.db.update.bind(h.db)
    h.db.update = async (entity, id, data) => {
      if (entity === "shipment" && "queue_facts" in data) throw new Error("deadlock detected")
      return update(entity, id, data)
    }
    const updateNow = h.db.updateNow.bind(h.db)
    h.db.updateNow = async (entity, id, data) => {
      if (entity === "shipment" && "queue_facts" in data) throw new Error("deadlock detected")
      return updateNow(entity, id, data)
    }
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error).toBeUndefined()
    expect(res.boxtal_order_id).toBe(AWB)
    const row = shipmentRow(h.db)
    expect(row).toMatchObject({
      link_state: "created",
      order_status: "CONFIRMED",
      carrier_order_id: AWB,
    })
    expect(detailsOf(row).label_file_ids).toEqual(["file-1", "file-2"])
    expect(stashRows(h)).toHaveLength(0)
    expect(h.calls.shipments).toHaveLength(1)
  })

  it("(d1) the stash insert fails twice: the label is stored from memory, no attention", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({ stashInsertFails: 2 })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error).toBeUndefined()
    expect(h.writes.filter((w) => w.entity === "carrier_document_stash")).toHaveLength(2)
    expect(detailsOf(shipmentRow(h.db)).label_file_ids).toEqual(["file-1", "file-2"])
    expect(h.events.filter((e) => e.action === "label_lost")).toHaveLength(0)
  })

  it("(d2) stash and imports both fail: label_lost names the AWB, the row is never released", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({ stashInsertFails: 2, importsAlwaysFail: true })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error).toBeUndefined()
    const row = shipmentRow(h.db)
    expect(row).toMatchObject({
      link_state: "created",
      order_status: "CONFIRMED",
      carrier_order_id: AWB,
    })
    expect(String(detailsOf(row).label_missing_reason)).toContain(AWB)
    expect(String(detailsOf(row).label_missing_reason)).toContain("MyDHL+")
    const lost = h.events.filter((e) => e.action === "label_lost")
    expect(lost).toHaveLength(1)
    expect(lost[0]?.data).toMatchObject({
      awb: AWB,
      carrier: "DHL Express",
      carrier_portal: "MyDHL+",
    })
    expect(h.writes.filter((w) => w.method === "delete" && w.entity === "shipment")).toHaveLength(0)
    expect(h.calls.shipments).toHaveLength(1)
  })

  it("(d5) the stash insert commits then throws, imports fail: no label_lost, print_pack drains it (B2 M2)", async () => {
    BackendsTestAccess.set([dhlBackend])
    const opts: HarnessOptions = { stashCommitsThenThrows: true, importsAlwaysFail: true }
    const h = dhlHarness(opts)
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error).toBeUndefined()
    expect(h.events.filter((e) => e.action === "label_lost")).toHaveLength(0)
    expect(stashRows(h)).toHaveLength(1)
    const row = shipmentRow(h.db)
    expect(String(detailsOf(row).label_missing_reason)).not.toContain("void it")
    opts.importsAlwaysFail = false
    const pack = await printPack(h.ctx, { shipment_id: String(row?.id) })
    expect(pack.error).toBeUndefined()
    expect(pack.label?.file_id ?? null).not.toBeNull()
    expect(h.calls.shipments).toHaveLength(1)
  })

  it("a waybill left in the stash is imported from it, never fetched from DHL (B2 L1)", async () => {
    BackendsTestAccess.set([dhlBackend])
    const pdf = "JVBERi0xLjQKJSVFT0YK"
    const h = dhlHarness({
      shipments: [
        created({
          documents: [
            { imageFormat: "PDF", content: pdf, typeCode: "label" },
            { imageFormat: "PDF", content: pdf, typeCode: "waybillDoc" },
          ],
        }),
      ],
      // The label imports; the waybill import fails twice (one retry).
      imports: ["ok", "throw", "throw"],
    })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error).toBeUndefined()
    expect(stashRows(h)).toHaveLength(1)
    const row = shipmentRow(h.db)
    await printPack(h.ctx, { shipment_id: String(row?.id) })
    expect(h.calls.getImage).toHaveLength(0)
    expect(
      (detailsOf(shipmentRow(h.db)).document_file_ids as { waybill?: unknown[] }).waybill,
    ).toHaveLength(1)
    expect(stashRows(h)).toHaveLength(0)
  })

  it("a label recovered from the stash keeps the format it was bought in (B2 L3)", async () => {
    BackendsTestAccess.set([dhlBackend])
    const opts: HarnessOptions = { importsAlwaysFail: true }
    const h = dhlHarness(opts)
    const res = await createShipment(h.ctx, { ...DHL_INPUT, label_format: "PDF_10x15" })
    expect(res.error).toBeUndefined()
    opts.importsAlwaysFail = false
    const row = shipmentRow(h.db)
    await printPack(h.ctx, { shipment_id: String(row?.id) })
    expect(shipmentRow(h.db)?.documents).toEqual([{ type: "LABEL", format: "PDF_10x15" }])
  })

  it("(d3) the AWB write fails twice: the stored-files write carries the AWB, the row CONFIRMED", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({ awbWriteFails: 2 })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error).toBeUndefined()
    const row = shipmentRow(h.db)
    expect(row).toMatchObject({
      link_state: "created",
      carrier_order_id: AWB,
      tracking_number: AWB,
    })
    expect(
      h.writes.filter((w) => w.method === "updateNow" && w.keys.includes("carrier_order_id")),
    ).toHaveLength(3)
    expect(h.calls.shipments).toHaveLength(1)
  })

  it("(e) the AWB and the bytes are committed at once (insertNow/updateNow), before any import", async () => {
    BackendsTestAccess.set([dhlBackend])
    const order: string[] = []
    const h = dhlHarness({
      extra: {
        files_importAttachment: async () => {
          order.push("import")
          return JSON.stringify({ id: `file-${order.length}` })
        },
      },
    })
    const insertNow = h.db.insertNow.bind(h.db)
    h.db.insertNow = async (entity, data) => {
      if (entity === "carrier_document_stash") order.push("stash")
      return insertNow(entity, data)
    }
    const updateNow = h.db.updateNow.bind(h.db)
    h.db.updateNow = async (entity, id, data) => {
      if ("carrier_order_id" in data) order.push("awb")
      return updateNow(entity, id, data)
    }
    await createShipment(h.ctx, DHL_INPUT)
    expect(order.slice(0, 4)).toEqual(["awb", "stash", "import", "import"])
    const plain = h.writes.filter(
      (w) =>
        (w.method === "update" || w.method === "insert") &&
        (w.entity === "carrier_document_stash" || w.keys.includes("carrier_order_id")),
    )
    expect(plain).toEqual([])
  })

  it("(g) the merge fails: the per-label ids are kept, the merged id absent", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({ mergeFails: true })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error).toBeUndefined()
    expect(res.label_file_id ?? null).toBeNull()
    expect(detailsOf(shipmentRow(h.db)).label_file_ids).toEqual(["file-1", "file-2"])
    expect(h.merges).toEqual([["file-1", "file-2"]])
  })
})

describe("no second purchase", () => {
  it("a timeout mid-create keeps the slot: a retry of the same order buys nothing", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({ shipments: [{ throws: new Error("The operation timed out.") }] })
    const first = await createShipment(h.ctx, DHL_INPUT)
    expect(first.error?.code).toBe("create_uncertain")
    const again = await createShipment(h.ctx, DHL_INPUT)
    expect(again.error).toBeDefined()
    expect(h.calls.shipments).toHaveLength(1)
    expect(shipmentRow(h.db)?.link_state).toBe("create_uncertain")
  })

  it("a 2xx without an AWB is uncertain too: the row kept, nothing released", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({ shipments: [{ status: 201, body: JSON.stringify({ packages: [] }) }] })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error?.code).toBe("create_uncertain")
    expect(shipmentRow(h.db)?.link_state).toBe("create_uncertain")
  })
})

describe("(f) the budget is checked before the POST", () => {
  function clockFrom(elapsedMs: number): void {
    const t0 = Date.UTC(2026, 11, 16, 9, 0, 0)
    let first = true
    CreateBudgetTestAccess.setClock(() => {
      if (first) {
        first = false
        return t0
      }
      return t0 + elapsedMs
    })
    DhlBackendTestAccess.setNow(() => t0 + elapsedMs)
  }

  it("40 s already spent: no POST, create_budget_low, the reservation released", async () => {
    BackendsTestAccess.set([dhlBackend])
    clockFrom(40_000)
    const h = dhlHarness()
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error?.code).toBe("create_budget_low")
    expect(h.calls.shipments).toHaveLength(0)
    expect(shipmentRow(h.db)).toBeUndefined()
  })

  it("20 s spent: the POST is granted what is left (29 s)", async () => {
    BackendsTestAccess.set([dhlBackend])
    clockFrom(20_000)
    const h = dhlHarness()
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error).toBeUndefined()
    expect(h.calls.shipments).toHaveLength(1)
    expect(h.calls.shipments[0]?.timeoutMs).toBe(29_000)
  })
})
