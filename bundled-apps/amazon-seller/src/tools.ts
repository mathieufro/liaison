// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The read-only agent tools. Each answers a compact summary or
// `{ error: { code, message } }` (never a throw: a sandboxed throw reaches the
// agent redacted). Lists page with `nextToken`.

import { SpApiError } from "./client"
import {
  type AmazonCtx,
  AmazonNotConnectedError,
  getConnection,
  parseMarketplaceIds,
} from "./connection"
import { listTransactions, summarizeTransactionsPage } from "./finances"
import {
  getListing,
  MAX_PAGE_SIZE,
  searchListings,
  summarizeListing,
  summarizeListingsPage,
} from "./listings"
import {
  FULFILLMENT_STATUSES,
  getOrder,
  searchOrders,
  summarizeOrder,
  summarizeOrdersPage,
} from "./orders"
import { getMarketplaceParticipations, summarizeParticipations } from "./sellers"

export type ToolError = { error: { code: string; message: string; requestId?: string } }

/** Thrown for a bad tool argument; answered as `invalid_params`. */
class ParamError extends Error {}

export function toolError(err: unknown): ToolError {
  if (err instanceof AmazonNotConnectedError) {
    return { error: { code: err.code, message: err.message } }
  }
  if (err instanceof SpApiError) {
    return {
      error: {
        code: err.code,
        message: err.message,
        ...(err.requestId ? { requestId: err.requestId } : {}),
      },
    }
  }
  if (err instanceof ParamError) return { error: { code: "invalid_params", message: err.message } }
  return {
    error: {
      code: "tool_error",
      message: err instanceof Error ? err.message : "Amazon tool failed",
    },
  }
}

async function guarded<T>(run: () => Promise<T>): Promise<T | ToolError> {
  try {
    return await run()
  } catch (err) {
    return toolError(err)
  }
}

type Params = Record<string, unknown>

function asParams(raw: unknown): Params {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Params) : {}
}

function str(p: Params, key: string): string | undefined {
  const v = p[key]
  if (v === undefined || v === null || v === "") return undefined
  if (typeof v !== "string") throw new ParamError(`${key} must be a string`)
  return v.trim()
}

function date(p: Params, key: string): string | undefined {
  const v = str(p, key)
  if (v === undefined) return undefined
  if (Number.isNaN(Date.parse(v)))
    throw new ParamError(`${key} must be an ISO 8601 date or date-time`)
  return v
}

function strList(p: Params, key: string): string[] | undefined {
  const v = p[key]
  if (v === undefined || v === null) return undefined
  const list = typeof v === "string" ? parseMarketplaceIds(v) : v
  if (!Array.isArray(list) || list.some((x) => typeof x !== "string")) {
    throw new ParamError(`${key} must be a list of strings`)
  }
  const out = list.map((x) => (x as string).trim()).filter(Boolean)
  return out.length ? out : undefined
}

function limit(p: Params, max: number, fallback: number): number {
  const v = p.limit
  if (v === undefined || v === null) return fallback
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
    throw new ParamError("limit must be a positive integer")
  }
  return Math.min(v, max)
}

const DAY_MS = 86_400_000

function daysAgo(days: number, now: number): string {
  return new Date(now - days * DAY_MS).toISOString()
}

/** The marketplaces a call names, else the connection's. */
function marketplaces(p: Params, configured: string[]): string[] {
  return strList(p, "marketplaceIds") ?? configured
}

// ---------------------------------------------------------------------------

export async function connectionStatus(_params: unknown, ctx: AmazonCtx) {
  return guarded(async () => {
    const conn = await getConnection(ctx)
    const marketplacesAnswer = summarizeParticipations(
      await getMarketplaceParticipations(conn.client),
    )
    const participating = new Set(
      marketplacesAnswer.filter((m) => m.participating).map((m) => m.marketplaceId),
    )
    return {
      connected: true,
      region: conn.region,
      environment: conn.environment,
      sellerId: conn.sellerId,
      configuredMarketplaceIds: conn.marketplaceIds,
      /** Configured ids the account does not sell in: a typo or another region. */
      configuredNotParticipating: conn.marketplaceIds.filter((id) => !participating.has(id)),
      marketplaces: marketplacesAnswer,
    }
  })
}

