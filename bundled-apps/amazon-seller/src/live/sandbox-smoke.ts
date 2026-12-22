// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Live smoke against Amazon's STATIC sandbox (not run in CI). It sends each
// fixture case's exact request (src/fixtures/sandbox.ts) to the regional sandbox
// host (the case's own region when it names marketplaces, else SPAPI_REGION) and
// runs the app's own summary over the answer.
//
//   SPAPI_CLIENT_ID=… SPAPI_CLIENT_SECRET=… SPAPI_REFRESH_TOKEN=… SPAPI_REGION=eu \
//     bun run src/live/sandbox-smoke.ts
//
// Credentials come from the environment only and are never printed. The Login
// with Amazon exchange the host does in production (fetch-auth refresh_token
// grant) is done here by a stand-in fetch: same form post, same header.

import {
  type FetchAnswer,
  hostFor,
  LWA_TOKEN_URL,
  REGIONS,
  type Region,
  SpApiClient,
  type SpApiFetch,
} from "../client"
import { listTransactions, summarizeTransactionsPage } from "../finances"
import {
  FINANCES_TRANSACTIONS,
  LISTINGS_SEARCH,
  ORDER_GET_FBM,
  ORDERS_SEARCH_JP,
  type SandboxCase,
  SELLERS_PARTICIPATIONS,
} from "../fixtures/sandbox"
import { getListing, searchListings, summarizeListing, summarizeListingsPage } from "../listings"
import { getOrder, searchOrders, summarizeOrder, summarizeOrdersPage } from "../orders"
import { getMarketplaceParticipations, summarizeParticipations } from "../sellers"

function env(name: string): string | undefined {
  const v = process.env[name]
  return v && v.trim() !== "" ? v.trim() : undefined
}

const clientId = env("SPAPI_CLIENT_ID")
const clientSecret = env("SPAPI_CLIENT_SECRET")
const refreshToken = env("SPAPI_REFRESH_TOKEN")
const regionRaw = (env("SPAPI_REGION") ?? "eu").toLowerCase()

if (!clientId || !clientSecret) {
  console.error("sandbox-smoke: missing SPAPI_CLIENT_ID or SPAPI_CLIENT_SECRET")
  process.exit(2)
}
if (!refreshToken) {
  console.error(
    "sandbox-smoke: missing refresh token (SPAPI_REFRESH_TOKEN): authorize the app in Seller Central first",
  )
  process.exit(2)
}
if (!(REGIONS as readonly string[]).includes(regionRaw)) {
  console.error(`sandbox-smoke: SPAPI_REGION must be one of ${REGIONS.join(", ")}`)
  process.exit(2)
}
const region = regionRaw as Region

let accessToken: string | null = null

async function exchange(): Promise<string> {
  if (accessToken) return accessToken
  const res = await fetch(LWA_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken!,
      client_id: clientId!,
      client_secret: clientSecret!,
    }).toString(),
  })
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: unknown
    error?: unknown
    error_description?: unknown
  }
  if (!res.ok || typeof body.access_token !== "string") {
    // Only the OAuth error code and description: never the request or a token.
    throw new Error(
      `LWA token exchange failed: HTTP ${res.status} ${String(body.error ?? "")} ${String(body.error_description ?? "")}`,
    )
  }
  accessToken = body.access_token
  return accessToken
}

const standInFetch: SpApiFetch = async (url, opts) => {
  const headers: Record<string, string> = { ...(opts?.headers ?? {}) }
  if (opts?.auth) headers[opts.auth.scheme.slice("header:".length)] = await exchange()
  const res = await fetch(url, { method: opts?.method ?? "GET", headers })
  const out: FetchAnswer = {
    status: res.status,
    headers: Object.fromEntries(res.headers),
    body: await res.text(),
  }
  return out
}

const clientFor = (r: Region) =>
  new SpApiClient({ fetch: standInFetch, baseUrl: hostFor(r, "sandbox") })
const client = clientFor(region)
// A regional sandbox refuses another region's marketplace ids, so a case that
// names marketplaces goes to its own region: Japan is `fe`, the US and Canada `na`.
const feClient = clientFor("fe")
const naClient = clientFor("na")

function list(c: SandboxCase, key: string): string[] {
  const v = c.request[key]
  return Array.isArray(v) ? v.map(String) : []
}
function text(c: SandboxCase, key: string): string | undefined {
  const v = c.request[key]
  return typeof v === "string" ? v : undefined
}

const steps: Array<[string, () => Promise<string>]> = [
  [
    "connection_status (getMarketplaceParticipations)",
    async () => {
      const m = summarizeParticipations(await getMarketplaceParticipations(client))
      return `${m.length} marketplace(s), first ${m[0]?.marketplaceId ?? "none"}`
    },
  ],
  [
    "orders_search (searchOrders)",
    async () => {
      const c = ORDERS_SEARCH_JP
      const page = summarizeOrdersPage(
        await searchOrders(feClient, {
          marketplaceIds: list(c, "marketplaceIds"),
          createdAfter: text(c, "createdAfter")!,
          includedData: list(c, "includedData"),
        }),
      )
      const leaked = /buyerName|deliveryAddress|buyerEmail/.test(JSON.stringify(page))
      return `${page.count} order(s), nextToken ${page.nextToken ? "yes" : "no"}, personal data in summary: ${leaked}`
    },
  ],
  [
    "orders_get (getOrder)",
    async () => {
      const c = ORDER_GET_FBM
      const a = await getOrder(client, text(c, "orderId")!, list(c, "includedData"))
      return a.order ? `order ${summarizeOrder(a.order).orderId}` : "no order"
    },
  ],
  [
    "listings_search (searchListingsItems)",
    async () => {
      const c = LISTINGS_SEARCH
      const page = summarizeListingsPage(
        await searchListings(naClient, {
          sellerId: "SANDBOX",
          marketplaceIds: list(c, "marketplaceIds"),
          identifiers: list(c, "identifiers"),
          identifiersType: text(c, "identifiersType")!,
          includedData: list(c, "includedData"),
          pageSize: 1,
        }),
      )
      return `${page.count} listing(s), fbmQuantity ${page.listings[0]?.fbmQuantity ?? "none"}`
    },
  ],
  [
    "listings_get (getListingsItem)",
    async () => {
      const item = await getListing(naClient, {
        sellerId: "SANDBOX",
        sku: "GM-ZDPI-9B4E",
        marketplaceIds: ["ATVPDKIKX0DER"],
      })
      return `sku ${summarizeListing(item).sku}`
    },
  ],
  [
    "finances_transactions (listTransactions)",
    async () => {
      const c = FINANCES_TRANSACTIONS
      const page = summarizeTransactionsPage(
        await listTransactions(client, {
          postedAfter: text(c, "postedAfter")!,
          nextToken: text(c, "nextToken")!,
        }),
      )
      return `${page.count} transaction(s)`
    },
  ],
]

let failed = 0
for (const [name, run] of steps) {
  try {
    console.log(`PASS ${name}: ${await run()}`)
  } catch (err) {
    failed++
    console.log(`FAIL ${name}: ${err instanceof Error ? err.message : String(err)}`)
  }
}
console.log(
  `sandbox-smoke: ${steps.length - failed}/${steps.length} passed (${SELLERS_PARTICIPATIONS.source.split("#")[0]} et al.)`,
)
process.exit(failed === 0 ? 0 : 1)
