// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Orders whose open lines do not sell the canonical variant of their product code (see
// ./canonical.ts). Whatever made the order (the storefront, the Shopify admin, a marketplace
// connector, Liaison), a line on a legacy variant draws stock from an item nobody restocks.
//
// - `orders_noncanonical_lines` (read): the open orders with such lines, one page at a time.
// - `check-order-lines` (job, enqueued by the orders/create and orders/updated webhooks): checks
//   one order and emits `order:noncanonical_lines`, which the attention translation turns into ONE
//   item per order (deduped on the order id) naming each line, its canonical variant and the fix
//   (`order_edit_swap_variant`); a later check with no such line (count 0) resolves it. The webhooks
//   debounce it per order (one job id, a short delay), and a clean order is announced only when it
//   was flagged before (collection `noncanonical_orders`).
//
// Only unfulfilled units matter: a line whose units all shipped is history. A stock_exclude
// variant (demo or replacement unit) is never flagged. Every failed read throws: the read tool
// fails loud, and the job is retried by the runtime.

import { type AppContext, ToolError } from "@liaison/app-sdk"
import {
  type CanonicalVariant,
  type CodeCatalog,
  factOf,
  findNonCanonical,
  loadCodeCatalog,
  type ShopIo,
  shopIo,
  type VariantFact,
} from "./canonical"

const LINE_FIELDS = `
  id name cancelledAt closed
  lineItems(first: 250) {
    nodes { id name sku unfulfilledQuantity variant { id sku product { id title status } } }
    pageInfo { hasNextPage }
  }`

const ORDER_QUERY = `
  query NoncanonicalOrder($id: ID!) {
    order(id: $id) { ${LINE_FIELDS} }
  }`

const OPEN_ORDERS_QUERY = `
  query NoncanonicalOrders($first: Int!, $after: String) {
    orders(first: $first, after: $after, sortKey: CREATED_AT, reverse: true,
           query: "status:open AND -fulfillment_status:fulfilled") {
      nodes { ${LINE_FIELDS} }
      pageInfo { hasNextPage endCursor }
    }
  }`

interface LineNode {
  id?: string | null
  name?: string | null
  sku?: string | null
  unfulfilledQuantity?: number | null
  variant?: {
    id?: string | null
    sku?: string | null
    product?: { id?: string | null; title?: string | null; status?: string | null } | null
  } | null
}
interface OrderNode {
  id?: string | null
  name?: string | null
  cancelledAt?: string | null
  closed?: boolean | null
  lineItems?: {
    nodes?: LineNode[] | null
    pageInfo?: { hasNextPage?: boolean | null } | null
  } | null
}

export const SWAP_TOOL = "order_edit_swap_variant"

/** One open line that does not sell its code's canonical variant. */
export interface NoncanonicalLine {
  lineItemId: string
  title: string | null
  sku: string | null
  variantId: string
  productStatus: string | null
  unfulfilledQuantity: number
  code: string
  /** The variant to sell instead; null when the code is ambiguous (`candidates` lists them). */
  canonical: CanonicalVariant | null
  candidates: CanonicalVariant[]
  /** The fix, ready to call (null when the code is ambiguous: archive the extra products first). */
  fix: { tool: string; params: { orderId: string; lineItemId: string } } | null
}

export interface NoncanonicalOrder {
  orderId: string
  name: string | null
  lines: NoncanonicalLine[]
}

function incomplete(message: string): ToolError {
  return new ToolError(`Order line check: ${message}`, { code: "INCOMPLETE_READ", retryable: true })
}

interface OpenLine {
  order: OrderNode & { id: string }
  line: LineNode & { id: string }
  fact: VariantFact
  unfulfilled: number
}

