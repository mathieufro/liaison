// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Orders on a non-canonical variant: the one-order check the webhook queues (and its event), and
// the paged read tool, through a faked GraphQL and kernel boundary.
import { describe, expect, it } from "bun:test"
import type { AppContext } from "@liaison/app-sdk"
import {
  ALL_VARIANTS,
  type FakeVariant,
  fakeShop,
  HC_OLD,
  K1_DEMO,
  K1_LEGACY,
  K1_LIVE,
} from "./canonical.testutil"
import { memStoreClient } from "./lib/mem-store.testutil"
import { checkOrderLines, clearNoncanonicalOrder, readNoncanonicalPage } from "./order-lines-check"

function line(id: number, v: FakeVariant, unfulfilled: number) {
  return {
    id: `gid://shopify/LineItem/${id}`,
    name: v.title,
    sku: v.sku,
    unfulfilledQuantity: unfulfilled,
    variant: {
      id: v.id,
      sku: v.sku,
      product: { id: `${v.id}-p`, title: v.title, status: v.status },
    },
  }
}

function order(id: number, lines: ReturnType<typeof line>[], extra: Record<string, unknown> = {}) {
  return {
    id: `gid://shopify/Order/${id}`,
    name: `#${id}`,
    cancelledAt: null,
    closed: false,
    lineItems: { nodes: lines, pageInfo: { hasNextPage: false } },
    ...extra,
  }
}

function emitter(store = memStoreClient().store) {
  const events: Array<{ entity: string; action: string; entityId?: string; data?: unknown }> = []
  const ctx: Pick<AppContext, "emit" | "store"> = {
    emit: async (e) => {
      events.push(e)
    },
    store,
  }
  return { ctx, events }
}

describe("checkOrderLines (the job the order webhooks queue)", () => {
  it("emits one event naming each legacy line, its canonical variant and the swap", async () => {
    const o = order(4242, [line(1, K1_LEGACY, 2), line(2, K1_LIVE, 1)])
    const { io } = fakeShop(ALL_VARIANTS, (op) =>
      op === "NoncanonicalOrder" ? { order: o } : undefined,
    )
    const { ctx, events } = emitter()
    const out = await checkOrderLines(io, ctx, "4242")
    expect(out.count).toBe(1)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      entity: "order",
      action: "noncanonical_lines",
      entityId: "4242",
    })
    expect(out.lines[0]).toMatchObject({
      lineItemId: "gid://shopify/LineItem/1",
      sku: "K1-OLD",
      unfulfilledQuantity: 2,
      code: "K1",
      canonical: { variantId: K1_LIVE.id, sku: "ACME-K1" },
      fix: {
        tool: "order_edit_swap_variant",
        params: { orderId: "gid://shopify/Order/4242", lineItemId: "gid://shopify/LineItem/1" },
      },
    })
    expect(out.summary).toContain("should be ACME-K1")
  })

  it("a clean order emits count 0 only when it was flagged (resolves the item), with no catalog scan", async () => {
    const legacy = order(10, [line(1, K1_LEGACY, 1)])
    const clean = order(10, [line(1, K1_LIVE, 1)])
    let current = legacy
    const { io, ops } = fakeShop(ALL_VARIANTS, (op) =>
      op === "NoncanonicalOrder" ? { order: current } : undefined,
    )
    const { ctx, events } = emitter()
    expect((await checkOrderLines(io, ctx, "10")).count).toBe(1)
    current = clean
    ops.length = 0
    expect((await checkOrderLines(io, ctx, "gid://shopify/Order/10")).count).toBe(0)
    expect(events[1]).toMatchObject({ entityId: "10", data: { count: 0 } })
    expect(ops).toEqual(["NoncanonicalOrder"])
    // Every later update of the clean order announces nothing.
    await checkOrderLines(io, ctx, "10")
    expect(events).toHaveLength(2)
  })

  it("an order never flagged emits nothing when it is clean", async () => {
    const o = order(15, [line(1, K1_LIVE, 1)])
    const { io } = fakeShop(ALL_VARIANTS, (op) =>
      op === "NoncanonicalOrder" ? { order: o } : undefined,
    )
    const { ctx, events } = emitter()
    expect((await checkOrderLines(io, ctx, "15")).count).toBe(0)
    expect(events).toEqual([])
  })

  it("an update that leaves nothing to ship resolves a flagged order with no Shopify read", async () => {
    const o = order(16, [line(1, K1_LEGACY, 1)])
    const { io, ops } = fakeShop(ALL_VARIANTS, (op) =>
      op === "NoncanonicalOrder" ? { order: o } : undefined,
    )
    const { ctx, events } = emitter()
    await checkOrderLines(io, ctx, "16")
    ops.length = 0
    await clearNoncanonicalOrder(ctx, "16", "#16")
    expect(events[1]).toMatchObject({ entityId: "16", data: { count: 0, name: "#16" } })
    expect(ops).toEqual([])
    await clearNoncanonicalOrder(ctx, "16", "#16")
    expect(events).toHaveLength(2)
  })

  it("never flags a demo (stock_exclude) unit, a shipped legacy line or a cancelled order", async () => {
    const demo = order(11, [line(1, K1_DEMO, 1), line(2, K1_LEGACY, 0)])
    const a = fakeShop(ALL_VARIANTS, (op) =>
      op === "NoncanonicalOrder" ? { order: demo } : undefined,
    )
    expect((await checkOrderLines(a.io, emitter().ctx, "11")).count).toBe(0)
    const cancelled = order(12, [line(1, K1_LEGACY, 1)], { cancelledAt: "2026-12-01T00:00:00Z" })
    const b = fakeShop(ALL_VARIANTS, (op) =>
      op === "NoncanonicalOrder" ? { order: cancelled } : undefined,
    )
    expect((await checkOrderLines(b.io, emitter().ctx, "12")).count).toBe(0)
  })

  it("an ambiguous code is reported with its candidates and no fix", async () => {
    const o = order(13, [line(1, HC_OLD, 1)])
    const { io } = fakeShop(ALL_VARIANTS, (op) =>
      op === "NoncanonicalOrder" ? { order: o } : undefined,
    )
    const out = await checkOrderLines(io, emitter().ctx, "13")
    expect(out.lines[0]?.canonical).toBeNull()
    expect(out.lines[0]?.candidates).toHaveLength(2)
    expect(out.lines[0]?.fix).toBeNull()
  })

  it("fails loud when the catalog cannot be read (the job is retried)", async () => {
    const o = order(14, [line(1, K1_LEGACY, 1)])
    const { io } = fakeShop(ALL_VARIANTS, (op) => {
      if (op === "NoncanonicalOrder") return { order: o }
      if (op === "CanonicalCatalog") return { productVariants: null }
      return undefined
    })
    const { ctx, events } = emitter()
    await expect(checkOrderLines(io, ctx, "14")).rejects.toMatchObject({ code: "INCOMPLETE_READ" })
    expect(events).toHaveLength(0)
  })
})

