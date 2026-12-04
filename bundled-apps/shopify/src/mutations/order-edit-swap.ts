// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `order_edit_swap_variant` (gated) and `order_edit_swap_variant_preview` (read only): move an
// order line's UNFULFILLED units onto another variant of the same product (by default the
// canonical variant of its product code, ../canonical.ts) at the price the customer pays, through
// Shopify's order editing:
//
//   orderEditBegin
//   -> orderEditAddVariant(new variant, the unfulfilled quantity)
//   -> orderEditAddLineItemDiscount (new variant's price - the kept unit price, per unit)
//   -> orderEditSetQuantity(old line, its fulfilled quantity, restock: false)
//   -> the calculated order's total must equal the order's current total
//   -> orderEditCommit(notifyCustomer: false)
//
// The kept unit price is the old line's discounted unit price after ALL discounts (its own and the
// order-level allocations). A new variant cheaper than that price would need a price increase: it
// is refused. Any total difference (tax, rounding) is refused before the commit. An uncommitted
// edit changes nothing: Shopify discards the calculated order.
//
// The preview runs the same steps up to the comparison and never commits (orderEditBegin and its
// staged changes are invisible to the order and the customer), so it is a read: it is what the
// approval card shows and what the stage-time preflight checks.
//
// Before the commit the edit writes a marker on the order (custom attribute
// `liaison_variant_swaps`, the variants swapped and the quantity). Shopify's orders/updated webhook
// for the commit carries it, so Invoicing reads the line change as a same-total variant swap and
// neither reissues nor credits the invoice (see Invoicing's shopify-order-updated.ts).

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
import { markExternalEffect, type PreflightResult, preflightRefusal } from "./shared"

/** The order attribute that names the variant swaps Liaison made on an order. */
export const SWAP_MARKER_KEY = "liaison_variant_swaps"

const ORDER_QUERY = `
  query SwapOrder($id: ID!) {
    order(id: $id) {
      id name cancelledAt closed
      currentTotalPriceSet { presentmentMoney { amount currencyCode } }
      customAttributes { key value }
      lineItems(first: 250) {
        nodes {
          id name sku currentQuantity unfulfilledQuantity
          variant { id sku product { id title status } }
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
    orderEditSetQuantity(id: $id, lineItemId: $lineItemId, quantity: $quantity, restock: false) {
      calculatedOrder { id totalPriceSet { presentmentMoney { amount currencyCode } } }
      userErrors { field message }
    }
  }`

