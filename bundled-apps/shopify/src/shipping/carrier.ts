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
// - `items` lists only the lines that need shipping; each carries its line item
//   `properties` (an object, or null), which is how a storefront describes the
//   lines Shopify leaves out (see `readCartHints`);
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
  cartHintNames,
  configForChannel,
  countsNonShipping,
  type Grid,
  parseShippingConfig,
  type ShippingConfig,
  type ShippingRule,
  usesPresentmentCurrency,
} from "./config"
import {
  type Cart,
  type CartLine,
  gridOnlyQuote,
  type Presentment,
  type Quote,
  quote,
} from "./engine"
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
  /** Line item properties, values as strings. */
  properties?: Record<string, string> | null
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

/** Line item properties as `{ name: value }`: Shopify sends an object; a `[{name, value}]` list is read too. */
export function readProperties(raw: unknown): Record<string, string> | null {
  const out: Record<string, string> = {}
  const put = (name: unknown, value: unknown) => {
    if (typeof name !== "string") return
    if (typeof value === "string") out[name] = value
    else if (typeof value === "number" && Number.isFinite(value)) out[name] = String(value)
  }
  if (Array.isArray(raw)) {
    for (const p of raw) if (isRec(p)) put(p.name, p.value)
  } else if (isRec(raw)) {
    for (const [name, value] of Object.entries(raw)) put(name, value)
  } else {
    return null
  }
  return Object.keys(out).length > 0 ? out : null
}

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
    const properties = readProperties(it.properties)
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
      ...(properties ? { properties } : {}),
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

/** What Shopify does not send but a rule may need: product tags, the buyer's currency, the non-shipping lines. */
export interface CartEnrichment {
  tagsByProduct?: Record<string, string[]>
  presentment?: Presentment
  /** What the enrichment could not read (a line with no price for the destination). */
  problems?: string[]
  nonShipping?: { items: number; subtotal: number }
}

export interface CartHintsRead {
  /** The units and subtotal (buyer's currency) of the non-shipping lines; null when no line carries them. */
  hint: { items: number; subtotal: number } | null
  /** Values that could not be read (counted as 0), for one log line per call. */
  problems: string[]
}

const INTEGER = /^\d+$/
const DECIMAL = /^\d+(\.\d+)?$/

/**
 * The storefront's description of the cart's lines that need no shipping, which Shopify leaves
 * out of its rate request: line item properties on the shipped lines (names from the config,
 * `_nonshipping_items` and `_nonshipping_subtotal` by default), every line carrying the same
 * values. The largest value across lines counts; an absent or unreadable one counts as 0.
 */
export function readCartHints(
  req: CarrierRequest,
  names: { nonShippingItems: string; nonShippingSubtotal: string },
): CartHintsRead {
  let items: number | null = null
  let subtotal: number | null = null
  const problems: string[] = []
  for (const [i, it] of req.items.entries()) {
    const props = it.properties
    if (!props) continue
    const rawItems = props[names.nonShippingItems]
    if (rawItems !== undefined) {
      const v = rawItems.trim()
      if (INTEGER.test(v)) items = Math.max(items ?? 0, Number(v))
      else problems.push(`items[${i}] ${names.nonShippingItems} is not a whole number`)
    }
    const rawSubtotal = props[names.nonShippingSubtotal]
    if (rawSubtotal !== undefined) {
      const v = rawSubtotal.trim()
      if (DECIMAL.test(v)) subtotal = Math.max(subtotal ?? 0, Number(v))
      else problems.push(`items[${i}] ${names.nonShippingSubtotal} is not an amount like 79.00`)
    }
  }
  if (items === null && subtotal === null) return { hint: null, problems }
  return { hint: { items: items ?? 0, subtotal: subtotal ?? 0 }, problems }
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
    ...(extra.nonShipping ? { nonShipping: extra.nonShipping } : {}),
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

/**
 * What the rules read that Shopify's request lacks: the buyer's currency (for a per-currency
 * bound, or to convert a hinted non-shipping subtotal a `countNonShipping` rule compares), product tags.
 */
export function enrichmentNeeds(
  rules: ShippingRule[],
  hintedSubtotal = false,
): { prices: boolean; tags: boolean } {
  const convertsHint =
    hintedSubtotal &&
    rules.some((r) => r.when.countNonShipping && (r.when.minSubtotal || r.when.maxSubtotal))
  return {
    prices: usesPresentmentCurrency(rules) || convertsHint,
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
    contextualPricing?: { price?: { amount?: string; currencyCode?: string } }
  } | null>
  products?: Array<{ id?: string; tags?: string[] } | null>
}

const tail = (gid: string): string => gid.slice(gid.lastIndexOf("/") + 1)

/**
 * Read what the rules need and Shopify's request lacks, in one Admin API call: product tags,
 * and the buyer's currency with the cart's subtotal at the destination's prices (the market's
 * price list, `contextualPricing`). Shopify sends its prices converted to the shop's currency at
 * an exchange rate, which a price list does not follow: the buyer's subtotal is never derived
 * from them. Their ratio only gives the rate to convert a buyer-currency amount (a hinted
 * non-shipping subtotal) to shop currency.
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
    const prices = new Map<string, { amount: number; currency: string }>()
    for (const v of data.variants ?? []) {
      const amount = Number(v?.contextualPricing?.price?.amount)
      const code = v?.contextualPricing?.price?.currencyCode
      if (v?.id && code && Number.isFinite(amount))
        prices.set(tail(v.id), { amount, currency: code })
    }
    let sent = 0
    let local = 0
    let currency: string | null = null
    const unpriced: string[] = []
    for (const [i, item] of req.items.entries()) {
      const price = item.variant_id != null ? prices.get(String(item.variant_id)) : undefined
      if (!price || (currency !== null && price.currency !== currency)) {
        unpriced.push(item.variant_id != null ? `variant ${item.variant_id}` : `items[${i}]`)
        continue
      }
      currency ??= price.currency
      local += price.amount * item.quantity
      sent += major(item.price) * item.quantity
    }
    if (currency) {
      out.presentment = {
        currency,
        subtotal: unpriced.length === 0 ? Math.round(local * 100) / 100 : null,
        perShopUnit: sent > 0 ? local / sent : 0,
      }
    }
    if (unpriced.length > 0) {
      out.problems = [
        `no ${currency ?? "buyer-currency"} price for ${req.destination.country} on ${unpriced.join(", ")}: per-currency bounds do not hold (grid price)`,
      ]
    }
  }
  return out
}

export interface ShopifyQuote {
  quote: Quote
  /** What could not be read and why; the quote then ran without it. */
  warnings: string[]
  /** The storefront's non-shipping hints as read (null when no rule counts non-shipping lines). */
  hints: CartHintsRead | null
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
  return quoteRequest(grid, rules, config, req, client)
}

