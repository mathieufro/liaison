// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Where the price grid comes from: the shop's delivery profile (Shopify stays the
// source of truth; the rates can be inactive so checkout shows only the carrier's),
// or a grid written in the config. A profile grid is cached in the app's store for
// five minutes and served stale when Shopify cannot be reached.
import type { AppContext } from "@liaison/app-sdk"
import type { ShopifyClient } from "../lib/shopify-client"
import type { Grid, GridBracket, GridService, GridSource, GridZone } from "./config"

/** The part of the app context the shipping code reads: its store and its logger. */
export type ShippingStoreCtx = Pick<AppContext, "store" | "logger">

export const SHIPPING_COLLECTION = "shipping"
export const GRID_CACHE_DOC = "grid_cache"
export const GRID_CACHE_MAX_AGE_MS = 5 * 60 * 1000

const GRAMS_PER_UNIT: Record<string, number> = {
  GRAMS: 1,
  KILOGRAMS: 1000,
  OUNCES: 28.349523125,
  POUNDS: 453.59237,
}

export const DEFAULT_PROFILE_QUERY = `
  query ShippingDefaultProfile {
    deliveryProfiles(first: 25) { nodes { id name default } }
  }
`

export const PROFILE_GRID_QUERY = `
  query ShippingProfileGrid($id: ID!) {
    shop { currencyCode }
    deliveryProfile(id: $id) {
      id
      name
      profileLocationGroups {
        locationGroup { id }
        locationGroupZones(first: 100) {
          nodes {
            zone { id name countries { code { countryCode restOfWorld } } }
            methodDefinitions(first: 100) {
              nodes {
                id
                name
                active
                rateProvider {
                  __typename
                  ... on DeliveryRateDefinition { price { amount currencyCode } }
                  ... on DeliveryParticipant { carrierService { id } }
                }
                methodConditions {
                  field
                  operator
                  conditionCriteria {
                    __typename
                    ... on Weight { unit value }
                    ... on MoneyV2 { amount currencyCode }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
`

export interface ProfileMethod {
  id: string
  name: string
  active: boolean
  rateProvider:
    | { __typename: "DeliveryRateDefinition"; price: { amount: string; currencyCode: string } }
    | { __typename: "DeliveryParticipant"; carrierService: { id: string } }
    | { __typename: string }
  methodConditions: Array<{
    field: string
    operator: string
    conditionCriteria:
      | { __typename: "Weight"; unit: string; value: number }
      | { __typename: "MoneyV2"; amount: string; currencyCode: string }
      | { __typename: string }
  }>
}

export interface ProfileZone {
  zone: {
    id: string
    name: string
    countries: Array<{ code: { countryCode: string | null; restOfWorld: boolean } }>
  }
  methodDefinitions: { nodes: ProfileMethod[] }
}

export interface ProfileGridData {
  shop: { currencyCode: string }
  deliveryProfile: {
    id: string
    name: string
    profileLocationGroups: Array<{
      locationGroup: { id: string }
      locationGroupZones: { nodes: ProfileZone[] }
    }>
  } | null
}

type ProfileSource = Extract<GridSource, { source: "shopify_profile" }>

function bracketOf(method: ProfileMethod): GridBracket | null {
  const provider = method.rateProvider
  if (provider.__typename !== "DeliveryRateDefinition" || !("price" in provider)) return null
  const bracket: GridBracket = { price: Number(provider.price.amount) }
  for (const c of method.methodConditions) {
    const crit = c.conditionCriteria
    const isMin = c.operator === "GREATER_THAN_OR_EQUAL_TO"
    if (c.field === "TOTAL_WEIGHT" && "unit" in crit) {
      const g = crit.value * (GRAMS_PER_UNIT[crit.unit] ?? Number.NaN)
      if (!Number.isFinite(g))
        throw new Error(`unknown weight unit ${crit.unit} on rate ${method.name}`)
      if (isMin) bracket.minGrams = g
      else bracket.maxGrams = g
    } else if (c.field === "TOTAL_PRICE" && "amount" in crit) {
      if (isMin) bracket.minSubtotal = Number(crit.amount)
      else bracket.maxSubtotal = Number(crit.amount)
    }
  }
  return bracket
}

/**
 * The grid of a delivery profile: per configured service, in every zone, the rates
 * named like its `methodName` (case-insensitive, active or not) as brackets. Zones
 * where the service has no rate are left out.
 */
