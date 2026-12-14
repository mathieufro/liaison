// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Orders, on the Orders API v2026-01-01 (searchOrders, getOrder). Orders v0 is
// deprecated and removed on 2027-03-27; the version lives in this module only.
//
// No personal data in phase 1: the datasets asked are FULFILLMENT, PROCEEDS and
// CANCELLATION (never BUYER, RECIPIENT, PAYMENT or TAX), and the summary keeps
// only order, item and money fields even when an answer carries more (the static
// sandbox answers with buyer and recipient blocks; they are dropped here).

import type { SpApiClient } from "./client"

export const ORDERS_PATH = "/orders/2026-01-01/orders"

/** The datasets the tools ask for: none of them carries personal data. */
export const ORDER_DATASETS = ["FULFILLMENT", "PROCEEDS", "CANCELLATION"] as const

export const FULFILLMENT_STATUSES = [
  "PENDING_AVAILABILITY",
  "PENDING",
  "UNSHIPPED",
  "PARTIALLY_SHIPPED",
  "SHIPPED",
  "CANCELLED",
  "UNFULFILLABLE",
] as const

interface Money {
  amount?: string
  currencyCode?: string
}

interface RawOrderItem {
  orderItemId?: string
  quantityOrdered?: number
  product?: {
    asin?: string
    title?: string
    sellerSku?: string
    condition?: { conditionType?: string }
    price?: { unitPrice?: Money }
  }
  proceeds?: { proceedsTotal?: Money }
  fulfillment?: { quantityFulfilled?: number; quantityUnfulfilled?: number }
  cancellation?: { cancellationRequest?: { requester?: string; cancelReason?: string } }
}

export interface RawOrder {
  orderId?: string
  createdTime?: string
  lastUpdatedTime?: string
  programs?: string[]
  salesChannel?: { channelName?: string; marketplaceId?: string; marketplaceName?: string }
  proceeds?: { grandTotal?: Money }
  fulfillment?: {
    fulfillmentStatus?: string
    fulfilledBy?: string
    fulfillmentServiceLevel?: string
    shipByWindow?: { earliestDateTime?: string; latestDateTime?: string }
    deliverByWindow?: { earliestDateTime?: string; latestDateTime?: string }
  }
  cancellation?: { cancellationRequest?: { requester?: string; cancelReason?: string } }
  orderItems?: RawOrderItem[]
}

export interface SearchOrdersAnswer {
  orders?: RawOrder[]
  pagination?: { nextToken?: string }
  createdBefore?: string
  lastUpdatedBefore?: string
}

export interface GetOrderAnswer {
  order?: RawOrder
}

export interface MoneySummary {
  amount: string
  currency: string
}

export interface OrderItemSummary {
  orderItemId: string | null
  sku: string | null
  asin: string | null
  title: string | null
  quantity: number
  quantityUnshipped: number | null
  unitPrice: MoneySummary | null
  proceeds: MoneySummary | null
}

export interface OrderSummary {
  orderId: string | null
  createdAt: string | null
  updatedAt: string | null
  marketplaceId: string | null
  marketplace: string | null
  status: string | null
  fulfilledBy: string | null
  serviceLevel: string | null
  shipBy: string | null
  deliverBy: string | null
  programs: string[]
  total: MoneySummary | null
  cancellationRequested: boolean
  items: OrderItemSummary[]
}

const TITLE_MAX = 120

function money(m: Money | undefined): MoneySummary | null {
  if (!m || typeof m.amount !== "string" || typeof m.currencyCode !== "string") return null
  return { amount: m.amount, currency: m.currencyCode }
}

function clip(text: string | undefined, max = TITLE_MAX): string | null {
  if (typeof text !== "string") return null
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** One order, without personal data. */
export function summarizeOrder(o: RawOrder): OrderSummary {
  return {
    orderId: o.orderId ?? null,
    createdAt: o.createdTime ?? null,
    updatedAt: o.lastUpdatedTime ?? null,
    marketplaceId: o.salesChannel?.marketplaceId ?? null,
    marketplace: o.salesChannel?.marketplaceName ?? null,
    status: o.fulfillment?.fulfillmentStatus ?? null,
    fulfilledBy: o.fulfillment?.fulfilledBy ?? null,
    serviceLevel: o.fulfillment?.fulfillmentServiceLevel ?? null,
    shipBy: o.fulfillment?.shipByWindow?.latestDateTime ?? null,
    deliverBy: o.fulfillment?.deliverByWindow?.latestDateTime ?? null,
    programs: Array.isArray(o.programs) ? o.programs : [],
    total: money(o.proceeds?.grandTotal),
    cancellationRequested: Boolean(
      o.cancellation?.cancellationRequest ||
        o.orderItems?.some((i) => i.cancellation?.cancellationRequest),
    ),
    items: (o.orderItems ?? []).map((i) => ({
      orderItemId: i.orderItemId ?? null,
      sku: i.product?.sellerSku ?? null,
      asin: i.product?.asin ?? null,
      title: clip(i.product?.title),
      quantity: i.quantityOrdered ?? 0,
      quantityUnshipped: i.fulfillment?.quantityUnfulfilled ?? null,
      unitPrice: money(i.product?.price?.unitPrice),
      proceeds: money(i.proceeds?.proceedsTotal),
    })),
  }
}

export interface SearchOrdersParams {
  marketplaceIds: string[]
  createdAfter?: string
  createdBefore?: string
  lastUpdatedAfter?: string
  lastUpdatedBefore?: string
  fulfillmentStatuses?: string[]
  fulfilledBy?: string[]
  maxResultsPerPage?: number
  paginationToken?: string
  /** The datasets to ask; the tools always pass ORDER_DATASETS. */
  includedData?: readonly string[]
}

export async function searchOrders(
  client: SpApiClient,
  p: SearchOrdersParams,
): Promise<SearchOrdersAnswer> {
  return client.get<SearchOrdersAnswer>(ORDERS_PATH, {
    createdAfter: p.createdAfter,
    createdBefore: p.createdBefore,
    lastUpdatedAfter: p.lastUpdatedAfter,
    lastUpdatedBefore: p.lastUpdatedBefore,
    fulfillmentStatuses: p.fulfillmentStatuses,
    marketplaceIds: p.marketplaceIds,
    fulfilledBy: p.fulfilledBy,
    maxResultsPerPage: p.maxResultsPerPage,
    paginationToken: p.paginationToken,
    includedData: p.includedData ?? ORDER_DATASETS,
  })
}

export async function getOrder(
  client: SpApiClient,
  orderId: string,
  includedData: readonly string[] = ORDER_DATASETS,
): Promise<GetOrderAnswer> {
  return client.get<GetOrderAnswer>(`${ORDERS_PATH}/${encodeURIComponent(orderId)}`, {
    includedData,
  })
}

export interface OrdersPage {
  orders: OrderSummary[]
  count: number
  nextToken: string | null
}

export function summarizeOrdersPage(a: SearchOrdersAnswer): OrdersPage {
  const orders = (a.orders ?? []).map(summarizeOrder)
  return { orders, count: orders.length, nextToken: a.pagination?.nextToken ?? null }
}
