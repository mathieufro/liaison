// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The offer key's B1 review fixes: a stage that leaves the seller out gets it pinned by the
// preflight (M1), a later pick never keeps an earlier pick's seller (M2), one seller quoting a
// code twice is not ambiguous (L2), a failed quote replaces the row's disclosure (L3), and the
// refusals of an empty offer and an unready named seller at stage time.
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
import type { CarrierBackend, CreateRequest, NeutralCarrierError } from "../backends/types"
import { prepSelectOffer, requotePrepRow } from "../prep"
import { resolveStageOffer } from "../prep-selection"
import { createShipment, createShipmentPreflight } from "../shipment"

afterEach(() => BackendsTestAccess.reset())

const FALLBACK = { destination_country: "US", parcels: [], category: "sale" as const }
const { offer_code: _code, ...STAGE_INPUT } = CREATE_INPUT
const DHL_OFFER = { ...OFFER, offer_code: "P", backend: "dhl_express" as const }

const classify = (err: unknown): NeutralCarrierError | null =>
  err instanceof FakeRefusal
    ? {
        kind: err.kind,
        code: err.kind === "quota" ? "carrier_quota" : "carrier_unavailable",
        message: err.message,
      }
    : null

/** Boxtal quotes CHRP-Chrono18, DHL quotes "P": no code collision. */
function distinct(dhl: Partial<CarrierBackend> = {}) {
  const creates = { boxtal: [] as CreateRequest[], dhl: [] as CreateRequest[] }
  BackendsTestAccess.set([
    fakeBackend("boxtal", [OUTCOME], creates.boxtal),
    fakeBackend("dhl_express", [OUTCOME], creates.dhl, { quote: async () => [DHL_OFFER], ...dhl }),
  ])
  return creates
}

describe("M1: the preflight pins the seller the call left out", () => {
  it("a DHL code without backend -> pinned dhl_express, and the buy goes to DHL", async () => {
    const creates = distinct()
    const { ctx } = makeCtx()
    const staged = await createShipmentPreflight(ctx, { ...CREATE_INPUT, offer_code: "P" })
    expect(staged).toEqual({ ok: true, pinnedParams: { backend: "dhl_express" } })
    const pinned = "pinnedParams" in staged ? (staged.pinnedParams ?? {}) : {}
    const res = await createShipment(ctx, { ...CREATE_INPUT, offer_code: "P", ...pinned })
    expect(res.error).toBeUndefined()
    expect(creates.dhl).toHaveLength(1)
    expect(creates.boxtal).toHaveLength(0)
  })

  it("a Boxtal code on a two-seller quote -> pinned boxtal", async () => {
    distinct()
    const { ctx } = makeCtx()
    expect(await createShipmentPreflight(ctx, CREATE_INPUT)).toEqual({
      ok: true,
      pinnedParams: { backend: "boxtal" },
    })
  })

  it("the caller's backend is kept, nothing pinned over it", async () => {
    distinct()
    const { ctx } = makeCtx()
    expect(
      await createShipmentPreflight(ctx, {
        ...CREATE_INPUT,
        offer_code: "P",
        backend: "dhl_express",
      }),
    ).toEqual({ ok: true })
  })

  it("staged from the prep selection (no offer_code) -> the selection's seller is pinned", async () => {
    distinct()
    const { ctx } = makeCtx()
    await requotePrepRow(ctx, "doc-1", FALLBACK)
    await prepSelectOffer(ctx, { document_ref: "doc-1", offer_code: "P" })
    expect(await createShipmentPreflight(ctx, STAGE_INPUT)).toEqual({
      ok: true,
      pinnedParams: { backend: "dhl_express" },
    })
  })

  it("one seller (Boxtal only) -> nothing pinned", async () => {
    BackendsTestAccess.set([fakeBackend("boxtal", [OUTCOME])])
    const { ctx } = makeCtx()
    expect(await createShipmentPreflight(ctx, CREATE_INPUT)).toEqual({ ok: true })
  })
})

