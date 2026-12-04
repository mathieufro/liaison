// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The shipping rate engine: a normalized cart, a grid and the ordered rules in,
// the rates out, with why each one came out as it did. Pure and channel-agnostic
// (no Shopify type): the Shopify carrier endpoint is one adapter (./carrier.ts);
// another sales channel builds a `Cart` and reuses this as is.
//
// Per service of the grid: the grid price for the destination's zone and the cart's
// weight and subtotal (the cheapest bracket that fits), then the FIRST rule in list
// order that targets the service and whose conditions all hold changes it (free,
// fixed, cap, percent off, surcharge or hide). Later rules are not tried for that
// service. A service with no grid price for the cart is not offered.
//
// Amounts are major units in the shop's currency (the grid's), weights in grams.
import {
  type Grid,
  type GridBracket,
  type GridService,
  type GridZone,
  type RuleAction,
  type RuleConditions,
  type ShippingRule,
  serviceCode,
} from "./config"

export interface CartLine {
  productId?: string
  variantId?: string
  sku?: string
  /** Product tags. */
  tags?: string[]
  quantity: number
  unitGrams: number
  /** Unit price in shop currency. */
  unitPrice: number
  requiresShipping: boolean
}

export interface Cart {
  lines: CartLine[]
  destination: { country: string; province?: string; zip?: string }
  /** The cart's merchandise subtotal in shop currency, when the channel knows lines it did not send; else the lines' sum. */
  subtotal?: number
  /** The buyer's currency and its units per shop-currency unit; absent when the channel cannot tell. */
  presentment?: { currency: string; perShopUnit: number }
  customerTags?: string[]
}

export interface QuotedRate {
  serviceCode: string
  serviceName: string
  description: string
  /** In `Quote.currency`. */
  price: number
  gridPrice: number
  /** The rule that changed the grid price, or null. */
  rule: string | null
  deliveryDays?: { min: number; max: number }
}

export interface RuleCheck {
  rule: string
  /** Null when every condition held; else the first one that did not. */
  failed: string | null
}

export interface ServiceExplanation {
  service: string
  serviceCode: string
  zone: string | null
  gridPrice: number | null
  outcome: "rate" | "hidden" | "no_grid_rate"
  rule: string | null
  /** The rules tried for this service, in order, up to the one that fired. */
  checked: RuleCheck[]
}

export interface Quote {
  currency: string
  rates: QuotedRate[]
  explanation: ServiceExplanation[]
  /** What the engine could not know about this cart (e.g. the buyer's currency). */
  notes: string[]
}

/** The facts every condition reads, computed once per cart. */
interface CartFacts {
  cart: Cart
  shippingGrams: number
  shippingItems: number
  allItems: number
  subtotal: number
  /** Every country some rule names in `destination.countries` (what `restOfWorld` excludes). */
  namedCountries: Set<string>
}

const round2 = (n: number): number => Math.round(n * 100) / 100

/** The trailing id of a Shopify-style gid (`gid://shopify/Product/12` -> `12`), or the value itself. */
function idTail(id: string): string {
  const i = id.lastIndexOf("/")
  return i >= 0 ? id.slice(i + 1) : id
}

function idIn(id: string | undefined, list: string[] | undefined): boolean {
  if (!id || !list) return false
  const tail = idTail(id)
  return list.some((x) => idTail(x) === tail)
}

type LineMatch = NonNullable<RuleConditions["anyLine"]>

function lineMatches(line: CartLine, m: LineMatch): boolean {
  if (idIn(line.productId, m.productIds)) return true
  if (idIn(line.variantId, m.variantIds)) return true
  if (line.sku && m.skus?.includes(line.sku)) return true
  if (m.tags && line.tags) {
    const tags = new Set(line.tags.map((t) => t.toLowerCase()))
    if (m.tags.some((t) => tags.has(t.toLowerCase()))) return true
  }
  return false
}

