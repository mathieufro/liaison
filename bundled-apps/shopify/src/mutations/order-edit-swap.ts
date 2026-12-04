// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `order_edit_swap_variant` (gated) and `order_edit_swap_variant_preview`: move an order line's
// UNFULFILLED units onto another variant of the same product (by default the canonical variant of
// its product code, ../canonical.ts) at the price the customer pays, through Shopify's order editing:
//
//   orderEditBegin
//   -> orderEditAddVariant(new variant) + orderEditAddLineItemDiscount, per part (below)
//   -> orderEditSetQuantity(old line, its fulfilled quantity, restock: true)
//   -> the calculated order's total must equal the order's current total
//   -> orderEditCommit(notifyCustomer: false)
//
// The moved units keep what the customer pays for them after ALL discounts (the line's own and the
// order-level allocations). When the whole line moves, that is the line's exact total (original
// price x quantity - every allocation); otherwise the per-unit price after all discounts. The
// discount on the new line is spread in whole cents: when it does not divide by the quantity the
// new variant goes on two lines (the remainder cent on the second), so the moved total is exact.
// A new variant cheaper than the kept price would need a price increase: it is refused. Any total
// difference (tax, rounding) is refused before the commit. An uncommitted edit changes nothing.
//
// Restock: the old line's unfulfilled units go back to the old variant's stock. Its committed units
// are released either way; without a restock its on_hand would drop too, while the new line commits
// the same units on the new variant, so a product code (stock_by_code sums its variants) would
// lose the units twice.
//
// The preview opens ONE edit session (begin + stage + compare, never committed): it calls
// Shopify's order-editing mutations, so it is not a read: it needs shopify:orders:write and is
// no dashboard source. The stage-time preflight only reads the order and the variants (no session).
//
// Before the commit the swap is recorded in the app's own store (../lib/variant-swaps.ts). The
// orders/updated webhook that shows it landed carries it once, so Invoicing reads the line change
// as a same-total variant swap and neither reissues nor credits the invoice.

import { type AppContext, ToolError } from "@liaison/app-sdk"
import {
  describeVariant,
  findingRefusal,
  findNonCanonical,
  loadCodeCatalog,
  readVariantFacts,
  type ShopIo,
  shopIo,
  type VariantFact,
} from "../canonical"
import { emitEvent } from "../lib/emit"
import {
  dropSwapRecord,
  type SwapRecordStore,
  swapRecordId,
  writeSwapRecord,
} from "../lib/variant-swaps"
import { markExternalEffect, type PreflightResult, preflightRefusal } from "./shared"

const ORDER_QUERY = `
  query SwapOrder($id: ID!) {
    order(id: $id) {
      id name cancelledAt closed
      currentTotalPriceSet { presentmentMoney { amount currencyCode } }
      lineItems(first: 250) {
        nodes {
          id name sku quantity currentQuantity unfulfilledQuantity
          variant { id sku product { id title status } }
          originalUnitPriceSet { presentmentMoney { amount currencyCode } }
          discountAllocations { allocatedAmountSet { presentmentMoney { amount currencyCode } } }
          discountedUnitPriceAfterAllDiscountsSet { presentmentMoney { amount currencyCode } }
        }
        pageInfo { hasNextPage }
      }
    }
  }`

const BEGIN = `
  mutation SwapBegin($id: ID!) {
    orderEditBegin(id: $id) {
      calculatedOrder { id lineItems(first: 250) { nodes { id quantity } } }
      userErrors { field message }
    }
  }`

const ADD_VARIANT = `
  mutation SwapAddVariant($id: ID!, $variantId: ID!, $quantity: Int!) {
    orderEditAddVariant(id: $id, variantId: $variantId, quantity: $quantity, allowDuplicates: true) {
      calculatedLineItem { id originalUnitPriceSet { presentmentMoney { amount currencyCode } } }
      userErrors { field message }
    }
  }`

const ADD_DISCOUNT = `
  mutation SwapDiscount($id: ID!, $lineItemId: ID!, $discount: OrderEditAppliedDiscountInput!) {
    orderEditAddLineItemDiscount(id: $id, lineItemId: $lineItemId, discount: $discount) {
      calculatedLineItem { id discountedUnitPriceSet { presentmentMoney { amount currencyCode } } }
      userErrors { field message }
    }
  }`