function openLines(order: OrderNode): OpenLine[] {
  if (!order.id) throw incomplete("Shopify answered an order without an id")
  if (order.cancelledAt || order.closed) return []
  if (order.lineItems?.pageInfo?.hasNextPage) {
    throw incomplete(`order ${order.name ?? order.id} has more than 250 lines; check it in Shopify`)
  }
  const out: OpenLine[] = []
  for (const line of order.lineItems?.nodes ?? []) {
    const unfulfilled = line.unfulfilledQuantity ?? 0
    if (!line.id || unfulfilled <= 0) continue
    const fact = factOf(line.variant)
    if (!fact) continue
    out.push({
      order: { ...order, id: order.id },
      line: { ...line, id: line.id },
      fact,
      unfulfilled,
    })
  }
  return out
}

/** The flagged lines of the given orders (pure over the reads; one catalog for all). */
export async function noncanonicalOrders(
  io: ShopIo,
  orders: OrderNode[],
): Promise<NoncanonicalOrder[]> {
  const lines = orders.flatMap(openLines)
  let catalog: Promise<CodeCatalog> | undefined
  const findings = await findNonCanonical(
    io,
    lines.map((l) => l.fact),
    () => {
      catalog ??= loadCodeCatalog(io)
      return catalog
    },
  )
  const byOrder = new Map<string, NoncanonicalOrder>()
  for (const l of lines) {
    const f = findings.get(l.fact.variantId)
    if (!f) continue
    const entry = byOrder.get(l.order.id) ?? {
      orderId: l.order.id,
      name: l.order.name ?? null,
      lines: [],
    }
    entry.lines.push({
      lineItemId: l.line.id,
      title: l.line.name ?? null,
      sku: l.fact.sku,
      variantId: l.fact.variantId,
      productStatus: l.fact.productStatus,
      unfulfilledQuantity: l.unfulfilled,
      code: f.code,
      canonical: f.kind === "non_canonical" ? f.canonical : null,
      candidates: f.kind === "ambiguous" ? f.candidates : [],
      fix:
        f.kind === "non_canonical"
          ? { tool: SWAP_TOOL, params: { orderId: l.order.id, lineItemId: l.line.id } }
          : null,
    })
    byOrder.set(l.order.id, entry)
  }
  return [...byOrder.values()]
}

// ── Read tool ────────────────────────────────────────────────────────────────

export interface NoncanonicalPage {
  orders: NoncanonicalOrder[]
  /** Open orders read on this page (flagged or not). */
  scanned: number
  pageInfo: { hasNextPage: boolean; endCursor: string | null }
}

export async function readNoncanonicalPage(
  io: ShopIo,
  params: Record<string, unknown>,
): Promise<NoncanonicalPage> {
  const firstRaw = params.first ?? 25
  const first = typeof firstRaw === "number" ? Math.trunc(firstRaw) : Number.NaN
  if (!Number.isFinite(first) || first < 1 || first > 50) {
    throw new ToolError("first must be a number from 1 to 50", {
      code: "BAD_PARAM",
      retryable: false,
    })
  }
  const after = typeof params.after === "string" && params.after !== "" ? params.after : null
  const data = await io.query<{
    orders?: {
      nodes?: OrderNode[] | null
      pageInfo?: { hasNextPage?: boolean | null; endCursor?: string | null } | null
    } | null
  }>(OPEN_ORDERS_QUERY, { first, after })
  const conn = data.orders
  if (!conn || !Array.isArray(conn.nodes)) throw incomplete("Shopify answered no order list")
  const hasNextPage = conn.pageInfo?.hasNextPage === true
  const endCursor = conn.pageInfo?.endCursor ?? null
  if (hasNextPage && !endCursor) throw incomplete("Shopify answered an order page with no cursor")
  return {
    orders: await noncanonicalOrders(io, conn.nodes),
    scanned: conn.nodes.length,
    pageInfo: { hasNextPage, endCursor },
  }
}