function facts(cart: Cart, rules: ShippingRule[]): CartFacts {
  let shippingGrams = 0
  let shippingItems = 0
  let allItems = 0
  let linesTotal = 0
  for (const line of cart.lines) {
    allItems += line.quantity
    linesTotal += line.unitPrice * line.quantity
    if (line.requiresShipping) {
      shippingItems += line.quantity
      shippingGrams += line.unitGrams * line.quantity
    }
  }
  const namedCountries = new Set<string>()
  for (const r of rules) for (const c of r.when.destination?.countries ?? []) namedCountries.add(c)
  return {
    cart,
    shippingGrams,
    shippingItems,
    allItems,
    subtotal: round2(cart.subtotal ?? linesTotal),
    namedCountries,
  }
}

type MoneyBound = NonNullable<RuleConditions["minSubtotal"]>

/**
 * The cart subtotal to compare with a money bound, and the bound: in the buyer's
 * currency when the bound lists it and the channel told it, else in shop currency.
 * Null when neither applies (the condition then fails: never a discount by guess).
 */
function boundValue(
  bound: MoneyBound,
  f: CartFacts,
): { value: number; limit: number; currency: string } | null {
  const p = f.cart.presentment
  const perCurrency = p ? bound.perCurrency?.[p.currency] : undefined
  if (p && perCurrency !== undefined) {
    return { value: round2(f.subtotal * p.perShopUnit), limit: perCurrency, currency: p.currency }
  }
  if (bound.shopCurrency !== undefined) {
    return { value: f.subtotal, limit: bound.shopCurrency, currency: "shop currency" }
  }
  return null
}

/** Null when every condition holds; else a sentence naming the first that does not. */
function failedCondition(when: RuleConditions, f: CartFacts): string | null {
  const dest = f.cart.destination
  const d = when.destination
  if (d) {
    if (d.countries && !d.countries.includes(dest.country)) {
      return `destination ${dest.country} is not in ${d.countries.join(", ")}`
    }
    if (d.restOfWorld && f.namedCountries.has(dest.country)) {
      return `destination ${dest.country} is named by a rule, so it is not rest of world`
    }
    if (d.excludeCountries?.includes(dest.country)) {
      return `destination ${dest.country} is excluded`
    }
    if (d.provinces && !(dest.province && d.provinces.includes(dest.province))) {
      return `province ${dest.province ?? "(none)"} is not in ${d.provinces.join(", ")}`
    }
    if (d.zipPrefixes) {
      const zip = (dest.zip ?? "").toUpperCase().replace(/\s+/g, "")
      const hit = d.zipPrefixes.some((p) => zip.startsWith(p.toUpperCase().replace(/\s+/g, "")))
      if (!hit) return `postal code ${dest.zip ?? "(none)"} matches no listed prefix`
    }
  }
  const items = when.countNonShipping ? f.allItems : f.shippingItems
  if (when.minItems !== undefined && items < when.minItems) {
    return `${items} item(s), fewer than ${when.minItems}`
  }
  if (when.maxItems !== undefined && items > when.maxItems) {
    return `${items} item(s), more than ${when.maxItems}`
  }
  for (const [key, bound, isMin] of [
    ["minSubtotal", when.minSubtotal, true],
    ["maxSubtotal", when.maxSubtotal, false],
  ] as const) {
    if (!bound) continue
    const v = boundValue(bound, f)
    if (!v) {
      const currency = f.cart.presentment?.currency ?? "unknown"
      return `${key}: no bound for the buyer's currency (${currency}) and no shop-currency bound`
    }
    if (isMin ? v.value < v.limit : v.value > v.limit) {
      return `subtotal ${v.value} ${v.currency} is ${isMin ? "below" : "above"} ${v.limit}`
    }
  }
  if (when.minWeightGrams !== undefined && f.shippingGrams < when.minWeightGrams) {
    return `weight ${f.shippingGrams} g is below ${when.minWeightGrams} g`
  }
  if (when.maxWeightGrams !== undefined && f.shippingGrams > when.maxWeightGrams) {
    return `weight ${f.shippingGrams} g is above ${when.maxWeightGrams} g`
  }
  const lines = f.cart.lines
  const { anyLine, noLine, onlyLines } = when
  if (anyLine && !lines.some((l) => lineMatches(l, anyLine))) {
    return "no line matches anyLine"
  }
  if (noLine && lines.some((l) => lineMatches(l, noLine))) {
    return "a line matches noLine"
  }
  if (onlyLines && !(lines.length > 0 && lines.every((l) => lineMatches(l, onlyLines)))) {
    return "a line is outside onlyLines"
  }
  if (when.excludeCustomerTags && f.cart.customerTags) {
    const tags = new Set(f.cart.customerTags.map((t) => t.toLowerCase()))
    const hit = when.excludeCustomerTags.find((t) => tags.has(t.toLowerCase()))
    if (hit) return `customer tagged ${hit}`
  }
  return null
}