/**
 * The one quoting path of the checkout and of `shipping_rates_preview`: read the non-shipping
 * hints, read from Shopify what the rules need and `given` does not hold, quote. A failure after
 * the grid is known gives the grid price.
 */
export async function quoteRequest(
  grid: Grid,
  rules: ShippingRule[],
  config: ShippingConfig,
  req: CarrierRequest,
  client: () => Promise<ShopifyClient>,
  given: CartEnrichment = {},
): Promise<ShopifyQuote> {
  const warnings: string[] = []
  const hints = countsNonShipping(rules) ? readCartHints(req, cartHintNames(config)) : null
  const nonShipping = hints?.hint ?? undefined
  let extra: CartEnrichment = { ...given, ...(nonShipping ? { nonShipping } : {}) }
  try {
    const needs = enrichmentNeeds(rules, (nonShipping?.subtotal ?? 0) > 0)
    const missing = { prices: needs.prices && !given.presentment, tags: needs.tags }
    if (missing.prices || missing.tags) {
      extra = { ...extra, ...(await enrichCart(await client(), req, missing)) }
    }
  } catch (err) {
    warnings.push(`product tags and the buyer's currency could not be read: ${String(err)}`)
  }
  warnings.push(...(extra.problems ?? []))
  try {
    return { quote: quote(grid, rules, cartFromCarrierRequest(req, extra)), warnings, hints }
  } catch (err) {
    warnings.push(`the rules failed, the grid price applies: ${String(err)}`)
    return { quote: gridOnlyQuote(grid, cartFromCarrierRequest(req)), warnings, hints }
  }
}

/**
 * One log line per rate request, without personal data: the destination country, the lines and
 * units, the non-shipping hints read, what each service came out as (the rule that fired, "grid"
 * for the grid price, "hidden" or "no_grid_rate") and how long the answer took.
 */
export function carrierCallSummary(
  req: CarrierRequest,
  result: ShopifyQuote,
  durationMs: number,
): Record<string, unknown> {
  const services: Record<string, string> = {}
  for (const e of result.quote.explanation) {
    services[e.serviceCode] = e.outcome === "rate" ? (e.rule ?? "grid") : e.outcome
  }
  return {
    country: req.destination.country,
    lines: req.items.length,
    units: req.items.reduce((n, i) => n + i.quantity, 0),
    hints: result.hints?.hint ?? null,
    hintsCounted: result.quote.nonShippingHints,
    services,
    rates: result.quote.rates.length,
    degraded: result.warnings.length > 0,
    durationMs,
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
  return carrierRates(payload, ctx, lazyClient(ctx))
}

/** `carrierRatesHandler` with its Shopify client given. */
export async function carrierRates(
  payload: unknown,
  ctx: ShippingStoreCtx,
  client: () => Promise<ShopifyClient>,
): Promise<{ status: number; body: unknown }> {
  const started = Date.now()
  const req = parseCarrierRequest(payload)
  if (typeof req === "string") return { status: 400, body: req }
  const loaded = await loadShippingConfig(ctx)
  if (!loaded.ok) {
    ctx.logger.error("carrier rates: no usable config", { reason: loaded.reason })
    return { status: 503, body: loaded.reason }
  }
  let result: ShopifyQuote
  try {
    result = await quoteCarrierRequest(ctx, loaded.config, req, client)
  } catch (err) {
    ctx.logger.error("carrier rates: no grid", {
      err: String(err),
      country: req.destination.country,
    })
    return { status: 503, body: `no shipping grid: ${String(err)}` }
  }
  for (const w of result.warnings) ctx.logger.error("carrier rates: degraded quote", { warning: w })
  if (result.hints && result.hints.problems.length > 0) {
    ctx.logger.warn("carrier rates: unreadable non-shipping hints, counted as 0", {
      problems: result.hints.problems,
    })
  }
  ctx.logger.info("carrier rates: quoted", carrierCallSummary(req, result, Date.now() - started))
  return { status: 200, body: { rates: toCarrierRates(result.quote) } }
}