const SET_QUANTITY = `
  mutation SwapSetQuantity($id: ID!, $lineItemId: ID!, $quantity: Int!) {
    orderEditSetQuantity(id: $id, lineItemId: $lineItemId, quantity: $quantity, restock: true) {
      calculatedOrder { id totalPriceSet { presentmentMoney { amount currencyCode } } }
      userErrors { field message }
    }
  }`

const COMMIT = `
  mutation SwapCommit($id: ID!, $staffNote: String) {
    orderEditCommit(id: $id, notifyCustomer: false, staffNote: $staffNote) {
      order { id name }
      userErrors { field message }
    }
  }`

interface Money {
  amount?: string | null
  currencyCode?: string | null
}
interface MoneyBag {
  presentmentMoney?: Money | null
}
interface UserErr {
  field?: string[] | null
  message: string
}
interface OrderLine {
  id?: string | null
  name?: string | null
  sku?: string | null
  quantity?: number | null
  currentQuantity?: number | null
  unfulfilledQuantity?: number | null
  variant?: {
    id?: string | null
    sku?: string | null
    product?: { id?: string | null; title?: string | null; status?: string | null } | null
  } | null
  originalUnitPriceSet?: MoneyBag | null
  discountAllocations?: Array<{ allocatedAmountSet?: MoneyBag | null }> | null
  discountedUnitPriceAfterAllDiscountsSet?: MoneyBag | null
}
interface OrderNode {
  id?: string | null
  name?: string | null
  cancelledAt?: string | null
  closed?: boolean | null
  currentTotalPriceSet?: MoneyBag | null
  lineItems?: {
    nodes?: OrderLine[] | null
    pageInfo?: { hasNextPage?: boolean | null } | null
  } | null
}

function refuse(code: string, message: string): ToolError {
  return new ToolError(message, { code, retryable: false })
}

function gid(kind: "Order" | "LineItem" | "ProductVariant", v: unknown, param: string): string {
  if (typeof v === "number" && Number.isInteger(v) && v > 0) return `gid://shopify/${kind}/${v}`
  if (typeof v !== "string" || v.trim() === "") throw refuse("BAD_PARAM", `${param} is required`)
  const t = v.trim()
  if (/^\d+$/.test(t)) return `gid://shopify/${kind}/${t}`
  if (!t.startsWith(`gid://shopify/${kind}/`)) {
    throw refuse("BAD_PARAM", `${param} must be a ${kind} id (gid://shopify/${kind}/<n>), got ${t}`)
  }
  return t
}

function numericId(id: string): string {
  return id.slice(id.lastIndexOf("/") + 1)
}

function money(
  bag: MoneyBag | null | undefined,
  what: string,
): { amount: number; currency: string } {
  const m = bag?.presentmentMoney
  const n = Number(m?.amount)
  if (m?.amount == null || !Number.isFinite(n) || typeof m.currencyCode !== "string") {
    throw new ToolError(`Shopify answered no ${what}: try again`, {
      code: "INCOMPLETE_READ",
      retryable: true,
    })
  }
  return { amount: n, currency: m.currencyCode }
}

/** An amount in whole cents (Shopify's own rounding). */
function cents(n: number): number {
  return Math.round(n * 100)
}

function fixed(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2)
}

function fromCents(c: number): string {
  return (c / 100).toFixed(2)
}

/** Throws Shopify's userErrors verbatim (no edit was made by a refused step). */
function assertOk(step: string, errs: UserErr[] | null | undefined): void {
  if (errs && errs.length > 0) {
    throw refuse(
      "SHOPIFY_USER_ERROR",
      `${step}: ${errs.map((e) => `${(e.field ?? []).join(".")}: ${e.message}`).join("; ")}`,
    )
  }
}

export interface SwapParams {
  orderId: string
  lineItemId: string
  variantId?: string
}

export function parseSwapParams(params: Record<string, unknown>): SwapParams {
  const orderId = gid("Order", params.orderId, "orderId")
  const lineItemId = gid("LineItem", params.lineItemId, "lineItemId")
  const variantId =
    params.variantId == null || params.variantId === ""
      ? undefined
      : gid("ProductVariant", params.variantId, "variantId")
  return { orderId, lineItemId, ...(variantId ? { variantId } : {}) }
}

/** What the swap will do, decided before any edit is begun. */
export interface SwapPlan {
  orderId: string
  orderName: string | null
  lineItemId: string
  from: VariantFact
  to: VariantFact
  /** The units moved (the line's unfulfilled quantity). */
  quantity: number
  /** The units the old line keeps (already fulfilled). */
  keptOnOldLine: number
  /** The unit price the customer pays on the old line, after all discounts. */
  unitPrice: number
  /** What the customer pays for the moved units, in cents (see the file header). */
  movedTotalCents: number
  currency: string
  orderTotal: number
}