/** The zone of a service for a country: one naming it, else a rest-of-world one. */
function zoneFor(service: GridService, country: string): GridZone | null {
  return (
    service.zones.find((z) => z.countries.includes(country)) ??
    service.zones.find((z) => z.restOfWorld) ??
    null
  )
}

function bracketFits(b: GridBracket, grams: number, subtotal: number): boolean {
  if (b.minGrams !== undefined && grams < b.minGrams) return false
  if (b.maxGrams !== undefined && grams > b.maxGrams) return false
  if (b.minSubtotal !== undefined && subtotal < b.minSubtotal) return false
  if (b.maxSubtotal !== undefined && subtotal > b.maxSubtotal) return false
  return true
}

/** The grid price: the cheapest bracket that fits (the one a buyer offered all of them would pick). */
function gridPrice(zone: GridZone, f: CartFacts): number | null {
  let best: number | null = null
  for (const b of zone.brackets) {
    if (bracketFits(b, f.shippingGrams, f.subtotal) && (best === null || b.price < best)) {
      best = b.price
    }
  }
  return best
}

function targets(rule: ShippingRule, service: GridService): boolean {
  if (!rule.services) return true
  const code = serviceCode(service)
  return rule.services.some((s) => s === service.name || s === code)
}

/** The price after an action, or null when it hides the rate. */
function applyAction(action: RuleAction, grid: number): number | null {
  switch (action.type) {
    case "free":
      return 0
    case "fixed":
      return round2(action.price)
    case "cap":
      return round2(Math.min(grid, action.price))
    case "percent_off":
      return round2(grid * (1 - action.percent / 100))
    case "surcharge":
      return round2(grid + action.amount)
    case "hide":
      return null
  }
}

export function quote(grid: Grid, rules: ShippingRule[], cart: Cart): Quote {
  const f = facts(cart, rules)
  const notes: string[] = []
  if (
    !cart.presentment &&
    rules.some((r) => r.when.minSubtotal?.perCurrency || r.when.maxSubtotal?.perCurrency)
  ) {
    notes.push(
      "The buyer's currency is unknown: per-currency bounds use the shop-currency bound only.",
    )
  }
  const rates: QuotedRate[] = []
  const explanation: ServiceExplanation[] = []
  for (const service of grid.services) {
    const code = serviceCode(service)
    const zone = zoneFor(service, cart.destination.country)
    const base = zone ? gridPrice(zone, f) : null
    const entry: ServiceExplanation = {
      service: service.name,
      serviceCode: code,
      zone: zone?.name ?? null,
      gridPrice: base,
      outcome: "no_grid_rate",
      rule: null,
      checked: [],
    }
    explanation.push(entry)
    if (base === null) continue
    let fired: ShippingRule | null = null
    for (const rule of rules) {
      if (!targets(rule, service)) continue
      const failed = failedCondition(rule.when, f)
      entry.checked.push({ rule: rule.name, failed })
      if (failed === null) {
        fired = rule
        break
      }
    }
    const price = fired ? applyAction(fired.action, base) : base
    entry.rule = fired?.name ?? null
    if (price === null) {
      entry.outcome = "hidden"
      continue
    }
    entry.outcome = "rate"
    rates.push({
      serviceCode: code,
      serviceName: fired?.title ?? service.name,
      description: fired?.description ?? service.description ?? "",
      price,
      gridPrice: base,
      rule: fired?.name ?? null,
      ...(fired?.deliveryDays ? { deliveryDays: fired.deliveryDays } : {}),
    })
  }
  return { currency: grid.currency, rates, explanation, notes }
}

/** The grid alone, no rule: what the channel answers when the rules cannot be read or run. */
export function gridOnlyQuote(grid: Grid, cart: Cart): Quote {
  return quote(grid, [], cart)
}
