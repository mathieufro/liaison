// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The sales channel contract: orders_mirror_external / _cancel through a faked Shopify boundary
// that keeps the orders it holds (so a second mirror finds the first).
import { describe, expect, it } from "bun:test"
import type { StoreDocument } from "@liaison/app-sdk"
import type { ShopIo } from "../canonical"
import { ALL_VARIANTS, fakeShop, K1_DEMO, K1_LIVE } from "../canonical.testutil"
import {
  cancelExternalOrder,
  MIRROR_CLAIM_STALE_MS,
  MIRROR_CLAIMS_COLLECTION,
  type MirrorClaimStore,
  mappedLocation,
  mirrorExternalOrder,
} from "./orders-mirror"

interface HeldOrder {
  id: string
  name: string
  tags: string[]
  sourceName: string | null
  sourceIdentifier: string | null
  cancelledAt: string | null
}

function shop(
  held: HeldOrder[] = [],
  opts: { locationActive?: boolean; shopCurrency?: string; onCreate?: () => Promise<void> } = {},
) {
  const created: Array<Record<string, unknown>> = []
  const cancels: string[] = []
  let next = 500
  const fake = fakeShop(ALL_VARIANTS, (op, v) => {
    if (op === "MirrorFind") {
      const q = String(v.query)
      const tagTerms = [...q.matchAll(/tag:"([^"]+)"/g)].map((m) => m[1] ?? "")
      const source = /source_name:"([^"]+)"/.exec(q)?.[1]
      const nodes = held.filter((o) => {
        if (tagTerms.length > 0) return tagTerms.every((t) => o.tags.includes(t))
        if (source) return o.sourceName === source
        const text = /^"(.+)"$/.exec(q)?.[1] ?? ""
        return (
          o.name.includes(text) ||
          o.sourceIdentifier === text ||
          o.tags.some((t) => t.includes(text))
        )
      })
      return { orders: { nodes } }
    }
    if (op === "MirrorShop") return { shop: { currencyCode: opts.shopCurrency ?? "EUR" } }
    if (op === "MirrorLocation") {
      return v.id === "gid://shopify/Location/42"
        ? {
            location: {
              id: v.id,
              name: "Marketplace warehouse",
              isActive: opts.locationActive ?? true,
            },
          }
        : { location: null }
    }
    if (op === "MirrorCreate") {
      const order = v.order as Record<string, unknown>
      created.push(v)
      const o: HeldOrder = {
        id: `gid://shopify/Order/${next++}`,
        name: `#${next}`,
        tags: order.tags as string[],
        sourceName: null,
        sourceIdentifier: null,
        cancelledAt: null,
      }
      held.push(o)
      return { orderCreate: { order: { id: o.id, name: o.name }, userErrors: [] } }
    }
    if (op === "MirrorCancel") {
      cancels.push(String(v.orderId))
      const o = held.find((h) => h.id === v.orderId)
      if (o) o.cancelledAt = "2026-12-04T00:00:00Z"
      return { orderCancel: { job: { id: "gid://shopify/Job/1" }, orderCancelUserErrors: [] } }
    }
    return undefined
  })
  const io: ShopIo = {
    ...fake.io,
    query: async <T>(q: string, v: Record<string, unknown>): Promise<T> => {
      const out = await fake.io.query<T>(q, v)
      // Something that happens while Shopify is still answering the create.
      if (opts.onCreate && q.includes("MirrorCreate")) await opts.onCreate()
      return out
    },
  }
  return { io, created, cancels, held }
}

const BASE = {
  channel: "amazon",
  externalOrderId: "402-1234567-7654321",
  lines: [{ code: "K1", qty: 2, unitPrice: "119.50", currency: "EUR" }],
  fulfilledBy: "merchant",
  taxesIncluded: true,
}
const noop = () => {}

