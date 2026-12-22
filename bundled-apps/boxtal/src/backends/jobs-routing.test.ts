// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The background jobs read upstream state through the backend of the row they look at, with the
// row's upstream order id. Settling an orphan reads the named order back through the backend,
// and refuses it as `order_not_found` only when that backend says the order does not exist.
import { afterEach, describe, expect, it } from "bun:test"
import { reconcileTracking, settleOrphanedCreate } from "../reconcile-tracking"
import { fakeBackend, makeCtx } from "./create-test-kit"
import { BackendsTestAccess } from "./index"
import type {
  CarrierBackend,
  CarrierErrorKind,
  CarrierOp,
  NeutralCarrierError,
  NormalizedTracking,
} from "./types"

afterEach(() => BackendsTestAccess.reset())

const TRACKING: NormalizedTracking = {
  tracking_number: "1234567890",
  tracking_status: "IN_TRANSIT",
  events: [],
  pickup_deadline: null,
}

class JobRefusal extends Error {
  constructor(readonly kind: CarrierErrorKind) {
    super(`job ${kind}`)
  }
}

/** A backend recording `get:<id>` / `track:<id>`; `refuse` makes every order read throw. */
function jobBackend(id: CarrierBackend["id"], seen: string[], refuse?: CarrierErrorKind) {
  return fakeBackend(id, [], [], {
    getShipment: async (_ctx, ref) => {
      seen.push(`get:${ref.id}`)
      if (refuse) throw new JobRefusal(refuse)
      return {
        id: ref.id,
        order_status: "CONFIRMED",
        deliveryPriceExclTax: null,
        insurancePriceExclTax: null,
        expectedTakingOverDate: null,
        estimatedDeliveryDate: null,
        tracking_number: null,
      }
    },
    trackMany: async (_ctx, refs) => {
      seen.push(...refs.map((r) => `track:${r.id}`))
      return refs.map(() => TRACKING)
    },
    classifyError(err: unknown, _op: CarrierOp): NeutralCarrierError | null {
      if (!(err instanceof JobRefusal)) return null
      return { kind: err.kind, code: err.kind, message: err.message }
    },
  })
}

describe("reconcile through the row's backend", () => {
  it("reconcile reads a fake-backend row through the fake", async () => {
    const boxtalSeen: string[] = []
    const dhlSeen: string[] = []
    // A pushing backend's rows take the per-row loop (a polled one: dhl-poll-flow.test.ts).
    const pushing = (b: CarrierBackend): CarrierBackend => ({
      ...b,
      capabilities: { ...b.capabilities, pushTracking: true },
    })
    BackendsTestAccess.set([
      jobBackend("boxtal", boxtalSeen),
      pushing(jobBackend("dhl_express", dhlSeen)),
    ])
    const { ctx, db } = makeCtx()
    await db.insert("shipment", {
      id: "s-dhl",
      link_state: "created",
      order_status: "PENDING",
      tracking_status: null,
      carrier_backend: "dhl_express",
      carrier_order_id: "CARRIER-9",
      boxtal_order_id: null,
    })
    const res = await reconcileTracking(ctx)
    expect(dhlSeen).toEqual(["get:CARRIER-9", "track:CARRIER-9"])
    expect(boxtalSeen).toEqual([])
    expect(res).toMatchObject({ candidates: 1, checked: 1, updated: 1, failed: 0 })
    expect(db.__all("shipment")[0]).toMatchObject({
      order_status: "CONFIRMED",
      tracking_status: "IN_TRANSIT",
      tracking_number: "1234567890",
    })
  })
})

describe("settle through the backend", () => {
  const T0 = Date.parse("2026-12-15T12:00:00Z")
  const now = () => T0
  const ORPHAN = {
    id: "x1",
    link_state: "create_in_flight",
    order_status: null,
    boxtal_order_id: null,
    document_ref: "doc-9",
    created_at: new Date(T0 - 45 * 60 * 1000).toISOString(),
  }

  it("settle with a fake not_found error yields order_not_found", async () => {
    const seen: string[] = []
    BackendsTestAccess.set([jobBackend("boxtal", seen, "not_found")])
    const { ctx, db } = makeCtx()
    await db.insert("shipment", ORPHAN)
    await expect(
      settleOrphanedCreate(
        ctx,
        { id: "x1", outcome: "adopt", boxtal_order_id: "BX-NOPE" },
        { now },
      ),
    ).rejects.toMatchObject({
      code: "order_not_found",
      message: "Boxtal has no shipping order BX-NOPE. Re-check the id in the Boxtal dashboard.",
    })
    expect(seen).toEqual(["get:BX-NOPE"])
    expect(db.__all("shipment")[0]).toMatchObject({ link_state: "create_in_flight" })
  })

  it("any other refusal from the backend is rethrown unchanged", async () => {
    BackendsTestAccess.set([jobBackend("boxtal", [], "auth")])
    const { ctx, db } = makeCtx()
    await db.insert("shipment", ORPHAN)
    await expect(
      settleOrphanedCreate(ctx, { id: "x1", outcome: "adopt", boxtal_order_id: "BX-1" }, { now }),
    ).rejects.toThrow("job auth")
  })
})
