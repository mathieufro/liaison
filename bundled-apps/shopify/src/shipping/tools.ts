// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The agent's shipping tools: read and set the policy (set is gated), preview the
// rates a cart would get and why, and see or register the carrier service that
// makes Shopify ask Liaison for its rates at checkout (register is gated).
import type { AppContext } from "@liaison/app-sdk"
import { resolveCallbackBase } from "../connection"
import { getShopifyClient } from "../lib/get-client"
import { runOrgId } from "../lib/run-identity"
import type { ShopifyClient, ShopifyError } from "../lib/shopify-client"
import {
  type CarrierRequest,
  type CartEnrichment,
  CONFIG_DOC,
  lazyClient,
  loadShippingConfig,
  quoteRequest,
  readProperties,
  SHOPIFY_CHANNEL,
  toCarrierRates,
} from "./carrier"
import { configForChannel, type GridSource, parseShippingConfig } from "./config"
import {
  fetchProfile,
  GRID_CACHE_DOC,
  loadGrid,
  type ProfileGridData,
  resolveProfileId,
  SHIPPING_COLLECTION,
  type ShippingStoreCtx,
} from "./grid-source"

export const CARRIER_ENDPOINT = "carrier-rates"
export const DEFAULT_CARRIER_NAME = "Liaison shipping rates"
/** The carrier service `carrier_service_register` last created or updated: `{ id, name }`. */
export const CARRIER_DOC = "carrier"

type ToolError = { error: { code: string; message: string; errors?: unknown } }

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export async function shipping_rules_get(
  _params: Record<string, unknown>,
  ctx: Pick<AppContext, "store">,
): Promise<{ configured: boolean; config: unknown; updatedAt: string | null; invalid?: unknown }> {
  const doc = await ctx.store.get(SHIPPING_COLLECTION, CONFIG_DOC)
  if (!doc) return { configured: false, config: null, updatedAt: null }
  const parsed = parseShippingConfig(doc.data)
  return {
    configured: parsed.ok,
    config: parsed.ok ? parsed.config : doc.data,
    updatedAt: doc.updatedAt,
    ...(parsed.ok ? {} : { invalid: parsed.errors }),
  }
}

function invalidConfig(errors: Array<{ path: string; message: string }>): ToolError {
  const listed = errors.slice(0, 10).map((e) => `${e.path}: ${e.message}`)
  return {
    error: {
      code: "invalid_config",
      message: `The shipping config is invalid. ${listed.join("; ")}`,
      errors,
    },
  }
}

/** Stage-time check of `shipping_rules_set`: a config that cannot be saved is never sent for approval. */
export async function shipping_rules_set_preflight(
  params: Record<string, unknown>,
): Promise<{ ok: true } | ToolError> {
  const parsed = parseShippingConfig(params.config)
  return parsed.ok ? { ok: true } : invalidConfig(parsed.errors)
}

export async function shipping_rules_set(
  params: Record<string, unknown>,
  ctx: Pick<AppContext, "store">,
): Promise<{ saved: true; rules: number; gridSource: string } | ToolError> {
  const parsed = parseShippingConfig(params.config)
  if (!parsed.ok) return invalidConfig(parsed.errors)
  await ctx.store.set(SHIPPING_COLLECTION, CONFIG_DOC, parsed.config)
  // The next rate request reads the grid again (the source may have changed).
  await ctx.store.delete(SHIPPING_COLLECTION, GRID_CACHE_DOC)
  return { saved: true, rules: parsed.config.rules.length, gridSource: parsed.config.grid.source }
}

const num = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null)

/** The preview's cart as the rate request Shopify would send (prices in subunits). */
function previewRequest(
  params: Record<string, unknown>,
  currency: string,
): CarrierRequest | string {
  const country = str(params.country)
  if (!country) return "country is required (two letters, e.g. FR)"
  if (!Array.isArray(params.lines) || params.lines.length === 0)
    return "lines needs at least one line"
  const items: CarrierRequest["items"] = []
  for (const [i, l] of params.lines.entries()) {
    if (!isRec(l) || typeof l.price !== "number") return `lines[${i}].price is required`
    const properties = readProperties(l.properties)
    items.push({
      quantity: num(l.quantity, 1),
      grams: num(l.grams, 0),
      price: Math.round(l.price * 100),
      requires_shipping: l.requires_shipping !== false,
      sku: str(l.sku),
      product_id: str(l.product_id),
      variant_id: str(l.variant_id),
      ...(properties ? { properties } : {}),
    })
  }
  const subtotal =
    typeof params.subtotal === "number" ? Math.round(params.subtotal * 100) : undefined
  const tags = Array.isArray(params.customer_tags)
    ? params.customer_tags.filter((t): t is string => typeof t === "string")
    : null
  return {
    destination: {
      country: country.toUpperCase(),
      province: str(params.province),
      postal_code: str(params.zip),
    },
    items,
    currency,
    ...(subtotal !== undefined ? { order_totals: { subtotal_price: subtotal } } : {}),
    ...(tags ? { customer: { tags } } : {}),
  }
}