/**
 * The app store's claim semantics (data-store/service.ts): ifVersion 0 = must not exist yet,
 * otherwise the version last read; a mismatch rejects with version_conflict. Every call yields
 * first, so two concurrent mirrors interleave at each await like two real runs.
 */
function memStore() {
  const docs = new Map<string, StoreDocument<Record<string, unknown>>>()
  const tick = () => new Promise<void>((r) => setTimeout(r, 0))
  const conflict = () => Object.assign(new Error("version_conflict"), { code: "version_conflict" })
  const key = (c: string, id: string) => `${c}/${id}`
  const store: MirrorClaimStore = {
    async get<T>(c: string, id: string) {
      await tick()
      return (docs.get(key(c, id)) ?? null) as StoreDocument<T> | null
    },
    async set<T>(c: string, id: string, data: T, opts?: { ifVersion?: number }) {
      await tick()
      const cur = docs.get(key(c, id))
      if (opts?.ifVersion !== undefined && (cur?.version ?? 0) !== opts.ifVersion) throw conflict()
      const doc = {
        id,
        data: data as Record<string, unknown>,
        version: (cur?.version ?? 0) + 1,
        updatedAt: "2026-12-04T00:00:00Z",
      }
      docs.set(key(c, id), doc)
      return doc as StoreDocument<T>
    },
    async delete(c: string, id: string, opts?: { ifVersion?: number }) {
      await tick()
      const cur = docs.get(key(c, id))
      if (opts?.ifVersion !== undefined && (cur?.version ?? 0) !== opts.ifVersion) throw conflict()
      return { deleted: docs.delete(key(c, id)) }
    },
  }
  return { store, docs }
}

function mirror(
  io: Parameters<typeof mirrorExternalOrder>[0],
  params: Record<string, unknown>,
  locations: unknown,
  onSent: () => void,
  claims: MirrorClaimStore = memStore().store,
  now?: () => number,
) {
  return mirrorExternalOrder(io, params, locations, onSent, claims, now)
}