export async function orders_noncanonical_lines(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<NoncanonicalPage> {
  return readNoncanonicalPage(await shopIo(ctx), params)
}

// ── Job ──────────────────────────────────────────────────────────────────────

/** The event one order's check emits (count 0 resolves the attention item). */
export interface NoncanonicalEvent {
  orderId: string
  orderGid: string
  name: string | null
  count: number
  summary: string
  lines: NoncanonicalLine[]
}

function orderGid(id: string): string {
  return id.startsWith("gid://") ? id : `gid://shopify/Order/${id}`
}

function numeric(id: string): string {
  return id.slice(id.lastIndexOf("/") + 1)
}

function summaryOf(lines: NoncanonicalLine[]): string {
  return lines
    .map((l) =>
      l.canonical
        ? `${l.unfulfilledQuantity} x ${l.sku ?? l.title ?? l.variantId} (${l.productStatus ?? "not selling"}) should be ${l.canonical.sku ?? l.canonical.variantId}`
        : `${l.unfulfilledQuantity} x ${l.sku ?? l.title ?? l.variantId}: code ${l.code} is ambiguous`,
    )
    .join("; ")
}

/** Checks one order and emits the result (also when clean, which resolves an open item). */
/** Orders whose last check flagged lines (app store), so only a change of state is announced. */
export const FLAGGED_ORDERS_COLLECTION = "noncanonical_orders"

type CheckCtx = Pick<AppContext, "emit" | "store">

async function announce(ctx: CheckCtx, event: NoncanonicalEvent): Promise<void> {
  await ctx.emit({
    entity: "order",
    action: "noncanonical_lines",
    entityId: event.orderId,
    data: event,
  })
}

/**
 * Checks one order. An order with flagged lines is announced (the attention item names them) and
 * remembered; a clean order is announced (count 0, resolving the item) only when it was flagged
 * before, so the routine updates of a clean order emit nothing.
 */
export async function checkOrderLines(
  io: ShopIo,
  ctx: CheckCtx,
  orderId: string,
): Promise<NoncanonicalEvent> {
  const gidValue = orderGid(orderId)
  const data = await io.query<{ order?: OrderNode | null }>(ORDER_QUERY, { id: gidValue })
  const order = data.order
  const flagged = order ? await noncanonicalOrders(io, [order]) : []
  const lines = flagged[0]?.lines ?? []
  const event: NoncanonicalEvent = {
    orderId: numeric(gidValue),
    orderGid: gidValue,
    name: order?.name ?? null,
    count: lines.length,
    summary: summaryOf(lines),
    lines,
  }
  if (event.count > 0) {
    await announce(ctx, event)
    await ctx.store.set(FLAGGED_ORDERS_COLLECTION, event.orderId, {
      count: event.count,
      checkedAt: new Date().toISOString(),
    })
  } else if (await ctx.store.get(FLAGGED_ORDERS_COLLECTION, event.orderId)) {
    await announce(ctx, event)
    await ctx.store.delete(FLAGGED_ORDERS_COLLECTION, event.orderId)
  }
  return event
}

/**
 * An order update that leaves no unit to ship on a catalog line (a refund or edit took the legacy
 * units off, or it shipped): when the order was flagged, its item is resolved at once (count 0),
 * with no Shopify read.
 */
export async function clearNoncanonicalOrder(
  ctx: CheckCtx,
  orderId: string,
  name: string | null,
): Promise<void> {
  if (!(await ctx.store.get(FLAGGED_ORDERS_COLLECTION, orderId))) return
  await announce(ctx, {
    orderId,
    orderGid: orderGid(orderId),
    name,
    count: 0,
    summary: summaryOf([]),
    lines: [],
  })
  await ctx.store.delete(FLAGGED_ORDERS_COLLECTION, orderId)
}

export async function checkOrderLinesJob(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<{ count: number }> {
  const orderId = typeof params.orderId === "string" ? params.orderId : ""
  if (orderId === "") return { count: 0 }
  const out = await checkOrderLines(await shopIo(ctx), ctx, orderId)
  return { count: out.count }
}