export async function ordersSearch(rawParams: unknown, ctx: AmazonCtx, now = Date.now()) {
  return guarded(async () => {
    const p = asParams(rawParams)
    const createdAfter = date(p, "createdAfter")
    const lastUpdatedAfter = date(p, "lastUpdatedAfter")
    if (createdAfter && lastUpdatedAfter) {
      throw new ParamError("give createdAfter or lastUpdatedAfter, not both")
    }
    const createdBefore = date(p, "createdBefore")
    const lastUpdatedBefore = date(p, "lastUpdatedBefore")
    if (createdAfter && lastUpdatedBefore) {
      throw new ParamError("lastUpdatedBefore goes with lastUpdatedAfter, not createdAfter")
    }
    if (lastUpdatedAfter && createdBefore) {
      throw new ParamError("createdBefore goes with createdAfter, not lastUpdatedAfter")
    }
    const statuses = strList(p, "statuses")?.map((s) => s.toUpperCase())
    const unknown = statuses?.filter(
      (s) => !(FULFILLMENT_STATUSES as readonly string[]).includes(s),
    )
    if (unknown?.length) {
      throw new ParamError(
        `unknown status ${unknown.join(", ")}; one of ${FULFILLMENT_STATUSES.join(", ")}`,
      )
    }
    const fulfilledBy = str(p, "fulfilledBy")?.toUpperCase()
    if (fulfilledBy && fulfilledBy !== "MERCHANT" && fulfilledBy !== "AMAZON") {
      throw new ParamError("fulfilledBy must be MERCHANT or AMAZON")
    }
    const nextToken = str(p, "nextToken")
    const conn = await getConnection(ctx)
    const answer = await searchOrders(conn.client, {
      marketplaceIds: marketplaces(p, conn.marketplaceIds),
      // Amazon wants exactly one of the two lower bounds: the last 7 days by default.
      ...(lastUpdatedAfter
        ? { lastUpdatedAfter, ...(lastUpdatedBefore ? { lastUpdatedBefore } : {}) }
        : {
            createdAfter: createdAfter ?? daysAgo(7, now),
            ...(createdBefore ? { createdBefore } : {}),
          }),
      ...(statuses ? { fulfillmentStatuses: statuses } : {}),
      ...(fulfilledBy ? { fulfilledBy: [fulfilledBy] } : {}),
      maxResultsPerPage: limit(p, 100, 20),
      ...(nextToken ? { paginationToken: nextToken } : {}),
    })
    return summarizeOrdersPage(answer)
  })
}

export async function ordersGet(rawParams: unknown, ctx: AmazonCtx) {
  return guarded(async () => {
    const orderId = str(asParams(rawParams), "orderId")
    if (!orderId) throw new ParamError("orderId is required")
    const conn = await getConnection(ctx)
    const answer = await getOrder(conn.client, orderId)
    if (!answer.order) {
      throw new SpApiError(404, "not_found", `Amazon returned no order ${orderId}`)
    }
    return { order: summarizeOrder(answer.order) }
  })
}

function needSellerId(sellerId: string): string {
  if (!sellerId) {
    throw new AmazonNotConnectedError(
      "connection_incomplete",
      "The Amazon connection has no seller id (merchant token): add it in Settings > Connectors > Amazon Seller.",
    )
  }
  return sellerId
}

export async function listingsSearch(rawParams: unknown, ctx: AmazonCtx) {
  return guarded(async () => {
    const p = asParams(rawParams)
    const skus = strList(p, "skus")
    if (skus && skus.length > 20) throw new ParamError("at most 20 skus per search")
    const status = str(p, "status")?.toUpperCase()
    if (status && status !== "BUYABLE" && status !== "DISCOVERABLE") {
      throw new ParamError("status must be BUYABLE or DISCOVERABLE")
    }
    const issueSeverity = str(p, "issueSeverity")?.toUpperCase()
    if (issueSeverity && issueSeverity !== "ERROR" && issueSeverity !== "WARNING") {
      throw new ParamError("issueSeverity must be ERROR or WARNING")
    }
    const nextToken = str(p, "nextToken")
    const conn = await getConnection(ctx)
    const answer = await searchListings(conn.client, {
      sellerId: needSellerId(conn.sellerId),
      marketplaceIds: marketplaces(p, conn.marketplaceIds),
      ...(skus ? { identifiers: skus, identifiersType: "SKU" } : {}),
      ...(status ? { withStatus: status } : {}),
      ...(issueSeverity ? { withIssueSeverity: issueSeverity } : {}),
      pageSize: limit(p, MAX_PAGE_SIZE, 10),
      ...(nextToken ? { pageToken: nextToken } : {}),
    })
    return summarizeListingsPage(answer)
  })
}

export async function listingsGet(rawParams: unknown, ctx: AmazonCtx) {
  return guarded(async () => {
    const p = asParams(rawParams)
    const sku = str(p, "sku")
    if (!sku) throw new ParamError("sku is required")
    const conn = await getConnection(ctx)
    const item = await getListing(conn.client, {
      sellerId: needSellerId(conn.sellerId),
      sku,
      marketplaceIds: marketplaces(p, conn.marketplaceIds),
    })
    return { listing: summarizeListing(item) }
  })
}

export async function financesTransactions(rawParams: unknown, ctx: AmazonCtx, now = Date.now()) {
  return guarded(async () => {
    const p = asParams(rawParams)
    const orderId = str(p, "orderId")
    const postedAfter = date(p, "postedAfter")
    const postedBefore = date(p, "postedBefore")
    const marketplaceId = str(p, "marketplaceId")
    const nextToken = str(p, "nextToken")
    const conn = await getConnection(ctx)
    const answer = await listTransactions(conn.client, {
      // postedAfter is required unless a related identifier is given: the last 30 days by default.
      ...(orderId
        ? { relatedIdentifierName: "ORDER_ID", relatedIdentifierValue: orderId }
        : { postedAfter: postedAfter ?? daysAgo(30, now) }),
      ...(orderId && postedAfter ? { postedAfter } : {}),
      ...(postedBefore ? { postedBefore } : {}),
      ...(marketplaceId ? { marketplaceId } : {}),
      ...(nextToken ? { nextToken } : {}),
    })
    return summarizeTransactionsPage(answer)
  })
}
