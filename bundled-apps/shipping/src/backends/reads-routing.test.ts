// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The read tools call the backend of the row they read, with the row's upstream order id; a row
// with no backend is Boxtal's. A read error is softened only when the backend says the resource
// is not ready yet: anything else (an auth refusal included) is rethrown as before. The cancel
// preflight refuses an order the backend says does not exist.
import { afterEach, describe, expect, it } from "bun:test"
import { getDocuments, getShipment, track } from "../reads"
import { cancelShipmentPreflight } from "../shipment"
import { fakeBackend, makeCtx } from "./create-test-kit"
import { BackendsTestAccess } from "./index"
import type {
  CarrierBackend,
  CarrierErrorKind,
  CarrierOp,
  CarrierRef,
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

class ReadRefusal extends Error {
  constructor(readonly kind: CarrierErrorKind) {
    super(`read ${kind}`)
  }
}

/** A backend recording its reads; `refuse` makes every read throw a classified refusal. */
function readBackend(id: CarrierBackend["id"], seen: CarrierRef[], refuse?: CarrierErrorKind) {
  const fail = () => {
    if (refuse) throw new ReadRefusal(refuse)
  }
  return fakeBackend(id, [], [], {
    trackMany: async (_ctx, refs) => {
      seen.push(...refs)
      fail()
      return refs.map(() => TRACKING)
    },
    getShipment: async (_ctx, ref) => {
      seen.push(ref)
      fail()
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
    listDocuments: async (_ctx, ref) => {
      seen.push(ref)
      fail()
      return []
    },
    classifyError(err: unknown, _op: CarrierOp): NeutralCarrierError | null {
      if (!(err instanceof ReadRefusal)) return null
      return { kind: err.kind, code: err.kind, message: err.message }
    },
  })
}

const DHL_ROW = {
  id: "s-dhl",
  document_ref: "doc-9",
  link_state: "created",
  order_status: "PENDING",
  carrier_backend: "dhl_express",
  carrier_order_id: "CARRIER-9",
  boxtal_order_id: null,
  recipient_summary: "Acme Corp, New York",
  external_id: "#1009",
}

describe("read tools route to the row's backend", () => {
  it("track on a dhl_express row calls that backend, not Boxtal, with the row's carrier_order_id", async () => {
    const boxtalSeen: CarrierRef[] = []
    const dhlSeen: CarrierRef[] = []
    BackendsTestAccess.set([readBackend("boxtal", boxtalSeen), readBackend("dhl_express", dhlSeen)])
    const { ctx, db } = makeCtx()
    await db.insert("shipment", DHL_ROW)
    const res = await track(ctx, { id: "s-dhl" })
    expect(dhlSeen).toEqual([{ id: "CARRIER-9" }])
    expect(boxtalSeen).toEqual([])
    expect(res).toMatchObject({
      tracking_number: "1234567890",
      tracking_status: "IN_TRANSIT",
      external_id: "#1009",
    })
  })

  it("get_shipment and get_documents on that row read the same backend and id", async () => {
    const boxtalSeen: CarrierRef[] = []
    const dhlSeen: CarrierRef[] = []
    BackendsTestAccess.set([readBackend("boxtal", boxtalSeen), readBackend("dhl_express", dhlSeen)])
    const { ctx, db } = makeCtx()
    await db.insert("shipment", DHL_ROW)
    await getShipment(ctx, { id: "s-dhl" })
    await getDocuments(ctx, { id: "s-dhl" })
    expect(dhlSeen.map((r) => r.id)).toEqual(["CARRIER-9", "CARRIER-9", "CARRIER-9"])
    expect(boxtalSeen).toEqual([])
  })

  it("an id with no local row goes to Boxtal with the id as given", async () => {
    const boxtalSeen: CarrierRef[] = []
    BackendsTestAccess.set([readBackend("boxtal", boxtalSeen), readBackend("dhl_express", [])])
    const { ctx } = makeCtx()
    await track(ctx, { id: "ord-77" })
    expect(boxtalSeen).toEqual([{ id: "ord-77" }])
  })

  it("not_ready softens track to an empty read; any other refusal (auth) is rethrown", async () => {
    BackendsTestAccess.set([readBackend("boxtal", [], "not_ready")])
    const { ctx } = makeCtx()
    expect(await track(ctx, { id: "ord-1" })).toMatchObject({
      tracking_number: null,
      tracking_status: null,
    })
    BackendsTestAccess.set([readBackend("boxtal", [], "auth")])
    await expect(track(ctx, { id: "ord-1" })).rejects.toThrow("read auth")
  })

  it("get_documents: not_ready reads as generating; an auth refusal is rethrown", async () => {
    BackendsTestAccess.set([readBackend("boxtal", [], "not_ready")])
    const { ctx, db } = makeCtx()
    await db.insert("shipment", { ...DHL_ROW, carrier_backend: null, boxtal_order_id: "ord-9" })
    expect(await getDocuments(ctx, { id: "s-dhl" })).toEqual({ documents: [], generating: true })
    BackendsTestAccess.set([readBackend("boxtal", [], "auth")])
    await expect(getDocuments(ctx, { id: "s-dhl" })).rejects.toThrow("read auth")
  })
})

describe("cancel through the backend", () => {
  it("the preflight refuses with shipment_not_found when the backend says not_found", async () => {
    BackendsTestAccess.set([readBackend("boxtal", [], "not_found")])
    const { ctx } = makeCtx()
    const res = await cancelShipmentPreflight(ctx, { id: "ord-404" })
    expect(res).toEqual({
      error: {
        code: "shipment_not_found",
        message:
          "Boxtal has no shipping order ord-404, so there is nothing to cancel. " +
          "Re-check the id with shipping__search or shipping__get_shipment before staging a cancellation.",
      },
    })
  })
})
