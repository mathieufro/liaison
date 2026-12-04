// SPDX-License-Identifier: FSL-1.1-ALv2
//
// order_edit_swap_variant through a faked Shopify order-editing boundary that keeps the calculated
// order (its total follows the staged lines) and the stock of each variant (a commit applies the
// staged edit to it, restock as the mutation asks): every refusal, the price kept to the cent, the
// total check before commit, a partly fulfilled line, the swap record, the stock after a swap.
import { describe, expect, it } from "bun:test"
import type { ShopIo } from "../canonical"
import { ALL_VARIANTS, fakeShop, K1_DEMO, K1_LEGACY, K1_LIVE } from "../canonical.testutil"
import { memStoreClient } from "../lib/mem-store.testutil"
import { VARIANT_SWAPS_COLLECTION } from "../lib/variant-swaps"
import { summarizeOrderEditSwapVariant } from "../summarizers"
import { commitSwap, discountParts, planSwap, previewSwap } from "./order-edit-swap"

const ORDER = "gid://shopify/Order/4242"
const LINE = "gid://shopify/LineItem/77"

interface Scenario {
  cancelledAt?: string | null
  closed?: boolean
  /** The line's original quantity (default: current). */
  quantity?: number
  current?: number
  unfulfilled?: number
  originalUnitPrice?: string
  /** Every discount allocated to the line (default 39.00 on two units at 139.00: 239.00 kept). */
  allocations?: string[]
  /** Shopify's per-unit price after all discounts (rounded per unit). */
  keptPrice?: string
  orderTotal?: string
  newListPrice?: string
  /** The unit price Shopify reports after the discount (default: list - discount). */
  discountedTo?: string
  /** Forces the edited total Shopify reports (default: computed from the staged lines). */
  stagedTotal?: string
  beginErrors?: Array<{ field: string[]; message: string }>
  commitErrors?: Array<{ field: string[]; message: string }>
  lineVariant?: typeof K1_LEGACY
  /** Stock per variant id before the swap. */
  stock?: Record<string, { onHand: number; committed: number }>
}

const c = (s: string) => Math.round(Number(s) * 100)

