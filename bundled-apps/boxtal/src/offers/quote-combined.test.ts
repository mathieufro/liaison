// SPDX-License-Identifier: FSL-1.1-ALv2
//
// quote() with Boxtal and DHL Express both ready: the combined list (S29), the A12 hiding and
// what bypasses it, a turned-off DHL that hides nothing (edge 3), the internal one-backend
// re-quote (edge 6), quote_batch's seller and disclosure (edge 22), and the allowlist tool's
// structured entry written only when asked (A56).
import { afterEach, describe, expect, it } from "bun:test"
import { makeCtx } from "../backends/create-test-kit"
import { BackendsTestAccess } from "../backends/index"
import type {
  BackendId,
  CarrierBackend,
  CarrierOp,
  NeutralCarrierError,
  NeutralOffer,
  QuoteRequest,
} from "../backends/types"
import type { BoxtalToolCtx } from "../ctx"
import { quoteBatch } from "../quote-batch"
import { settingsCarrierAllowlistSet, settingsDhlGet } from "../settings"
import { quote } from "../shipment"
import type { MockDb } from "../test-db"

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

const DHL_DIRECT: NeutralOffer = {
  ...offer("P", "DHL Express", "DHL", 30),
  backend: "dhl_express",
  seller_label: "DHL Express direct",
}
const BOXTAL_OFFERS = [
  offer("DHLE-ExpressWorldwide", "DHL Express", "DHLE", 20),
  offer("UPSE-Standard", "UPS", "UPSE", 25),
]

class QuotaReached extends Error {}

function unused(name: string): never {
  throw new Error(`fake backend: ${name} not expected`)
}

function fake(
  id: BackendId,
  answer: () => NeutralOffer[],
  calls: QuoteRequest[] = [],
): CarrierBackend {
  return {
    id,
    sellerLabel: id === "boxtal" ? "Boxtal" : "DHL Express",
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
      return answer()
    },
    create: async () => unused("create"),
    getShipment: async () => unused("getShipment"),
    trackMany: async () => unused("trackMany"),
    listDocuments: async () => unused("listDocuments"),
    fetchDocument: async () => unused("fetchDocument"),
    cancel: async () => unused("cancel"),
    classifyError(err: unknown, op: CarrierOp): NeutralCarrierError | null {
      if (op !== "quote" || !(err instanceof QuotaReached)) return null
      return { kind: "quota", code: "carrier_quota", message: err.message }
    },
    carrierFamilyOf: () => null,
    labelFormats: () => ["A4"],
  }
}

function both(dhl: () => NeutralOffer[] = () => [DHL_DIRECT]) {
  const boxtalCalls: QuoteRequest[] = []
  const dhlCalls: QuoteRequest[] = []
  BackendsTestAccess.set([
    fake("boxtal", () => BOXTAL_OFFERS, boxtalCalls),
    fake("dhl_express", dhl, dhlCalls),
  ])
  return { boxtalCalls, dhlCalls }
}

/** The create kit's ctx with every app_config read recorded by key. */
function ctxWithReads(): { ctx: BoxtalToolCtx; db: MockDb; reads: string[] } {
  const { ctx, db } = makeCtx()
  const reads: string[] = []
  const findMany = db.findMany.bind(db)
  db.findMany = async (entity, opts) => {
    if (entity === "app_config") {
      const where = opts?.where as { key?: unknown } | undefined
      reads.push(String(where?.key ?? "*"))
    }
    return findMany(entity, opts)
  }
  return { ctx, db, reads }
}

const ENTRIES = "carrier_allowlist_entries"

