// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Paperless Trade through create_shipment and print_pack (S18 rest, D3, DT-5, DT-6): on a WY
// lane our invoicing PDF (attached to the shipment, its bytes read back) goes with the create
// and the print pack drops the paper invoice copies; on a lane without WY, or when DHL refuses
// WY and the retry ships without it, the copies stay. A partial batch sends no WY (its proforma
// is issued after the create, GAP-P3-PLT-BATCH).
import { afterEach, describe, expect, it } from "bun:test"
import type { BoxtalToolCtx } from "../ctx"
import { printPack } from "../print-pack"
import { CreateBudgetTestAccess, createShipment } from "../shipment"
import { INVOICE } from "./create-test-kit"
import { DhlBackendTestAccess, dhlBackend } from "./dhl/index"
import { ratesAnswer } from "./dhl/rates.testutil"
import { DHL_INPUT, detailsOf, dhlHarness, shipmentRow } from "./dhl-create-test-kit"
import { BackendsTestAccess } from "./index"

afterEach(() => {
  BackendsTestAccess.reset()
  DhlBackendTestAccess.reset()
  CreateBudgetTestAccess.reset()
})

const PDF =
  "JVBERi0xLjQKJcfsj6IKMSAwIG9iago8PC9UeXBlL0NhdGFsb2c+PgplbmRvYmoKdHJhaWxlcgo8PD4+CiUlRU9G"

/** The published rates answer with WY removed from every product. */
function ratesWithoutWy(): unknown {
  const answer = ratesAnswer(120, 20)
  if (typeof answer !== "object" || answer === null || !("products" in answer)) return answer
  const products = Array.isArray(answer.products) ? answer.products : []
  for (const p of products) {
    for (const d of p.detailedPriceBreakdown ?? []) {
      d.breakdown = (d.breakdown ?? []).filter(
        (b: { serviceCode?: string }) => b.serviceCode !== "WY",
      )
    }
  }
  return answer
}

function invoicing(): {
  extra: Partial<BoxtalToolCtx>
  attached: string[]
  bytesReads: string[]
} {
  const attached: string[] = []
  const bytesReads: string[] = []
  const extra: Partial<BoxtalToolCtx> = {
    executeTool: async (target) => {
      if (target === "invoicing:documents_download_pdf")
        return { status: "completed", result: { file_id: "inv-pdf" } }
      if (target === "invoicing:documents_search") return { status: "completed", result: [INVOICE] }
      return { status: "completed", result: INVOICE }
    },
    files_attachToParent: async (args) => {
      attached.push(args)
      return JSON.stringify({ id: "att-1", filename: "INV.pdf", mimeType: "application/pdf" })
    },
    files_getAttachmentBytes: async (args) => {
      bytesReads.push(args)
      return JSON.stringify({ bytesBase64: PDF, mimeType: "application/pdf", encVersion: 0 })
    },
  }
  return { extra, attached, bytesReads }
}

function vasOf(raw: string | undefined): string[] {
  const body: unknown = JSON.parse(raw ?? "{}")
  if (typeof body !== "object" || body === null || !("valueAddedServices" in body)) return []
  const vas = body.valueAddedServices
  return Array.isArray(vas) ? vas.map((v) => String(v?.serviceCode)) : []
}

function imagesOf(raw: string | undefined): unknown {
  const body: unknown = JSON.parse(raw ?? "{}")
  return typeof body === "object" && body !== null && "documentImages" in body
    ? body.documentImages
    : undefined
}

const WY_REFUSED = {
  status: 400,
  body: JSON.stringify({
    title: "Bad request",
    status: "400",
    detail:
      "7008: Requested product(s) not available. serviceCode 'WY' not available for this lane",
  }),
}

describe("Paperless Trade through create_shipment and print_pack", () => {
  it("a lane without WY: no WY, no PDF read, three paper copies", async () => {
    BackendsTestAccess.set([dhlBackend])
    const inv = invoicing()
    const h = dhlHarness({ rates: ratesWithoutWy(), extra: inv.extra })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error ?? null).toBeNull()
    expect(vasOf(h.calls.shipments[0]?.body)).not.toContain("WY")
    expect(inv.attached).toHaveLength(0)
    const row = shipmentRow(h.db)
    expect(detailsOf(row).plt).toEqual({ requested: false, accepted: false })
    const pack = await printPack(h.ctx, { shipment_id: String(row?.id) })
    expect(pack.invoice.copies).toBe(3)
    expect(pack.invoice.reason).toBe("export_non_eu")
  })

  it("a WY lane: our invoice attached to the shipment and sent as INV, no paper copies", async () => {
    BackendsTestAccess.set([dhlBackend])
    const inv = invoicing()
    const h = dhlHarness({ extra: inv.extra })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error ?? null).toBeNull()
    expect(vasOf(h.calls.shipments[0]?.body)).toContain("WY")
    expect(imagesOf(h.calls.shipments[0]?.body)).toEqual([
      { typeCode: "INV", imageFormat: "PDF", content: PDF },
    ])
    const row = shipmentRow(h.db)
    expect(JSON.parse(inv.attached[0] ?? "{}")).toEqual({
      sourceFileId: "inv-pdf",
      targetApp: "shipping",
      targetEntityType: "shipment",
      targetEntityId: String(row?.id),
    })
    expect(JSON.parse(inv.bytesReads[0] ?? "{}")).toEqual({
      fileId: "att-1",
      allowedParents: [{ app: "shipping", entityType: "shipment", entityId: String(row?.id) }],
    })
    expect(detailsOf(row).plt).toEqual({ requested: true, accepted: true })
    const pack = await printPack(h.ctx, { shipment_id: String(row?.id) })
    expect(pack.invoice.copies).toBe(0)
    expect(pack.invoice.reason).toBe("paperless_trade")
  })

  it("DHL refuses WY: retried without it, the copies stay (DT-5)", async () => {
    BackendsTestAccess.set([dhlBackend])
    const inv = invoicing()
    const h = dhlHarness({ shipments: [WY_REFUSED], extra: inv.extra })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error ?? null).toBeNull()
    expect(h.calls.shipments).toHaveLength(2)
    expect(vasOf(h.calls.shipments[1]?.body)).not.toContain("WY")
    const row = shipmentRow(h.db)
    expect(detailsOf(row).plt).toEqual({ requested: true, accepted: false })
    const pack = await printPack(h.ctx, { shipment_id: String(row?.id) })
    expect(pack.invoice.copies).toBe(3)
  })

  it("the invoice PDF cannot be read: no WY, the copies stay", async () => {
    BackendsTestAccess.set([dhlBackend])
    const inv = invoicing()
    const h = dhlHarness({
      extra: {
        ...inv.extra,
        files_getAttachmentBytes: async () => {
          throw new Error("forbidden")
        },
      },
    })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(res.error ?? null).toBeNull()
    expect(vasOf(h.calls.shipments[0]?.body)).not.toContain("WY")
    const pack = await printPack(h.ctx, { shipment_id: String(shipmentRow(h.db)?.id) })
    expect(pack.invoice.copies).toBe(3)
  })
})