describe("orders_mirror_external", () => {
  it("creates the order on the canonical variant, tagged, paid, stock decremented, no email", async () => {
    const t = shop()
    let sent = 0
    const out = await mirror(t.io, BASE, null, () => {
      sent++
    })
    expect(out).toMatchObject({
      created: true,
      channel: "amazon",
      externalOrderId: BASE.externalOrderId,
    })
    expect(out.lines?.[0]).toMatchObject({ variantId: K1_LIVE.id, sku: "ACME-K1", qty: 2 })
    const call = t.created[0] as {
      order: Record<string, unknown>
      options: Record<string, unknown>
    }
    expect(call.order.tags).toEqual([
      "liaison-mirror",
      "channel:amazon",
      `external:${BASE.externalOrderId}`,
      "fulfilled-by:merchant",
    ])
    expect(call.order.lineItems).toEqual([
      {
        variantId: K1_LIVE.id,
        quantity: 2,
        priceSet: { shopMoney: { amount: "119.50", currencyCode: "EUR" } },
      },
    ])
    expect(call.order).toMatchObject({ currency: "EUR", taxesIncluded: true })
    expect(call.order).not.toHaveProperty("presentmentCurrency")
    expect(call.order).not.toHaveProperty("fulfillment")
    expect(call.options).toEqual({
      inventoryBehaviour: "DECREMENT_IGNORING_POLICY",
      sendReceipt: false,
      sendFulfillmentReceipt: false,
    })
    expect(sent).toBe(1)
  })

  it("is idempotent: the same channel order mirrored again answers the first one", async () => {
    const t = shop()
    const first = await mirror(t.io, BASE, null, noop)
    const again = await mirror(t.io, BASE, null, noop)
    expect(again).toMatchObject({ created: false, orderId: first.orderId })
    expect(t.created).toHaveLength(1)
  })

  it("a SKU resolves to its code's canonical variant; a demo SKU is sold as itself", async () => {
    const t = shop()
    await mirror(
      t.io,
      {
        ...BASE,
        lines: [
          { sku: "K1-OLD", qty: 1, unitPrice: "600.00", currency: "EUR" },
          { sku: "K1-DEMO", qty: 1, unitPrice: "400.00", currency: "EUR" },
        ],
      },
      null,
      noop,
    )
    const lines = (t.created[0] as { order: { lineItems: Array<{ variantId: string }> } }).order
      .lineItems
    expect(lines.map((l) => l.variantId)).toEqual([K1_LIVE.id, K1_DEMO.id])
  })

  it("refuses an ambiguous or unknown code before creating anything", async () => {
    const t = shop()
    await expect(
      mirror(
        t.io,
        { ...BASE, lines: [{ code: "HC", qty: 1, unitPrice: "1.00", currency: "EUR" }] },
        null,
        noop,
      ),
    ).rejects.toMatchObject({ code: "AMBIGUOUS_CODE" })
    await expect(
      mirror(
        t.io,
        { ...BASE, lines: [{ code: "ZZ", qty: 1, unitPrice: "1.00", currency: "EUR" }] },
        null,
        noop,
      ),
    ).rejects.toMatchObject({ code: "UNKNOWN_CODE" })
    expect(t.created).toHaveLength(0)
  })

  it("a marketplace-fulfilled order is taken from the channel's mapped location", async () => {
    const t = shop()
    await mirror(
      t.io,
      { ...BASE, fulfilledBy: "marketplace" },
      "amazon=gid://shopify/Location/42",
      noop,
    )
    const order = (t.created[0] as { order: Record<string, unknown> }).order
    expect(order.fulfillment).toEqual({
      locationId: "gid://shopify/Location/42",
      notifyCustomer: false,
    })
  })

  it("refuses a marketplace-fulfilled order when the channel has no (active) location, with the fix", async () => {
    const t = shop()
    const err = await mirror(t.io, { ...BASE, fulfilledBy: "marketplace" }, "ebay=7", noop).catch(
      (e: unknown) => e,
    )
    expect(err).toMatchObject({ code: "NO_CHANNEL_LOCATION" })
    expect((err as Error).message).toContain("channelLocations")
    const inactive = shop([], { locationActive: false })
    await expect(
      mirror(inactive.io, { ...BASE, fulfilledBy: "marketplace" }, "amazon=42", noop),
    ).rejects.toMatchObject({ code: "NO_CHANNEL_LOCATION" })
    expect(t.created).toHaveLength(0)
  })

  it("refuses when another connector already brings the channel's orders in", async () => {
    const bySource = shop([
      {
        id: "gid://shopify/Order/1",
        name: "#1",
        tags: [],
        sourceName: "amazon",
        sourceIdentifier: null,
        cancelledAt: null,
      },
    ])
    await expect(mirror(bySource.io, BASE, null, noop)).rejects.toMatchObject({
      code: "CHANNEL_ALREADY_CONNECTED",
    })
    const byId = shop([
      {
        id: "gid://shopify/Order/2",
        name: "#2",
        tags: [],
        sourceName: "web",
        sourceIdentifier: BASE.externalOrderId,
        cancelledAt: null,
      },
    ])
    await expect(mirror(byId.io, BASE, null, noop)).rejects.toMatchObject({
      code: "CHANNEL_ALREADY_CONNECTED",
    })
    expect(bySource.created).toHaveLength(0)
    expect(byId.created).toHaveLength(0)
  })

  it("refuses malformed input", async () => {
    const t = shop()
    await expect(mirror(t.io, { ...BASE, channel: "Amazon EU" }, null, noop)).rejects.toMatchObject(
      {
        code: "BAD_PARAM",
      },
    )
    await expect(
      mirror(t.io, { ...BASE, externalOrderId: 'x" OR tag:"y' }, null, noop),
    ).rejects.toMatchObject({ code: "BAD_PARAM" })
    await expect(
      mirror(
        t.io,
        {
          ...BASE,
          lines: [{ code: "K1", sku: "ACME-K1", qty: 1, unitPrice: "1.00", currency: "EUR" }],
        },
        null,
        noop,
      ),
    ).rejects.toMatchObject({ code: "BAD_PARAM" })
    await expect(
      mirror(
        t.io,
        {
          ...BASE,
          lines: [
            { code: "K1", qty: 1, unitPrice: "1.00", currency: "EUR" },
            { code: "K1", qty: 1, unitPrice: "1.00", currency: "USD" },
          ],
        },
        null,
        noop,
      ),
    ).rejects.toMatchObject({ code: "BAD_PARAM" })
  })
})

