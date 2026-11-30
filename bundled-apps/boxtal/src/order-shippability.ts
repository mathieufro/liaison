// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Whether a Shopify order may still be shipped.
//
// Prod, 2026-08-05: order #3320 was FULLY REFUNDED (1064 USD refunded, its
// fulfillment CANCELLED) and was sitting in the To-prepare worklist. Nothing in
// the queue consulted the order's financial or cancellation state — it filters
// on channel, shippable lines and absence of a live shipment. The only reason
// #3320 was not preparable is that its refund had zeroed the order totals, which
// made the customs FX lookup fail and blocked the row for an unrelated reason.
// Fixing that FX bug alone would have turned a refunded order into "ready to
// prepare", which is strictly worse than the block it replaced.
//
// So this is the invariant, stated once and enforced in two places: the queue
// (so it is never offered) and `create_shipment` (so it cannot be bought even
// if reached directly, by search, by a stale UI, or by the agent). A queue
// filter alone is presentation; the create-time guard is the actual rule.
//
// A full refund (or a voided or expired payment) disqualifies. A PARTIAL refund
// decides per line: it often pays back one line (a software licence, a missing
// accessory) while goods are still owed, and dropping the whole order hid a
// goods line that still had to ship. So a partially refunded order stays
// shippable when its own lines show a physical line still on the order
// (Shopify's `currentQuantity`, which excludes refunded-and-removed items). When
// the line facts are absent, it stays refused, as before: shipping goods that
// were paid back is the expensive mistake.

/** Shopify `displayFinancialStatus` values that mean money went back or never landed. */
const REFUNDED_STATUSES = new Set(["REFUNDED", "VOIDED", "EXPIRED"])
const PARTIALLY_REFUNDED = "PARTIALLY_REFUNDED"

/** One order line as Shopify reports it on the order. */
export interface OrderLineShippabilityFact {
  /** Units still on the order (refunded-and-removed units excluded); null when not read. */
  current_quantity?: number | null
  /** Units not fulfilled yet; null when not read. */
  unfulfilled_quantity?: number | null
  /** false for a digital good (software, gift card); null when not read. */
  requires_shipping?: boolean | null
}

export interface OrderShippabilityFacts {
  /** Shopify `displayFinancialStatus`, e.g. PAID / REFUNDED / PARTIALLY_REFUNDED. */
  financial_status?: string | null
  /** Shopify `cancelledAt` — null/absent on a live order. */
  cancelled_at?: string | null
  /** The order's lines, when the read carried them. */
  lines?: OrderLineShippabilityFact[] | null
  /** False when the read holds only some of the order's lines (a long order's first page). */
  lines_complete?: boolean | null
  /** Shopify's order-level `requiresShipping`: false when no line needs shipping. */
  requires_shipping?: boolean | null
}

/** The order as `shopify:orders_search` and `shopify:orders_get` return it (camelCase attributes). */
export interface ShopifyOrderShippabilitySource {
  attributes?: {
    financialStatus?: string | null
    cancelledAt?: string | null
    requiresShipping?: boolean | null
    lineItemsMore?: boolean | null
    lineItems?: Array<{
      currentQuantity?: number | null
      unfulfilledQuantity?: number | null
      requiresShipping?: boolean | null
    } | null> | null
  } | null
}

/**
 * The shippability facts, mapped EXPLICITLY from a Shopify order's camelCase attributes onto the
 * snake_case shape this module declares. Absent facts read as shippable by design, so handing the
 * camelCase object over directly would read every order as "no facts" and put refunded and
 * cancelled orders back on the worklist.
 */
export function shippabilityFactsFromOrder(
  order: ShopifyOrderShippabilitySource | null | undefined,
): OrderShippabilityFacts {
  const a = order?.attributes ?? {}
  return {
    financial_status: a.financialStatus ?? null,
    cancelled_at: a.cancelledAt ?? null,
    // The per-line facts decide a PARTIAL refund (goods still owed stay) and a digital-only order.
    lines: Array.isArray(a.lineItems)
      ? a.lineItems.map((l) => ({
          current_quantity: typeof l?.currentQuantity === "number" ? l.currentQuantity : null,
          unfulfilled_quantity:
            typeof l?.unfulfilledQuantity === "number" ? l.unfulfilledQuantity : null,
          requires_shipping: typeof l?.requiresShipping === "boolean" ? l.requiresShipping : null,
        }))
      : null,
    lines_complete: a.lineItemsMore !== true,
    requires_shipping: typeof a.requiresShipping === "boolean" ? a.requiresShipping : null,
  }
}

/** A physical line still on the order, read from the order's own line facts. */
function hasPhysicalLineLeft(facts: OrderShippabilityFacts): boolean {
  const lines = Array.isArray(facts.lines) ? facts.lines : []
  return lines.some((l) => {
    if (l.requires_shipping === false || typeof l.current_quantity !== "number") return false
    // Still on the order AND not shipped yet: a goods line already fulfilled owes nothing.
    const left =
      typeof l.unfulfilled_quantity === "number"
        ? Math.min(l.current_quantity, l.unfulfilled_quantity)
        : l.current_quantity
    return left > 0
  })
}

/**
 * True when the order holds no physical goods at all (every line is digital), so it never belongs
 * in shipping prep. Shopify's order-level flag decides when present; otherwise every line must be
 * known (a complete read) and flagged digital. Unknown is never "digital": a mixed or unread
 * order stays.
 */
export function isDigitalOnlyOrder(facts: OrderShippabilityFacts | null | undefined): boolean {
  if (!facts) return false
  // Shopify's own flag: false means no line requires shipping. True also counts a shipping line,
  // so it does not settle the question; the lines do.
  if (facts.requires_shipping === false) return true
  const lines = Array.isArray(facts.lines) ? facts.lines : []
  if (lines.length === 0 || facts.lines_complete === false) return false
  return lines.every((l) => l.requires_shipping === false)
}

export type UnshippableReason = "order_cancelled" | "order_refunded"

/**
 * Why this order must not be shipped, or null when it may be.
 *
 * Returns null when the facts are ABSENT (an order we could not read, or a row
 * cached before these fields existed). Blocking on missing data would empty the
 * whole queue on a transient Shopify read failure; the create-time guard
 * re-reads live, so an unknown here is re-checked before any money is spent.
 */
export function unshippableReason(
  facts: OrderShippabilityFacts | null | undefined,
): UnshippableReason | null {
  if (!facts) return null
  if (typeof facts.cancelled_at === "string" && facts.cancelled_at.trim() !== "") {
    return "order_cancelled"
  }
  const status = facts.financial_status?.trim().toUpperCase()
  if (status && REFUNDED_STATUSES.has(status)) return "order_refunded"
  if (status === PARTIALLY_REFUNDED && !hasPhysicalLineLeft(facts)) return "order_refunded"
  return null
}

/** Convenience predicate for queue filtering. */
export function isOrderShippable(facts: OrderShippabilityFacts | null | undefined): boolean {
  return unshippableReason(facts) === null
}

/** Operator-facing sentence. No dash punctuation (house style). */
export function unshippableMessage(reason: UnshippableReason, orderName?: string | null): string {
  const which = orderName ? `Order ${orderName}` : "This order"
  return reason === "order_cancelled"
    ? `${which} was cancelled in Shopify, so it cannot be shipped. Nothing was bought.`
    : `${which} was refunded in Shopify, so it cannot be shipped. Nothing was bought.`
}
