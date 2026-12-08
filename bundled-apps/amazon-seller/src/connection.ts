// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The `amazon` credentials connection: its readable settings (region,
// marketplaces, environment, seller id) and a client wired to ctx.fetch. The
// secrets (client id and secret, refresh token) are only checked for presence
// (`getSettings` names the empty fields); the host sends them to Login with
// Amazon itself.

import { readConnectionSettings } from "@liaison/app-sdk/connection-credentials"
import {
  CONNECTION,
  ENVIRONMENTS,
  type Environment,
  hostFor,
  REGIONS,
  type Region,
  SpApiClient,
  type SpApiFetch,
} from "./client"

const REQUIRED_KEYS = [
  "clientId",
  "clientSecret",
  "refreshToken",
  "region",
  "marketplaceIds",
  "sellerId",
] as const

export interface AmazonCtx {
  fetch: SpApiFetch
  connections: unknown
  limiter?: { pause?: (connection: string, ms: number) => Promise<number | null> }
}

export interface AmazonConnection {
  client: SpApiClient
  region: Region
  environment: Environment
  marketplaceIds: string[]
  sellerId: string
}

/** No usable `amazon` connection. `code` is what the tool answers. */
export class AmazonNotConnectedError extends Error {
  readonly code: "not_connected" | "connection_incomplete" | "connection_invalid"
  constructor(code: AmazonNotConnectedError["code"], message: string) {
    super(message)
    this.name = "AmazonNotConnectedError"
    this.code = code
  }
}

const FIELD_LABEL: Record<(typeof REQUIRED_KEYS)[number], string> = {
  clientId: "LWA client id",
  clientSecret: "LWA client secret",
  refreshToken: "refresh token (Seller Central > Develop Apps > Authorize app)",
  region: "region",
  marketplaceIds: "marketplace ids",
  sellerId: "seller id (merchant token)",
}

/** `A13V1IB3VIYZZH, A1PA6795UKMFR9` -> the ids, trimmed, deduplicated. */
export function parseMarketplaceIds(raw: string): string[] {
  const out: string[] = []
  for (const part of raw.split(/[\s,;]+/)) {
    const id = part.trim()
    if (id && !out.includes(id)) out.push(id)
  }
  return out
}

/** The connection's settings and an SP-API client, or a typed not-connected error. */
export async function getConnection(ctx: AmazonCtx): Promise<AmazonConnection> {
  const read = await readConnectionSettings(ctx.connections, CONNECTION, REQUIRED_KEYS)
  if (!read.ok) {
    if (read.reason === "incomplete") {
      throw new AmazonNotConnectedError(
        "connection_incomplete",
        `The Amazon connection is missing: ${read.missing.map((k) => FIELD_LABEL[k]).join(", ")}. Complete it in Settings > Connectors > Amazon Seller.`,
      )
    }
    throw new AmazonNotConnectedError(
      "not_connected",
      "No Amazon seller account is connected. Connect one in Settings > Connectors > Amazon Seller.",
    )
  }
  const v = read.values
  const region = (v.region ?? "").trim().toLowerCase()
  if (!(REGIONS as readonly string[]).includes(region)) {
    throw new AmazonNotConnectedError(
      "connection_invalid",
      `The Amazon connection's region must be one of ${REGIONS.join(", ")}, got "${v.region ?? ""}".`,
    )
  }
  const envRaw = (v.environment ?? "").trim().toLowerCase() || "production"
  if (!(ENVIRONMENTS as readonly string[]).includes(envRaw)) {
    throw new AmazonNotConnectedError(
      "connection_invalid",
      `The Amazon connection's environment must be production or sandbox, got "${v.environment ?? ""}".`,
    )
  }
  const marketplaceIds = parseMarketplaceIds(v.marketplaceIds ?? "")
  if (marketplaceIds.length === 0) {
    throw new AmazonNotConnectedError(
      "connection_invalid",
      "The Amazon connection names no marketplace id.",
    )
  }
  const sellerId = (v.sellerId ?? "").trim()
  const environment = envRaw as Environment
  const pause = ctx.limiter?.pause
  const client = new SpApiClient({
    fetch: ctx.fetch,
    baseUrl: hostFor(region as Region, environment),
    ...(typeof pause === "function"
      ? { pause: (ms: number) => pause.call(ctx.limiter, CONNECTION, ms) }
      : {}),
  })
  return { client, region: region as Region, environment, marketplaceIds, sellerId }
}
