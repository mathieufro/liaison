// SPDX-License-Identifier: FSL-1.1-ALv2
//
// order_edit_swap_variant through a faked Shopify order-editing boundary: every refusal, the
// price match, the total check before commit, a partly fulfilled line, the marker, the dry run.
import { describe, expect, it } from "bun:test"
import { ALL_VARIANTS, fakeShop, K1_DEMO, K1_LEGACY, K1_LIVE } from "../canonical.testutil"
import { summarizeOrderEditSwapVariant } from "../summarizers"
import { commitSwap, parseSwapMarker, previewSwap, SWAP_MARKER_KEY } from "./order-edit-swap"

const ORDER = "gid://shopify/Order/4242"
const LINE = "gid://shopify/LineItem/77"

interface Scenario {
  cancelledAt?: string | null
  closed?: boolean
  current?: number
  unfulfilled?: number
  keptPrice?: string
  orderTotal?: string
  newListPrice?: string
  /** The unit price Shopify reports after the discount (default: list - discount). */
  discountedTo?: string
  /** The edited total Shopify reports (default: the order total). */
  stagedTotal?: string
  beginErrors?: Array<{ field: string[]; message: string }>
  commitErrors?: Array<{ field: string[]; message: string }>
  attributes?: Array<{ key: string; value: string }>
  lineVariant?: typeof K1_LEGACY
}

