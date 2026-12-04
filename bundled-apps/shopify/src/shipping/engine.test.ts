// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import {
  configForChannel,
  type Grid,
  parseShippingConfig,
  type ShippingConfig,
  type ShippingRule,
} from "./config"
import { type Cart, type CartLine, quote } from "./engine"

// A neutral shop selling in EUR: a 4 kg instrument, a digital add-on, accessories,
// panels (tagged "panel"), a cover and a stand. Europe is the EU, the microstates, GB and CH.
const EUROPE = [
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
  "MC",
  "SM",
  "VA",
  "GB",
  "CH",
]

const line = (over: Partial<CartLine> & Pick<CartLine, "unitPrice">): CartLine => ({
  quantity: 1,
  unitGrams: 0,
  requiresShipping: true,
  ...over,
})
const INSTRUMENT = line({ productId: "101", sku: "INST-1", unitGrams: 4000, unitPrice: 900 })
const ADDON = line({ productId: "102", unitGrams: 0, unitPrice: 80, requiresShipping: false })
const CABLE = line({ productId: "103", unitGrams: 200, unitPrice: 25 })
const SPLITTER = line({ productId: "104", unitGrams: 100, unitPrice: 18 })
const PANEL_BLACK = line({ productId: "105", tags: ["panel"], unitGrams: 300, unitPrice: 155 })
const PANEL_FABRIC = line({ productId: "106", tags: ["Panel"], unitGrams: 300, unitPrice: 81 })
const COVER = line({ productId: "107", unitGrams: 200, unitPrice: 20 })
const STAND = line({ productId: "108", unitGrams: 2000, unitPrice: 89 })

const brackets = (prices: number[]) => {
  const bounds = [0, 450, 1200, 2000, 4400, 5000, 8000]
  return prices.map((price, i) => ({
    minGrams: bounds[i],
    ...(i + 1 < bounds.length ? { maxGrams: bounds[i + 1] } : {}),
    price,
  }))
}

const GRID: Grid = {
  currency: "EUR",
  services: [
    {
      name: "Standard",
      zones: [
        {
          name: "Europe",
          countries: EUROPE,
          restOfWorld: false,
          brackets: brackets([9.9, 12.9, 14.9, 17.1, 19.9, 24.9, 34.9]),
        },
        {
          name: "North America",
          countries: ["US", "CA"],
          restOfWorld: false,
          brackets: brackets([19.9, 29.9, 39.9, 67.9, 74.9, 89.9, 119.9]),
        },
        {
          name: "World",
          countries: [],
          restOfWorld: true,
          brackets: brackets([24.9, 34.9, 44.9, 72.9, 79.9, 94.9, 129.9]),
        },
      ],
    },
  ],
}

const RULES: ShippingRule[] = [
  {
    name: "europe-free",
    when: {
      destination: { countries: EUROPE },
      minItems: 2,
      countNonShipping: true,
      minSubtotal: { shopCurrency: 100 },
    },
    action: { type: "free" },
    title: "Free shipping",
  },
  {
    name: "europe-single-panel",
    when: {
      destination: { countries: EUROPE },
      onlyLines: { tags: ["panel"] },
      maxItems: 1,
      minSubtotal: { shopCurrency: 100 },
    },
    action: { type: "cap", price: 4.99 },
  },
  {
    name: "world-free",
    when: {
      destination: { restOfWorld: true },
      minSubtotal: { perCurrency: { USD: 1080, JPY: 160000 } },
      noLine: { productIds: ["gid://shopify/Product/108"] },
      excludeCustomerTags: ["wholesale"],
    },
    action: { type: "free" },
    title: "Free shipping",
  },
]

// The market's price lists are not the exchange rate: the instrument lists at 999 USD and the
// add-on at 89 USD, while Shopify sends both converted to EUR at 1.17 (853.85 and 76.07).
const usd = (subtotal: number | null) => ({ currency: "USD", subtotal, perShopUnit: 1.17 })
const USD_INSTRUMENT = usd(999)
const USD_INSTRUMENT_ADDON = usd(1088)
const JPY_INSTRUMENT_ADDON = { currency: "JPY", subtotal: 165000, perShopUnit: 165 }

function cart(country: string, lines: CartLine[], extra: Partial<Cart> = {}): Cart {
  return { lines, destination: { country }, ...extra }
}

const only = (c: Cart, rules: ShippingRule[] = RULES, grid: Grid = GRID) => {
  const q = quote(grid, rules, c)
  expect(q.rates).toHaveLength(1)
  return q.rates[0]!
}

