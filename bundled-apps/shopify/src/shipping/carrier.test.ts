// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { ShopifyClient } from "../lib/shopify-client"
import {
  type CarrierRequest,
  cartFromCarrierRequest,
  enrichCart,
  loadShippingConfig,
  parseCarrierRequest,
  quoteCarrierRequest,
  toCarrierRates,
} from "./carrier"
import { parseShippingConfig, type ShippingConfig } from "./config"
import { quote } from "./engine"
import {
  GRID_CACHE_MAX_AGE_MS,
  gridFromProfile,
  loadGrid,
  type ProfileGridData,
} from "./grid-source"
import { fakeShippingCtx as fakeCtx } from "./store.testutil"

/** A Shopify client whose Admin API answers come from `answer` (or a status to fail with). */
function fakeClient(answer: (query: string, vars: Record<string, unknown>) => unknown | number) {
  const calls: string[] = []
  const client = new ShopifyClient({
    shop: "demo",
    fetch: async (req) => {
      const { query, variables } = JSON.parse(req.body) as {
        query: string
        variables: Record<string, unknown>
      }
      calls.push(query)
      const out = answer(query, variables)
      if (typeof out === "number") return { status: out, headers: {}, body: "down" }
      return { status: 200, headers: {}, body: JSON.stringify({ data: out }) }
    },
  })
  return { client, calls }
}

// The example request of shopify.dev (DeliveryCarrierService), trimmed.
const DOC_REQUEST = {
  rate: {
    origin: { country: "CA", postal_code: "K2P1L4", province: "ON" },
    destination: { country: "CA", postal_code: "K1M1M4", province: "ON", city: "Ottawa" },
    items: [
      {
        name: "Short Sleeve T-Shirt",
        sku: "",
        quantity: 1,
        grams: 1000,
        price: 1999,
        requires_shipping: true,
        product_id: 48447225880,
        variant_id: 258644705304,
      },
    ],
    currency: "USD",
    locale: "en",
    order_totals: { subtotal_price: 1999, total_price: 1849, discount_amount: 150 },
    customer: { id: 207119551, tags: ["VIP", "wholesale"] },
  },
}

const CONFIG_GRID = {
  grid: {
    source: "config",
    currency: "USD",
    services: [
      {
        name: "Standard",
        zones: [
          {
            name: "Home",
            countries: ["CA"],
            brackets: [
              { maxGrams: 2000, price: 12.95 },
              { minGrams: 2000, price: 20 },
            ],
          },
        ],
      },
    ],
  },
  rules: [
    {
      name: "vip-free",
      when: { minSubtotal: { perCurrency: { CAD: 10 } } },
      action: { type: "free" },
      title: "Free shipping",
      deliveryDays: { min: 1, max: 3 },
    },
  ],
}

function docRequest(): CarrierRequest {
  const req = parseCarrierRequest(DOC_REQUEST)
  if (typeof req === "string") throw new Error(req)
  return req
}

function config(input: unknown): ShippingConfig {
  const parsed = parseShippingConfig(input)
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors))
  return parsed.config
}

describe("Shopify carrier request", () => {
  it("reads shopify.dev's example request", () => {
    const req = parseCarrierRequest(DOC_REQUEST)
    if (typeof req === "string") throw new Error(req)
    expect(req.destination).toEqual({ country: "CA", province: "ON", postal_code: "K1M1M4" })
    expect(req.currency).toBe("USD")
    expect(req.items[0]).toMatchObject({
      quantity: 1,
      grams: 1000,
      price: 1999,
      requires_shipping: true,
    })
  })

  it("says what is missing from a body that is no rate request", () => {
    expect(parseCarrierRequest({})).toBe("the body has no `rate` object")
    expect(parseCarrierRequest({ rate: { destination: {}, items: [], currency: "EUR" } })).toBe(
      "rate.destination.country is missing",
    )
    expect(
      parseCarrierRequest({
        rate: { destination: { country: "FR" }, currency: "EUR", items: [{ quantity: "x" }] },
      }),
    ).toContain("not a number")
  })

  it("turns subunit prices into major units and takes the cart subtotal from order_totals", () => {
    const req = docRequest()
    const cart = cartFromCarrierRequest(req)
    expect(cart.lines[0]).toMatchObject({
      unitPrice: 19.99,
      unitGrams: 1000,
      productId: "48447225880",
    })
    expect(cart.subtotal).toBe(19.99)
    expect(cart.customerTags).toEqual(["VIP", "wholesale"])
    expect(cart.destination).toEqual({ country: "CA", province: "ON", zip: "K1M1M4" })
  })

  it("answers subunit prices as strings in the shop's currency, with delivery dates", () => {
    const parsed = config(CONFIG_GRID)
    const q = quote(
      { currency: "USD", services: parsed.grid.source === "config" ? parsed.grid.services : [] },
      [],
      cartFromCarrierRequest(docRequest()),
    )
    expect(toCarrierRates(q)).toEqual([
      {
        service_name: "Standard",
        service_code: "standard",
        total_price: "1295",
        description: "",
        currency: "USD",
      },
    ])
    const free = quote(
      { currency: "USD", services: parsed.grid.source === "config" ? parsed.grid.services : [] },
      [{ name: "f", when: {}, action: { type: "free" }, deliveryDays: { min: 1, max: 3 } }],
      cartFromCarrierRequest(docRequest()),
    )
    const [rate] = toCarrierRates(free, new Date("2026-03-01T10:00:00Z"))
    expect(rate).toMatchObject({
      total_price: "0",
      min_delivery_date: "2026-03-02 00:00:00 +0000",
      max_delivery_date: "2026-03-04 00:00:00 +0000",
    })
  })
})

