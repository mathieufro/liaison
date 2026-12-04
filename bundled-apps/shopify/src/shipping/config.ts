// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The shipping policy of an organization: where the price grid comes from, and the
// ordered rules that change it. Channel-agnostic: nothing here knows Shopify (the
// carrier endpoint is one adapter, see ./carrier.ts), so a second sales channel can
// reuse the same config. Amounts are in major units (12.5 = 12.50); weights in grams.
import { z } from "zod"

const countryCode = z
  .string()
  .regex(/^[A-Z]{2}$/, "a two-letter ISO country code in capitals, e.g. FR")
const currencyCode = z
  .string()
  .regex(/^[A-Z]{3}$/, "a three-letter ISO currency code in capitals, e.g. EUR")
const amount = z.number().finite().nonnegative()
const grams = z.number().finite().nonnegative()

/** One bracket of a service in a zone: its price when the cart's weight and subtotal fall inside. */
export const gridBracketSchema = z.strictObject({
  minGrams: grams.optional(),
  maxGrams: grams.optional(),
  /** Bounds on the cart subtotal, in the grid's currency. */
  minSubtotal: amount.optional(),
  maxSubtotal: amount.optional(),
  price: amount,
})

export const gridZoneSchema = z.strictObject({
  name: z.string().min(1),
  countries: z.array(countryCode).default([]),
  /** Every country no other zone of this service names. */
  restOfWorld: z.boolean().default(false),
  brackets: z.array(gridBracketSchema).min(1),
})

/** A service with its own brackets per zone (Standard, Express, ...). */
export const gridServiceSchema = z.strictObject({
  name: z.string().min(1),
  /** Stable identifier sent to the channel; defaults to the name in lowercase with dashes. */
  code: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]*$/)
    .optional(),
  description: z.string().optional(),
  zones: z.array(gridZoneSchema).min(1),
})

/** A service read from the shop's delivery profile: the rates named `methodName` in each zone. */
const profileServiceSchema = z.strictObject({
  methodName: z.string().min(1),
  /** Name shown to the buyer; defaults to `methodName`. */
  name: z.string().min(1).optional(),
  code: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]*$/)
    .optional(),
  description: z.string().optional(),
})

export const gridSourceSchema = z.discriminatedUnion("source", [
  z.strictObject({
    /** Shopify stays the source of truth: the rates of one delivery profile (the default one when unset). */
    source: z.literal("shopify_profile"),
    profileId: z.string().min(1).optional(),
    services: z.array(profileServiceSchema).min(1),
  }),
  z.strictObject({
    /** A grid written in this config (a merchant who prefers it, or a channel with no grid of its own). */
    source: z.literal("config"),
    currency: currencyCode,
    services: z.array(gridServiceSchema).min(1),
  }),
])

/** Lines match when any of the listed identifiers matches (product, variant, SKU or product tag). */
const lineMatchSchema = z
  .strictObject({
    productIds: z.array(z.string().min(1)).optional(),
    variantIds: z.array(z.string().min(1)).optional(),
    skus: z.array(z.string().min(1)).optional(),
    tags: z.array(z.string().min(1)).optional(),
  })
  .refine(
    (m) =>
      [m.productIds, m.variantIds, m.skus, m.tags].some((l) => l !== undefined && l.length > 0),
    "name at least one of productIds, variantIds, skus or tags",
  )

/** A money bound: per presentment currency when the cart's currency is listed, else in shop currency. */
const moneyBoundSchema = z
  .strictObject({
    shopCurrency: amount.optional(),
    perCurrency: z.record(currencyCode, amount).optional(),
  })
  .refine(
    (m) => m.shopCurrency !== undefined || (m.perCurrency && Object.keys(m.perCurrency).length > 0),
    "give shopCurrency, perCurrency or both",
  )

const destinationSchema = z
  .strictObject({
    countries: z.array(countryCode).optional(),
    /** Every country no rule of this config names in `countries`. */
    restOfWorld: z.boolean().optional(),
    excludeCountries: z.array(countryCode).optional(),
    /** Province or state codes as the channel sends them (e.g. CA, BC). */
    provinces: z.array(z.string().min(1)).optional(),
    zipPrefixes: z.array(z.string().min(1)).optional(),
  })
  .refine(
    (d) => !(d.restOfWorld && d.countries && d.countries.length > 0),
    "countries and restOfWorld cannot be combined: use two rules",
  )

export const ruleConditionsSchema = z.strictObject({
  destination: destinationSchema.optional(),
  minItems: z.number().int().nonnegative().optional(),
  maxItems: z.number().int().nonnegative().optional(),
  /**
   * Count lines that need no shipping (digital goods) too: in the item count and the subtotal
   * bounds. Shopify leaves such lines out of its rate request; the storefront can then describe
   * them on the shipped lines (see `cartHints`).
   */
  countNonShipping: z.boolean().optional(),
  minSubtotal: moneyBoundSchema.optional(),
  maxSubtotal: moneyBoundSchema.optional(),
  minWeightGrams: grams.optional(),
  maxWeightGrams: grams.optional(),
  /** At least one line matches. */
  anyLine: lineMatchSchema.optional(),
  /** No line matches. */
  noLine: lineMatchSchema.optional(),
  /** Every line matches ("the cart only contains"). */
  onlyLines: lineMatchSchema.optional(),
  /** The buyer carries none of these tags (e.g. wholesale accounts). */
  excludeCustomerTags: z.array(z.string().min(1)).optional(),
})