describe("shipping engine: the acceptance table", () => {
  it("instrument alone to FR: the grid's 2-4.4 kg price", () => {
    const r = only(cart("FR", [INSTRUMENT]))
    expect(r.price).toBe(17.1)
    expect(r.rule).toBeNull()
    expect(r.serviceName).toBe("Standard")
  })

  it("instrument and the digital add-on to FR: free (the add-on counts as an item)", () => {
    const r = only(cart("FR", [INSTRUMENT, ADDON]))
    expect(r).toMatchObject({
      price: 0,
      rule: "europe-free",
      serviceName: "Free shipping",
      gridPrice: 17.1,
    })
  })

  it("two accessories for 43 to FR: the grid", () => {
    const r = only(cart("FR", [CABLE, SPLITTER]))
    expect(r).toMatchObject({ price: 9.9, rule: null })
  })

  it("one panel for 155 to DE: capped at 4.99", () => {
    const r = only(cart("DE", [PANEL_BLACK]))
    expect(r).toMatchObject({ price: 4.99, rule: "europe-single-panel", gridPrice: 9.9 })
  })

  it("a panel and a cover for 101 to IT: free", () => {
    expect(only(cart("IT", [PANEL_FABRIC, COVER])).price).toBe(0)
  })

  it("instrument alone to US, 999 USD: the grid (in shop currency)", () => {
    const r = only(cart("US", [INSTRUMENT], { presentment: USD_INSTRUMENT }))
    expect(r).toMatchObject({ price: 67.9, rule: null })
  })

  it("instrument and add-on to US, 1088 USD in the market's prices: free", () => {
    expect(only(cart("US", [INSTRUMENT, ADDON], { presentment: USD_INSTRUMENT_ADDON })).rule).toBe(
      "world-free",
    )
  })

  it("instrument and the stand to US, over the bound: the grid's 5-8 kg price", () => {
    const r = only(cart("US", [INSTRUMENT, STAND], { presentment: usd(1098) }))
    expect(r).toMatchObject({ price: 89.9, rule: null })
  })

  it("instrument and add-on to JP in JPY: free", () => {
    expect(only(cart("JP", [INSTRUMENT, ADDON], { presentment: JPY_INSTRUMENT_ADDON })).price).toBe(
      0,
    )
  })

  it("a wholesale buyer is never free", () => {
    const r = only(
      cart("US", [INSTRUMENT, ADDON, ADDON], {
        presentment: usd(1177),
        customerTags: ["Wholesale"],
      }),
    )
    expect(r.rule).toBeNull()
  })
})