/**
 * What the moved units cost the customer, in cents. The whole line moving: its exact total
 * (original unit price x quantity - every discount allocated to it). Part of a line (some units
 * shipped or removed): the per-unit price after all discounts, which Shopify rounds per unit.
 */
function movedTotalCents(line: OrderLine, moved: number, unitPrice: number): number {
  const qty = line.quantity ?? 0
  const allocations = line.discountAllocations
  if (
    qty === moved &&
    (line.currentQuantity ?? 0) === moved &&
    line.originalUnitPriceSet?.presentmentMoney?.amount != null &&
    Array.isArray(allocations)
  ) {
    const original = cents(money(line.originalUnitPriceSet, "original unit price").amount) * qty
    const discounted = allocations.reduce(
      (sum, a) => sum + cents(money(a.allocatedAmountSet, "discount allocation").amount),
      0,
    )
    return original - discounted
  }
  return cents(unitPrice) * moved
}

async function readPlan(io: ShopIo, p: SwapParams): Promise<SwapPlan> {
  const data = await io.query<{ order?: OrderNode | null }>(ORDER_QUERY, { id: p.orderId })
  const order = data.order
  if (!order?.id) throw refuse("NOT_FOUND", `order ${p.orderId} does not exist in this shop`)
  if (order.cancelledAt)
    throw refuse(
      "ORDER_CANCELLED",
      `order ${order.name ?? p.orderId} is cancelled: nothing to swap`,
    )
  if (order.closed)
    throw refuse(
      "ORDER_CLOSED",
      `order ${order.name ?? p.orderId} is closed (archived): reopen it in Shopify first`,
    )
  const lines = order.lineItems?.nodes ?? []
  const line = lines.find((l) => l.id === p.lineItemId)
  if (!line) {
    if (order.lineItems?.pageInfo?.hasNextPage) {
      throw refuse(
        "TOO_MANY_LINES",
        `order ${order.name} has more than 250 lines: swap it in Shopify`,
      )
    }
    throw refuse("NOT_FOUND", `line ${p.lineItemId} is not on order ${order.name ?? p.orderId}`)
  }
  const fromVariant = line.variant
  if (!fromVariant?.id) {
    throw refuse(
      "NO_VARIANT",
      `line ${line.name ?? p.lineItemId} is a custom line (no variant): nothing to swap`,
    )
  }
  const unfulfilled = line.unfulfilledQuantity ?? 0
  const current = line.currentQuantity ?? 0
  if (unfulfilled <= 0) {
    throw refuse(
      "NOTHING_TO_SWAP",
      `line ${line.name ?? p.lineItemId} has no unfulfilled unit left`,
    )
  }
  const from: VariantFact = {
    variantId: fromVariant.id,
    sku: fromVariant.sku ?? line.sku ?? null,
    productId: fromVariant.product?.id ?? null,
    productTitle: fromVariant.product?.title ?? null,
    productStatus: fromVariant.product?.status ?? null,
  }

  let to: VariantFact
  if (p.variantId) {
    const facts = await readVariantFacts(io, [p.variantId])
    const fact = facts.get(p.variantId)
    if (!fact) throw refuse("NOT_FOUND", `variant ${p.variantId} does not exist in this shop`)
    // An explicit target must itself be the variant that sells its code (or a demo unit).
    const finding = (await findNonCanonical(io, [fact])).get(fact.variantId)
    if (finding) throw findingRefusal("variantId", finding)
    to = fact
  } else {
    const catalog = await loadCodeCatalog(io)
    const key = catalog.codeOfVariant.get(from.variantId)
    const entry = key ? catalog.byCode.get(key) : undefined
    if (!entry) {
      throw refuse(
        "NO_CODE",
        `variant ${describeVariant(from)} carries no product code, so it has no canonical variant: pass variantId.`,
      )
    }
    if (!entry.canonical) {
      throw refuse(
        entry.ambiguous.length > 0 ? "AMBIGUOUS_CODE" : "NO_CANONICAL_VARIANT",
        entry.ambiguous.length > 0
          ? `product code ${entry.code} is sold by several active variants: ${entry.ambiguous.map(describeVariant).join("; ")}. Pass variantId.`
          : `product code ${entry.code} has no variant of an active product: pass variantId.`,
      )
    }
    to = {
      variantId: entry.canonical.variantId,
      sku: entry.canonical.sku,
      productId: entry.canonical.productId,
      productTitle: entry.canonical.productTitle,
      productStatus: entry.canonical.productStatus,
    }
  }
  if (to.variantId === from.variantId) {
    throw refuse(
      "SAME_VARIANT",
      `line ${line.name ?? p.lineItemId} already sells ${describeVariant(to)}`,
    )
  }
  const price = money(line.discountedUnitPriceAfterAllDiscountsSet, "unit price for the line")
  const total = money(order.currentTotalPriceSet, "order total")
  return {
    orderId: order.id,
    orderName: order.name ?? null,
    lineItemId: p.lineItemId,
    from,
    to,
    quantity: unfulfilled,
    keptOnOldLine: current - unfulfilled,
    unitPrice: price.amount,
    movedTotalCents: movedTotalCents(line, unfulfilled, price.amount),
    currency: total.currency,
    orderTotal: total.amount,
  }
}

