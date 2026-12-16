// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The offer key (backend, code) from the prep cell to the label buy (S29 "Ship buys what the
// cell shows", edges 5 and 6). Both fakes quote the same code (a constructed collision), so a
// resolution by code alone would buy the first backend's offer.
import { afterEach, describe, expect, it } from "bun:test"
import {
  CREATE_INPUT,
  FakeRefusal,
  fakeBackend,
  makeCtx,
  OFFER,
  OUTCOME,
} from "../backends/create-test-kit"
import { BackendsTestAccess } from "../backends/index"
import type {
  CarrierBackend,
  CreateRequest,
  NeutralCarrierError,
  QuoteRequest,
} from "../backends/types"
import { prepSelectOffer, requotePrepRow } from "../prep"
import { resolveStageOffer } from "../prep-selection"
import { createShipment, createShipmentPreflight } from "../shipment"

afterEach(() => BackendsTestAccess.reset())

const FALLBACK = { destination_country: "US", parcels: [], category: "sale" as const }
const { offer_code: _code, ...STAGE_INPUT } = CREATE_INPUT

interface Fakes {
  boxtalCreates: CreateRequest[]
  dhlCreates: CreateRequest[]
  boxtalQuotes: QuoteRequest[]
  dhlQuotes: QuoteRequest[]
}

function counted(quotes: QuoteRequest[], id: "boxtal" | "dhl_express"): Partial<CarrierBackend> {
  return {
    quote: async (_ctx, req) => {
      quotes.push(req)
      return [
        id === "boxtal" ? OFFER : { ...OFFER, backend: id, seller_label: "DHL Express direct" },
      ]
    },
  }
}

/** Boxtal and DHL fakes quoting the same code; each buys from its own script. */
function both(dhl: Partial<CarrierBackend> = {}): Fakes {
  const f: Fakes = { boxtalCreates: [], dhlCreates: [], boxtalQuotes: [], dhlQuotes: [] }
  BackendsTestAccess.set([
    fakeBackend("boxtal", [OUTCOME], f.boxtalCreates, counted(f.boxtalQuotes, "boxtal")),
    fakeBackend("dhl_express", [OUTCOME], f.dhlCreates, {
      ...counted(f.dhlQuotes, "dhl_express"),
      ...dhl,
    }),
  ])
  return f
}

async function cachedAndSelected(backend: string | undefined) {
  const { ctx, db } = makeCtx()
  expect(await requotePrepRow(ctx, "doc-1", FALLBACK)).toEqual({ offers: 2, error: null })
  await prepSelectOffer(ctx, { document_ref: "doc-1", offer_code: OFFER.offer_code, backend })
  return { ctx, db }
}

describe("the offer key through selection and create", () => {
  it("collision: the selection stores the seller, staging buys from it", async () => {
    const f = both()
    const { ctx, db } = await cachedAndSelected("dhl_express")
    expect(db.__all("prep_state")[0]).toMatchObject({
      selected_offer_code: "CHRP-Chrono18",
      selected_backend: "dhl_express",
    })
    expect(await resolveStageOffer(ctx, "doc-1")).toMatchObject({
      offer_code: "CHRP-Chrono18",
      backend: "dhl_express",
      source: "selected",
    })
    f.boxtalQuotes.length = 0
    f.dhlQuotes.length = 0
    const res = await createShipment(ctx, STAGE_INPUT)
    expect(res.error).toBeUndefined()
    expect(f.dhlCreates).toHaveLength(1)
    expect(f.boxtalCreates).toHaveLength(0)
    // Edge 6: the buy-time re-quote asked the seller only.
    expect(f.boxtalQuotes).toHaveLength(0)
  })

  it("collision without a seller: prep_select_offer and create_shipment refuse offer_ambiguous", async () => {
    const f = both()
    const { ctx } = makeCtx()
    await requotePrepRow(ctx, "doc-1", FALLBACK)
    await expect(
      prepSelectOffer(ctx, { document_ref: "doc-1", offer_code: OFFER.offer_code }),
    ).rejects.toMatchObject({ code: "offer_ambiguous" })
    const res = await createShipment(ctx, CREATE_INPUT)
    expect(res.error?.code).toBe("offer_ambiguous")
    expect(await createShipmentPreflight(ctx, CREATE_INPUT)).toMatchObject({
      error: { code: "offer_ambiguous" },
    })
    expect(f.boxtalCreates).toHaveLength(0)
    expect(f.dhlCreates).toHaveLength(0)
  })

  it("edge 5: DHL disconnected after the selection -> backend_unavailable, nothing bought", async () => {
    const f = both()
    const { ctx } = await cachedAndSelected("dhl_express")
    BackendsTestAccess.set([
      fakeBackend("boxtal", [OUTCOME], f.boxtalCreates),
      fakeBackend("dhl_express", [OUTCOME], f.dhlCreates, {
        ready: async () => ({ ok: false, error: { code: "not_connected", message: "no" } }),
      }),
    ])
    const res = await createShipment(ctx, STAGE_INPUT)
    expect(res.error).toEqual({
      code: "backend_unavailable",
      message: "dhl_express is not connected: pick another offer. Nothing was bought.",
    })
    expect(f.boxtalCreates).toHaveLength(0)
    expect(f.dhlCreates).toHaveLength(0)
  })

  it("DHL selected, its re-quote fails -> refused, no create on either backend", async () => {
    both()
    const { ctx } = await cachedAndSelected("dhl_express")
    const f = both({
      quote: async () => {
        throw new FakeRefusal("upstream")
      },
      classifyError: (err: unknown): NeutralCarrierError | null =>
        err instanceof FakeRefusal
          ? { kind: err.kind, code: "carrier_unavailable", message: err.message }
          : null,
    })
    const res = await createShipment(ctx, STAGE_INPUT)
    expect(res.error?.code).toBe("offer_not_quoted")
    expect(f.boxtalCreates).toHaveLength(0)
    expect(f.dhlCreates).toHaveLength(0)
  })

  it("edge 6: a Boxtal selection in a two-backend org re-quotes Boxtal only", async () => {
    const f = both()
    const { ctx } = await cachedAndSelected("boxtal")
    f.dhlQuotes.length = 0
    const res = await createShipment(ctx, STAGE_INPUT)
    expect(res.error).toBeUndefined()
    expect(f.dhlQuotes).toHaveLength(0)
    expect(f.boxtalCreates).toHaveLength(1)
    expect(f.dhlCreates).toHaveLength(0)
  })

  it("an explicit backend on create_shipment buys from it", async () => {
    const f = both()
    const { ctx } = makeCtx()
    const res = await createShipment(ctx, { ...CREATE_INPUT, backend: "dhl_express" })
    expect(res.error).toBeUndefined()
    expect(f.dhlCreates).toHaveLength(1)
    expect(f.boxtalCreates).toHaveLength(0)
  })
})