describe("shipping engine: conditions", () => {
  it("counts only shipped items unless countNonShipping", () => {
    const rules: ShippingRule[] = [{ name: "two", when: { minItems: 2 }, action: { type: "free" } }]
    expect(only(cart("FR", [INSTRUMENT, ADDON]), rules).rule).toBeNull()
  })

  it("weighs only the lines that ship", () => {
    const rules: ShippingRule[] = [
      { name: "light", when: { maxWeightGrams: 4000 }, action: { type: "fixed", price: 5 } },
    ]
    expect(only(cart("FR", [INSTRUMENT, ADDON]), rules).price).toBe(5)
    expect(only(cart("FR", [INSTRUMENT, CABLE]), rules).rule).toBeNull()
  })

  it("uses the channel's subtotal over the lines' sum", () => {
    const rules: ShippingRule[] = [
      { name: "big", when: { minSubtotal: { shopCurrency: 1000 } }, action: { type: "free" } },
    ]
    expect(only(cart("FR", [INSTRUMENT]), rules).rule).toBeNull()
    expect(only(cart("FR", [INSTRUMENT], { subtotal: 1000 }), rules).rule).toBe("big")
  })

  it("a per-currency bound without the buyer's currency fails and says why", () => {
    const q = quote(GRID, RULES, cart("US", [INSTRUMENT, ADDON, ADDON, ADDON]))
    expect(q.rates[0]?.rule).toBeNull()
    expect(q.notes[0]).toContain("unknown")
    const checked = q.explanation[0]?.checked.find((c) => c.rule === "world-free")
    expect(checked?.failed).toContain("no bound for the buyer's currency")
  })

  it("a per-currency bound falls back to the shop-currency one for an unlisted currency", () => {
    const rules: ShippingRule[] = [
      {
        name: "big",
        when: { minSubtotal: { shopCurrency: 950, perCurrency: { USD: 1100 } } },
        action: { type: "free" },
      },
    ]
    const gbp = { currency: "GBP", subtotal: 850, perShopUnit: 0.85 }
    expect(only(cart("GB", [INSTRUMENT, ADDON], { presentment: gbp }), rules).rule).toBe("big")
    expect(
      only(cart("US", [INSTRUMENT, ADDON], { presentment: USD_INSTRUMENT_ADDON }), rules).rule,
    ).toBeNull()
  })

  it("matches provinces and postal-code prefixes", () => {
    const rules: ShippingRule[] = [
      {
        name: "islands",
        when: { destination: { countries: ["ES"], zipPrefixes: ["07", "35"] } },
        action: { type: "surcharge", amount: 10 },
      },
      {
        name: "quebec",
        when: { destination: { countries: ["CA"], provinces: ["QC"] } },
        action: { type: "surcharge", amount: 5 },
      },
    ]
    const es = (zip: string) => ({ lines: [CABLE], destination: { country: "ES", zip } })
    expect(only(es("07001"), rules).price).toBe(19.9)
    expect(only(es("28001"), rules).price).toBe(9.9)
    const ca = { lines: [CABLE], destination: { country: "CA", province: "QC" } }
    expect(only(ca, rules).price).toBe(24.9)
  })

  it("matches lines by variant, SKU and product gid alike", () => {
    const rule = (when: ShippingRule["when"]): ShippingRule[] => [
      { name: "r", when, action: { type: "free" } },
    ]
    const withVariant = { ...CABLE, variantId: "gid://shopify/ProductVariant/9" }
    expect(only(cart("FR", [withVariant]), rule({ anyLine: { variantIds: ["9"] } })).price).toBe(0)
    expect(only(cart("FR", [INSTRUMENT]), rule({ anyLine: { skus: ["INST-1"] } })).price).toBe(0)
    expect(
      only(cart("FR", [INSTRUMENT]), rule({ anyLine: { productIds: ["999"] } })).rule,
    ).toBeNull()
  })

  it("onlyLines needs every line to match", () => {
    const rules: ShippingRule[] = [
      { name: "panels", when: { onlyLines: { tags: ["panel"] } }, action: { type: "free" } },
    ]
    expect(only(cart("FR", [PANEL_BLACK, PANEL_FABRIC]), rules).rule).toBe("panels")
    expect(only(cart("FR", [PANEL_BLACK, COVER]), rules).rule).toBeNull()
  })
})

describe("shipping engine: actions, services and order", () => {
  const twoServices: Grid = {
    currency: "EUR",
    services: [
      GRID.services[0]!,
      {
        name: "Express",
        code: "express",
        zones: [
          {
            name: "Europe",
            countries: EUROPE,
            restOfWorld: false,
            brackets: brackets([20, 25, 30, 40, 45, 50, 60]),
          },
        ],
      },
    ],
  }

  it("prices every service, and a rule can target one by name or code", () => {
    const rules: ShippingRule[] = [
      {
        name: "express-off",
        services: ["express"],
        when: {},
        action: { type: "percent_off", percent: 50 },
      },
    ]
    const q = quote(twoServices, rules, cart("FR", [INSTRUMENT]))
    expect(q.rates.map((r) => [r.serviceCode, r.price, r.rule])).toEqual([
      ["standard", 17.1, null],
      ["express", 20, "express-off"],
    ])
  })

  it("the first matching rule wins per service; later ones are not tried", () => {
    const rules: ShippingRule[] = [
      { name: "first", when: {}, action: { type: "fixed", price: 3 } },
      { name: "second", when: {}, action: { type: "free" } },
    ]
    const q = quote(GRID, rules, cart("FR", [CABLE]))
    expect(q.rates[0]?.price).toBe(3)
    expect(q.explanation[0]?.checked).toEqual([{ rule: "first", failed: null }])
  })

  it("hides a rate, and says so", () => {
    const rules: ShippingRule[] = [
      {
        name: "no-express",
        services: ["Express"],
        when: { destination: { countries: ["FR"] } },
        action: { type: "hide" },
      },
    ]
    const q = quote(twoServices, rules, cart("FR", [CABLE]))
    expect(q.rates.map((r) => r.serviceCode)).toEqual(["standard"])
    expect(q.explanation[1]).toMatchObject({ outcome: "hidden", rule: "no-express" })
  })

  it("carries the title, description and delivery days of the rule that fired", () => {
    const rules: ShippingRule[] = [
      {
        name: "promo",
        when: {},
        action: { type: "cap", price: 50 },
        title: "Tracked",
        description: "Signed for",
        deliveryDays: { min: 2, max: 4 },
      },
    ]
    expect(only(cart("FR", [CABLE]), rules)).toMatchObject({
      serviceName: "Tracked",
      description: "Signed for",
      deliveryDays: { min: 2, max: 4 },
      price: 9.9,
    })
  })

  it("offers no rate for a service without a zone for the destination", () => {
    const q = quote(twoServices, [], cart("US", [CABLE]))
    expect(q.rates.map((r) => r.serviceCode)).toEqual(["standard"])
    expect(q.explanation[1]).toMatchObject({ outcome: "no_grid_rate", zone: null })
  })

  it("on overlapping brackets takes the cheapest", () => {
    const q = quote(GRID, [], cart("FR", [line({ unitGrams: 5000, unitPrice: 10 })]))
    expect(q.rates[0]?.price).toBe(19.9)
  })
})

