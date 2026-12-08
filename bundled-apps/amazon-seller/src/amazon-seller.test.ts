// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The client (auth, host, retries, errors) and every tool's summary over the
// official static sandbox answers (src/fixtures/sandbox.ts), through a fake
// ctx.fetch (src/test-ctx.ts).
import { describe, expect, it } from "bun:test"
import {
  backoffMs,
  errorFor,
  hostFor,
  LWA_TOKEN_URL,
  MAX_TRIES,
  SpApiClient,
  USER_AGENT,
} from "./client"
import { parseMarketplaceIds } from "./connection"
import {
  FINANCES_TRANSACTIONS,
  LISTING_GET,
  LISTINGS_SEARCH,
  ORDER_GET_FBM,
  ORDER_GET_FULL,
  ORDERS_SEARCH_JP,
  ORDERS_SEARCH_TAX,
  SELLERS_PARTICIPATIONS,
} from "./fixtures/sandbox"
import { fakeCtx, json, SETTINGS } from "./test-ctx"
import {
  connectionStatus,
  financesTransactions,
  listingsGet,
  listingsSearch,
  ordersGet,
  ordersSearch,
} from "./tools"

const NOW = Date.parse("2026-12-08T12:00:00Z")
const BASE = "https://sandbox.sellingpartnerapi-eu.amazon.com"
/** Text from the sandbox's buyer and recipient blocks: never in a tool's answer. */
const PII = [
  "John Smith",
  "buyer-email",
  "123 Business Park",
  "150-0002",
  "deliveryAddress",
  "buyerName",
]

const ok = (fixture: { response: unknown }) => json(fixture.response)

describe("client", () => {
  it("picks the regional host, live or sandbox", () => {
    expect(hostFor("eu", "production")).toBe("https://sellingpartnerapi-eu.amazon.com")
    expect(hostFor("fe", "sandbox")).toBe("https://sandbox.sellingpartnerapi-fe.amazon.com")
  })

  it("every call names the connection's refresh-token exchange, the access-token header and the user agent", async () => {
    const f = fakeCtx({
      routes: { "/sellers/v1/marketplaceParticipations": ok(SELLERS_PARTICIPATIONS) },
    })
    await connectionStatus({}, f.ctx)
    const call = f.calls[0]!
    expect(call.url).toStartWith(`${BASE}/sellers/v1/marketplaceParticipations`)
    expect(call.auth).toEqual({
      connection: "amazon",
      scheme: "header:x-amz-access-token",
      exchange: {
        url: LWA_TOKEN_URL,
        grant: "refresh_token",
        fields: ["clientId", "clientSecret", "refreshToken"],
      },
    })
    expect(call.headers["user-agent"]).toBe(USER_AGENT)
    expect(USER_AGENT).toStartWith("Liaison/")
  })

  it("retries a 429 with a jittered backoff honouring the rate limit, at most MAX_TRIES calls", async () => {
    const f = fakeCtx({
      routes: {
        "/x": json(
          { errors: [{ code: "QuotaExceeded", message: "You exceeded your quota" }] },
          429,
          {
            "x-amzn-RateLimit-Limit": "0.5",
            "x-amzn-RequestId": "req-429",
          },
        ),
      },
    })
    const client = new SpApiClient({
      fetch: f.fetch,
      baseUrl: BASE,
      pause: (ms) => f.limiter.pause("amazon", ms),
      random: () => 1,
    })
    const err = (await client.get("/x").catch((e: unknown) => e)) as {
      code?: string
      status?: number
      requestId?: string
      message?: string
    }
    expect(f.calls).toHaveLength(MAX_TRIES)
    // 0.5 rps: a 2 s base, doubled each try.
    expect(f.pauses).toEqual([2000, 4000, 8000])
    expect([err.status, err.code, err.requestId]).toEqual([429, "rate_limited", "req-429"])
    expect(err.message).toContain("QuotaExceeded: You exceeded your quota")
  })

  it("succeeds after a 503 then a 200", async () => {
    let n = 0
    const f = fakeCtx({
      routes: { "/x": () => (++n === 1 ? json({}, 503) : json({ fine: true })) },
    })
    const client = new SpApiClient({ fetch: f.fetch, baseUrl: BASE, random: () => 0 })
    expect(await client.get<{ fine: boolean }>("/x")).toEqual({ fine: true })
    expect(f.calls).toHaveLength(2)
  })

  it("never retries a 400 and surfaces Amazon's code, message and request id", async () => {
    const f = fakeCtx({
      routes: {
        "/x": json(
          { errors: [{ code: "InvalidInput", message: "Invalid marketplaceIds", details: "" }] },
          400,
          { "x-amzn-RequestId": "req-400" },
        ),
      },
    })
    const err = (await new SpApiClient({ fetch: f.fetch, baseUrl: BASE })
      .get("/x")
      .catch((e: unknown) => e)) as { code?: string; message?: string; requestId?: string }
    expect(f.calls).toHaveLength(1)
    expect(err.code).toBe("invalid_request")
    expect(err.message).toContain("InvalidInput: Invalid marketplaceIds")
    expect(err.message).toContain("request id req-400")
  })

  it("names a refused refresh token as auth_failed with what to do", () => {
    const err = errorFor(
      json(
        { error: "invalid_grant", error_description: "The request has an invalid grant parameter" },
        400,
      ),
    )
    expect(err.code).toBe("auth_failed")
    expect(err.message).toContain("re-authorize the app in Seller Central")
  })

  it("backoff is capped at the limiter's longest pause", () => {
    expect(backoffMs(10, "0.0056", 1)).toBe(60_000)
    expect(backoffMs(1, undefined, 0)).toBe(500)
  })
})

