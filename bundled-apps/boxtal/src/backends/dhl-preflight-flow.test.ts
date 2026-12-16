// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL preflight through create_shipment (S25, A32): a DHL create the preflight refuses makes
// no upstream call and writes no shipment row; the stage-time preflight returns the same
// refusal (no approval parked for a doomed buy); a Boxtal offer never runs the DHL preflight;
// 5 parcels go through, 6 are refused before anything is sent.
import { afterEach, describe, expect, it } from "bun:test"
import type { BoxtalToolCtx } from "../ctx"
import {
  createShipment,
  createShipmentPreflight,
  shipmentDraftSetPackagePersist,
} from "../shipment"
import {
  boxtalFetch,
  CREATE_INPUT,
  fakeBackend,
  INVOICE,
  makeCtx,
  OFFER,
  OUTCOME,
  RECIPIENT_ADDRESS,
  rowsOf,
} from "./create-test-kit"
import { dhlBackend } from "./dhl/index"
import { BackendsTestAccess } from "./index"
import type { CarrierBackend, CreateRequest } from "./types"

afterEach(() => BackendsTestAccess.reset())

const DHL_OFFER = { ...OFFER, backend: "dhl_express" as const }

/** A DHL-priced offer bought by a scripted create, refused by the real DHL preflight. */
function dhlLike(
  creates: CreateRequest[],
  preflightCalls: { n: number } = { n: 0 },
): CarrierBackend {
  return fakeBackend("dhl_express", [{ ...OUTCOME, label: null }], creates, {
    quote: async () => [DHL_OFFER],
    preflight: async (ctx, req) => {
      preflightCalls.n++
      const preflight = dhlBackend.preflight
      if (!preflight) throw new Error("DHL preflight missing")
      return preflight(ctx, req)
    },
  })
}

/** The invoice draft, shipped in `cartons` identical cartons (the operator's package override). */
async function invoiceCtx(cartons: number) {
  const recorded = boxtalFetch([])
  const invoice = { ...INVOICE, lines: INVOICE.lines.map((l) => ({ ...l, quantity: cartons })) }
  const extra: Partial<BoxtalToolCtx> = {
    executeTool: async (target) =>
      target === "invoicing:documents_search"
        ? { status: "completed", result: [invoice] }
        : { status: "completed", result: invoice },
  }
  const made = makeCtx({ fetch: recorded.fetch, extra })
  // A US export needs the shipper EORI (A15).
  made.db.__seed("app_config", [{ id: "cfg-eori", key: "shipper_eori", value: "FR12345678900012" }])
  if (cartons > 1) {
    await shipmentDraftSetPackagePersist(made.ctx, {
      draft_id: "doc-1",
      override: { weight: 2, length: 30, width: 20, height: 10, quantity: cartons },
    })
  }
  return { ...made, calls: recorded.calls }
}

const LONG_CITY = { ...RECIPIENT_ADDRESS, city: "C".repeat(46) }

describe("DHL preflight in create_shipment", () => {
  it("a refused DHL create sends nothing and writes no shipment row", async () => {
    const creates: CreateRequest[] = []
    BackendsTestAccess.set([dhlLike(creates)])
    const { ctx, db, calls } = await invoiceCtx(1)
    const res = await createShipment(ctx, { ...CREATE_INPUT, recipient_address: LONG_CITY })
    expect("error" in res ? res.error?.code : null).toBe("dhl_field_invalid")
    expect("error" in res ? res.error?.message : "").toMatch(/receiver cityName/)
    expect(calls).toHaveLength(0)
    expect(creates).toHaveLength(0)
    expect(rowsOf(db)).toHaveLength(0)
  })

  it("the stage-time preflight returns the same refusal", async () => {
    BackendsTestAccess.set([dhlLike([])])
    const { ctx, calls } = await invoiceCtx(1)
    const res = await createShipmentPreflight(ctx, {
      ...CREATE_INPUT,
      recipient_address: LONG_CITY,
    })
    expect("error" in res ? res.error.code : null).toBe("dhl_field_invalid")
    expect("error" in res ? res.error.message : "").toMatch(/receiver cityName/)
    expect(calls).toHaveLength(0)
  })

  it("a Boxtal offer runs no DHL preflight", async () => {
    const preflightCalls = { n: 0 }
    const dhl = dhlLike([], preflightCalls)
    BackendsTestAccess.set([
      fakeBackend("boxtal", [{ ...OUTCOME }]),
      { ...dhl, quote: async () => [{ ...DHL_OFFER, offer_code: "P" }] },
    ])
    const { ctx } = await invoiceCtx(1)
    // Two sellers quoted: the preflight pins the seller it resolved (B1 M1).
    expect(await createShipmentPreflight(ctx, CREATE_INPUT)).toEqual({
      ok: true,
      pinnedParams: { backend: "boxtal" },
    })
    const res = await createShipment(ctx, CREATE_INPUT)
    expect("error" in res && res.error ? res.error.code : null).toBeNull()
    expect(preflightCalls.n).toBe(0)
  })

  it("5 parcels pass, 6 are refused with dhl_too_many_pieces and nothing sent", async () => {
    const five: CreateRequest[] = []
    BackendsTestAccess.set([dhlLike(five)])
    const ok = await invoiceCtx(5)
    const passed = await createShipment(ok.ctx, CREATE_INPUT)
    expect("error" in passed && passed.error ? passed.error.code : null).toBeNull()
    expect(five).toHaveLength(1)
    expect(five[0]?.parcels).toHaveLength(5)

    const six: CreateRequest[] = []
    BackendsTestAccess.set([dhlLike(six)])
    const refused = await invoiceCtx(6)
    const res = await createShipment(refused.ctx, CREATE_INPUT)
    expect("error" in res ? res.error?.code : null).toBe("dhl_too_many_pieces")
    expect(six).toHaveLength(0)
    expect(refused.calls).toHaveLength(0)
    expect(rowsOf(refused.db)).toHaveLength(0)
  })
})
