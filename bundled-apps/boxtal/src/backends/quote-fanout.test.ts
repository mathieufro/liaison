// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `quote` fans out over every ready backend. With several, the offers are combined cheapest first
// with the seller on each (P4 S29), the org offer policies (carrier allowlist, pickup-point
// exclusion) run once over the merged list, a backend failure the backend classifies is disclosed
// in `backend_errors` when another backend answered, and when every backend failed the first
// classified error is returned with both disclosed. An unclassified throw propagates.
import { afterEach, describe, expect, it } from "bun:test"
import type { BoxtalToolCtx } from "../ctx"
import { quote } from "../shipment"
import { createMockDb } from "../test-db"
import { BackendsTestAccess } from "./index"
import type {
  BackendId,
  CarrierBackend,
  CarrierOp,
  NeutralCarrierError,
  NeutralOffer,
  QuoteRequest,
} from "./types"

afterEach(() => BackendsTestAccess.reset())

function offer(code: string, carrier: string, carrierCode: string, price: number): NeutralOffer {
  return {
    offer_code: code,
    carrier,
    carrier_code: carrierCode,
    service: "Standard",
    service_code: "Standard",
    price_ht: price,
    price_ttc: price * 1.2,
    currency: "EUR",
    collection_date: "2026-12-16",
    delivery_date: "2026-12-18",
    insurance_ht: null,
    needs_relay_point: false,
    collection_type: "COMPANY",
    pickup_at_sender: true,
  }
}

class FakeCarrierFailure extends Error {}

function unused(name: string): never {
  throw new Error(`fake backend: ${name} not expected`)
}

/** A backend whose quote answers `answer` (offers, or a throw), classifying FakeCarrierFailure. */
function fakeBackend(
  id: BackendId,
  answer: NeutralOffer[] | Error,
  calls: QuoteRequest[] = [],
): CarrierBackend {
  return {
    id,
    sellerLabel: id,
    connection: id,
    capabilities: {
      asyncLabel: false,
      pushTracking: false,
      cancel: false,
      pickup: false,
      paperlessTrade: false,
      ddp: false,
      insurance: false,
      returns: false,
    },
    ready: async () => ({ ok: true, value: undefined }),
    quote: async (_ctx, req) => {
      calls.push(req)
      if (answer instanceof Error) throw answer
      return answer
    },
    create: async () => unused("create"),
    getShipment: async () => unused("getShipment"),
    trackMany: async () => unused("trackMany"),
    listDocuments: async () => unused("listDocuments"),
    fetchDocument: async () => unused("fetchDocument"),
    cancel: async () => unused("cancel"),
    classifyError(err: unknown, op: CarrierOp): NeutralCarrierError | null {
      if (op !== "quote" || !(err instanceof FakeCarrierFailure)) return null
      return { kind: "validation", code: `${id}_refused`, message: err.message }
    },
    carrierFamilyOf: () => null,
    labelFormats: () => ["A4"],
  }
}

const INPUT: QuoteRequest = {
  from: { country: "FR", postalCode: "75001", city: "Paris", type: "entreprise" },
  to: { country: "DE", postalCode: "10117", city: "Berlin", type: "particulier" },
  parcels: [{ weight: 1, length: 20, width: 20, height: 10 }],
  content_code: "50110",
}

function makeCtx(allowlist?: string[]) {
  const reads: string[] = []
  const db = createMockDb({
    seed: allowlist
      ? { app_config: [{ id: "cfg-a", key: "carrier_allowlist", value: allowlist }] }
      : {},
  })
  const findMany = db.findMany.bind(db)
  db.findMany = async (entity, opts) => {
    const where = opts?.where as { key?: unknown } | undefined
    reads.push(`${entity}:${String(where?.key ?? "")}`)
    return findMany(entity, opts)
  }
  const ctx: BoxtalToolCtx = {
    orgId: "org-1",
    db,
    fetch: async () => {
      throw new Error("no upstream call expected")
    },
    connections: {},
    config: { get: async () => null, has: async () => false },
    executeTool: async () => ({ status: "completed", result: null }),
  }
  return { ctx, reads }
}

