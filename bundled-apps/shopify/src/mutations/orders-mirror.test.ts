// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The sales channel contract: orders_mirror_external / _cancel through a faked Shopify boundary
// that keeps the orders it holds (so a second mirror finds the first).
import { describe, expect, it } from "bun:test"
import { ALL_VARIANTS, fakeShop, K1_DEMO, K1_LIVE } from "../canonical.testutil"
import { cancelExternalOrder, mappedLocation, mirrorExternalOrder } from "./orders-mirror"

interface HeldOrder {
  id: string
  name: string
  tags: string[]
  sourceName: string | null
  sourceIdentifier: string | null
  cancelledAt: string | null
}

function shop(held: HeldOrder[] = [], opts: { locationActive?: boolean } = {}) {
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
  return { io: fake.io, created, cancels, held }
}

const BASE = {
  channel: "amazon",
  externalOrderId: "402-1234567-7654321",
  lines: [{ code: "K1", qty: 2, unitPrice: "119.50", currency: "EUR" }],
  fulfilledBy: "merchant",
}
const noop = () => {}

describe("orders_mirror_external", () => {
  it("creates the order on the canonical variant, tagged, paid, stock decremented, no email", async () => {
    const t = shop()
    let sent = 0
    const out = await mirrorExternalOrder(t.io, BASE, null, () => {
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
    ])
    expect(call.order.lineItems).toEqual([
      {
        variantId: K1_LIVE.id,
        quantity: 2,
        priceSet: { shopMoney: { amount: "119.50", currencyCode: "EUR" } },
      },
    ])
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
    const first = await mirrorExternalOrder(t.io, BASE, null, noop)
    const again = await mirrorExternalOrder(t.io, BASE, null, noop)
    expect(again).toMatchObject({ created: false, orderId: first.orderId })
    expect(t.created).toHaveLength(1)
  })

  it("a SKU resolves to its code's canonical variant; a demo SKU is sold as itself", async () => {
    const t = shop()
    await mirrorExternalOrder(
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
      mirrorExternalOrder(
        t.io,
        { ...BASE, lines: [{ code: "HC", qty: 1, unitPrice: "1.00", currency: "EUR" }] },
        null,
        noop,
      ),
    ).rejects.toMatchObject({ code: "AMBIGUOUS_CODE" })
    await expect(
      mirrorExternalOrder(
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
    await mirrorExternalOrder(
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
    const err = await mirrorExternalOrder(
      t.io,
      { ...BASE, fulfilledBy: "marketplace" },
      "ebay=7",
      noop,
    ).catch((e: unknown) => e)
    expect(err).toMatchObject({ code: "NO_CHANNEL_LOCATION" })
    expect((err as Error).message).toContain("channelLocations")
    const inactive = shop([], { locationActive: false })
    await expect(
      mirrorExternalOrder(inactive.io, { ...BASE, fulfilledBy: "marketplace" }, "amazon=42", noop),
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
    await expect(mirrorExternalOrder(bySource.io, BASE, null, noop)).rejects.toMatchObject({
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
    await expect(mirrorExternalOrder(byId.io, BASE, null, noop)).rejects.toMatchObject({
      code: "CHANNEL_ALREADY_CONNECTED",
    })
    expect(bySource.created).toHaveLength(0)
    expect(byId.created).toHaveLength(0)
  })

  it("refuses malformed input", async () => {
    const t = shop()
    await expect(
      mirrorExternalOrder(t.io, { ...BASE, channel: "Amazon EU" }, null, noop),
    ).rejects.toMatchObject({
      code: "BAD_PARAM",
    })
    await expect(
      mirrorExternalOrder(t.io, { ...BASE, externalOrderId: 'x" OR tag:"y' }, null, noop),
    ).rejects.toMatchObject({ code: "BAD_PARAM" })
    await expect(
      mirrorExternalOrder(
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
      mirrorExternalOrder(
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
    const made = await mirrorExternalOrder(t.io, BASE, null, noop)
    const out = await cancelExternalOrder(t.io, BASE, noop)
    expect(out).toMatchObject({ cancelled: true, orderId: made.orderId })
    expect(t.cancels).toEqual([made.orderId])
    const again = await cancelExternalOrder(t.io, BASE, noop)
    expect(again).toMatchObject({ cancelled: false, alreadyCancelled: true })
    expect(t.cancels).toHaveLength(1)
  })

  it("refuses when no order mirrors it", async () => {
    const t = shop()
    await expect(cancelExternalOrder(t.io, BASE, noop)).rejects.toMatchObject({
      code: "NOT_MIRRORED",
    })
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