describe("shipping config", () => {
  const base = {
    grid: { source: "shopify_profile", services: [{ methodName: "Standard" }] },
    rules: [{ name: "r1", when: { minItems: 2 }, action: { type: "free" } }],
  }

  it("accepts a valid config and fills defaults", () => {
    const parsed = parseShippingConfig(base)
    expect(parsed.ok).toBe(true)
  })

  it("names the field and the problem in each error", () => {
    const parsed = parseShippingConfig({
      ...base,
      rules: [
        { name: "r1", action: { type: "fixed" } },
        { name: "r1", when: { destination: { countries: ["fr"] } }, action: { type: "free" } },
      ],
    })
    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    const paths = parsed.errors.map((e) => e.path)
    expect(paths).toContain("rules.0.action.price")
    expect(paths).toContain("rules.1.when.destination.countries.0")
  })

  it("refuses two rules with one name", () => {
    const parsed = parseShippingConfig({
      ...base,
      rules: [base.rules[0], base.rules[0]],
    })
    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.errors).toEqual([{ path: "rules.1.name", message: "rule names must be unique" }])
  })

  it("refuses unknown fields rather than ignoring them", () => {
    const parsed = parseShippingConfig({
      ...base,
      rules: [{ name: "r", action: { type: "free" }, freeAbove: 3 }],
    })
    expect(parsed.ok).toBe(false)
  })

  it("a channel override replaces the shared rules for that channel only", () => {
    const parsed = parseShippingConfig({
      ...base,
      channels: { pos: { rules: [] } },
    })
    if (!parsed.ok) throw new Error("expected a valid config")
    const config: ShippingConfig = parsed.config
    expect(configForChannel(config, "pos").rules).toEqual([])
    expect(configForChannel(config, "shopify").rules).toHaveLength(1)
  })
})