function scenario(s: Scenario = {}) {
  const calls: Array<{ op: string; variables: Record<string, unknown> }> = []
  const lv = s.lineVariant ?? K1_LEGACY
  const shop = fakeShop(ALL_VARIANTS, (op, variables) => {
    calls.push({ op, variables })
    switch (op) {
      case "SwapOrder":
        return {
          order: {
            id: ORDER,
            name: "#4242",
            cancelledAt: s.cancelledAt ?? null,
            closed: s.closed ?? false,
            currentTotalPriceSet: {
              presentmentMoney: { amount: s.orderTotal ?? "239.00", currencyCode: "EUR" },
            },
            customAttributes: s.attributes ?? [{ key: "VAT number", value: "FR123" }],
            lineItems: {
              nodes: [
                {
                  id: LINE,
                  name: "K1 keyboard",
                  sku: lv.sku,
                  currentQuantity: s.current ?? 2,
                  unfulfilledQuantity: s.unfulfilled ?? 2,
                  variant: {
                    id: lv.id,
                    sku: lv.sku,
                    product: { id: `${lv.id}-p`, title: lv.title, status: lv.status },
                  },
                  discountedUnitPriceAfterAllDiscountsSet: {
                    presentmentMoney: { amount: s.keptPrice ?? "119.50", currencyCode: "EUR" },
                  },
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
                    nodes: [{ id: "gid://shopify/CalculatedLineItem/77", quantity: 2 }],
                  },
                },
            userErrors: s.beginErrors ?? [],
          },
        }
      case "SwapAddVariant":
        return {
          orderEditAddVariant: {
            calculatedLineItem: {
              id: "gid://shopify/CalculatedLineItem/new1",
              originalUnitPriceSet: {
                presentmentMoney: { amount: s.newListPrice ?? "139.00", currencyCode: "EUR" },
              },
            },
            userErrors: [],
          },
        }
      case "SwapDiscount": {
        const d = variables.discount as { fixedValue: { amount: string } }
        const list = Number(s.newListPrice ?? "139.00")
        return {
          orderEditAddLineItemDiscount: {
            calculatedLineItem: {
              discountedUnitPriceSet: {
                presentmentMoney: {
                  amount: s.discountedTo ?? (list - Number(d.fixedValue.amount)).toFixed(2),
                  currencyCode: "EUR",
                },
              },
            },
            userErrors: [],
          },
        }
      }
      case "SwapSetQuantity":
        return {
          orderEditSetQuantity: {
            calculatedOrder: {
              totalPriceSet: {
                presentmentMoney: {
                  amount: s.stagedTotal ?? s.orderTotal ?? "239.00",
                  currencyCode: "EUR",
                },
              },
            },
            userErrors: [],
          },
        }
      case "SwapMarker":
        return { orderUpdate: { order: { id: ORDER }, userErrors: [] } }
      case "SwapCommit":
        return {
          orderEditCommit: {
            order: s.commitErrors ? null : { id: ORDER, name: "#4242" },
            userErrors: s.commitErrors ?? [],
          },
        }
      default:
        return undefined
    }
  })
  return {
    io: shop.io,
    calls,
    ops: () => calls.map((c) => c.op).filter((op) => op.startsWith("Swap")),
  }
}

const PARAMS = { orderId: ORDER, lineItemId: LINE }

/** The custom attributes a SwapMarker call wrote. */
function attrsOf(call: { variables: Record<string, unknown> } | undefined) {
  if (!call) throw new Error("no SwapMarker call")
  return (call.variables.input as { customAttributes: Array<{ key: string; value: string }> })
    .customAttributes
}
const noop = () => {}

describe("order_edit_swap_variant", () => {
  it("swaps the unfulfilled units onto the canonical variant at the kept price, then commits", async () => {
    const t = scenario()
    let sent = 0
    const out = await commitSwap(t.io, PARAMS, () => {
      sent++
    })
    expect(out).toMatchObject({
      committed: true,
      quantity: 2,
      keptOnOldLine: 0,
      unitPrice: "119.50",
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
      "SwapMarker",
      "SwapCommit",
    ])
    const add = t.calls.find((c) => c.op === "SwapAddVariant")
    expect(add?.variables).toMatchObject({ variantId: K1_LIVE.id, quantity: 2 })
    const disc = t.calls.find((c) => c.op === "SwapDiscount")
    expect(disc?.variables.discount).toMatchObject({
      fixedValue: { amount: "19.50", currencyCode: "EUR" },
    })
    const set = t.calls.find((c) => c.op === "SwapSetQuantity")
    expect(set?.variables).toMatchObject({
      lineItemId: "gid://shopify/CalculatedLineItem/77",
      quantity: 0,
    })
    const commit = t.calls.find((c) => c.op === "SwapCommit")
    expect(commit?.variables.id).toBe("gid://shopify/CalculatedOrder/9")
    expect(sent).toBe(1)
  })

  it("writes the marker before the commit, keeping the order's other attributes", async () => {
    const t = scenario()
    await commitSwap(t.io, PARAMS, noop)
    const mark = t.calls.find((c) => c.op === "SwapMarker")
    const attrs = attrsOf(mark)
    expect(attrs.find((a) => a.key === "VAT number")?.value).toBe("FR123")
    const marker = parseSwapMarker(attrs.find((a) => a.key === SWAP_MARKER_KEY)?.value)
    expect(marker).toEqual([{ from: "2", fromSku: "K1-OLD", to: "1", toSku: "ACME-K1", qty: 2 }])
  })

  it("appends to an earlier marker", async () => {
    const earlier = JSON.stringify([{ from: "8", fromSku: "X", to: "9", toSku: "Y", qty: 1 }])
    const t = scenario({ attributes: [{ key: SWAP_MARKER_KEY, value: earlier }] })
    await commitSwap(t.io, PARAMS, noop)
    const mark = t.calls.find((c) => c.op === "SwapMarker")
    const attrs = attrsOf(mark)
    expect(parseSwapMarker(attrs.find((a) => a.key === SWAP_MARKER_KEY)?.value)).toHaveLength(2)
  })

  it("a partly fulfilled line keeps its shipped units and moves only the rest", async () => {
    const t = scenario({ current: 3, unfulfilled: 1 })
    const out = await commitSwap(t.io, PARAMS, noop)
    expect(out.quantity).toBe(1)
    expect(out.keptOnOldLine).toBe(2)
    expect(t.calls.find((c) => c.op === "SwapAddVariant")?.variables.quantity).toBe(1)
    expect(t.calls.find((c) => c.op === "SwapSetQuantity")?.variables.quantity).toBe(2)
  })

  it("needs no discount when the new variant sells at the kept price", async () => {
    const t = scenario({ newListPrice: "119.50" })
    const out = await commitSwap(t.io, PARAMS, noop)
    expect(out.discountPerUnit).toBe("0.00")
    expect(t.ops()).not.toContain("SwapDiscount")
  })

  it("aborts (no commit) when the edited total differs", async () => {
    const t = scenario({ stagedTotal: "240.20" })
    await expect(commitSwap(t.io, PARAMS, noop)).rejects.toMatchObject({ code: "TOTAL_MISMATCH" })
    expect(t.ops()).not.toContain("SwapMarker")
    expect(t.ops()).not.toContain("SwapCommit")
  })

  it("aborts when the discounted price is not the kept one", async () => {
    const t = scenario({ discountedTo: "100.00" })
    await expect(commitSwap(t.io, PARAMS, noop)).rejects.toMatchObject({
      code: "PRICE_MATCH_FAILED",
    })
    expect(t.ops()).not.toContain("SwapCommit")
  })

  it("refuses when keeping the price would need a surcharge", async () => {
    const t = scenario({ newListPrice: "99.00" })
    await expect(commitSwap(t.io, PARAMS, noop)).rejects.toMatchObject({
      code: "PRICE_INCREASE_NEEDED",
    })
    expect(t.ops()).not.toContain("SwapCommit")
  })

  it("refuses a cancelled and a closed order before beginning an edit", async () => {
    const a = scenario({ cancelledAt: "2026-12-01T00:00:00Z" })
    await expect(commitSwap(a.io, PARAMS, noop)).rejects.toMatchObject({ code: "ORDER_CANCELLED" })
    expect(a.ops()).toEqual(["SwapOrder"])
    const b = scenario({ closed: true })
    await expect(commitSwap(b.io, PARAMS, noop)).rejects.toMatchObject({ code: "ORDER_CLOSED" })
  })

  it("refuses a line with nothing left to ship", async () => {
    const t = scenario({ current: 2, unfulfilled: 0 })
    await expect(commitSwap(t.io, PARAMS, noop)).rejects.toMatchObject({ code: "NOTHING_TO_SWAP" })
  })

  it("surfaces Shopify's refusal to edit verbatim (a B2B order it cannot edit)", async () => {
    const message = "Order editing is not available for this order"
    const t = scenario({ beginErrors: [{ field: ["id"], message }] })
    const err = await commitSwap(t.io, PARAMS, noop).catch((e: unknown) => e)
    expect(err).toMatchObject({ code: "SHOPIFY_USER_ERROR" })
    expect((err as Error).message).toContain(message)
  })

  it("a refused commit takes the marker back off and surfaces the refusal", async () => {
    const t = scenario({ commitErrors: [{ field: ["id"], message: "Order was changed" }] })
    await expect(commitSwap(t.io, PARAMS, noop)).rejects.toMatchObject({
      code: "SHOPIFY_USER_ERROR",
    })
    const marks = t.calls.filter((c) => c.op === "SwapMarker")
    expect(marks).toHaveLength(2)
    const restored = attrsOf(marks[1])
    expect(restored.map((a) => a.key)).toEqual(["VAT number"])
  })

  it("refuses an explicit target that is not the canonical variant, and the same variant", async () => {
    const t = scenario({ lineVariant: K1_DEMO })
    // K1_DEMO -> K1_LEGACY: the legacy variant is not the one that sells K1.
    await expect(
      commitSwap(t.io, { ...PARAMS, variantId: K1_LEGACY.id }, noop),
    ).rejects.toMatchObject({ code: "NON_CANONICAL_VARIANT" })
    const same = scenario()
    await expect(
      commitSwap(same.io, { ...PARAMS, variantId: K1_LEGACY.id }, noop),
    ).rejects.toMatchObject({ code: "NON_CANONICAL_VARIANT" })
    const canon = scenario({ lineVariant: K1_LIVE })
    await expect(commitSwap(canon.io, PARAMS, noop)).rejects.toMatchObject({ code: "SAME_VARIANT" })
  })

  it("the dry run stages and compares, and never marks or commits", async () => {
    const t = scenario()
    const out = await previewSwap(t.io, PARAMS)
    expect(out.totalAfter).toBe("239.00")
    expect(t.ops()).not.toContain("SwapMarker")
    expect(t.ops()).not.toContain("SwapCommit")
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
    expect(card.lines.join("\n")).toContain("K1-OLD")
    expect(card.lines.join("\n")).toContain("ACME-K1")
    expect(card.lines.join("\n")).toContain("119.50 EUR")
    const bare = await summarizeOrderEditSwapVariant(PARAMS, undefined, {
      connectionIdentifier: null,
      context: null,
    })
    expect(bare.lines[0]).toContain("canonical variant")
  })
})