describe("orders_mirror_external_cancel", () => {
  it("cancels the mirrored order with restock, and is idempotent", async () => {
    const t = shop()
    const { store } = memStore()
    const made = await mirror(t.io, BASE, null, noop, store)
    const out = await cancelExternalOrder(t.io, BASE, noop, store)
    expect(out).toMatchObject({ cancelled: true, orderId: made.orderId })
    expect(t.cancels).toEqual([made.orderId])
    const again = await cancelExternalOrder(t.io, BASE, noop, store)
    expect(again).toMatchObject({ cancelled: false, alreadyCancelled: true })
    expect(t.cancels).toHaveLength(1)
  })

  it("refuses when no order mirrors it, and a later mirror of it makes no order", async () => {
    const t = shop()
    const { store } = memStore()
    await expect(cancelExternalOrder(t.io, BASE, noop, store)).rejects.toMatchObject({
      code: "NOT_MIRRORED",
    })
    await expect(mirror(t.io, BASE, null, noop, store)).rejects.toMatchObject({
      code: "CANCELLED_ON_CHANNEL",
    })
    expect(t.created).toHaveLength(0)
  })

  it("under search lag, cancels the order the claim recorded", async () => {
    const t = shop()
    const { store } = memStore()
    const made = await mirror(t.io, BASE, null, noop, store)
    const searchable = [...t.held]
    t.held.length = 0 // Shopify's search does not show the new order yet
    const out = await cancelExternalOrder(t.io, BASE, noop, store)
    expect(out).toMatchObject({ cancelled: true, orderId: made.orderId })
    expect(t.cancels).toEqual([made.orderId])
    t.held.push(...searchable)
  })

  it("a cancel while the mirror is being created is retryable and the order is cancelled once made", async () => {
    const { store } = memStore()
    let cancelErr: unknown = null
    const t: ReturnType<typeof shop> = shop([], {
      // The channel cancels while the create is in flight, before Shopify's search shows it.
      onCreate: async () => {
        const searchable = t.held.splice(0)
        cancelErr = await cancelExternalOrder(t.io, BASE, noop, store).catch((e: unknown) => e)
        t.held.push(...searchable)
      },
    })
    const out = await mirror(t.io, BASE, null, noop, store)
    expect(cancelErr).toMatchObject({ code: "MIRROR_IN_PROGRESS", retryable: true })
    expect(out).toMatchObject({ created: true, cancelled: true })
    expect(t.cancels).toEqual([out.orderId])
    // The channel's retry confirms it.
    const retry = await cancelExternalOrder(t.io, BASE, noop, store)
    expect(retry).toMatchObject({ alreadyCancelled: true, orderId: out.orderId })
  })

  it("a cancel recorded right after the claim makes no order at all", async () => {
    const base = memStore()
    const t = shop()
    const store: MirrorClaimStore = {
      ...base.store,
      async set<T>(c: string, id: string, data: T, opts?: { ifVersion?: number }) {
        const doc = await base.store.set(c, id, data, opts)
        if ((data as { state?: string }).state === "claimed") {
          await cancelExternalOrder(t.io, BASE, noop, base.store).catch(() => undefined)
        }
        return doc
      },
    }
    await expect(mirror(t.io, BASE, null, noop, store)).rejects.toMatchObject({
      code: "CANCELLED_ON_CHANNEL",
    })
    expect(t.created).toHaveLength(0)
  })
})