export function gridFromProfile(data: ProfileGridData, source: ProfileSource): Grid {
  const profile = data.deliveryProfile
  if (!profile) throw new Error("the delivery profile was not found")
  const zones = profile.profileLocationGroups.flatMap((g) => g.locationGroupZones.nodes)
  const services: GridService[] = source.services.map((s) => {
    const wanted = s.methodName.toLowerCase()
    const serviceZones: GridZone[] = []
    for (const z of zones) {
      const brackets = z.methodDefinitions.nodes
        .filter((m) => m.name.trim().toLowerCase() === wanted)
        .map(bracketOf)
        .filter((b): b is GridBracket => b !== null)
      if (brackets.length === 0) continue
      serviceZones.push({
        name: z.zone.name,
        countries: z.zone.countries
          .map((c) => c.code.countryCode)
          .filter((c): c is string => typeof c === "string"),
        restOfWorld: z.zone.countries.some((c) => c.code.restOfWorld),
        brackets,
      })
    }
    return {
      name: s.name ?? s.methodName,
      ...(s.code ? { code: s.code } : {}),
      ...(s.description ? { description: s.description } : {}),
      zones: serviceZones,
    }
  })
  if (services.every((s) => s.zones.length === 0)) {
    const names = source.services.map((s) => s.methodName).join(", ")
    throw new Error(`the delivery profile "${profile.name}" has no rate named ${names}`)
  }
  return { currency: data.shop.currencyCode, services }
}

/** The profile named, else the shop's default one. */
export async function resolveProfileId(
  client: ShopifyClient,
  profileId: string | undefined,
): Promise<string> {
  if (profileId) return profileId
  const data = await client.query<{
    deliveryProfiles?: { nodes?: Array<{ id: string; default: boolean }> }
  }>(DEFAULT_PROFILE_QUERY)
  const def = data.deliveryProfiles?.nodes?.find((p) => p.default)
  if (!def) throw new Error("the shop has no default delivery profile")
  return def.id
}

/** A delivery profile's zones and rates, as Shopify answers them. */
export async function fetchProfile(
  client: ShopifyClient,
  profileId: string,
): Promise<ProfileGridData> {
  return client.query<ProfileGridData>(PROFILE_GRID_QUERY, { id: profileId })
}

export async function fetchProfileGrid(
  client: ShopifyClient,
  source: ProfileSource,
): Promise<Grid> {
  const data = await fetchProfile(client, await resolveProfileId(client, source.profileId))
  return gridFromProfile(data, source)
}

interface GridCacheDoc {
  key: string
  fetchedAt: number
  grid: Grid
}

/**
 * The grid of a source. A config grid as written; a profile grid from the cache when
 * younger than five minutes, else from Shopify (then cached), else the stale cache
 * when Shopify fails. Throws when there is no grid at all.
 */
export async function loadGrid(
  ctx: ShippingStoreCtx,
  source: GridSource,
  client: () => Promise<ShopifyClient>,
  now: number = Date.now(),
): Promise<{ grid: Grid; cachedAt: number | null }> {
  if (source.source === "config") {
    return { grid: { currency: source.currency, services: source.services }, cachedAt: null }
  }
  const key = JSON.stringify(source)
  const cached = await ctx.store.get<GridCacheDoc>(SHIPPING_COLLECTION, GRID_CACHE_DOC)
  const usable = cached && cached.data.key === key ? cached.data : null
  if (usable && now - usable.fetchedAt < GRID_CACHE_MAX_AGE_MS) {
    return { grid: usable.grid, cachedAt: usable.fetchedAt }
  }
  let grid: Grid
  try {
    grid = await fetchProfileGrid(await client(), source)
  } catch (err) {
    if (usable) {
      ctx.logger.warn("shipping grid: Shopify unreachable, serving the cached grid", {
        err: String(err),
        ageMs: now - usable.fetchedAt,
      })
      return { grid: usable.grid, cachedAt: usable.fetchedAt }
    }
    throw err
  }
  try {
    await ctx.store.set<GridCacheDoc>(SHIPPING_COLLECTION, GRID_CACHE_DOC, {
      key,
      fetchedAt: now,
      grid,
    })
  } catch (err) {
    ctx.logger.warn("shipping grid: cache write failed", { err: String(err) })
  }
  return { grid, cachedAt: now }
}