describe("orders_noncanonical_lines", () => {
  it("pages over open orders, lists only the flagged ones, one catalog scan per page", async () => {
    const orders = [
      order(1, [line(1, K1_LEGACY, 1)]),
      order(2, [line(2, K1_LIVE, 1)]),
      order(3, [line(3, K1_LEGACY, 4)]),
    ]
    const seen: Array<Record<string, unknown>> = []
    const { io, ops } = fakeShop(ALL_VARIANTS, (op, v) => {
      if (op !== "NoncanonicalOrders") return undefined
      seen.push(v)
      return { orders: { nodes: orders, pageInfo: { hasNextPage: true, endCursor: "c2" } } }
    })
    const page = await readNoncanonicalPage(io, { first: 3, after: "c1" })
    expect(seen[0]).toMatchObject({ first: 3, after: "c1" })
    expect(page.scanned).toBe(3)
    expect(page.orders.map((o) => o.name)).toEqual(["#1", "#3"])
    expect(page.pageInfo).toEqual({ hasNextPage: true, endCursor: "c2" })
    expect(ops.filter((o) => o === "CanonicalCatalogCount")).toHaveLength(1)
  })

  it("refuses a bad page size and fails loud on a malformed answer", async () => {
    const { io } = fakeShop(ALL_VARIANTS, (op) =>
      op === "NoncanonicalOrders" ? { orders: null } : undefined,
    )
    await expect(readNoncanonicalPage(io, { first: 80 })).rejects.toMatchObject({
      code: "BAD_PARAM",
    })
    await expect(readNoncanonicalPage(io, {})).rejects.toMatchObject({ code: "INCOMPLETE_READ" })
  })

  it("fails loud on an order with more lines than one read holds", async () => {
    const big = {
      ...order(5, [line(1, K1_LEGACY, 1)]),
      lineItems: { nodes: [], pageInfo: { hasNextPage: true } },
    }
    const { io } = fakeShop(ALL_VARIANTS, (op) =>
      op === "NoncanonicalOrders"
        ? { orders: { nodes: [big], pageInfo: { hasNextPage: false, endCursor: null } } }
        : undefined,
    )
    await expect(readNoncanonicalPage(io, {})).rejects.toMatchObject({ code: "INCOMPLETE_READ" })
  })
})
