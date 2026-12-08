// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Listings, on the Listings Items API v2021-08-01 (searchListingsItems,
// getListingsItem): per SKU its ASIN and status per marketplace, its offer
// prices, the merchant-fulfilled stock (fulfillmentAvailability, channel
// DEFAULT) and its issues.

import type { SpApiClient } from "./client"

export const LISTINGS_PATH = "/listings/2021-08-01/items"
export const LISTING_DATASETS = [
  "summaries",
  "offers",
  "fulfillmentAvailability",
  "issues",
] as const
/** searchListingsItems' largest page. */
export const MAX_PAGE_SIZE = 20

interface RawSummary {
  marketplaceId?: string
  asin?: string
  productType?: string
  conditionType?: string
  status?: string[]
  itemName?: string
}

interface RawOffer {
  marketplaceId?: string
  offerType?: string
  price?: { currencyCode?: string; amount?: string }
}

interface RawAvailability {
  fulfillmentChannelCode?: string
  quantity?: number
}

interface RawIssue {
  code?: string
  message?: string
  severity?: string
  marketplaceIds?: string[]
  enforcements?: { actions?: Array<{ action?: string }> }
}

export interface RawListingsItem {
  sku?: string
  summaries?: RawSummary[]
  offers?: RawOffer[]
  fulfillmentAvailability?: RawAvailability[]
  issues?: RawIssue[]
}

export interface SearchListingsAnswer {
  numberOfResults?: number
  pagination?: { nextToken?: string; previousToken?: string }
  items?: RawListingsItem[]
}

export interface ListingSummary {
  sku: string | null
  title: string | null
  marketplaces: Array<{
    marketplaceId: string | null
    asin: string | null
    productType: string | null
    condition: string | null
    status: string[]
  }>
  prices: Array<{
    marketplaceId: string | null
    offerType: string | null
    amount: string
    currency: string
  }>
  /** Merchant-fulfilled (FBM) quantity: the DEFAULT channel; null when Amazon gave none. */
  fbmQuantity: number | null
  /** Other fulfillment channels (an FBA network), as Amazon names them. */
  otherChannels: Array<{ channel: string; quantity: number | null }>
  issueCount: number
  issues: Array<{
    code: string | null
    severity: string | null
    message: string | null
    marketplaceIds: string[]
    enforcements: string[]
  }>
}

const TEXT_MAX = 160
/** Issues listed per listing; `issueCount` gives the total. */
const ISSUES_MAX = 5

function clip(text: string | undefined): string | null {
  if (typeof text !== "string") return null
  return text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX - 1)}…` : text
}

export function summarizeListing(i: RawListingsItem): ListingSummary {
  const summaries = i.summaries ?? []
  const availability = i.fulfillmentAvailability ?? []
  const fbm = availability.find((a) => a.fulfillmentChannelCode === "DEFAULT")
  const issues = i.issues ?? []
  // Errors first: they are what suppresses a listing.
  const ranked = [...issues].sort(
    (a, b) => Number(b.severity === "ERROR") - Number(a.severity === "ERROR"),
  )
  return {
    sku: i.sku ?? null,
    title: clip(summaries.find((s) => typeof s.itemName === "string")?.itemName),
    marketplaces: summaries.map((s) => ({
      marketplaceId: s.marketplaceId ?? null,
      asin: s.asin ?? null,
      productType: s.productType ?? null,
      condition: s.conditionType ?? null,
      status: Array.isArray(s.status) ? s.status : [],
    })),
    prices: (i.offers ?? []).flatMap((o) =>
      o.price && typeof o.price.amount === "string" && typeof o.price.currencyCode === "string"
        ? [
            {
              marketplaceId: o.marketplaceId ?? null,
              offerType: o.offerType ?? null,
              amount: o.price.amount,
              currency: o.price.currencyCode,
            },
          ]
        : [],
    ),
    fbmQuantity: typeof fbm?.quantity === "number" ? fbm.quantity : null,
    otherChannels: availability
      .filter((a) => a.fulfillmentChannelCode !== "DEFAULT")
      .map((a) => ({
        channel: a.fulfillmentChannelCode ?? "unknown",
        quantity: typeof a.quantity === "number" ? a.quantity : null,
      })),
    issueCount: issues.length,
    issues: ranked.slice(0, ISSUES_MAX).map((x) => ({
      code: x.code ?? null,
      severity: x.severity ?? null,
      message: clip(x.message),
      marketplaceIds: x.marketplaceIds ?? [],
      enforcements: (x.enforcements?.actions ?? []).flatMap((a) => (a.action ? [a.action] : [])),
    })),
  }
}

export interface SearchListingsParams {
  sellerId: string
  marketplaceIds: string[]
  identifiers?: string[]
  identifiersType?: string
  withStatus?: string
  withIssueSeverity?: string
  pageSize?: number
  pageToken?: string
  includedData?: readonly string[]
}

export async function searchListings(
  client: SpApiClient,
  p: SearchListingsParams,
): Promise<SearchListingsAnswer> {
  return client.get<SearchListingsAnswer>(`${LISTINGS_PATH}/${encodeURIComponent(p.sellerId)}`, {
    identifiersType: p.identifiersType,
    identifiers: p.identifiers,
    marketplaceIds: p.marketplaceIds,
    includedData: p.includedData ?? LISTING_DATASETS,
    withStatus: p.withStatus,
    withIssueSeverity: p.withIssueSeverity,
    pageSize: p.pageSize,
    pageToken: p.pageToken,
  })
}

export async function getListing(
  client: SpApiClient,
  p: { sellerId: string; sku: string; marketplaceIds: string[] },
): Promise<RawListingsItem> {
  return client.get<RawListingsItem>(
    `${LISTINGS_PATH}/${encodeURIComponent(p.sellerId)}/${encodeURIComponent(p.sku)}`,
    { marketplaceIds: p.marketplaceIds, includedData: LISTING_DATASETS },
  )
}

export interface ListingsPage {
  listings: ListingSummary[]
  count: number
  total: number | null
  nextToken: string | null
}

export function summarizeListingsPage(a: SearchListingsAnswer): ListingsPage {
  const listings = (a.items ?? []).map(summarizeListing)
  return {
    listings,
    count: listings.length,
    total: typeof a.numberOfResults === "number" ? a.numberOfResults : null,
    nextToken: a.pagination?.nextToken ?? null,
  }
}