/**
 * The rates a cart would get, exactly as the carrier endpoint computes them, with
 * the rule that fired (or why each rule did not) for every service. Read-only:
 * this is how a policy is checked without a checkout.
 */
export async function shipping_rates_preview(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<unknown> {
  return previewRates(ctx, params, lazyClient(ctx))
}

/** `shipping_rates_preview` with its Shopify client given (read only when a rule needs it). */
export async function previewRates(
  ctx: ShippingStoreCtx,
  params: Record<string, unknown>,
  client: () => Promise<ShopifyClient>,
): Promise<unknown> {
  const loaded = await loadShippingConfig(ctx)
  if (!loaded.ok) return { error: { code: "not_configured", message: loaded.reason } }
  const channel = str(params.channel) ?? SHOPIFY_CHANNEL
  const { grid: source, rules } = configForChannel(loaded.config, channel)
  let grid: Awaited<ReturnType<typeof loadGrid>>
  try {
    grid = await loadGrid(ctx, source, client)
  } catch (err) {
    return { error: { code: "no_grid", message: `No shipping grid: ${String(err)}` } }
  }
  const req = previewRequest(params, grid.grid.currency)
  if (typeof req === "string") return { error: { code: "invalid_cart", message: req } }

  // The buyer's prices may be given (a cart's subtotal in its currency); else they are read
  // from Shopify like at checkout: the same path, so a preview never says what checkout will not.
  const presentCurrency = str(params.presentment_currency)
  const presentSubtotal =
    typeof params.presentment_subtotal === "number" ? params.presentment_subtotal : null
  const sent = req.items.reduce((n, i) => n + (i.price / 100) * i.quantity, 0)
  const given: CartEnrichment =
    presentCurrency && presentSubtotal !== null
      ? {
          presentment: {
            currency: presentCurrency.toUpperCase(),
            subtotal: presentSubtotal,
            perShopUnit: sent > 0 ? presentSubtotal / sent : 0,
          },
        }
      : {}
  const quoted = await quoteRequest(grid.grid, rules, loaded.config, req, client, given)
  const result = quoted.quote
  const warnings = [
    ...(quoted.hints?.problems ?? []).map((p) => `non-shipping hint counted as 0: ${p}`),
    ...quoted.warnings,
  ]
  return {
    channel,
    currency: result.currency,
    rates: result.rates,
    explanation: result.explanation,
    notes: result.notes,
    nonShippingHints: result.nonShippingHints,
    warnings,
    gridCachedAt: grid.cachedAt ? new Date(grid.cachedAt).toISOString() : null,
    carrierResponse: { rates: toCarrierRates(result) },
  }
}

const CARRIER_SERVICES_QUERY = `
  query ShippingCarrierServices {
    carrierServices(first: 50) {
      nodes { id name callbackUrl active supportsServiceDiscovery }
    }
  }
`

export interface CarrierService {
  id: string
  name: string | null
  callbackUrl: string | null
  active: boolean
  supportsServiceDiscovery: boolean
}

async function listCarrierServices(client: ShopifyClient): Promise<CarrierService[]> {
  const data = await client.query<{ carrierServices?: { nodes?: CarrierService[] } }>(
    CARRIER_SERVICES_QUERY,
  )
  return data.carrierServices?.nodes ?? []
}

/** The carrier service this org registered last, as `carrier_service_register` stored it. */
async function storedCarrier(ctx: ShippingStoreCtx): Promise<{ id?: string; name?: string }> {
  const doc = await ctx.store.get<Record<string, unknown>>(SHIPPING_COLLECTION, CARRIER_DOC)
  const data = doc?.data
  if (!isRec(data)) return {}
  return {
    ...(typeof data.id === "string" ? { id: data.id } : {}),
    ...(typeof data.name === "string" ? { name: data.name } : {}),
  }
}

export type CarrierMatch = "id" | "callbackUrl" | "name"

/**
 * This org's carrier service among the store's: the id it registered, else the one calling this
 * org's `carrier-rates` endpoint, else (Shopify may read the callback back as null) the one with
 * no readable callback that bears the registered name. A service calling another URL is never
 * taken by its name: it may be another server's.
 */
export function findOwnCarrier(
  services: CarrierService[],
  path: string,
  known: { id?: string; name?: string },
): { service: CarrierService; matchedBy: CarrierMatch } | null {
  const byId = known.id ? services.find((s) => s.id === known.id) : undefined
  if (byId) return { service: byId, matchedBy: "id" }
  const byUrl = services.find((s) => s.callbackUrl?.endsWith(path))
  if (byUrl) return { service: byUrl, matchedBy: "callbackUrl" }
  const name = known.name ?? DEFAULT_CARRIER_NAME
  const byName = services.find((s) => !s.callbackUrl && s.name === name)
  return byName ? { service: byName, matchedBy: "name" } : null
}

/** This org's carrier service: the one whose callback is this org's `carrier-rates` endpoint. */
async function ownCarrierPath(ctx: AppContext): Promise<string> {
  return `/webhooks/${await runOrgId(ctx)}/shopify/${CARRIER_ENDPOINT}`
}

/**
 * A Shopify failure as the caller should read it: what was being done and Shopify's own words,
 * with the scope the app needs when Shopify refused for lack of it.
 */
export function shopifyFailure(step: string, err: unknown): ToolError {
  const e = err as ShopifyError | null
  const message = err instanceof Error ? err.message : String(err)
  const denied =
    e?.code === "SCOPE_DENIED" ||
    /access denied|required access|read_shipping|write_shipping/i.test(message)
  if (denied) {
    return {
      error: {
        code: "shopify_scope_missing",
        message: `${step}: ${message}. The store's grant lacks shipping access (read_shipping and write_shipping): deploy the Shopify app configuration again, then Reconnect the store in Liaison.`,
      },
    }
  }
  if (e?.code === "CONNECTION_LOST") {
    return {
      error: {
        code: "shopify_connection_lost",
        message: `${step}: ${message}. Reconnect the store in Liaison.`,
      },
    }
  }
  return { error: { code: "shopify_error", message: `${step}: ${message}` } }
}

/** The zones of a profile and whether the carrier service is offered in each. */
function zonesWithCarrier(data: ProfileGridData, carrierId: string | null) {
  const out: Array<{ locationGroupId: string; zoneId: string; zone: string; hasCarrier: boolean }> =
    []
  for (const group of data.deliveryProfile?.profileLocationGroups ?? []) {
    for (const z of group.locationGroupZones.nodes) {
      const hasCarrier =
        carrierId !== null &&
        z.methodDefinitions.nodes.some(
          (m) =>
            "carrierService" in m.rateProvider && m.rateProvider.carrierService.id === carrierId,
        )
      out.push({
        locationGroupId: group.locationGroup.id,
        zoneId: z.zone.id,
        zone: z.zone.name,
        hasCarrier,
      })
    }
  }
  return out
}

/** The profile the carrier service goes into: the grid's, else the shop's default one. */
function gridProfileId(source: GridSource | null): string | undefined {
  return source?.source === "shopify_profile" ? source.profileId : undefined
}

export async function carrier_service_status(
  _params: Record<string, unknown>,
  ctx: AppContext,
): Promise<unknown> {
  let client: ShopifyClient
  try {
    client = await getShopifyClient(ctx)
  } catch (err) {
    return shopifyFailure("Could not open the Shopify connection", err)
  }
  return carrierStatus(ctx, client, await ownCarrierPath(ctx))
}

/** `carrier_service_status` with its client and this org's callback path given. */
export async function carrierStatus(
  ctx: ShippingStoreCtx,
  client: ShopifyClient,
  path: string,
): Promise<unknown> {
  let services: CarrierService[]
  try {
    services = await listCarrierServices(client)
  } catch (err) {
    return shopifyFailure("Shopify refused to list the store's carrier services", err)
  }
  const match = findOwnCarrier(services, path, await storedCarrier(ctx))
  const own = match?.service ?? null
  const loaded = await loadShippingConfig(ctx)
  let grid: unknown = null
  let zones: unknown = null
  if (loaded.ok) {
    const { grid: source } = configForChannel(loaded.config, SHOPIFY_CHANNEL)
    try {
      const g = await loadGrid(ctx, source, async () => client)
      grid = {
        source: source.source,
        currency: g.grid.currency,
        services: g.grid.services.map((s) => ({ name: s.name, zones: s.zones.map((z) => z.name) })),
      }
    } catch (err) {
      grid = { error: String(err) }
    }
    if (source.source === "shopify_profile") {
      try {
        const data = await fetchProfile(client, await resolveProfileId(client, source.profileId))
        zones = zonesWithCarrier(data, own?.id ?? null)
      } catch (err) {
        zones = { error: String(err) }
      }
    }
  }
  return {
    carrierService: own,
    ...(match ? { matchedBy: match.matchedBy } : {}),
    expectedCallbackPath: path,
    otherCarrierServices: services
      .filter((s) => s !== own)
      .map((s) => ({ id: s.id, name: s.name, active: s.active })),
    configured: loaded.ok,
    ...(loaded.ok ? {} : { configProblem: loaded.reason }),
    grid,
    profileZones: zones,
  }
}

interface UserError {
  field?: string[] | null
  message: string
}

const CARRIER_CREATE = `
  mutation ShippingCarrierCreate($input: DeliveryCarrierServiceCreateInput!) {
    carrierServiceCreate(input: $input) {
      carrierService { id name callbackUrl active supportsServiceDiscovery }
      userErrors { field message }
    }
  }
`
const CARRIER_UPDATE = `
  mutation ShippingCarrierUpdate($input: DeliveryCarrierServiceUpdateInput!) {
    carrierServiceUpdate(input: $input) {
      carrierService { id name callbackUrl active supportsServiceDiscovery }
      userErrors { field message }
    }
  }
`
const PROFILE_UPDATE = `
  mutation ShippingProfileAttachCarrier($id: ID!, $profile: DeliveryProfileInput!) {
    deliveryProfileUpdate(id: $id, profile: $profile) {
      profile { id }
      userErrors { field message }
    }
  }
`

function userErrorText(errors: UserError[] | undefined): string | null {
  if (!errors || errors.length === 0) return null
  return errors.map((e) => `${(e.field ?? []).join(".") || "input"}: ${e.message}`).join("; ")
}

const CALLBACK_BASE_UNKNOWN: ToolError = {
  error: {
    code: "callback_base_unknown",
    message:
      "Could not tell this server's public URL from the shop's webhook subscriptions; pass callback_base_url (e.g. https://liaison.example.com).",
  },
}

/**
 * Stage-time check of `carrier_service_register`: a call whose callback URL cannot be
 * known is refused before it is sent for approval, so the agent passes callback_base_url
 * instead of the approver meeting the refusal.
 */
export async function carrier_service_register_preflight(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<{ ok: true } | ToolError> {
  const base = await resolveCallbackBase(ctx, str(params.callback_base_url) ?? undefined)
  return base ? { ok: true } : CALLBACK_BASE_UNKNOWN
}

/**
 * Create (or re-point and reactivate) this org's carrier service at its
 * `carrier-rates` callback, then offer it in every zone of the grid's delivery
 * profile that does not offer it yet. Gated: it changes what buyers see at checkout.
 */
export async function carrier_service_register(
  params: Record<string, unknown>,
  ctx: AppContext,
): Promise<unknown> {
  const base = await resolveCallbackBase(ctx, str(params.callback_base_url) ?? undefined)
  if (!base) return CALLBACK_BASE_UNKNOWN
  const path = await ownCarrierPath(ctx)
  let client: ShopifyClient
  try {
    client = await getShopifyClient(ctx)
  } catch (err) {
    return shopifyFailure("Could not open the Shopify connection", err)
  }
  return registerCarrier(ctx, client, {
    path,
    callbackUrl: `${base}${path}`,
    name: str(params.name) ?? DEFAULT_CARRIER_NAME,
    attach: params.attach_to_profile !== false,
  })
}

/** `carrier_service_register` with its client, callback and options given. */
export async function registerCarrier(
  ctx: ShippingStoreCtx,
  client: ShopifyClient,
  opts: { path: string; callbackUrl: string; name: string; attach: boolean },
): Promise<unknown> {
  const { path, callbackUrl, name } = opts
  let own: CarrierService | null
  try {
    own =
      findOwnCarrier(await listCarrierServices(client), path, await storedCarrier(ctx))?.service ??
      null
  } catch (err) {
    return shopifyFailure("Shopify refused to list the store's carrier services", err)
  }

  let carrier: CarrierService
  try {
    if (own) {
      const data = await client.query<{
        carrierServiceUpdate?: { carrierService?: CarrierService | null; userErrors?: UserError[] }
      }>(CARRIER_UPDATE, {
        input: { id: own.id, name, callbackUrl, active: true, supportsServiceDiscovery: true },
      })
      const problem = userErrorText(data.carrierServiceUpdate?.userErrors)
      if (problem || !data.carrierServiceUpdate?.carrierService) {
        return {
          error: {
            code: "shopify_user_error",
            message: `carrierServiceUpdate: ${problem ?? "no service returned"}`,
          },
        }
      }
      carrier = data.carrierServiceUpdate.carrierService
    } else {
      const data = await client.query<{
        carrierServiceCreate?: { carrierService?: CarrierService | null; userErrors?: UserError[] }
      }>(CARRIER_CREATE, {
        input: { name, callbackUrl, active: true, supportsServiceDiscovery: true },
      })
      const problem = userErrorText(data.carrierServiceCreate?.userErrors)
      if (problem || !data.carrierServiceCreate?.carrierService) {
        return {
          error: {
            code: "shopify_user_error",
            message: `carrierServiceCreate: ${problem ?? "no service returned"}. The store needs carrier-calculated shipping (Advanced plan or higher, or the feature added to its plan).`,
          },
        }
      }
      carrier = data.carrierServiceCreate.carrierService
    }
  } catch (err) {
    return shopifyFailure(
      `Shopify refused to ${own ? "update" : "create"} the carrier service`,
      err,
    )
  }
  // Remembered so status and the next register find it even when Shopify reads its callback back as null.
  await ctx.store.set(SHIPPING_COLLECTION, CARRIER_DOC, {
    id: carrier.id,
    name: carrier.name ?? name,
  })

  if (!opts.attach) {
    // The profile is not read: which zones offer it is carrier_service_status's to say.
    return { carrierService: carrier, created: !own, addedZones: [], attachedZones: null }
  }
  try {
    const loaded = await loadShippingConfig(ctx)
    const source = loaded.ok ? configForChannel(loaded.config, SHOPIFY_CHANNEL).grid : null
    const profileId = await resolveProfileId(client, gridProfileId(source))
    const zones = zonesWithCarrier(await fetchProfile(client, profileId), carrier.id)
    const already = zones.filter((z) => z.hasCarrier).map((z) => z.zone)
    const missing = zones.filter((z) => !z.hasCarrier)
    if (missing.length === 0) {
      // Shopify may offer a new carrier service in every zone by itself: say what is there.
      return {
        carrierService: carrier,
        created: !own,
        profileId,
        addedZones: [],
        attachedZones: already,
      }
    }
    const groups = new Map<string, Array<{ id: string; methodDefinitionsToCreate: unknown[] }>>()
    for (const z of missing) {
      const list = groups.get(z.locationGroupId) ?? []
      list.push({
        id: z.zoneId,
        methodDefinitionsToCreate: [
          { active: true, participant: { carrierServiceId: carrier.id, adaptToNewServices: true } },
        ],
      })
      groups.set(z.locationGroupId, list)
    }
    const profile = {
      locationGroupsToUpdate: [...groups.entries()].map(([id, zonesToUpdate]) => ({
        id,
        zonesToUpdate,
      })),
    }
    const res = await client.query<{ deliveryProfileUpdate?: { userErrors?: UserError[] } }>(
      PROFILE_UPDATE,
      { id: profileId, profile },
    )
    const problem = userErrorText(res.deliveryProfileUpdate?.userErrors)
    if (problem) {
      return {
        carrierService: carrier,
        created: !own,
        profileId,
        attachedZones: already,
        error: { code: "shopify_user_error", message: `deliveryProfileUpdate: ${problem}` },
      }
    }
    const added = missing.map((z) => z.zone)
    return {
      carrierService: carrier,
      created: !own,
      profileId,
      addedZones: added,
      attachedZones: [...already, ...added],
    }
  } catch (err) {
    return {
      carrierService: carrier,
      created: !own,
      ...shopifyFailure(
        "The carrier service is registered but could not be offered in the delivery profile's zones",
        err,
      ),
    }
  }
}