// Shopify's rate request lists only the lines that ship: the storefront describes the
// non-shipping ones (a device with a licence, the licence left out) as cart hints.
describe("shipping engine: non-shipping hints", () => {
  const EUR = { currency: "EUR", subtotal: null, perShopUnit: 1 }
  const USD = { currency: "USD", subtotal: null, perShopUnit: 1.11 }

  it("counts the hinted units as items for a countNonShipping rule", () => {
    expect(only(cart("FR", [INSTRUMENT])).rule).toBeNull()
    const q = quote(
      GRID,
      RULES,
      cart("FR", [INSTRUMENT], { nonShipping: { items: 1, subtotal: 0 } }),
    )
    expect(q.rates[0]).toMatchObject({ price: 0, rule: "europe-free" })
    expect(q.nonShippingHints).toEqual({ items: 1, subtotal: 0 })
  })

  it("adds the hinted subtotal to a countNonShipping rule's subtotal bound", () => {
    const withHint = (subtotal: number) =>
      only(cart("FR", [CABLE], { presentment: EUR, nonShipping: { items: 1, subtotal } }))
    expect(withHint(80)).toMatchObject({ price: 0, rule: "europe-free" })
    const q = quote(GRID, RULES, cart("FR", [CABLE], { nonShipping: { items: 1, subtotal: 0 } }))
    expect(q.rates[0]?.rule).toBeNull()
    expect(q.explanation[0]?.checked[0]?.failed).toBe("subtotal 25 shop currency is below 100")
  })

  it("converts the hinted subtotal from the buyer's currency with the presentment rate", () => {
    const usd = (subtotal: number) =>
      quote(
        GRID,
        RULES,
        cart("FR", [CABLE], { presentment: USD, nonShipping: { items: 1, subtotal } }),
      )
    const free = usd(88.8)
    expect(free.nonShippingHints).toEqual({ items: 1, subtotal: 80 })
    expect(free.rates[0]?.rule).toBe("europe-free")
    // 50 USD is 45.05 in shop currency: 70.05 with the cable, below 100.
    const paid = usd(50)
    expect(paid.rates[0]?.rule).toBeNull()
    expect(paid.explanation[0]?.checked[0]?.failed).toBe(
      "subtotal 70.05 shop currency is below 100",
    )
  })

  it("leaves the hinted subtotal out when the buyer's currency is unknown, and says so", () => {
    const q = quote(GRID, RULES, cart("FR", [CABLE], { nonShipping: { items: 1, subtotal: 80 } }))
    expect(q.rates[0]?.rule).toBeNull()
    expect(q.nonShippingHints).toEqual({ items: 1, subtotal: null })
    expect(q.notes.join(" ")).toContain("hinted non-shipping subtotal is not counted")
  })

  it("never counts a hinted line twice: a cart listing its non-shipping line ignores the hints", () => {
    const rules: ShippingRule[] = [
      { name: "three", when: { minItems: 3, countNonShipping: true }, action: { type: "free" } },
    ]
    const q = quote(
      GRID,
      rules,
      cart("FR", [INSTRUMENT, ADDON], { nonShipping: { items: 1, subtotal: 80 } }),
    )
    expect(q.rates[0]?.rule).toBeNull()
    expect(q.nonShippingHints).toBeNull()
    expect(q.notes.join(" ")).toContain("hints are ignored")
  })

  it("takes the channel's subtotal when it already covers the hinted lines", () => {
    const rules: ShippingRule[] = [
      {
        name: "over-150",
        when: { countNonShipping: true, minSubtotal: { shopCurrency: 150 } },
        action: { type: "free" },
      },
    ]
    // The channel's 105 already holds the 80 of the licence: 105, not 185.
    const q = quote(
      GRID,
      rules,
      cart("FR", [CABLE], {
        subtotal: 105,
        presentment: EUR,
        nonShipping: { items: 1, subtotal: 80 },
      }),
    )
    expect(q.explanation[0]?.checked[0]?.failed).toBe("subtotal 105 shop currency is below 150")
  })

  it("is read by countNonShipping rules only", () => {
    const rules: ShippingRule[] = [{ name: "two", when: { minItems: 2 }, action: { type: "free" } }]
    const q = quote(
      GRID,
      rules,
      cart("FR", [INSTRUMENT], { nonShipping: { items: 1, subtotal: 80 } }),
    )
    expect(q.rates[0]?.rule).toBeNull()
    expect(q.nonShippingHints).toBeNull()
  })
})

// Shopify sends prices converted to the shop's currency at an exchange rate; a market prices from
// its own list. A 108 GBP cart arrives as 125.58 EUR: per-currency bounds read the 108.
describe("shipping engine: per-currency bounds read the market's prices", () => {
  const GBP_100: ShippingRule[] = [
    {
      name: "gb-free",
      when: { minSubtotal: { perCurrency: { GBP: 100 } } },
      action: { type: "free" },
    },
  ]
  const sentAtFx = line({ productId: "201", unitGrams: 500, unitPrice: 125.58 })
  const gbp = (subtotal: number | null) => ({ currency: "GBP", subtotal, perShopUnit: 0.86 })

  it("compares the buyer's subtotal, never a conversion of the sent prices", () => {
    expect(only(cart("GB", [sentAtFx], { presentment: gbp(108) }), GBP_100).rule).toBe("gb-free")
    const q = quote(GRID, GBP_100, cart("GB", [sentAtFx], { presentment: gbp(99) }))
    expect(q.explanation[0]?.checked[0]?.failed).toBe("subtotal 99 GBP is below 100")
  })

  it("fails closed when a line has no price for the destination, and says so", () => {
    const q = quote(GRID, GBP_100, cart("GB", [sentAtFx], { presentment: gbp(null) }))
    expect(q.rates[0]?.rule).toBeNull()
    expect(q.explanation[0]?.checked[0]?.failed).toBe(
      "minSubtotal: the cart's GBP prices for the destination are not all known",
    )
    expect(q.notes.join(" ")).toContain("no GBP price for the destination")
  })

  it("adds the hinted non-shipping subtotal as written, in the buyer's currency", () => {
    const rules: ShippingRule[] = [
      {
        name: "gb-free",
        when: { countNonShipping: true, minSubtotal: { perCurrency: { GBP: 100 } } },
        action: { type: "free" },
      },
    ]
    const c = (hint: number) =>
      cart("GB", [sentAtFx], {
        presentment: { currency: "GBP", subtotal: 60, perShopUnit: 0.5 },
        nonShipping: { items: 1, subtotal: hint },
      })
    expect(only(c(40), rules).rule).toBe("gb-free")
    expect(quote(GRID, rules, c(39)).explanation[0]?.checked[0]?.failed).toBe(
      "subtotal 99 GBP is below 100",
    )
  })
})