describe("connection", () => {
  it("a missing refresh token is connection_incomplete, and nothing is sent", async () => {
    const f = fakeCtx({ settings: { values: SETTINGS.values, missing: ["refreshToken"] } })
    const out = await connectionStatus({}, f.ctx)
    expect(out).toMatchObject({ error: { code: "connection_incomplete" } })
    expect(JSON.stringify(out)).toContain("refresh token")
    expect(f.calls).toHaveLength(0)
  })

  it("no connection is not_connected; a bad region is connection_invalid", async () => {
    expect(await connectionStatus({}, fakeCtx({ settings: "throws" }).ctx)).toMatchObject({
      error: { code: "not_connected" },
    })
    const bad = fakeCtx({ settings: { values: { ...SETTINGS.values, region: "us" }, missing: [] } })
    expect(await connectionStatus({}, bad.ctx)).toMatchObject({
      error: { code: "connection_invalid" },
    })
  })

  it("parses marketplace ids", () => {
    expect(parseMarketplaceIds(" A13V1IB3VIYZZH,A1PA6795UKMFR9 ;A13V1IB3VIYZZH")).toEqual([
      "A13V1IB3VIYZZH",
      "A1PA6795UKMFR9",
    ])
  })
})

describe("connection_status", () => {
  it("summarizes the marketplaces and flags configured ones the account does not sell in", async () => {
    const f = fakeCtx({
      routes: { "/sellers/v1/marketplaceParticipations": ok(SELLERS_PARTICIPATIONS) },
    })
    const out = await connectionStatus({}, f.ctx)
    expect(out).toEqual({
      connected: true,
      region: "eu",
      environment: "sandbox",
      sellerId: "A2SELLERTEST",
      configuredMarketplaceIds: ["A13V1IB3VIYZZH", "A1PA6795UKMFR9"],
      configuredNotParticipating: ["A13V1IB3VIYZZH", "A1PA6795UKMFR9"],
      marketplaces: [
        {
          marketplaceId: "ATVPDKIKX0DER",
          country: "US",
          name: "Amazon.com",
          domain: "www.amazon.com",
          currency: "USD",
          storeName: "BestSellerStore",
          participating: true,
          hasSuspendedListings: false,
        },
      ],
    })
  })
})