/**
 * The new variant's units and their per-unit discount in cents, so the discounts add up to
 * `totalDiscount` exactly: one part when it divides by the quantity, else two (the second part's
 * units carry one cent more).
 */
export function discountParts(
  totalDiscount: number,
  quantity: number,
): Array<{ quantity: number; discountCents: number }> {
  const base = Math.floor(totalDiscount / quantity)
  const extra = totalDiscount - base * quantity
  const parts = [{ quantity: quantity - extra, discountCents: base }]
  if (extra > 0) parts.push({ quantity: extra, discountCents: base + 1 })
  return parts.filter((p) => p.quantity > 0)
}

/** The staged (uncommitted) edit, checked: same moved total, same order total. */
export interface StagedSwap {
  calculatedOrderId: string
  newVariantPrice: number
  /** The new lines staged (one, or two when the discount does not divide by the quantity). */
  parts: Array<{ quantity: number; discountCents: number; unitCents: number }>
  stagedTotal: number
}

async function stage(io: ShopIo, plan: SwapPlan): Promise<StagedSwap> {
  const begun = await io.query<{
    orderEditBegin?: {
      calculatedOrder?: {
        id?: string | null
        lineItems?: { nodes?: Array<{ id?: string | null }> | null } | null
      } | null
      userErrors?: UserErr[] | null
    } | null
  }>(BEGIN, { id: plan.orderId })
  assertOk("orderEditBegin", begun.orderEditBegin?.userErrors)
  const calc = begun.orderEditBegin?.calculatedOrder
  if (!calc?.id)
    throw refuse("SHOPIFY_EMPTY_PAYLOAD", "orderEditBegin answered no calculated order")
  // A calculated line carries the numeric id of the order line it stands for.
  const lineNumeric = numericId(plan.lineItemId)
  const calcLine = (calc.lineItems?.nodes ?? []).find(
    (l) => typeof l.id === "string" && numericId(l.id) === lineNumeric,
  )
  if (!calcLine?.id) {
    throw refuse(
      "EDIT_LINE_NOT_FOUND",
      `the order edit does not list line ${plan.lineItemId}: nothing was changed`,
    )
  }

  const addVariant = async (quantity: number) => {
    const added = await io.query<{
      orderEditAddVariant?: {
        calculatedLineItem?: { id?: string | null; originalUnitPriceSet?: MoneyBag | null } | null
        userErrors?: UserErr[] | null
      } | null
    }>(ADD_VARIANT, { id: calc.id, variantId: plan.to.variantId, quantity })
    assertOk("orderEditAddVariant", added.orderEditAddVariant?.userErrors)
    const line = added.orderEditAddVariant?.calculatedLineItem
    if (!line?.id) throw refuse("SHOPIFY_EMPTY_PAYLOAD", "orderEditAddVariant answered no line")
    return {
      id: line.id,
      listCents: cents(money(line.originalUnitPriceSet, "price for the new variant").amount),
    }
  }

  // How the units split does not depend on the new variant's price: list x qty divides by qty, so
  // the remainder cents are those of the moved total. The first added line tells the price.
  const extraUnits = (plan.quantity - (plan.movedTotalCents % plan.quantity)) % plan.quantity
  const first = await addVariant(plan.quantity - extraUnits)
  const listCents = first.listCents
  const totalDiscount = listCents * plan.quantity - plan.movedTotalCents
  if (totalDiscount < 0) {
    throw refuse(
      "PRICE_INCREASE_NEEDED",
      `${describeVariant(plan.to)} sells at ${fromCents(listCents)} ${plan.currency}, below the ${fixed(plan.unitPrice)} the customer pays per unit: keeping the price would need a surcharge. Nothing was changed.`,
    )
  }
  const wanted = discountParts(totalDiscount, plan.quantity)
  const staged: StagedSwap["parts"] = []
  for (const [i, part] of wanted.entries()) {
    let lineId = first.id
    if (i > 0) {
      const more = await addVariant(part.quantity)
      if (more.listCents !== listCents) {
        throw refuse(
          "PRICE_MATCH_FAILED",
          `Shopify priced ${describeVariant(plan.to)} differently on two lines. Nothing was changed.`,
        )
      }
      lineId = more.id
    }
    let unitCents = listCents
    if (part.discountCents > 0) {
      const disc = await io.query<{
        orderEditAddLineItemDiscount?: {
          calculatedLineItem?: { discountedUnitPriceSet?: MoneyBag | null } | null
          userErrors?: UserErr[] | null
        } | null
      }>(ADD_DISCOUNT, {
        id: calc.id,
        lineItemId: lineId,
        discount: {
          description: "Price kept from the replaced line",
          fixedValue: { amount: fromCents(part.discountCents), currencyCode: plan.currency },
        },
      })
      assertOk("orderEditAddLineItemDiscount", disc.orderEditAddLineItemDiscount?.userErrors)
      unitCents = cents(
        money(
          disc.orderEditAddLineItemDiscount?.calculatedLineItem?.discountedUnitPriceSet,
          "discounted price for the new line",
        ).amount,
      )
    }
    if (unitCents !== listCents - part.discountCents) {
      throw refuse(
        "PRICE_MATCH_FAILED",
        `the new line would cost ${fromCents(unitCents)} ${plan.currency} per unit, not ${fromCents(listCents - part.discountCents)}. Nothing was changed.`,
      )
    }
    staged.push({ ...part, unitCents })
  }
  const stagedMoved = staged.reduce((n, p) => n + p.unitCents * p.quantity, 0)
  if (stagedMoved !== plan.movedTotalCents) {
    throw refuse(
      "PRICE_MATCH_FAILED",
      `the moved units would cost ${fromCents(stagedMoved)} ${plan.currency}, not the ${fromCents(plan.movedTotalCents)} the customer pays. Nothing was changed.`,
    )
  }

  const set = await io.query<{
    orderEditSetQuantity?: {
      calculatedOrder?: { totalPriceSet?: MoneyBag | null } | null
      userErrors?: UserErr[] | null
    } | null
  }>(SET_QUANTITY, { id: calc.id, lineItemId: calcLine.id, quantity: plan.keptOnOldLine })
  assertOk("orderEditSetQuantity", set.orderEditSetQuantity?.userErrors)
  const stagedTotal = money(
    set.orderEditSetQuantity?.calculatedOrder?.totalPriceSet,
    "edited order total",
  ).amount
  if (cents(stagedTotal) !== cents(plan.orderTotal)) {
    throw refuse(
      "TOTAL_MISMATCH",
      `the edited order would total ${fixed(stagedTotal)} ${plan.currency} instead of ${fixed(plan.orderTotal)} (tax or rounding differs between the variants). Nothing was changed.`,
    )
  }
  return {
    calculatedOrderId: calc.id,
    newVariantPrice: listCents / 100,
    parts: staged,
    stagedTotal,
  }
}