const MARK = `
  mutation SwapMarker($input: OrderInput!) {
    orderUpdate(input: $input) {
      order { id }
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
  currentQuantity?: number | null
  unfulfilledQuantity?: number | null
  variant?: {
    id?: string | null
    sku?: string | null
    product?: { id?: string | null; title?: string | null; status?: string | null } | null
  } | null
  discountedUnitPriceAfterAllDiscountsSet?: MoneyBag | null
}
interface OrderNode {
  id?: string | null
  name?: string | null
  cancelledAt?: string | null
  closed?: boolean | null
  currentTotalPriceSet?: MoneyBag | null
  customAttributes?: Array<{ key?: string | null; value?: string | null }> | null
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

/** Two amounts equal to the cent (Shopify's own rounding). */
function sameAmount(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.005
}

function fixed(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2)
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
  currency: string
  orderTotal: number
  attributes: Array<{ key: string; value: string }>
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
    currency: total.currency,
    orderTotal: total.amount,
    attributes: (order.customAttributes ?? []).flatMap((a) =>
      typeof a.key === "string" ? [{ key: a.key, value: a.value ?? "" }] : [],
    ),
  }
}

/** The staged (uncommitted) edit, checked: same total, same unit price. */
export interface StagedSwap {
  calculatedOrderId: string
  newVariantPrice: number
  discountPerUnit: number
  stagedUnitPrice: number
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

  const added = await io.query<{
    orderEditAddVariant?: {
      calculatedLineItem?: { id?: string | null; originalUnitPriceSet?: MoneyBag | null } | null
      userErrors?: UserErr[] | null
    } | null
  }>(ADD_VARIANT, { id: calc.id, variantId: plan.to.variantId, quantity: plan.quantity })
  assertOk("orderEditAddVariant", added.orderEditAddVariant?.userErrors)
  const newLine = added.orderEditAddVariant?.calculatedLineItem
  if (!newLine?.id) throw refuse("SHOPIFY_EMPTY_PAYLOAD", "orderEditAddVariant answered no line")
  const listPrice = money(newLine.originalUnitPriceSet, "price for the new variant").amount

  if (listPrice < plan.unitPrice && !sameAmount(listPrice, plan.unitPrice)) {
    throw refuse(
      "PRICE_INCREASE_NEEDED",
      `${describeVariant(plan.to)} sells at ${fixed(listPrice)} ${plan.currency}, below the ${fixed(plan.unitPrice)} the customer pays per unit: keeping the price would need a surcharge. Nothing was changed.`,
    )
  }
  const discountPerUnit = sameAmount(listPrice, plan.unitPrice) ? 0 : listPrice - plan.unitPrice
  let stagedUnitPrice = listPrice
  if (discountPerUnit > 0) {
    const disc = await io.query<{
      orderEditAddLineItemDiscount?: {
        calculatedLineItem?: { discountedUnitPriceSet?: MoneyBag | null } | null
        userErrors?: UserErr[] | null
      } | null
    }>(ADD_DISCOUNT, {
      id: calc.id,
      lineItemId: newLine.id,
      discount: {
        description: "Price kept from the replaced line",
        fixedValue: { amount: fixed(discountPerUnit), currencyCode: plan.currency },
      },
    })
    assertOk("orderEditAddLineItemDiscount", disc.orderEditAddLineItemDiscount?.userErrors)
    stagedUnitPrice = money(
      disc.orderEditAddLineItemDiscount?.calculatedLineItem?.discountedUnitPriceSet,
      "discounted price for the new line",
    ).amount
  }
  if (!sameAmount(stagedUnitPrice, plan.unitPrice)) {
    throw refuse(
      "PRICE_MATCH_FAILED",
      `the new line would cost ${fixed(stagedUnitPrice)} ${plan.currency} per unit, not the ${fixed(plan.unitPrice)} the customer pays. Nothing was changed.`,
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
  if (!sameAmount(stagedTotal, plan.orderTotal)) {
    throw refuse(
      "TOTAL_MISMATCH",
      `the edited order would total ${fixed(stagedTotal)} ${plan.currency} instead of ${fixed(plan.orderTotal)} (tax or rounding differs between the variants). Nothing was changed.`,
    )
  }
  return {
    calculatedOrderId: calc.id,
    newVariantPrice: listPrice,
    discountPerUnit,
    stagedUnitPrice,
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
  newVariantPrice: string
  discountPerUnit: string
  currency: string
  orderTotal: string
  totalAfter: string
}

function previewOf(plan: SwapPlan, staged: StagedSwap): SwapPreview {
  return {
    orderId: plan.orderId,
    orderName: plan.orderName,
    lineItemId: plan.lineItemId,
    from: plan.from,
    to: plan.to,
    quantity: plan.quantity,
    keptOnOldLine: plan.keptOnOldLine,
    unitPrice: fixed(plan.unitPrice),
    newVariantPrice: fixed(staged.newVariantPrice),
    discountPerUnit: fixed(staged.discountPerUnit),
    currency: plan.currency,
    orderTotal: fixed(plan.orderTotal),
    totalAfter: fixed(staged.stagedTotal),
  }
}

/** Begin, stage, compare; never commits. */
export async function previewSwap(
  io: ShopIo,
  params: Record<string, unknown>,
): Promise<SwapPreview> {
  const plan = await readPlan(io, parseSwapParams(params))
  return previewOf(plan, await stage(io, plan))
}

/** One entry of the swap marker. Variant ids are numeric, as Shopify's webhooks carry them. */
export interface SwapMarkerEntry {
  from: string
  fromSku: string | null
  to: string
  toSku: string | null
  qty: number
}

/** Parses the marker attribute value; anything unreadable is no marker. */
export function parseSwapMarker(value: string | null | undefined): SwapMarkerEntry[] {
  if (!value) return []
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((e) => {
      if (typeof e !== "object" || e === null) return []
      const r = e as Record<string, unknown>
      if (typeof r.from !== "string" || typeof r.to !== "string" || typeof r.qty !== "number")
        return []
      return [
        {
          from: r.from,
          fromSku: typeof r.fromSku === "string" ? r.fromSku : null,
          to: r.to,
          toSku: typeof r.toSku === "string" ? r.toSku : null,
          qty: r.qty,
        },
      ]
    })
  } catch {
    return []
  }
}

/** Stage, mark, commit. `onSent` is told before every call that changes the order. */
export async function commitSwap(
  io: ShopIo,
  params: Record<string, unknown>,
  onSent: () => void,
): Promise<SwapPreview & { committed: true }> {
  const plan = await readPlan(io, parseSwapParams(params))
  const staged = await stage(io, plan)
  const prior = plan.attributes.find((a) => a.key === SWAP_MARKER_KEY)
  const entries = [
    ...parseSwapMarker(prior?.value),
    {
      from: numericId(plan.from.variantId),
      fromSku: plan.from.sku,
      to: numericId(plan.to.variantId),
      toSku: plan.to.sku,
      qty: plan.quantity,
    },
  ]
  const customAttributes = [
    ...plan.attributes.filter((a) => a.key !== SWAP_MARKER_KEY),
    { key: SWAP_MARKER_KEY, value: JSON.stringify(entries) },
  ]
  onSent()
  const marked = await io.query<{ orderUpdate?: { userErrors?: UserErr[] | null } | null }>(MARK, {
    input: { id: plan.orderId, customAttributes },
  })
  assertOk("orderUpdate (swap marker)", marked.orderUpdate?.userErrors)
  // A transport failure leaves the commit's outcome unknown: the marker stays (it is what tells
  // Invoicing a landed swap is one). Only a commit Shopify refused takes it back off.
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
      await io.query(MARK, { input: { id: plan.orderId, customAttributes: plan.attributes } })
    } catch {
      // keep Shopify's refusal as the error; a marker whose swap line never appeared is ignored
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

/** Stage-time check: the preview must succeed, or nothing is parked for a human. */
export async function order_edit_swap_variant_preflight(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<PreflightResult> {
  try {
    await previewSwap(await shopIo(ctx), params)
  } catch (err) {
    return preflightRefusal(err, "BAD_PARAM")
  }
  return { ok: true }
}

export async function order_edit_swap_variant(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<SwapPreview & { committed: true }> {
  const out = await commitSwap(await shopIo(ctx), params, () => markExternalEffect(ctx))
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