describe("quote with Boxtal and DHL Express ready", () => {
  it("S29: one list, cheapest first, each offer with its seller; Boxtal's DHL hidden (A12)", async () => {
    both()
    const { ctx, reads } = ctxWithReads()
    const res = await quote(ctx, { draft_id: "doc-1" })
    expect(res.error).toBeUndefined()
    expect("backend_errors" in res).toBe(false)
    expect(res.offers.map((o) => [o.offer_code, o.backend, o.seller_label])).toEqual([
      ["UPSE-Standard", "boxtal", "via Boxtal"],
      ["P", "dhl_express", "DHL Express direct"],
    ])
    expect(reads.filter((k) => k === ENTRIES)).toHaveLength(1)
  })

  it("the re-enabled entry shows Boxtal's DHL, labelled as sold by Boxtal", async () => {
    both()
    const { ctx } = ctxWithReads()
    await ctx.db.insert("app_config", {
      key: ENTRIES,
      value: [{ backend: "boxtal", family: "dhl" }],
    })
    const res = await quote(ctx, { draft_id: "doc-1" })
    expect(res.offers.map((o) => [o.offer_code, o.seller_label])).toEqual([
      ["DHLE-ExpressWorldwide", "via Boxtal"],
      ["UPSE-Standard", "via Boxtal"],
      ["P", "DHL Express direct"],
    ])
  })

  it("a buy-time re-quote (ignore_allowlist) bypasses the hiding", async () => {
    both()
    const { ctx } = ctxWithReads()
    const res = await quote(ctx, { draft_id: "doc-1", ignore_allowlist: true })
    expect(res.offers.map((o) => o.offer_code)).toContain("DHLE-ExpressWorldwide")
  })

  it("edge 3: DHL turned off in backends_enabled -> no DHL offer, nothing hidden, no entries read", async () => {
    const { dhlCalls } = both()
    const { ctx, reads } = ctxWithReads()
    await ctx.db.insert("app_config", { key: "backends_enabled", value: ["boxtal"] })
    const res = await quote(ctx, { draft_id: "doc-1" })
    expect(dhlCalls).toHaveLength(0)
    // One backend priced: today's shape, Boxtal's DHL kept.
    expect(res.offers).toEqual(BOXTAL_OFFERS)
    expect(reads).not.toContain(ENTRIES)
  })

  it("edge 22: DHL over quota -> Boxtal's offers and the disclosure", async () => {
    both(() => {
      throw new QuotaReached("DHL Express: daily quota reached.")
    })
    const { ctx } = ctxWithReads()
    const res = await quote(ctx, { draft_id: "doc-1" })
    expect(res.error).toBeUndefined()
    expect(res.offers.map((o) => o.offer_code)).toEqual(["UPSE-Standard"])
    expect(res.backend_errors).toEqual([
      {
        backend: "dhl_express",
        code: "carrier_quota",
        message: "DHL Express: daily quota reached.",
      },
    ])
  })

  it("edge 6: a one-backend re-quote asks that backend only", async () => {
    const { boxtalCalls, dhlCalls } = both()
    const { ctx } = ctxWithReads()
    const res = await quote(ctx, { draft_id: "doc-1" }, { only_backend: "boxtal" })
    expect(dhlCalls).toHaveLength(0)
    expect(boxtalCalls).toHaveLength(1)
    expect(res.offers.map((o) => o.offer_code)).toEqual(["UPSE-Standard"])
  })

  it("quote_batch: the picked offer carries its seller, a failed backend is disclosed", async () => {
    both()
    const { ctx } = ctxWithReads()
    const res = await quoteBatch(ctx, { order_refs: ["doc-1"] })
    expect(res.rows[0]?.selected).toMatchObject({ offer_code: "UPSE-Standard", backend: "boxtal" })
    expect(res.rows[0] && "backend_errors" in res.rows[0]).toBe(false)

    both(() => {
      throw new QuotaReached("DHL Express: daily quota reached.")
    })
    const after = await quoteBatch(ctx, { order_refs: ["doc-1"] })
    expect(after.rows[0]?.selected?.offer_code).toBe("UPSE-Standard")
    expect(after.rows[0]?.backend_errors).toEqual([
      {
        backend: "dhl_express",
        code: "carrier_quota",
        message: "DHL Express: daily quota reached.",
      },
    ])
  })
})

describe("settings_carrier_allowlist_set and the A12 entry", () => {
  it("without reenable_boxtal_dhl: today's reads and writes, no entries touched", async () => {
    const { ctx, reads, db } = ctxWithReads()
    const res = await settingsCarrierAllowlistSet(ctx, { carriers: ["ups"] })
    expect(reads).toEqual([
      "carrier_allowlist",
      "carrier_allowlist",
      "exclude_pickup_point_services",
    ])
    expect(Object.keys(res)).toEqual(["ok", "allowed", "exclude_pickup_point_services"])
    expect(db.__all("app_config").some((r) => r.key === ENTRIES)).toBe(false)
  })

  it("with it: exactly the one entry, read back by settings_dhl_get", async () => {
    const { ctx, db } = ctxWithReads()
    const on = await settingsCarrierAllowlistSet(ctx, { reenable_boxtal_dhl: true })
    expect(on.reenable_boxtal_dhl).toBe(true)
    expect(
      db
        .__all("app_config")
        .filter((r) => r.key === ENTRIES)
        .map((r) => r.value),
    ).toEqual([[{ backend: "boxtal", family: "dhl" }]])
    expect((await settingsDhlGet(ctx)).show_boxtal_dhl).toBe(true)
    await settingsCarrierAllowlistSet(ctx, { reenable_boxtal_dhl: false })
    expect(
      db
        .__all("app_config")
        .filter((r) => r.key === ENTRIES)
        .map((r) => r.value),
    ).toEqual([[]])
    expect((await settingsDhlGet(ctx)).show_boxtal_dhl).toBe(false)
  })
})
