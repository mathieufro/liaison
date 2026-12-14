// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Sellers API v1 getMarketplaceParticipations: the marketplaces the connected
// account sells in. The cheapest authenticated read, so it is also the
// connection's status check.

import type { SpApiClient } from "./client"

export const PARTICIPATIONS_PATH = "/sellers/v1/marketplaceParticipations"

interface RawParticipation {
  marketplace?: {
    id?: string
    countryCode?: string
    name?: string
    defaultCurrencyCode?: string
    domainName?: string
  }
  storeName?: string
  participation?: { isParticipating?: boolean; hasSuspendedListings?: boolean }
}

export interface ParticipationsAnswer {
  payload?: RawParticipation[]
}

export interface MarketplaceSummary {
  marketplaceId: string | null
  country: string | null
  name: string | null
  domain: string | null
  currency: string | null
  storeName: string | null
  participating: boolean
  hasSuspendedListings: boolean
}

export function summarizeParticipations(a: ParticipationsAnswer): MarketplaceSummary[] {
  return (a.payload ?? []).map((p) => ({
    marketplaceId: p.marketplace?.id ?? null,
    country: p.marketplace?.countryCode ?? null,
    name: p.marketplace?.name ?? null,
    domain: p.marketplace?.domainName ?? null,
    currency: p.marketplace?.defaultCurrencyCode ?? null,
    storeName: p.storeName ?? null,
    participating: p.participation?.isParticipating === true,
    hasSuspendedListings: p.participation?.hasSuspendedListings === true,
  }))
}

export async function getMarketplaceParticipations(
  client: SpApiClient,
): Promise<ParticipationsAnswer> {
  return client.get<ParticipationsAnswer>(PARTICIPATIONS_PATH)
}