describe("quoting a rate request", () => {
  const req = docRequest()

  it("applies a per-currency rule with the buyer's currency read from Shopify's prices", async () => {
    const { ctx } = fakeCtx()
    const { client } = fakeClient(() => ({
      variants: [
        {
          id: "gid://shopify/ProductVariant/258644705304",
          price: "19.99",
          contextualPricing: { price: { amount: "27.00", currencyCode: "CAD" } },
        },
      ],
    }))
    const out = await quoteCarrierRequest(ctx, config(CONFIG_GRID), req, async () => client)
    expect(out.warnings).toEqual([])
    expect(out.quote.rates[0]).toMatchObject({ price: 0, rule: "vip-free" })
  })

  it("falls back to the grid price when Shopify cannot say the buyer's currency: never free by mistake", async () => {
    const { ctx } = fakeCtx()
    const { client } = fakeClient(() => 500)
    const out = await quoteCarrierRequest(ctx, config(CONFIG_GRID), req, async () => client)
    expect(out.quote.rates[0]).toMatchObject({ price: 12.95, rule: null })
    expect(out.warnings[0]).toContain("could not be read")
  })

  it("refuses a grid in another currency than the shop's", async () => {
    const { ctx } = fakeCtx()
    const { client } = fakeClient(() => ({}))
    const eurGrid = { ...CONFIG_GRID, grid: { ...CONFIG_GRID.grid, currency: "EUR" } }
    await expect(
      quoteCarrierRequest(ctx, config(eurGrid), req, async () => client),
    ).rejects.toThrow("the grid is in EUR and the shop in USD")
  })

  it("reads product tags only when a rule uses them", async () => {
    const { client, calls } = fakeClient(() => ({
      products: [{ id: "gid://shopify/Product/48447225880", tags: ["apparel"] }],
    }))
    const extra = await enrichCart(client, req, { prices: false, tags: true })
    expect(extra.tagsByProduct).toEqual({ "48447225880": ["apparel"] })
    expect(calls).toHaveLength(1)
    expect(await enrichCart(client, req, { prices: false, tags: false })).toEqual({})
    expect(calls).toHaveLength(1)
  })

  it("names an unset or invalid stored config", async () => {
    expect(await loadShippingConfig(fakeCtx().ctx)).toMatchObject({ ok: false })
    const bad = await loadShippingConfig(fakeCtx({ config: { grid: { source: "nowhere" } } }).ctx)
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.reason).toContain("grid.source")
  })
})

