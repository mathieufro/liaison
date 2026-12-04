// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Shopify adapter of the shipping engine: the carrier-service callback
// (`carrier-rates`, a sync endpoint) turns Shopify's rate request into a cart,
// quotes it (./engine.ts) and answers Shopify's rate list.
//
// Shopify facts this relies on (shopify.dev, DeliveryCarrierService):
// - the request is `{ rate: { origin, destination, items[], currency, locale,
//   order_totals?, customer? } }`; item `price` and `order_totals` amounts are
//   integers in the smallest unit of the shop's currency (1999 = 19.99), `grams`
//   per unit; `currency` is the shop's base currency, never the buyer's;
// - `order_totals` covers the cart's merchandise, which can include lines absent
//   from `items` (lines that need no shipping, or another origin's lines);
// - each rate needs service_name, service_code, total_price (subunits, as a
//   string), description and currency; an empty list means "cannot quote", a 4xx
//   or 5xx makes Shopify show its backup rates; there is no retry.
// The buyer's currency is not in the request: when a rule bounds a subtotal per
// currency, it is read from Shopify's own prices for the destination
// (ProductVariant.contextualPricing), as are product tags when a rule uses them.
import type { AppContext } from "@liaison/app-sdk"
import { getShopifyClient } from "../lib/get-client"
import type { ShopifyClient } from "../lib/shopify-client"
import {
  configForChannel,
  parseShippingConfig,
  type ShippingConfig,
  type ShippingRule,
  usesPresentmentCurrency,
} from "./config"
import { type Cart, type CartLine, gridOnlyQuote, type Quote, quote } from "./engine"
import { loadGrid, SHIPPING_COLLECTION, type ShippingStoreCtx } from "./grid-source"

export const CONFIG_DOC = "config"
export const SHOPIFY_CHANNEL = "shopify"
/** The deadline of one Admin API call made while Shopify waits on the rates. */
const CHECKOUT_CALL_TIMEOUT_MS = 2_000

export interface CarrierItem {
  name?: string
  sku?: string | null
  quantity: number
  grams: number
  price: number
  requires_shipping: boolean
  product_id?: number | string | null
  variant_id?: number | string | null
}

export interface CarrierRequest {
  destination: { country: string; province?: string | null; postal_code?: string | null }
  items: CarrierItem[]
  currency: string
  order_totals?: { subtotal_price?: number; total_price?: number; discount_amount?: number }
  customer?: { id?: number | string | null; tags?: string[] | null } | null
}

