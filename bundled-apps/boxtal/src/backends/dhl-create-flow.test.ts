// SPDX-License-Identifier: FSL-1.1-ALv2
//
// create_shipment on a DHL offer (S17, A8, A31, A33, A36, edges 12-13), through the real DHL
// backend behind a recording fetch: one POST /shipments; the row CONFIRMED/ANNOUNCED with the AWB
// and piece ids; the labels stored as kernel files in the same call; the stash gone; no URL
// import and no awaiting-output bookkeeping; the label cost from DHL's charges. A label-less
// answer is never re-fetched (print_pack says void and re-create); a requested waybill missing
// from the answer is fetched once by the first print_pack. An unknown outcome keeps the row
// with its backend and reference; refused addresses are party-aware.
import { afterEach, describe, expect, it } from "bun:test"
import { printPack } from "../print-pack"
import { reconcileTracking } from "../reconcile-tracking"
import { CreateBudgetTestAccess, createShipment } from "../shipment"
import { fakeBackend, OUTCOME, rowsOf } from "./create-test-kit"
import { DhlBackendTestAccess, dhlBackend } from "./dhl/index"
import {
  CREATE_201,
  created,
  DHL_INPUT,
  detailsOf,
  dhlHarness,
  shipmentRow,
} from "./dhl-create-test-kit"
import { BackendsTestAccess } from "./index"
import { carrierReferenceOf } from "./rows"
import type { CarrierBackend } from "./types"

afterEach(() => {
  BackendsTestAccess.reset()
  DhlBackendTestAccess.reset()
  CreateBudgetTestAccess.reset()
})

const problem = (status: number, detail: string) => ({
  status,
  body: JSON.stringify({ title: "Bad request", detail, status: String(status) }),
})

function errorOf(res: { error?: { code: string; message: string } }) {
  return res.error ?? null
}