describe("orders_mirror_external money", () => {
  const GBP = {
    ...BASE,
    lines: [
      {
        code: "K1",
        qty: 1,
        unitPrice: "120.00",
        currency: "GBP",
        taxLines: [{ title: "VAT", rate: 0.2, amount: "20.00" }],
      },
    ],
  }

  it("refuses a line in another currency than the shop's with no shop price and no rate", async () => {
    const t = shop([], { shopCurrency: "EUR" })
    await expect(mirror(t.io, GBP, null, noop)).rejects.toMatchObject({
      code: "CURRENCY_RATE_NEEDED",
    })
    expect(t.created).toHaveLength(0)
  })

  it("records shop and presentment money at the channel's rate, with its tax as reported", async () => {
    const t = shop([], { shopCurrency: "EUR" })
    await mirror(t.io, { ...GBP, exchangeRate: 1.17 }, null, noop)
    const order = (t.created[0] as { order: Record<string, unknown> }).order
    expect(order).toMatchObject({
      currency: "EUR",
      presentmentCurrency: "GBP",
      taxesIncluded: true,
    })
    expect(order.lineItems).toEqual([
      {
        variantId: K1_LIVE.id,
        quantity: 1,
        priceSet: {
          shopMoney: { amount: "140.40", currencyCode: "EUR" },
          presentmentMoney: { amount: "120.00", currencyCode: "GBP" },
        },
        taxLines: [
          {
            title: "VAT",
            rate: 0.2,
            priceSet: {
              shopMoney: { amount: "23.40", currencyCode: "EUR" },
              presentmentMoney: { amount: "20.00", currencyCode: "GBP" },
            },
          },
        ],
      },
    ])
  })

  it("takes a line's own shop-currency price over the rate", async () => {
    const t = shop([], { shopCurrency: "EUR" })
    const lines = [{ ...GBP.lines[0], shopUnitPrice: "141.00" }]
    await mirror(t.io, { ...GBP, lines }, null, noop)
    const order = (t.created[0] as { order: { lineItems: Array<Record<string, unknown>> } }).order
    expect(order.lineItems[0]?.priceSet).toEqual({
      shopMoney: { amount: "141.00", currencyCode: "EUR" },
      presentmentMoney: { amount: "120.00", currencyCode: "GBP" },
    })
  })

  it("requires the channel to say whether its prices include tax", async () => {
    const t = shop()
    const { taxesIncluded: _omitted, ...noBasis } = BASE
    await expect(mirror(t.io, noBasis, null, noop)).rejects.toMatchObject({ code: "BAD_PARAM" })
  })
})

describe("mappedLocation", () => {
  it("reads channel=location pairs, numeric or gid", () => {
    expect(mappedLocation("amazon=42, ebay=gid://shopify/Location/7", "ebay")).toBe(
      "gid://shopify/Location/7",
    )
    expect(mappedLocation("Amazon = 42", "amazon")).toBe("gid://shopify/Location/42")
    expect(mappedLocation("amazon=warehouse", "amazon")).toBeNull()
    expect(mappedLocation(null, "amazon")).toBeNull()
  })
})