describe("orders", () => {
  it("orders_search asks no personal dataset, defaults to the last 7 days, and drops buyer and recipient", async () => {
    const f = fakeCtx({ routes: { "/orders/2026-01-01/orders": ok(ORDERS_SEARCH_JP) } })
    const out = await ordersSearch({ statuses: ["shipped"] }, f.ctx, NOW)
    const q = f.calls[0]!.query
    expect(q.includedData).toBe("FULFILLMENT,PROCEEDS,CANCELLATION")
    expect(q.createdAfter).toBe("2026-12-01T12:00:00.000Z")
    expect(q.marketplaceIds).toBe("A13V1IB3VIYZZH,A1PA6795UKMFR9")
    expect(q.fulfillmentStatuses).toBe("SHIPPED")
    expect(q.lastUpdatedAfter).toBeUndefined()
    expect(out).toMatchObject({
      count: 1,
      nextToken: "2YgYW55IGNhcm5hbCBwbGVhc3VyZS4",
      orders: [
        {
          orderId: "250-1234567-8901234",
          marketplaceId: "A1VC38T7YXB528",
          status: "SHIPPED",
          fulfilledBy: "AMAZON",
          shipBy: "2024-12-25T23:59:59Z",
          programs: ["PRIME"],
          total: { amount: "19940", currency: "JPY" },
          items: [
            {
              orderItemId: "25012345678901",
              sku: "ECHO-DOT-4-JP-CHARCOAL",
              asin: "B08C1W5N87",
              quantity: 1,
              quantityUnshipped: 0,
              unitPrice: { amount: "5980", currency: "JPY" },
            },
            {
              sku: "FIRE-TV-4K-MAX-JP",
              quantity: 2,
              proceeds: { amount: "13960", currency: "JPY" },
            },
          ],
        },
      ],
    })
    const text = JSON.stringify(out)
    for (const p of PII) expect(text).not.toContain(p)
  })

  it("orders_search passes nextToken as paginationToken and refuses two lower bounds", async () => {
    const f = fakeCtx({ routes: { "/orders/2026-01-01/orders": ok(ORDERS_SEARCH_TAX) } })
    await ordersSearch(
      { lastUpdatedAfter: "2026-12-01", nextToken: "tok-2", limit: 500 },
      f.ctx,
      NOW,
    )
    expect(f.calls[0]!.query).toMatchObject({
      lastUpdatedAfter: "2026-12-01",
      paginationToken: "tok-2",
      maxResultsPerPage: "100",
    })
    expect(f.calls[0]!.query.createdAfter).toBeUndefined()
    const both = await ordersSearch(
      { createdAfter: "2026-12-01", lastUpdatedAfter: "2026-12-01" },
      f.ctx,
      NOW,
    )
    expect(both).toMatchObject({ error: { code: "invalid_params" } })
    expect(f.calls).toHaveLength(1)
  })

  it("orders_get summarizes one merchant-fulfilled order without personal data", async () => {
    const f = fakeCtx({
      routes: { "/orders/2026-01-01/orders/114-9876543-1234567": ok(ORDER_GET_FBM) },
    })
    const out = await ordersGet({ orderId: "114-9876543-1234567" }, f.ctx)
    expect(f.calls[0]!.query.includedData).toBe("FULFILLMENT,PROCEEDS,CANCELLATION")
    expect(out).toMatchObject({ order: { orderId: "114-9876543-1234567" } })
    const order = (out as { order: { items: unknown[]; status: string | null } }).order
    expect(order.items.length).toBeGreaterThan(0)
    expect(order.status).not.toBeNull()
    const full = fakeCtx({
      routes: { "/orders/2026-01-01/orders/171-9876543-2109876": ok(ORDER_GET_FULL) },
    })
    const text = JSON.stringify(await ordersGet({ orderId: "171-9876543-2109876" }, full.ctx))
    expect(text).toContain("171-9876543-2109876")
    for (const p of PII) expect(text).not.toContain(p)
    expect(await ordersGet({}, f.ctx)).toMatchObject({ error: { code: "invalid_params" } })
  })
})