describe("create_shipment on a DHL offer (S17)", () => {
  it("one POST, row CONFIRMED with AWB and pieces, labels stored in the same call, stash gone", async () => {
    BackendsTestAccess.set([dhlBackend])
    const awaiting: string[] = []
    const h = dhlHarness({
      shipments: [
        created({
          shipmentCharges: [{ currencyType: "BILLC", priceCurrency: "EUR", price: 118.4 }],
        }),
      ],
      extra: {
        approval_recordStarted: async (t) => {
          awaiting.push(`started:${t}`)
        },
        approval_recordAwaitingOutput: async (t) => {
          awaiting.push(`awaiting:${t}`)
        },
      },
    })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(errorOf(res)).toBeNull()
    expect(h.calls.shipments).toHaveLength(1)
    expect(h.calls.getImage).toHaveLength(0)
    const row = shipmentRow(h.db)
    expect(row).toMatchObject({
      link_state: "created",
      order_status: "CONFIRMED",
      tracking_status: "ANNOUNCED",
      carrier_backend: "dhl_express",
      carrier_order_id: "1103733901",
      tracking_number: "1103733901",
      label_cost_ttc: 118.4,
    })
    expect(row?.boxtal_order_id ?? null).toBeNull()
    const details = detailsOf(row)
    expect(details.piece_ids).toEqual(["JD014600004617230770"])
    expect(details.label_file_ids).toEqual(["file-1", "file-2"])
    expect(details.reference).toBe(carrierReferenceOf("doc-1", String(row?.id)))
    expect(h.imported.map((i) => i.filename)).toEqual([
      "dhl-label-1103733901-1.pdf",
      "dhl-label-1103733901-2.pdf",
    ])
    expect(h.imported.every((i) => i.targetEntityId === String(row?.id))).toBe(true)
    expect(res.label_file_id).toBe("merged-1")
    expect(res.boxtal_order_id).toBe("1103733901")
    expect(h.db.__all("carrier_document_stash")).toHaveLength(0)
    expect(awaiting).toEqual([])
    expect(row?.documents).toEqual([{ type: "LABEL", format: "PDF_A4" }])
  })

  it("a label-less answer: no get-image, print_pack says void and re-create", async () => {
    BackendsTestAccess.set([dhlBackend])
    const answer = structuredClone(CREATE_201)
    answer.documents = []
    const h = dhlHarness({ shipments: [{ status: 201, body: JSON.stringify(answer) }] })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(errorOf(res)).toBeNull()
    expect(res.label_file_id).toBeNull()
    const row = shipmentRow(h.db)
    expect(row?.order_status).toBe("CONFIRMED")
    expect(detailsOf(row).label_missing_reason).toMatch(/void and re-create/)
    const pack = await printPack(h.ctx, { shipment_id: String(row?.id) })
    expect(pack.error).toBeUndefined()
    expect(pack.label).toBeNull()
    expect(pack.label_error).toMatch(/void and re-create/)
    expect(h.calls.getImage).toHaveLength(0)
    expect(h.calls.shipments).toHaveLength(1)
  })

  it("a requested waybill missing from the answer: fetched once by the first print_pack only", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({ shipments: [created({}, { oneLabel: true })] })
    await createShipment(h.ctx, DHL_INPUT)
    expect(h.calls.getImage).toHaveLength(0)
    const row = shipmentRow(h.db)
    expect(detailsOf(row).requested_documents).toEqual(["waybill"])
    const first = await printPack(h.ctx, { shipment_id: String(row?.id) })
    expect(first.error).toBeUndefined()
    expect(h.calls.getImage).toHaveLength(1)
    expect(h.calls.getImage[0]).toContain("typeCode=waybill")
    expect(h.calls.getImage[0]).toContain("pickupYearAndMonth=")
    const second = await printPack(h.ctx, { shipment_id: String(row?.id) })
    expect(second.error).toBeUndefined()
    expect(second.label?.file_id ?? null).not.toBeNull()
    expect(h.calls.getImage).toHaveLength(1)
    expect(h.calls.shipments).toHaveLength(1)
  })

  it("no answer from DHL: row create_uncertain with its backend and reference", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({ shipments: [{ throws: new Error("socket hang up") }] })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(errorOf(res)?.code).toBe("create_uncertain")
    const row = shipmentRow(h.db)
    expect(row?.link_state).toBe("create_uncertain")
    expect(row?.carrier_backend).toBe("dhl_express")
    expect(detailsOf(row).reference).toBe(carrierReferenceOf("doc-1", String(row?.id)))
  })

  it("the uncertain row is probed through DHL, never Boxtal (discriminator: backend on the reservation)", async () => {
    const probed: string[] = []
    const boxtal: CarrierBackend = fakeBackend("boxtal", [], [], {
      getShipment: async () => {
        probed.push("boxtal:getShipment")
        return {
          id: "x",
          order_status: "PENDING",
          deliveryPriceExclTax: null,
          insurancePriceExclTax: null,
          expectedTakingOverDate: null,
          estimatedDeliveryDate: null,
          tracking_number: null,
        }
      },
      findByExternalRef: async () => {
        probed.push("boxtal:findByExternalRef")
        return null
      },
    })
    const dhl: CarrierBackend = {
      ...dhlBackend,
      findByExternalRef: async (_ctx, ref) => {
        probed.push(`dhl:findByExternalRef:${ref}`)
        return null
      },
    }
    BackendsTestAccess.set([boxtal, dhl])
    const h = dhlHarness({ shipments: [{ throws: new Error("socket hang up") }] })
    await createShipment(h.ctx, DHL_INPUT)
    const row = shipmentRow(h.db)
    expect(row?.link_state).toBe("create_uncertain")
    // An order-named reservation from an hour ago, probed by its unique reference (A33, T14).
    await h.db.update("shipment", String(row?.id), {
      external_id: "doc-1",
      created_at: new Date(Date.now() - 3_600_000).toISOString(),
    })
    await reconcileTracking(h.ctx, { orphanStaleMs: 60_000 })
    expect(probed).toEqual([
      `dhl:findByExternalRef:${carrierReferenceOf("doc-1", String(row?.id))}`,
    ])
  })

  it("Boxtal control: its reservation and finalize write no new key (A6)", async () => {
    BackendsTestAccess.set([fakeBackend("boxtal", [{ ...OUTCOME }])])
    const h = dhlHarness()
    const res = await createShipment(h.ctx, {
      ...DHL_INPUT,
      offer_code: "CHRP-Chrono18",
      quoted_price_ttc: 9.36,
    })
    expect(errorOf(res)).toBeNull()
    const keys = h.writes.filter((w) => w.entity === "shipment").flatMap((w) => w.keys)
    for (const k of ["carrier_backend", "carrier_details", "carrier_order_id"])
      expect(keys).not.toContain(k)
    expect(h.db.__all("carrier_document_stash")).toHaveLength(0)
    expect(rowsOf(h.db)[0]?.boxtal_order_id).toBe("CARRIER-1")
  })
})

describe("DHL address refusals are party-aware (A36, S25)", () => {
  it("a receiver postal code refusal: released, quote_error starts 'DHL Express:', the address fix card reads it", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({
      shipments: [
        problem(
          400,
          "/customerDetails/receiverDetails/postalAddress/postalCode: invalid postal code",
        ),
      ],
    })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(errorOf(res)?.code).toBe("address_refused")
    // Nothing was bought: the reservation is released (deleted), the slot free again.
    expect(shipmentRow(h.db)).toBeUndefined()
    const [quoteRow] = h.db.__all("prep_quote")
    expect(String(quoteRow?.quote_error)).toMatch(/^DHL Express:/)
    // prep_propose_address_fix's card reads this recorded refusal as is (address-fix.ts
    // recordedRefusal: no carrier filter), so the DHL text is what the person sees.
    expect(String(quoteRow?.quote_error)).toContain("invalid postal code")
  })

  it("a shipper postal code refusal: sender_address_refused, quote_error untouched", async () => {
    BackendsTestAccess.set([dhlBackend])
    const h = dhlHarness({
      shipments: [
        problem(
          400,
          "/customerDetails/shipperDetails/postalAddress/postalCode: invalid postal code",
        ),
      ],
    })
    const res = await createShipment(h.ctx, DHL_INPUT)
    expect(errorOf(res)?.code).toBe("sender_address_refused")
    const [quoteRow] = h.db.__all("prep_quote")
    expect(quoteRow?.quote_error ?? null).toBeNull()
  })
})