describe("M2: a pick never keeps an earlier pick's seller", () => {
  it("DHL picked, DHL disconnected, Boxtal offer picked -> seller cleared, the pick is staged", async () => {
    distinct()
    const { ctx, db } = makeCtx()
    await requotePrepRow(ctx, "doc-1", FALLBACK)
    await prepSelectOffer(ctx, { document_ref: "doc-1", offer_code: "P" })
    expect(db.__all("prep_state")[0]).toMatchObject({ selected_backend: "dhl_express" })

    BackendsTestAccess.set([fakeBackend("boxtal", [OUTCOME])])
    await requotePrepRow(ctx, "doc-1", FALLBACK)
    await prepSelectOffer(ctx, { document_ref: "doc-1", offer_code: OFFER.offer_code })
    expect(db.__all("prep_state")[0]).toMatchObject({
      selected_offer_code: OFFER.offer_code,
      selected_backend: null,
    })
    expect(await resolveStageOffer(ctx, "doc-1")).toMatchObject({
      offer_code: OFFER.offer_code,
      source: "selected",
    })
  })

  it("clearing the choice clears the seller too", async () => {
    distinct()
    const { ctx, db } = makeCtx()
    await requotePrepRow(ctx, "doc-1", FALLBACK)
    await prepSelectOffer(ctx, { document_ref: "doc-1", offer_code: "P" })
    await prepSelectOffer(ctx, { document_ref: "doc-1", offer_code: "" })
    expect(db.__all("prep_state")[0]).toMatchObject({
      selected_offer_code: null,
      selected_backend: null,
    })
  })

  it("a Boxtal-only pick writes no seller key", async () => {
    BackendsTestAccess.set([fakeBackend("boxtal", [OUTCOME])])
    const { ctx, db } = makeCtx()
    await requotePrepRow(ctx, "doc-1", FALLBACK)
    await prepSelectOffer(ctx, { document_ref: "doc-1", offer_code: OFFER.offer_code })
    expect("selected_backend" in (db.__all("prep_state")[0] ?? {})).toBe(false)
  })
})

describe("L2: one seller quoting a code twice is not ambiguous", () => {
  it("Boxtal only, the same code twice -> bought, no offer_ambiguous", async () => {
    const creates: CreateRequest[] = []
    BackendsTestAccess.set([
      fakeBackend("boxtal", [OUTCOME], creates, { quote: async () => [OFFER, { ...OFFER }] }),
    ])
    const { ctx } = makeCtx()
    expect(await createShipmentPreflight(ctx, CREATE_INPUT)).toEqual({ ok: true })
    const res = await createShipment(ctx, CREATE_INPUT)
    expect(res.error).toBeUndefined()
    expect(creates).toHaveLength(1)
  })
})

describe("L3: a failed quote replaces the row's disclosure", () => {
  it("DHL failed, then both failed -> the row lists this quote's two failures", async () => {
    distinct({
      quote: async () => {
        throw new FakeRefusal("quota")
      },
      classifyError: classify,
    })
    const { ctx, db } = makeCtx()
    await requotePrepRow(ctx, "doc-1", FALLBACK)
    expect(db.__all("prep_quote")[0]?.backend_errors).toMatchObject([
      { backend: "dhl_express", code: "carrier_quota" },
    ])
    BackendsTestAccess.set([
      fakeBackend("boxtal", [OUTCOME], [], {
        quote: async () => {
          throw new FakeRefusal("upstream")
        },
        classifyError: classify,
      }),
      fakeBackend("dhl_express", [OUTCOME], [], {
        quote: async () => {
          throw new FakeRefusal("upstream")
        },
        classifyError: classify,
      }),
    ])
    const res = await requotePrepRow(ctx, "doc-1", FALLBACK)
    expect(res.error).not.toBeNull()
    expect(db.__all("prep_quote")[0]?.backend_errors).toMatchObject([
      { backend: "boxtal", code: "carrier_unavailable" },
      { backend: "dhl_express", code: "carrier_unavailable" },
    ])
  })
})

