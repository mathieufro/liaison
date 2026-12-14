# Amazon Seller

Read-only connector for one Amazon seller account through the Selling Partner API (SP-API).
No write operations: it cannot confirm shipments, change prices or stock, or upload invoices.
Orders carry no personal data (no buyer name, address, email or phone).

## Tools

| Tool | SP-API operation |
|---|---|
| `connection_status` | Sellers v1 `getMarketplaceParticipations` (also the settings status check) |
| `orders_search`, `orders_get` | Orders 2026-01-01 `searchOrders`, `getOrder` (datasets FULFILLMENT, PROCEEDS, CANCELLATION) |
| `listings_search`, `listings_get` | Listings Items 2021-08-01 `searchListingsItems`, `getListingsItem` |
| `finances_transactions` | Finances 2024-06-19 `listTransactions` |

## Connection

A credentials connection named `amazon`, for a private app the seller registers and self-authorizes
in Seller Central (Primary User only): LWA client id and secret, the refresh token from
**Authorize app**, the seller id (merchant token), region (`eu`, `na`, `fe`), marketplace ids and an
optional environment (`production`, default, or `sandbox`).

The secrets never enter the app. Each call names the connection and the host exchanges the refresh
token for a Login with Amazon access token (`ctx.fetch` auth, `exchange.grant: "refresh_token"`),
caches it until shortly before it expires and sends it as `x-amz-access-token`. No AWS SigV4.

Throttled calls (429, 503) are retried up to 4 times with exponential backoff and jitter based on
`x-amzn-RateLimit-Limit`, waiting through the connection limiter. Errors carry Amazon's error code,
message and `x-amzn-RequestId`.

## Tests

- `src/amazon-seller.test.ts`: client and tools over the official static sandbox answers in
  `src/fixtures/sandbox.ts` (copied from github.com/amzn/selling-partner-api-models, commit cited).
- `src/manifest.test.ts`: manifest schema, exported handlers, allowed hosts, version.
- `src/live/sandbox-smoke.ts`: not in CI. Sends each fixture's request to the live static sandbox
  with credentials from `SPAPI_CLIENT_ID`, `SPAPI_CLIENT_SECRET`, `SPAPI_REFRESH_TOKEN`,
  `SPAPI_REGION`.