describe("quote fans out over the ready backends", () => {
  it("two fake backends: offers combined cheapest first with their seller, filters applied once", async () => {
    const aCalls: QuoteRequest[] = []
    const bCalls: QuoteRequest[] = []
    BackendsTestAccess.set([
      fakeBackend(
        "boxtal",
        [offer("UPSE-Standard", "UPS", "UPSE", 40), offer("MONR-Relay", "Mondial", "MONR", 4)],
        aCalls,
      ),
      fakeBackend("dhl_express", [offer("DHLE-Express", "DHL Express", "DHLE", 30)], bCalls),
    ])
    const { ctx, reads } = makeCtx(["ups", "dhl"])
    const res = await quote(ctx, INPUT)
    expect(res.error).toBeUndefined()
    expect("backend_errors" in res).toBe(false)
    // Cheapest first across backends (registry order was Boxtal first), the non-allowlisted
    // offer dropped by the one filter pass.
    expect(res.offers.map((o) => [o.offer_code, o.backend, o.seller_label])).toEqual([
      ["DHLE-Express", "dhl_express", "dhl_express"],
      ["UPSE-Standard", "boxtal", "via Boxtal"],
    ])
    // Each backend saw the same routed request; the policies were read once for the merged list.
    expect(aCalls).toHaveLength(1)
    expect(bCalls).toEqual(aCalls)
    expect(reads.filter((r) => r === "app_config:carrier_allowlist")).toHaveLength(1)
  })

  it("one fake fails with a classified error: the other's offers, the failure disclosed", async () => {
    BackendsTestAccess.set([
      fakeBackend("boxtal", new FakeCarrierFailure("route refused")),
      fakeBackend("dhl_express", [offer("DHLE-Express", "DHL Express", "DHLE", 30)]),
    ])
    const { ctx } = makeCtx()
    const res = await quote(ctx, INPUT)
    expect(res.error).toBeUndefined()
    expect(res.offers.map((o) => o.offer_code)).toEqual(["DHLE-Express"])
    expect(res.backend_errors).toEqual([
      { backend: "boxtal", code: "boxtal_refused", message: "route refused" },
    ])
  })

  it("both fail: the first error is returned, both disclosed", async () => {
    BackendsTestAccess.set([
      fakeBackend("boxtal", new FakeCarrierFailure("first refusal")),
      fakeBackend("dhl_express", new FakeCarrierFailure("second refusal")),
    ])
    const { ctx } = makeCtx()
    const res = await quote(ctx, INPUT)
    expect(res).toEqual({
      offers: [],
      error: { code: "boxtal_refused", message: "first refusal" },
      backend_errors: [
        { backend: "boxtal", code: "boxtal_refused", message: "first refusal" },
        { backend: "dhl_express", code: "dhl_express_refused", message: "second refusal" },
      ],
    })
  })

  it("an unclassified throw propagates", async () => {
    BackendsTestAccess.set([
      fakeBackend("boxtal", [offer("UPSE-Standard", "UPS", "UPSE", 10)]),
      fakeBackend("dhl_express", new TypeError("socket hang up")),
    ])
    const { ctx } = makeCtx()
    await expect(quote(ctx, INPUT)).rejects.toThrow("socket hang up")
  })
})

describe("quote with DHL beside Boxtal (S16, P3)", () => {
  const { content_code: _omit, ...NO_CODE } = INPUT

  it("Boxtal alone: no backends_enabled read", async () => {
    BackendsTestAccess.set([fakeBackend("boxtal", [offer("UPSE-Standard", "UPS", "UPSE", 10)])])
    const { ctx, reads } = makeCtx()
    await quote(ctx, INPUT)
    expect(reads.filter((r) => r === "app_config:backends_enabled")).toHaveLength(0)
  })

  it("Boxtal alone without a content code: the content_code_required refusal stands", async () => {
    BackendsTestAccess.set([fakeBackend("boxtal", [offer("UPSE-Standard", "UPS", "UPSE", 10)])])
    const { ctx } = makeCtx()
    const res = await quote(ctx, NO_CODE)
    expect(res.error?.code).toBe("content_code_required")
  })

  it("Boxtal + DHL without a content code: DHL prices alone, no refusal", async () => {
    const boxtalCalls: QuoteRequest[] = []
    BackendsTestAccess.set([
      fakeBackend("boxtal", [offer("UPSE-Standard", "UPS", "UPSE", 10)], boxtalCalls),
      fakeBackend("dhl_express", [offer("P", "DHL Express", "DHL", 30)]),
    ])
    const { ctx } = makeCtx()
    const res = await quote(ctx, NO_CODE)
    expect(res.error).toBeUndefined()
    expect(res.offers.map((o) => o.offer_code)).toEqual(["P"])
    expect(boxtalCalls).toHaveLength(0)
  })

  it("backends_enabled narrows the fan-out when several backends are ready", async () => {
    const dhlCalls: QuoteRequest[] = []
    BackendsTestAccess.set([
      fakeBackend("boxtal", [offer("UPSE-Standard", "UPS", "UPSE", 10)]),
      fakeBackend("dhl_express", [offer("P", "DHL Express", "DHL", 30)], dhlCalls),
    ])
    const { ctx, reads } = makeCtx()
    await ctx.db.insert("app_config", { key: "backends_enabled", value: ["boxtal"] })
    const res = await quote(ctx, INPUT)
    expect(res.offers.map((o) => o.offer_code)).toEqual(["UPSE-Standard"])
    expect(dhlCalls).toHaveLength(0)
    expect(reads.filter((r) => r === "app_config:backends_enabled")).toHaveLength(1)
  })
})