describe("orders_mirror_external concurrency", () => {
  it("two concurrent calls for the same channel order create exactly one Shopify order", async () => {
    const t = shop()
    const { store } = memStore()
    const results = await Promise.allSettled([
      mirror(t.io, BASE, null, noop, store),
      mirror(t.io, BASE, null, noop, store),
    ])
    expect(t.created).toHaveLength(1)
    const made = results.filter((r) => r.status === "fulfilled")
    expect(made.length).toBeGreaterThan(0)
    const ids = new Set(
      made.map((r) => (r as PromiseFulfilledResult<{ orderId: string }>).value.orderId),
    )
    expect(ids.size).toBe(1)
    for (const r of results) {
      if (r.status === "rejected") {
        expect(r.reason).toMatchObject({ code: "MIRROR_IN_PROGRESS", retryable: true })
      }
    }
    // The caller's retry answers the order the winner made, without a second create.
    const retry = await mirror(t.io, BASE, null, noop, store)
    expect(retry).toMatchObject({
      created: false,
      orderId: [...ids][0],
    })
    expect(t.created).toHaveLength(1)
  })

  it("ten concurrent calls still create one order", async () => {
    const t = shop()
    const { store } = memStore()
    await Promise.allSettled(
      Array.from({ length: 10 }, () => mirror(t.io, BASE, null, noop, store)),
    )
    expect(t.created).toHaveLength(1)
  })

  it("the recorded claim answers the order even when Shopify's search does not show it yet", async () => {
    const t = shop()
    const { store } = memStore()
    const first = await mirror(t.io, BASE, null, noop, store)
    t.held.length = 0 // search lags behind the create
    const again = await mirror(t.io, BASE, null, noop, store)
    expect(again).toMatchObject({ created: false, orderId: first.orderId })
    expect(t.created).toHaveLength(1)
  })

  it("a fresh claim of a call that is still running refuses with a retry; a stale one is taken over after Shopify is re-checked", async () => {
    const t = shop()
    const { store, docs } = memStore()
    const t0 = Date.parse("2026-12-04T10:00:00Z")
    docs.set(`${MIRROR_CLAIMS_COLLECTION}/amazon:${BASE.externalOrderId}`, {
      id: `amazon:${BASE.externalOrderId}`,
      data: { state: "claimed", claimedAt: new Date(t0).toISOString() },
      version: 1,
      updatedAt: "2026-12-04T10:00:00Z",
    })
    await expect(mirror(t.io, BASE, null, noop, store, () => t0 + 60_000)).rejects.toMatchObject({
      code: "MIRROR_IN_PROGRESS",
    })
    expect(t.created).toHaveLength(0)
    const later = () => t0 + MIRROR_CLAIM_STALE_MS + 1
    const out = await mirror(t.io, BASE, null, noop, store, later)
    expect(out.created).toBe(true)
    expect(t.created).toHaveLength(1)
  })

  it("a crashed call whose order did land is recovered by tag, never created twice", async () => {
    const t = shop([
      {
        id: "gid://shopify/Order/77",
        name: "#77",
        tags: ["liaison-mirror", "channel:amazon", `external:${BASE.externalOrderId}`],
        sourceName: null,
        sourceIdentifier: null,
        cancelledAt: null,
      },
    ])
    const { store, docs } = memStore()
    docs.set(`${MIRROR_CLAIMS_COLLECTION}/amazon:${BASE.externalOrderId}`, {
      id: `amazon:${BASE.externalOrderId}`,
      data: { state: "claimed", claimedAt: "2026-12-01T00:00:00Z" },
      version: 1,
      updatedAt: "2026-12-01T00:00:00Z",
    })
    const out = await mirror(t.io, BASE, null, noop, store)
    expect(out).toMatchObject({ created: false, orderId: "gid://shopify/Order/77" })
    expect(t.created).toHaveLength(0)
  })

  it("a create Shopify refuses releases the claim so a corrected call can mirror at once", async () => {
    const { store, docs } = memStore()
    let refuse = true
    const t = shop()
    const io = {
      ...t.io,
      query: async <T>(q: string, v: Record<string, unknown>): Promise<T> => {
        if (refuse && q.includes("MirrorCreate")) {
          refuse = false
          return {
            orderCreate: { order: null, userErrors: [{ field: ["order"], message: "bad" }] },
          } as T
        }
        return t.io.query<T>(q, v)
      },
    }
    await expect(mirror(io, BASE, null, noop, store)).rejects.toMatchObject({
      code: "SHOPIFY_USER_ERROR",
    })
    expect(docs.size).toBe(0)
    const out = await mirror(io, BASE, null, noop, store)
    expect(out.created).toBe(true)
  })
})