export interface CarrierRate {
  service_name: string
  service_code: string
  total_price: string
  description: string
  currency: string
  min_delivery_date?: string
  max_delivery_date?: string
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

/** The rate request, or the reason it is not one. */
export function parseCarrierRequest(payload: unknown): CarrierRequest | string {
  const rate = isRec(payload) ? payload.rate : undefined
  if (!isRec(rate)) return "the body has no `rate` object"
  const dest = rate.destination
  if (!isRec(dest) || typeof dest.country !== "string") return "rate.destination.country is missing"
  if (typeof rate.currency !== "string") return "rate.currency is missing"
  if (!Array.isArray(rate.items)) return "rate.items is missing"
  const items: CarrierItem[] = []
  for (const [i, it] of rate.items.entries()) {
    if (!isRec(it)) return `rate.items[${i}] is not an object`
    const quantity = Number(it.quantity)
    const grams = Number(it.grams ?? 0)
    const price = Number(it.price ?? 0)
    if (![quantity, grams, price].every(Number.isFinite)) {
      return `rate.items[${i}] has a quantity, grams or price that is not a number`
    }
    items.push({
      sku: typeof it.sku === "string" ? it.sku : null,
      quantity,
      grams,
      price,
      requires_shipping: it.requires_shipping !== false,
      product_id:
        typeof it.product_id === "number" || typeof it.product_id === "string"
          ? it.product_id
          : null,
      variant_id:
        typeof it.variant_id === "number" || typeof it.variant_id === "string"
          ? it.variant_id
          : null,
    })
  }
  const totals = isRec(rate.order_totals) ? rate.order_totals : undefined
  const customer = isRec(rate.customer) ? rate.customer : undefined
  return {
    destination: {
      country: dest.country.toUpperCase(),
      province: typeof dest.province === "string" ? dest.province : null,
      postal_code: typeof dest.postal_code === "string" ? dest.postal_code : null,
    },
    items,
    currency: rate.currency.toUpperCase(),
    ...(totals && typeof totals.subtotal_price === "number"
      ? { order_totals: { subtotal_price: totals.subtotal_price } }
      : {}),
    ...(customer
      ? {
          customer: {
            tags: Array.isArray(customer.tags)
              ? customer.tags.filter((t): t is string => typeof t === "string")
              : null,
          },
        }
      : {}),
  }
}

/** What Shopify does not send but a rule may need: product tags, the buyer's currency. */
export interface CartEnrichment {
  tagsByProduct?: Record<string, string[]>
  presentment?: { currency: string; perShopUnit: number }
}

/** A Shopify subunit amount (1999) in major units (19.99). */
const major = (subunits: number): number => subunits / 100

export function cartFromCarrierRequest(req: CarrierRequest, extra: CartEnrichment = {}): Cart {
  const lines: CartLine[] = req.items.map((it) => {
    const productId = it.product_id != null ? String(it.product_id) : undefined
    const tags = productId ? extra.tagsByProduct?.[productId] : undefined
    return {
      ...(productId ? { productId } : {}),
      ...(it.variant_id != null ? { variantId: String(it.variant_id) } : {}),
      ...(it.sku ? { sku: it.sku } : {}),
      ...(tags ? { tags } : {}),
      quantity: it.quantity,
      unitGrams: it.grams,
      unitPrice: major(it.price),
      requiresShipping: it.requires_shipping,
    }
  })
  const subtotal = req.order_totals?.subtotal_price
  return {
    lines,
    destination: {
      country: req.destination.country,
      ...(req.destination.province ? { province: req.destination.province } : {}),
      ...(req.destination.postal_code ? { zip: req.destination.postal_code } : {}),
    },
    ...(subtotal !== undefined ? { subtotal: major(subtotal) } : {}),
    ...(extra.presentment ? { presentment: extra.presentment } : {}),
    ...(req.customer?.tags ? { customerTags: req.customer.tags } : {}),
  }
}

function ymdPlusDays(now: Date, days: number): string {
  const d = new Date(now.getTime() + days * 86_400_000)
  return `${d.toISOString().slice(0, 10)} 00:00:00 +0000`
}

/** Shopify's rate list: prices in subunits as strings, in the shop's currency. */
export function toCarrierRates(q: Quote, now: Date = new Date()): CarrierRate[] {
  return q.rates.map((r) => ({
    service_name: r.serviceName,
    service_code: r.serviceCode,
    total_price: String(Math.round(r.price * 100)),
    description: r.description,
    currency: q.currency,
    ...(r.deliveryDays
      ? {
          min_delivery_date: ymdPlusDays(now, r.deliveryDays.min),
          max_delivery_date: ymdPlusDays(now, r.deliveryDays.max),
        }
      : {}),
  }))
}

/** What the rules read that Shopify's request lacks: the buyer's currency, product tags. */
export function enrichmentNeeds(rules: ShippingRule[]): { prices: boolean; tags: boolean } {
  return {
    prices: usesPresentmentCurrency(rules),
    tags: rules.some((r) =>
      [r.when.anyLine, r.when.noLine, r.when.onlyLines].some((m) => m?.tags && m.tags.length > 0),
    ),
  }
}

const ENRICH_QUERY = `
  query ShippingCartContext(
    $variantIds: [ID!]!, $productIds: [ID!]!, $country: CountryCode!,
    $withPrices: Boolean!, $withTags: Boolean!
  ) {
    variants: nodes(ids: $variantIds) @include(if: $withPrices) {
      ... on ProductVariant {
        id
        price
        contextualPricing(context: { country: $country }) { price { amount currencyCode } }
      }
    }
    products: nodes(ids: $productIds) @include(if: $withTags) {
      ... on Product { id tags }
    }
  }
`

interface EnrichData {
  variants?: Array<{
    id?: string
    price?: string
    contextualPricing?: { price?: { amount?: string; currencyCode?: string } }
  } | null>
  products?: Array<{ id?: string; tags?: string[] } | null>
}

const tail = (gid: string): string => gid.slice(gid.lastIndexOf("/") + 1)

/**
 * Read what the rules need and Shopify's request lacks, in one Admin API call:
 * product tags, and the buyer's currency with its rate to the shop's (the ratio of
 * the destination's prices to the shop's prices of the cart's variants).
 */
export async function enrichCart(
  client: ShopifyClient,
  req: CarrierRequest,
  needs: { prices: boolean; tags: boolean },
): Promise<CartEnrichment> {
  const withPrices = needs.prices
  const withTags = needs.tags
  if (!withPrices && !withTags) return {}
  const variantIds = [
    ...new Set(req.items.flatMap((i) => (i.variant_id != null ? [String(i.variant_id)] : []))),
  ]
  const productIds = [
    ...new Set(req.items.flatMap((i) => (i.product_id != null ? [String(i.product_id)] : []))),
  ]
  const data = await client.query<EnrichData>(ENRICH_QUERY, {
    variantIds: variantIds.map((id) => `gid://shopify/ProductVariant/${id}`),
    productIds: productIds.map((id) => `gid://shopify/Product/${id}`),
    country: req.destination.country,
    withPrices,
    withTags,
  })
  const out: CartEnrichment = {}
  if (withTags) {
    out.tagsByProduct = {}
    for (const p of data.products ?? []) {
      if (p?.id && p.tags) out.tagsByProduct[tail(p.id)] = p.tags
    }
  }
  if (withPrices) {
    const qty = new Map<string, number>()
    for (const i of req.items) {
      if (i.variant_id != null)
        qty.set(String(i.variant_id), (qty.get(String(i.variant_id)) ?? 0) + i.quantity)
    }
    let shop = 0
    let local = 0
    let currency: string | null = null
    for (const v of data.variants ?? []) {
      const amount = Number(v?.contextualPricing?.price?.amount)
      const code = v?.contextualPricing?.price?.currencyCode
      const q = v?.id ? qty.get(tail(v.id)) : undefined
      if (!v?.id || !code || q === undefined || !Number.isFinite(amount)) continue
      currency ??= code
      shop += Number(v.price) * q
      local += amount * q
    }
    if (currency && shop > 0) out.presentment = { currency, perShopUnit: local / shop }
  }
  return out
}

export interface ShopifyQuote {
  quote: Quote
  /** What could not be read and why; the quote then ran without it. */
  warnings: string[]
}

/** A config, or why there is none. */
export async function loadShippingConfig(
  ctx: Pick<AppContext, "store">,
): Promise<{ ok: true; config: ShippingConfig } | { ok: false; reason: string }> {
  const doc = await ctx.store.get(SHIPPING_COLLECTION, CONFIG_DOC)
  if (!doc) return { ok: false, reason: "shipping rates are not configured (shipping_rules_set)" }
  const parsed = parseShippingConfig(doc.data)
  if (!parsed.ok) {
    const first = parsed.errors[0]
    return {
      ok: false,
      reason: `the stored shipping config is invalid: ${first?.path} ${first?.message}`,
    }
  }
  return { ok: true, config: parsed.config }
}

/**
 * Quote a Shopify rate request with the org's config: the grid (throws when there
 * is none: the caller answers a 5xx and Shopify shows its backup rates), then the
 * rules. Anything that fails after the grid is known falls back to the grid alone,
 * so an error never gives a rule's price (a free rate) by mistake.
 */
export async function quoteCarrierRequest(
  ctx: ShippingStoreCtx,
  config: ShippingConfig,
  req: CarrierRequest,
  client: () => Promise<ShopifyClient>,
): Promise<ShopifyQuote> {
  const { grid: source, rules } = configForChannel(config, SHOPIFY_CHANNEL)
  const { grid } = await loadGrid(ctx, source, client)
  if (grid.currency !== req.currency) {
    throw new Error(`the grid is in ${grid.currency} and the shop in ${req.currency}`)
  }
  const warnings: string[] = []
  let extra: CartEnrichment = {}
  try {
    const needs = enrichmentNeeds(rules)
    if (needs.prices || needs.tags) extra = await enrichCart(await client(), req, needs)
  } catch (err) {
    warnings.push(`product tags and the buyer's currency could not be read: ${String(err)}`)
  }
  try {
    return { quote: quote(grid, rules, cartFromCarrierRequest(req, extra)), warnings }
  } catch (err) {
    warnings.push(`the rules failed, the grid price applies: ${String(err)}`)
    return { quote: gridOnlyQuote(grid, cartFromCarrierRequest(req)), warnings }
  }
}

/** Memoize the client so a rate request opens at most one. */
export function lazyClient(ctx: AppContext): () => Promise<ShopifyClient> {
  let client: Promise<ShopifyClient> | null = null
  return () => {
    client ??= getShopifyClient(ctx, { timeoutMs: CHECKOUT_CALL_TIMEOUT_MS })
    return client
  }
}

/**
 * `carrier-rates` (manifest webhook, `mode: "sync"`): Shopify asks for the rates of a
 * cart at checkout. 200 with the rates; 400 for a body that is no rate request; 503
 * when there is no config or no grid, so Shopify shows its backup rates.
 */
export async function carrierRatesHandler(
  payload: unknown,
  ctx: AppContext,
): Promise<{ status: number; body: unknown }> {
  const req = parseCarrierRequest(payload)
  if (typeof req === "string") return { status: 400, body: req }
  const loaded = await loadShippingConfig(ctx)
  if (!loaded.ok) {
    ctx.logger.error("carrier rates: no usable config", { reason: loaded.reason })
    return { status: 503, body: loaded.reason }
  }
  let result: ShopifyQuote
  try {
    result = await quoteCarrierRequest(ctx, loaded.config, req, lazyClient(ctx))
  } catch (err) {
    ctx.logger.error("carrier rates: no grid", {
      err: String(err),
      country: req.destination.country,
    })
    return { status: 503, body: `no shipping grid: ${String(err)}` }
  }
  for (const w of result.warnings) ctx.logger.error("carrier rates: degraded quote", { warning: w })
  return { status: 200, body: { rates: toCarrierRates(result.quote) } }
}