export const ruleActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("free") }),
  z.strictObject({ type: z.literal("fixed"), price: amount }),
  z.strictObject({ type: z.literal("cap"), price: amount }),
  z.strictObject({ type: z.literal("percent_off"), percent: z.number().gt(0).max(100) }),
  z.strictObject({ type: z.literal("surcharge"), amount }),
  z.strictObject({ type: z.literal("hide") }),
])

export const shippingRuleSchema = z.strictObject({
  name: z.string().min(1),
  /** Service names or codes this rule applies to; every service when unset. */
  services: z.array(z.string().min(1)).min(1).optional(),
  when: ruleConditionsSchema.default({}),
  action: ruleActionSchema,
  /** Rate name and description shown to the buyer when the rule fires. */
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  deliveryDays: z
    .strictObject({ min: z.number().int().nonnegative(), max: z.number().int().nonnegative() })
    .refine((d) => d.max >= d.min, "max must be at least min")
    .optional(),
})

/** A line item property name, as the storefront writes it (a leading `_` hides it at checkout). */
const propertyName = z.string().min(1).max(255)

/**
 * The names of the line item properties through which a storefront describes the cart's lines
 * that need no shipping, written on every line that does (the channel only sends those).
 */
export const cartHintsSchema = z.strictObject({
  /** Units of non-shipping lines in the cart, an integer ("1"). */
  nonShippingItems: propertyName.optional(),
  /** Their subtotal in the cart's currency, major units with a dot decimal ("79.00"). */
  nonShippingSubtotal: propertyName.optional(),
})

export const DEFAULT_CART_HINTS = {
  nonShippingItems: "_nonshipping_items",
  nonShippingSubtotal: "_nonshipping_subtotal",
} as const

const channelOverrideSchema = z.strictObject({
  grid: gridSourceSchema.optional(),
  rules: z.array(shippingRuleSchema).optional(),
})

export const shippingConfigSchema = z
  .strictObject({
    grid: gridSourceSchema,
    rules: z.array(shippingRuleSchema).default([]),
    /** Per sales channel (e.g. `shopify`): a grid or rule list that replaces the shared one. */
    channels: z.record(z.string().regex(/^[a-z][a-z0-9_-]*$/), channelOverrideSchema).optional(),
    /** Line item property names for the non-shipping lines (read only by `countNonShipping` rules). */
    cartHints: cartHintsSchema.optional(),
  })
  .superRefine((config, issue) => {
    const names = new Set<string>()
    config.rules.forEach((rule, i) => {
      if (names.has(rule.name)) {
        issue.addIssue({
          code: "custom",
          path: ["rules", i, "name"],
          message: "rule names must be unique",
        })
      }
      names.add(rule.name)
    })
  })

export type GridBracket = z.infer<typeof gridBracketSchema>
export type GridZone = z.infer<typeof gridZoneSchema>
export type GridService = z.infer<typeof gridServiceSchema>
export type GridSource = z.infer<typeof gridSourceSchema>
export type ShippingRule = z.infer<typeof shippingRuleSchema>
export type RuleConditions = z.infer<typeof ruleConditionsSchema>
export type RuleAction = z.infer<typeof ruleActionSchema>
export type ShippingConfig = z.infer<typeof shippingConfigSchema>
export type CartHints = z.infer<typeof cartHintsSchema>

/** A resolved grid: services with prices in `currency`. */
export interface Grid {
  currency: string
  services: GridService[]
}

export type ConfigParse =
  | { ok: true; config: ShippingConfig }
  | { ok: false; errors: Array<{ path: string; message: string }> }

/** Validate a config; each error names the field (e.g. `rules.1.action.price`) and what is wrong. */
export function parseShippingConfig(input: unknown): ConfigParse {
  const result = shippingConfigSchema.safeParse(input)
  if (result.success) return { ok: true, config: result.data }
  return {
    ok: false,
    errors: result.error.issues.map((i) => ({
      path: i.path.map(String).join(".") || "(root)",
      message: i.message,
    })),
  }
}

/** The grid source and rules a channel uses: its override where it has one, else the shared ones. */
export function configForChannel(
  config: ShippingConfig,
  channel: string,
): { grid: GridSource; rules: ShippingRule[] } {
  const override = config.channels?.[channel]
  return { grid: override?.grid ?? config.grid, rules: override?.rules ?? config.rules }
}

/** A service's code: the declared one, else its name in lowercase with dashes. */
export function serviceCode(service: { name: string; code?: string }): string {
  if (service.code) return service.code
  const slug = service.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return slug.length > 0 ? slug : "standard"
}

/** Whether any rule bounds a subtotal per presentment currency (the channel must then say the cart's). */
export function usesPresentmentCurrency(rules: ShippingRule[]): boolean {
  return rules.some((r) => r.when.minSubtotal?.perCurrency || r.when.maxSubtotal?.perCurrency)
}

/** The property names to read, the defaults filling what the config leaves unset. */
export function cartHintNames(config: Pick<ShippingConfig, "cartHints">): {
  nonShippingItems: string
  nonShippingSubtotal: string
} {
  return {
    nonShippingItems: config.cartHints?.nonShippingItems ?? DEFAULT_CART_HINTS.nonShippingItems,
    nonShippingSubtotal:
      config.cartHints?.nonShippingSubtotal ?? DEFAULT_CART_HINTS.nonShippingSubtotal,
  }
}

/** Whether any rule counts the lines that need no shipping (the only reader of the cart hints). */
export function countsNonShipping(rules: ShippingRule[]): boolean {
  return rules.some((r) => r.when.countNonShipping === true)
}