describe("listings", () => {
  it("listings_search answers sku, asin per marketplace, prices, FBM stock and issues, errors first", async () => {
    const f = fakeCtx({
      routes: { "/listings/2021-08-01/items/A2SELLERTEST": ok(LISTINGS_SEARCH) },
    })
    const out = await listingsSearch({ skus: ["GM-ZDPI-9B4E"], limit: 50 }, f.ctx)
    expect(f.calls[0]!.query).toMatchObject({
      identifiersType: "SKU",
      identifiers: "GM-ZDPI-9B4E",
      includedData: "summaries,offers,fulfillmentAvailability,issues",
      pageSize: "20",
    })
    expect(out).toMatchObject({
      count: 1,
      total: 3,
      nextToken: "xsdflkj324lkjsdlkj3423klkjsdfkljlk2j34klj2l3k4jlksdjl234",
      listings: [
        {
          sku: "GM-ZDPI-9B4E",
          title: "Hardside Carry-On Spinner Suitcase Luggage",
          marketplaces: [
            { marketplaceId: "ATVPDKIKX0DER", asin: "B071VG5N9D", status: ["BUYABLE"] },
            { marketplaceId: "A2EUQ1WTGCTBG2", status: [] },
          ],
          prices: [
            { marketplaceId: "ATVPDKIKX0DER", amount: "100.00", currency: "USD" },
            { marketplaceId: "A2EUQ1WTGCTBG2", amount: "130.00", currency: "CAD" },
          ],
          fbmQuantity: 100,
          otherChannels: [],
          issueCount: 5,
        },
      ],
    })
    const listing = (
      out as { listings: Array<{ issues: Array<{ severity: string; enforcements: string[] }> }> }
    ).listings[0]!
    expect(listing.issues).toHaveLength(5)
    expect(listing.issues.every((i) => i.severity === "ERROR")).toBe(true)
    expect(listing.issues[1]!.enforcements).toEqual(["SEARCH_SUPPRESSED"])
  })

  it("listings_get reads one SKU; a missing seller id is connection_incomplete", async () => {
    const f = fakeCtx({
      routes: { "/listings/2021-08-01/items/A2SELLERTEST/GM-ZDPI-9B4E": ok(LISTING_GET) },
    })
    expect(await listingsGet({ sku: "GM-ZDPI-9B4E" }, f.ctx)).toMatchObject({
      listing: { sku: "GM-ZDPI-9B4E", fbmQuantity: 100, issueCount: 5 },
    })
    const noSeller = fakeCtx({
      settings: { values: { ...SETTINGS.values, sellerId: "" }, missing: ["sellerId"] },
    })
    expect(await listingsGet({ sku: "X" }, noSeller.ctx)).toMatchObject({
      error: { code: "connection_incomplete" },
    })
  })
})

describe("finances", () => {
  it("finances_transactions summarizes transactions with order id, settlement group and page totals", async () => {
    const f = fakeCtx({
      routes: { "/finances/2024-06-19/transactions": ok(FINANCES_TRANSACTIONS) },
    })
    const out = await financesTransactions({}, f.ctx, NOW)
    expect(f.calls[0]!.query.postedAfter).toBe("2026-11-08T12:00:00.000Z")
    expect(out).toEqual({
      count: 1,
      nextToken: "Next token value",
      pageTotals: [{ currency: "USD", amount: 10 }],
      transactions: [
        {
          transactionId: null,
          type: "Shipment",
          status: null,
          description: null,
          postedAt: "2020-07-14T03:35:13.214Z",
          amount: 10,
          currency: "USD",
          marketplaceId: "ATIV93840DER",
          orderId: "8129762527551",
          settlementGroupId: "4MVaHcsAfaYAlwlaPWrXJxrfUiKfYZ2ooWtY7528FUA",
          breakdown: [],
        },
      ],
    })
  })

  it("an order id reads that order's transactions without a default window", async () => {
    const f = fakeCtx({
      routes: { "/finances/2024-06-19/transactions": ok(FINANCES_TRANSACTIONS) },
    })
    await financesTransactions({ orderId: "171-1" }, f.ctx, NOW)
    expect(f.calls[0]!.query).toEqual({
      relatedIdentifierName: "ORDER_ID",
      relatedIdentifierValue: "171-1",
    })
  })
})