const PROFILE: ProfileGridData = {
  shop: { currencyCode: "EUR" },
  deliveryProfile: {
    id: "gid://shopify/DeliveryProfile/1",
    name: "General",
    profileLocationGroups: [
      {
        locationGroup: { id: "gid://shopify/DeliveryLocationGroup/1" },
        locationGroupZones: {
          nodes: [
            {
              zone: {
                id: "gid://shopify/DeliveryZone/1",
                name: "Domestic",
                countries: [{ code: { countryCode: "FR", restOfWorld: false } }],
              },
              methodDefinitions: {
                nodes: [
                  {
                    id: "m1",
                    name: "Standard",
                    active: false,
                    rateProvider: {
                      __typename: "DeliveryRateDefinition",
                      price: { amount: "9.90", currencyCode: "EUR" },
                    },
                    methodConditions: [
                      {
                        field: "TOTAL_WEIGHT",
                        operator: "LESS_THAN_OR_EQUAL_TO",
                        conditionCriteria: { __typename: "Weight", unit: "KILOGRAMS", value: 2 },
                      },
                    ],
                  },
                  {
                    id: "m2",
                    name: "standard ",
                    active: false,
                    rateProvider: {
                      __typename: "DeliveryRateDefinition",
                      price: { amount: "14.90", currencyCode: "EUR" },
                    },
                    methodConditions: [
                      {
                        field: "TOTAL_WEIGHT",
                        operator: "GREATER_THAN_OR_EQUAL_TO",
                        conditionCriteria: { __typename: "Weight", unit: "KILOGRAMS", value: 2 },
                      },
                      {
                        field: "TOTAL_PRICE",
                        operator: "LESS_THAN_OR_EQUAL_TO",
                        conditionCriteria: {
                          __typename: "MoneyV2",
                          amount: "500.0",
                          currencyCode: "EUR",
                        },
                      },
                    ],
                  },
                  {
                    id: "m3",
                    name: "Express",
                    active: true,
                    rateProvider: {
                      __typename: "DeliveryRateDefinition",
                      price: { amount: "30.00", currencyCode: "EUR" },
                    },
                    methodConditions: [],
                  },
                  {
                    id: "m4",
                    name: "Standard",
                    active: true,
                    rateProvider: {
                      __typename: "DeliveryParticipant",
                      carrierService: { id: "c1" },
                    },
                    methodConditions: [],
                  },
                ],
              },
            },
            {
              zone: {
                id: "gid://shopify/DeliveryZone/2",
                name: "Rest of world",
                countries: [{ code: { countryCode: null, restOfWorld: true } }],
              },
              methodDefinitions: {
                nodes: [
                  {
                    id: "m5",
                    name: "Standard",
                    active: true,
                    rateProvider: {
                      __typename: "DeliveryRateDefinition",
                      price: { amount: "35.00", currencyCode: "EUR" },
                    },
                    methodConditions: [
                      {
                        field: "TOTAL_WEIGHT",
                        operator: "LESS_THAN_OR_EQUAL_TO",
                        conditionCriteria: { __typename: "Weight", unit: "POUNDS", value: 10 },
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
      },
    ],
  },
}

const PROFILE_SOURCE = {
  source: "shopify_profile" as const,
  services: [{ methodName: "Standard" }],
}

describe("the delivery-profile grid", () => {
  it("reads the rates named like the service, active or not, as brackets in grams", () => {
    const grid = gridFromProfile(PROFILE, PROFILE_SOURCE)
    expect(grid).toEqual({
      currency: "EUR",
      services: [
        {
          name: "Standard",
          zones: [
            {
              name: "Domestic",
              countries: ["FR"],
              restOfWorld: false,
              brackets: [
                { price: 9.9, maxGrams: 2000 },
                { price: 14.9, minGrams: 2000, maxSubtotal: 500 },
              ],
            },
            {
              name: "Rest of world",
              countries: [],
              restOfWorld: true,
              brackets: [{ price: 35, maxGrams: 4535.9237 }],
            },
          ],
        },
      ],
    })
  })

  it("names the missing rate when the profile has none of the service's", () => {
    expect(() =>
      gridFromProfile(PROFILE, {
        source: "shopify_profile",
        services: [{ methodName: "Overnight" }],
      }),
    ).toThrow('the delivery profile "General" has no rate named Overnight')
  })

  it("caches the grid five minutes and serves it stale when Shopify fails", async () => {
    const { ctx } = fakeCtx()
    let down = false
    const { client, calls } = fakeClient((q) => {
      if (down) return 503
      if (q.includes("deliveryProfiles")) {
        return {
          deliveryProfiles: {
            nodes: [{ id: "gid://shopify/DeliveryProfile/1", name: "General", default: true }],
          },
        }
      }
      return PROFILE
    })
    const t0 = 1_000_000
    const first = await loadGrid(ctx, PROFILE_SOURCE, async () => client, t0)
    expect(first.cachedAt).toBe(t0)
    expect(calls).toHaveLength(2)
    await loadGrid(ctx, PROFILE_SOURCE, async () => client, t0 + 1000)
    expect(calls).toHaveLength(2)
    down = true
    const stale = await loadGrid(
      ctx,
      PROFILE_SOURCE,
      async () => client,
      t0 + GRID_CACHE_MAX_AGE_MS + 1,
    )
    expect(stale.cachedAt).toBe(t0)
    expect(stale.grid.services[0]?.zones).toHaveLength(2)
  })

  it("has no grid to give when Shopify fails and nothing is cached", async () => {
    const { client } = fakeClient(() => 503)
    await expect(loadGrid(fakeCtx().ctx, PROFILE_SOURCE, async () => client)).rejects.toThrow()
  })
})