export interface SwapPreview {
  orderId: string
  orderName: string | null
  lineItemId: string
  from: VariantFact
  to: VariantFact
  quantity: number
  keptOnOldLine: number
  unitPrice: string
  /** What the customer pays for the moved units, unchanged by the swap. */
  movedTotal: string
  currency: string
  orderTotal: string
  /** Set once an edit was staged (the preview and the swap); absent on the plan alone. */
  newVariantPrice?: string
  discountPerUnit?: string
  totalAfter?: string
}

function planOf(plan: SwapPlan): SwapPreview {
  return {
    orderId: plan.orderId,
    orderName: plan.orderName,
    lineItemId: plan.lineItemId,
    from: plan.from,
    to: plan.to,
    quantity: plan.quantity,
    keptOnOldLine: plan.keptOnOldLine,
    unitPrice: fixed(plan.unitPrice),
    movedTotal: fromCents(plan.movedTotalCents),
    currency: plan.currency,
    orderTotal: fixed(plan.orderTotal),
  }
}

function previewOf(plan: SwapPlan, staged: StagedSwap): SwapPreview {
  const discount = staged.parts.reduce((n, p) => n + p.discountCents * p.quantity, 0)
  return {
    ...planOf(plan),
    newVariantPrice: fixed(staged.newVariantPrice),
    // Exact when it divides by the quantity; otherwise the units differ by one cent.
    discountPerUnit: fixed(discount / plan.quantity / 100),
    totalAfter: fixed(staged.stagedTotal),
  }
}