describe("stage and buy refusals with several sellers", () => {
  it("an explicit empty offer_code -> offer_required, nothing bought", async () => {
    const creates = distinct()
    const { ctx } = makeCtx()
    const res = await createShipment(ctx, { ...CREATE_INPUT, offer_code: "" })
    expect(res.error?.code).toBe("offer_required")
    expect(creates.boxtal).toHaveLength(0)
    expect(creates.dhl).toHaveLength(0)
  })

  it("a named seller that is not connected -> backend_unavailable at stage time", async () => {
    BackendsTestAccess.set([
      fakeBackend("boxtal", [OUTCOME]),
      fakeBackend("dhl_express", [OUTCOME], [], {
        ready: async () => ({ ok: false, error: { code: "not_connected", message: "no" } }),
      }),
    ])
    const { ctx } = makeCtx()
    expect(
      await createShipmentPreflight(ctx, {
        ...CREATE_INPUT,
        offer_code: "P",
        backend: "dhl_express",
      }),
    ).toMatchObject({ error: { code: "backend_unavailable" } })
  })
})

describe("B2 L1: the prep choice changed to another seller after the stage", () => {
  it("staged on DHL, the cell then picks a Boxtal offer -> offer_selection_changed, nothing bought", async () => {
    const creates = distinct()
    const { ctx } = makeCtx()
    await requotePrepRow(ctx, "doc-1", FALLBACK)
    await prepSelectOffer(ctx, { document_ref: "doc-1", offer_code: "P" })
    const staged = await createShipmentPreflight(ctx, STAGE_INPUT)
    const pinned = "pinnedParams" in staged ? (staged.pinnedParams ?? {}) : {}
    expect(pinned).toEqual({ backend: "dhl_express" })
    await prepSelectOffer(ctx, { document_ref: "doc-1", offer_code: OFFER.offer_code })
    const res = await createShipment(ctx, { ...STAGE_INPUT, ...pinned })
    expect(res.error?.code).toBe("offer_selection_changed")
    expect(res.error?.message).toContain("stage")
    expect(creates.dhl).toHaveLength(0)
    expect(creates.boxtal).toHaveLength(0)
  })

  it("both sellers quote one code: staged on DHL, Boxtal's picked -> refused, never DHL's offer", async () => {
    const creates = { boxtal: [] as CreateRequest[], dhl: [] as CreateRequest[] }
    const SAME = { ...OFFER, backend: "dhl_express" as const }
    BackendsTestAccess.set([
      fakeBackend("boxtal", [OUTCOME], creates.boxtal),
      fakeBackend("dhl_express", [OUTCOME], creates.dhl, { quote: async () => [SAME] }),
    ])
    const { ctx } = makeCtx()
    await requotePrepRow(ctx, "doc-1", FALLBACK)
    await prepSelectOffer(ctx, {
      document_ref: "doc-1",
      offer_code: OFFER.offer_code,
      backend: "dhl_express",
    })
    const staged = await createShipmentPreflight(ctx, STAGE_INPUT)
    const pinned = "pinnedParams" in staged ? (staged.pinnedParams ?? {}) : {}
    expect(pinned).toEqual({ backend: "dhl_express" })
    await prepSelectOffer(ctx, {
      document_ref: "doc-1",
      offer_code: OFFER.offer_code,
      backend: "boxtal",
    })
    const res = await createShipment(ctx, { ...STAGE_INPUT, ...pinned })
    expect(res.error?.code).toBe("offer_selection_changed")
    expect(creates.dhl).toHaveLength(0)
    expect(creates.boxtal).toHaveLength(0)
  })

  it("the choice unchanged -> bought from the staged seller", async () => {
    const creates = distinct()
    const { ctx } = makeCtx()
    await requotePrepRow(ctx, "doc-1", FALLBACK)
    await prepSelectOffer(ctx, { document_ref: "doc-1", offer_code: "P" })
    const staged = await createShipmentPreflight(ctx, STAGE_INPUT)
    const pinned = "pinnedParams" in staged ? (staged.pinnedParams ?? {}) : {}
    const res = await createShipment(ctx, { ...STAGE_INPUT, ...pinned })
    expect(res.error).toBeUndefined()
    expect(creates.dhl).toHaveLength(1)
  })
})
