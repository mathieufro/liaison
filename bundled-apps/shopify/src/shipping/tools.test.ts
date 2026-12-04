// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import type { ShopifyClient } from "../lib/shopify-client"
import { fakeShippingCtx } from "./store.testutil"
import {
  previewRates,
  shipping_rules_get,
  shipping_rules_set,
  shipping_rules_set_preflight,
} from "./tools"

const CONFIG = {
  grid: {
    source: "config",
    currency: "EUR",
    services: [
      {
        name: "Standard",
        zones: [
          { name: "Home", countries: ["FR"], brackets: [{ price: 8 }] },
          { name: "World", restOfWorld: true, brackets: [{ price: 30 }] },
        ],
      },
      {
        name: "Express",
        zones: [{ name: "Home", countries: ["FR"], brackets: [{ price: 20 }] }],
      },
    ],
  },
  rules: [
    {
      name: "home-free-over-50",
      services: ["standard"],
      when: { destination: { countries: ["FR"] }, minSubtotal: { shopCurrency: 50 } },
      action: { type: "free" },
      title: "Free shipping",
    },
    {
      name: "abroad-over-200",
      when: { destination: { restOfWorld: true }, minSubtotal: { perCurrency: { USD: 200 } } },
      action: { type: "cap", price: 10 },
    },
  ],
}

/** No Shopify call is expected: the config holds the grid and the preview names the currency. */
const noClient = async (): Promise<ShopifyClient> => {
  throw new Error("Shopify was called")
}

describe("shipping_rules_set / shipping_rules_get", () => {
  it("saves a valid config, drops the cached grid and reads it back", async () => {
    const { ctx, docs } = fakeShippingCtx({ grid_cache: { key: "old" } })
    expect(await shipping_rules_set({ config: CONFIG }, ctx)).toEqual({
      saved: true,
      rules: 2,
      gridSource: "config",
    })
    expect(docs.has("grid_cache")).toBe(false)
    const read = await shipping_rules_get({}, ctx)
    expect(read.configured).toBe(true)
    expect(read.config).toMatchObject({
      rules: [{ name: "home-free-over-50" }, { name: "abroad-over-200" }],
    })
  })

  it("refuses an invalid config naming every field at fault, at staging and on run", async () => {
    const bad = { ...CONFIG, rules: [{ name: "x", action: { type: "cap" } }] }
    const pre = await shipping_rules_set_preflight({ config: bad })
    expect(pre).toMatchObject({ error: { code: "invalid_config" } })
    if ("error" in pre) expect(pre.error.message).toContain("rules.0.action.price")
    const { ctx, docs } = fakeShippingCtx()
    expect(await shipping_rules_set({ config: bad }, ctx)).toMatchObject({
      error: { code: "invalid_config" },
    })
    expect(docs.has("config")).toBe(false)
  })

  it("reports no policy before one is set", async () => {
    expect(await shipping_rules_get({}, fakeShippingCtx().ctx)).toEqual({
      configured: false,
      config: null,
      updatedAt: null,
    })
  })
})

describe("shipping_rates_preview", () => {
  const ctxWithConfig = () => fakeShippingCtx({ config: CONFIG }).ctx

  it("prices every service and names the rule that fired", async () => {
    const out = await previewRates(
      ctxWithConfig(),
      { country: "FR", lines: [{ price: 30, quantity: 2, grams: 500 }] },
      noClient,
    )
    expect(out).toMatchObject({
      currency: "EUR",
      rates: [
        {
          serviceCode: "standard",
          price: 0,
          rule: "home-free-over-50",
          serviceName: "Free shipping",
        },
        { serviceCode: "express", price: 20, rule: null },
      ],
      carrierResponse: {
        rates: [
          { service_code: "standard", total_price: "0", currency: "EUR" },
          { service_code: "express", total_price: "2000", currency: "EUR" },
        ],
      },
    })
  })

  it("explains why a rule did not fire", async () => {
    const out = await previewRates(
      ctxWithConfig(),
      { country: "FR", lines: [{ price: 20 }] },
      noClient,
    )
    expect(out).toMatchObject({
      explanation: [
        {
          service: "Standard",
          zone: "Home",
          gridPrice: 8,
          outcome: "rate",
          rule: null,
          checked: [
            { rule: "home-free-over-50", failed: "subtotal 20 shop currency is below 50" },
            {
              rule: "abroad-over-200",
              failed: "destination FR is named by a rule, so it is not rest of world",
            },
          ],
        },
        { service: "Express", outcome: "rate" },
      ],
    })
  })

  it("uses the buyer's currency when the preview names it", async () => {
    const out = await previewRates(
      ctxWithConfig(),
      {
        country: "US",
        lines: [{ price: 190 }],
        presentment_currency: "usd",
        presentment_rate: 1.1,
      },
      noClient,
    )
    expect(out).toMatchObject({
      rates: [{ serviceCode: "standard", price: 10, rule: "abroad-over-200" }],
    })
  })

  it("says what is missing", async () => {
    expect(
      await previewRates(fakeShippingCtx().ctx, { country: "FR", lines: [{ price: 1 }] }, noClient),
    ).toMatchObject({
      error: { code: "not_configured" },
    })
    expect(
      await previewRates(ctxWithConfig(), { country: "FR", lines: [] }, noClient),
    ).toMatchObject({
      error: { code: "invalid_cart" },
    })
  })
})