/** Reads the order and the variants only: no edit session. */
export async function planSwap(io: ShopIo, params: Record<string, unknown>): Promise<SwapPreview> {
  return planOf(await readPlan(io, parseSwapParams(params)))
}

/** Begin, stage, compare in ONE edit session; never commits. */
export async function previewSwap(
  io: ShopIo,
  params: Record<string, unknown>,
): Promise<SwapPreview> {
  const plan = await readPlan(io, parseSwapParams(params))
  return previewOf(plan, await stage(io, plan))
}

/** Stage, record, commit. `onSent` is told before the call that changes the order. */
export async function commitSwap(
  io: ShopIo,
  params: Record<string, unknown>,
  onSent: () => void,
  records: SwapRecordStore,
): Promise<SwapPreview & { committed: true }> {
  const plan = await readPlan(io, parseSwapParams(params))
  const staged = await stage(io, plan)
  const orderNumeric = numericId(plan.orderId)
  const lineNumeric = numericId(plan.lineItemId)
  const recordId = swapRecordId(orderNumeric, lineNumeric, numericId(staged.calculatedOrderId))
  await writeSwapRecord(records, recordId, orderNumeric, {
    lineItemId: lineNumeric,
    from: numericId(plan.from.variantId),
    fromSku: plan.from.sku,
    to: numericId(plan.to.variantId),
    toSku: plan.to.sku,
    qty: plan.quantity,
    keptOnOldLine: plan.keptOnOldLine,
  })
  onSent()
  // A transport failure leaves the commit's outcome unknown: the record stays (it is what tells
  // Invoicing a landed swap is one). Only a commit Shopify refused takes it back.
  const committed = await io.query<{
    orderEditCommit?: {
      order?: { id?: string | null } | null
      userErrors?: UserErr[] | null
    } | null
  }>(COMMIT, {
    id: staged.calculatedOrderId,
    staffNote: `Liaison: ${plan.quantity} x ${plan.from.sku ?? plan.from.variantId} moved to ${plan.to.sku ?? plan.to.variantId} at the same price`,
  })
  const refused = committed.orderEditCommit?.userErrors ?? []
  if (refused.length > 0) {
    try {
      await dropSwapRecord(records, recordId)
    } catch {
      // keep Shopify's refusal as the error; a record whose swap never lands is never handed out
    }
    assertOk("orderEditCommit", refused)
  }
  if (!committed.orderEditCommit?.order?.id) {
    throw new ToolError("orderEditCommit answered no order: check the order in Shopify", {
      code: "SHOPIFY_EMPTY_PAYLOAD",
      retryable: false,
    })
  }
  return { ...previewOf(plan, staged), committed: true }
}

// ── Tool handlers ────────────────────────────────────────────────────────────

export async function order_edit_swap_variant_preview(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<SwapPreview> {
  return previewSwap(await shopIo(ctx), params)
}

/** Stage-time check: the plan must hold (order, line, target, price), or nothing is parked. */
export async function order_edit_swap_variant_preflight(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<PreflightResult> {
  try {
    await planSwap(await shopIo(ctx), params)
  } catch (err) {
    return preflightRefusal(err, "BAD_PARAM")
  }
  return { ok: true }
}

export async function order_edit_swap_variant(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<SwapPreview & { committed: true }> {
  const out = await commitSwap(await shopIo(ctx), params, () => markExternalEffect(ctx), ctx.store)
  await emitEvent(ctx, {
    entity: "order",
    action: "edited",
    entityId: out.orderId,
    data: {
      edit: "variant_swap",
      orderId: out.orderId,
      orderName: out.orderName,
      lineItemId: out.lineItemId,
      fromVariantId: out.from.variantId,
      fromSku: out.from.sku,
      toVariantId: out.to.variantId,
      toSku: out.to.sku,
      quantity: out.quantity,
      unitPrice: out.unitPrice,
      currency: out.currency,
      total: out.totalAfter,
    },
  })
  return out
}