function scenario(s: Scenario = {}) {
  const calls: Array<{ op: string; query: string; variables: Record<string, unknown> }> = []
  const lv = s.lineVariant ?? K1_LEGACY
  const current = s.current ?? 2
  const quantity = s.quantity ?? current
  const unfulfilled = s.unfulfilled ?? 2
  const original = s.originalUnitPrice ?? "139.00"
  const allocations = s.allocations ?? ["39.00"]
  const kept = s.keptPrice ?? "119.50"
  const orderTotal = s.orderTotal ?? "239.00"
  const stock = structuredClone(
    s.stock ?? {
      [lv.id]: { onHand: 0, committed: unfulfilled },
      [K1_LIVE.id]: { onHand: 5, committed: 0 },
    },
  )
  // The calculated order the edit builds.
  const added = new Map<string, { qty: number; listCents: number; discountCents: number }>()
  let removedFromOld = 0
  let restocked = false
  let nextLine = 1
  let lastQuery = ""
  const oldLineValue = (removed: number) =>
    removed === quantity && current === quantity
      ? c(original) * quantity - allocations.reduce((n, a) => n + c(a), 0)
      : c(kept) * removed
  const calcTotal = () =>
    s.stagedTotal ??
    (
      (c(orderTotal) -
        oldLineValue(removedFromOld) +
        [...added.values()].reduce((n, l) => n + (l.listCents - l.discountCents) * l.qty, 0)) /
      100
    ).toFixed(2)
  const money = (amount: string) => ({ presentmentMoney: { amount, currencyCode: "EUR" } })

  const shop = fakeShop(ALL_VARIANTS, (op, variables) => {
    calls.push({ op, query: lastQuery, variables })
    switch (op) {
      case "SwapOrder":
        return {
          order: {
            id: ORDER,
            name: "#4242",
            cancelledAt: s.cancelledAt ?? null,
            closed: s.closed ?? false,
            currentTotalPriceSet: money(orderTotal),
            lineItems: {
              nodes: [
                {
                  id: LINE,
                  name: "K1 keyboard",
                  sku: lv.sku,
                  quantity,
                  currentQuantity: current,
                  unfulfilledQuantity: unfulfilled,
                  variant: {
                    id: lv.id,
                    sku: lv.sku,
                    product: { id: `${lv.id}-p`, title: lv.title, status: lv.status },
                  },
                  originalUnitPriceSet: money(original),
                  discountAllocations: allocations.map((a) => ({ allocatedAmountSet: money(a) })),
                  discountedUnitPriceAfterAllDiscountsSet: money(kept),
                },
              ],
              pageInfo: { hasNextPage: false },
            },
          },
        }
      case "SwapBegin":
        return {
          orderEditBegin: {
            calculatedOrder: s.beginErrors
              ? null
              : {
                  id: "gid://shopify/CalculatedOrder/9",
                  lineItems: {
                    nodes: [{ id: "gid://shopify/CalculatedLineItem/77", quantity: current }],
                  },
                },
            userErrors: s.beginErrors ?? [],
          },
        }
      case "SwapAddVariant": {
        const id = `gid://shopify/CalculatedLineItem/new${nextLine++}`
        const listCents = c(s.newListPrice ?? "139.00")
        added.set(id, { qty: Number(variables.quantity), listCents, discountCents: 0 })
        return {
          orderEditAddVariant: {
            calculatedLineItem: { id, originalUnitPriceSet: money((listCents / 100).toFixed(2)) },
            userErrors: [],
          },
        }
      }
      case "SwapDiscount": {
        const d = variables.discount as { fixedValue: { amount: string } }
        const line = added.get(String(variables.lineItemId))
        if (!line) throw new Error("discount on an unknown line")
        line.discountCents = c(d.fixedValue.amount)
        return {
          orderEditAddLineItemDiscount: {
            calculatedLineItem: {
              discountedUnitPriceSet: money(
                s.discountedTo ?? ((line.listCents - line.discountCents) / 100).toFixed(2),
              ),
            },
            userErrors: [],
          },
        }
      }
      case "SwapSetQuantity": {
        removedFromOld = current - Number(variables.quantity)
        restocked = /restock:\s*true/.test(lastQuery)
        return {
          orderEditSetQuantity: {
            calculatedOrder: { totalPriceSet: money(calcTotal()) },
            userErrors: [],
          },
        }
      }
      case "SwapCommit": {
        if (!s.commitErrors) {
          // Shopify applies the edit to the stock: the removed units are released from the old
          // variant's committed count, and leave its on_hand unless they are restocked.
          const old = stock[lv.id] ?? { onHand: 0, committed: 0 }
          old.committed -= removedFromOld
          if (!restocked) old.onHand -= removedFromOld
          stock[lv.id] = old
          for (const l of added.values()) {
            const to = stock[K1_LIVE.id] ?? { onHand: 0, committed: 0 }
            to.committed += l.qty
            stock[K1_LIVE.id] = to
          }
        }
        return {
          orderEditCommit: {
            order: s.commitErrors ? null : { id: ORDER, name: "#4242" },
            userErrors: s.commitErrors ?? [],
          },
        }
      }
      default:
        return undefined
    }
  })
  const io: ShopIo = {
    query: <T>(query: string, variables: Record<string, unknown>) => {
      lastQuery = query
      return shop.io.query<T>(query, variables)
    },
    executeTool: shop.io.executeTool,
  }
  const records = memStoreClient()
  /** The product code's figures as stock_by_code sums them over its variants. */
  const codeStock = () => {
    const all = Object.values(stock)
    const onHand = all.reduce((n, v) => n + v.onHand, 0)
    const committed = all.reduce((n, v) => n + v.committed, 0)
    return { onHand, committed, available: onHand - committed }
  }
  return {
    io,
    calls,
    records,
    codeStock,
    added,
    ops: () => calls.map((x) => x.op).filter((op) => op.startsWith("Swap")),
  }
}

const PARAMS = { orderId: ORDER, lineItemId: LINE }
const noop = () => {}

describe("order_edit_swap_variant", () => {
  it("swaps the unfulfilled units onto the canonical variant at the kept price, then commits", async () => {
    const t = scenario()
    let sent = 0
    const out = await commitSwap(
      t.io,
      PARAMS,
      () => {
        sent++
      },
      t.records.store,
    )
    expect(out).toMatchObject({
      committed: true,
      quantity: 2,
      keptOnOldLine: 0,
      unitPrice: "119.50",
      movedTotal: "239.00",
      newVariantPrice: "139.00",
      discountPerUnit: "19.50",
      orderTotal: "239.00",
      totalAfter: "239.00",
    })
    expect(out.to.variantId).toBe(K1_LIVE.id)
    expect(t.ops()).toEqual([
      "SwapOrder",
      "SwapBegin",
      "SwapAddVariant",
      "SwapDiscount",
      "SwapSetQuantity",
      "SwapCommit",
    ])
    const add = t.calls.find((x) => x.op === "SwapAddVariant")
    expect(add?.variables).toMatchObject({ variantId: K1_LIVE.id, quantity: 2 })
    const disc = t.calls.find((x) => x.op === "SwapDiscount")
    expect(disc?.variables.discount).toMatchObject({
      fixedValue: { amount: "19.50", currencyCode: "EUR" },
    })
    const set = t.calls.find((x) => x.op === "SwapSetQuantity")
    expect(set?.variables).toMatchObject({
      lineItemId: "gid://shopify/CalculatedLineItem/77",
      quantity: 0,
    })
    const commit = t.calls.find((x) => x.op === "SwapCommit")
    expect(commit?.variables.id).toBe("gid://shopify/CalculatedOrder/9")
    expect(sent).toBe(1)
  })

  it("leaves the product code's stock as the shelf holds it: the old units are restocked", async () => {
    // The legacy variant holds no stock and the order's 2 units; the canonical one holds 5.
    const t = scenario()
    const before = t.codeStock()
    expect(before).toEqual({ onHand: 5, committed: 2, available: 3 })
    await commitSwap(t.io, PARAMS, noop, t.records.store)
    // Still 5 on the shelf, 2 of them for this order: nothing drained twice.
    expect(t.codeStock()).toEqual(before)
    const set = t.calls.find((x) => x.op === "SwapSetQuantity")
    expect(set?.query).toMatch(/restock:\s*true/)
  })

  it("records the swap in the app's own store before the commit, never on the order", async () => {
    const t = scenario()
    await commitSwap(t.io, PARAMS, noop, t.records.store)
    const docs = [...t.records.docs.entries()].filter(([k]) =>
      k.startsWith(`${VARIANT_SWAPS_COLLECTION}/`),
    )
    expect(docs).toHaveLength(1)
    expect(docs[0]?.[0]).toBe(`${VARIANT_SWAPS_COLLECTION}/4242:77:9`)
    expect(docs[0]?.[1].data).toMatchObject({
      orderId: "4242",
      lineItemId: "77",
      from: "2",
      fromSku: "K1-OLD",
      to: "1",
      toSku: "ACME-K1",
      qty: 2,
      keptOnOldLine: 0,
      state: "pending",
    })
    // No order attribute, tag or note is written: nothing a buyer could also write.
    expect(t.ops()).not.toContain("SwapMarker")
  })

  it("keeps the moved total to the cent when the order discount does not divide by the units", async () => {
    // 3 x 33.00 with 10.00 allocated: the customer pays 89.00, Shopify shows 29.67 per unit.
    const t = scenario({
      current: 3,
      unfulfilled: 3,
      originalUnitPrice: "33.00",
      allocations: ["10.00"],
      keptPrice: "29.67",
      orderTotal: "89.00",
      newListPrice: "33.00",
    })
    const out = await commitSwap(t.io, PARAMS, noop, t.records.store)
    expect(out.movedTotal).toBe("89.00")
    expect(out.totalAfter).toBe("89.00")
    // 10.00 of discount over 3 units: 2 units at 3.33, 1 at 3.34.
    expect([...t.added.values()].map((l) => [l.qty, l.discountCents])).toEqual([
      [2, 333],
      [1, 334],
    ])
  })

  it("splits a discount in whole cents", () => {
    expect(discountParts(1000, 3)).toEqual([
      { quantity: 2, discountCents: 333 },
      { quantity: 1, discountCents: 334 },
    ])
    expect(discountParts(3900, 2)).toEqual([{ quantity: 2, discountCents: 1950 }])
    expect(discountParts(0, 4)).toEqual([{ quantity: 4, discountCents: 0 }])
  })

  it("a partly fulfilled line keeps its shipped units and moves only the rest", async () => {
    const t = scenario({ current: 3, unfulfilled: 1 })
    const out = await commitSwap(t.io, PARAMS, noop, t.records.store)
    expect(out.quantity).toBe(1)
    expect(out.keptOnOldLine).toBe(2)
    expect(out.movedTotal).toBe("119.50")
    expect(t.calls.find((x) => x.op === "SwapAddVariant")?.variables.quantity).toBe(1)
    expect(t.calls.find((x) => x.op === "SwapSetQuantity")?.variables.quantity).toBe(2)
  })

  it("needs no discount when the new variant sells at the kept price", async () => {
    const t = scenario({ newListPrice: "119.50" })
    const out = await commitSwap(t.io, PARAMS, noop, t.records.store)
    expect(out.discountPerUnit).toBe("0.00")
    expect(t.ops()).not.toContain("SwapDiscount")
  })

  it("aborts (no record, no commit) when the edited total differs", async () => {
    const t = scenario({ stagedTotal: "240.20" })
    await expect(commitSwap(t.io, PARAMS, noop, t.records.store)).rejects.toMatchObject({
      code: "TOTAL_MISMATCH",
    })
    expect(t.records.docs.size).toBe(0)
    expect(t.ops()).not.toContain("SwapCommit")
  })

  it("aborts when the discounted price is not the kept one", async () => {
    const t = scenario({ discountedTo: "100.00" })
    await expect(commitSwap(t.io, PARAMS, noop, t.records.store)).rejects.toMatchObject({
      code: "PRICE_MATCH_FAILED",
    })
    expect(t.ops()).not.toContain("SwapCommit")
  })

  it("refuses when keeping the price would need a surcharge", async () => {
    const t = scenario({ newListPrice: "99.00" })
    await expect(commitSwap(t.io, PARAMS, noop, t.records.store)).rejects.toMatchObject({
      code: "PRICE_INCREASE_NEEDED",
    })
    expect(t.ops()).not.toContain("SwapCommit")
  })

  it("refuses a cancelled and a closed order before beginning an edit", async () => {
    const a = scenario({ cancelledAt: "2026-12-01T00:00:00Z" })
    await expect(commitSwap(a.io, PARAMS, noop, a.records.store)).rejects.toMatchObject({
      code: "ORDER_CANCELLED",
    })
    expect(a.ops()).toEqual(["SwapOrder"])
    const b = scenario({ closed: true })
    await expect(commitSwap(b.io, PARAMS, noop, b.records.store)).rejects.toMatchObject({
      code: "ORDER_CLOSED",
    })
  })

  it("refuses a line with nothing left to ship", async () => {
    const t = scenario({ current: 2, unfulfilled: 0 })
    await expect(commitSwap(t.io, PARAMS, noop, t.records.store)).rejects.toMatchObject({
      code: "NOTHING_TO_SWAP",
    })
  })

  it("surfaces Shopify's refusal to edit verbatim (a B2B order it cannot edit)", async () => {
    const message = "Order editing is not available for this order"
    const t = scenario({ beginErrors: [{ field: ["id"], message }] })
    const err = await commitSwap(t.io, PARAMS, noop, t.records.store).catch((e: unknown) => e)
    expect(err).toMatchObject({ code: "SHOPIFY_USER_ERROR" })
    expect((err as Error).message).toContain(message)
  })

  it("a refused commit drops the swap record and surfaces the refusal", async () => {
    const t = scenario({ commitErrors: [{ field: ["id"], message: "Order was changed" }] })
    await expect(commitSwap(t.io, PARAMS, noop, t.records.store)).rejects.toMatchObject({
      code: "SHOPIFY_USER_ERROR",
    })
    expect(t.records.docs.size).toBe(0)
  })

  it("refuses an explicit target that is not the canonical variant, and the same variant", async () => {
    const t = scenario({ lineVariant: K1_DEMO })
    // K1_DEMO -> K1_LEGACY: the legacy variant is not the one that sells K1.
    await expect(
      commitSwap(t.io, { ...PARAMS, variantId: K1_LEGACY.id }, noop, t.records.store),
    ).rejects.toMatchObject({ code: "NON_CANONICAL_VARIANT" })
    const same = scenario()
    await expect(
      commitSwap(same.io, { ...PARAMS, variantId: K1_LEGACY.id }, noop, same.records.store),
    ).rejects.toMatchObject({ code: "NON_CANONICAL_VARIANT" })
    const canon = scenario({ lineVariant: K1_LIVE })
    await expect(commitSwap(canon.io, PARAMS, noop, canon.records.store)).rejects.toMatchObject({
      code: "SAME_VARIANT",
    })
  })

  it("the preview stages in one edit session and never records or commits", async () => {
    const t = scenario()
    const out = await previewSwap(t.io, PARAMS)
    expect(out.totalAfter).toBe("239.00")
    expect(t.ops().filter((op) => op === "SwapBegin")).toHaveLength(1)
    expect(t.ops()).not.toContain("SwapCommit")
    expect(t.records.docs.size).toBe(0)
  })

  it("the stage-time plan reads only: no edit session", async () => {
    const t = scenario()
    const out = await planSwap(t.io, PARAMS)
    expect(out).toMatchObject({ quantity: 2, unitPrice: "119.50", movedTotal: "239.00" })
    expect(t.ops()).toEqual(["SwapOrder"])
  })

  it("refuses ids of the wrong kind", async () => {
    const t = scenario()
    await expect(
      previewSwap(t.io, { orderId: "gid://shopify/Product/1", lineItemId: LINE }),
    ).rejects.toMatchObject({ code: "BAD_PARAM" })
  })
})

describe("summarizeOrderEditSwapVariant", () => {
  it("shows the preview's figures on the approval card, and degrades to ids without it", async () => {
    const t = scenario()
    const preview = await previewSwap(t.io, PARAMS)
    const card = await summarizeOrderEditSwapVariant(PARAMS, undefined, {
      connectionIdentifier: "demo.myshopify.com",
      context: preview,
    })
    expect(card.title).toContain("#4242")
    const text = card.lines.join("\n")
    expect(text).toContain("K1-OLD")
    expect(text).toContain("ACME-K1")
    expect(text).toContain("119.50 EUR")
    expect(text).toContain("back in stock")
    const bare = await summarizeOrderEditSwapVariant(PARAMS, undefined, {
      connectionIdentifier: null,
      context: null,
    })
    expect(bare.lines[0]).toContain("canonical variant")
  })
})
