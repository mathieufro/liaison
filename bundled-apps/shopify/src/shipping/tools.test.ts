// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { ShopifyClient } from "../lib/shopify-client"
import { summarizeShippingRulesSet } from "../summarizers"
import { fakeShippingCtx } from "./store.testutil"
import {
  type CarrierService,
  carrierStatus,
  findOwnCarrier,
  previewRates,
  registerCarrier,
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
        presentment_subtotal: 209,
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

describe("shipping_rates_preview: non-shipping hints", () => {
  const HINT_CONFIG = {
    grid: CONFIG.grid,
    rules: [
      {
        name: "two-items",
        services: ["standard"],
        when: { minItems: 2, countNonShipping: true, minSubtotal: { shopCurrency: 100 } },
        action: { type: "free" },
      },
    ],
  }
  const EUR = { presentment_currency: "EUR", presentment_subtotal: 60 }
  const ctx = () => fakeShippingCtx({ config: HINT_CONFIG }).ctx
  const device = { price: 60, grams: 1500 }
  const hinted = { _nonshipping_items: "1", _nonshipping_subtotal: "79.00" }

  it("counts the licence a shipped line's properties describe", async () => {
    const out = await previewRates(
      ctx(),
      { country: "FR", lines: [{ ...device, properties: hinted }], ...EUR },
      noClient,
    )
    expect(out).toMatchObject({
      rates: [{ serviceCode: "standard", price: 0, rule: "two-items" }, { serviceCode: "express" }],
      nonShippingHints: { items: 1, subtotal: 79 },
    })
  })

  it("does not count the licence twice when the preview lists it", async () => {
    const out = await previewRates(
      ctx(),
      {
        country: "FR",
        lines: [
          { ...device, properties: hinted },
          { price: 79, requires_shipping: false },
        ],
        ...EUR,
      },
      noClient,
    )
    expect(out).toMatchObject({
      rates: [{ serviceCode: "standard", price: 0, rule: "two-items" }, { serviceCode: "express" }],
      nonShippingHints: null,
    })
    const three = await previewRates(
      fakeShippingCtx({
        config: {
          ...HINT_CONFIG,
          rules: [{ ...HINT_CONFIG.rules[0], when: { minItems: 3, countNonShipping: true } }],
        },
      }).ctx,
      {
        country: "FR",
        lines: [
          { ...device, properties: hinted },
          { price: 79, requires_shipping: false },
        ],
        ...EUR,
      },
      noClient,
    )
    expect(three).toMatchObject({
      rates: [{ serviceCode: "standard", rule: null }, { serviceCode: "express" }],
    })
  })

  it("warns about an unreadable hint and counts it as 0", async () => {
    const out = await previewRates(
      ctx(),
      { country: "FR", lines: [{ ...device, properties: { _nonshipping_items: "x" } }], ...EUR },
      noClient,
    )
    expect(out).toMatchObject({
      rates: [{ serviceCode: "standard", price: 8, rule: null }, { serviceCode: "express" }],
      warnings: [
        "non-shipping hint counted as 0: items[0] _nonshipping_items is not a whole number",
      ],
    })
  })
})

/** A Shopify client answering each Admin API call by its operation name (or failing with a status or GraphQL errors). */
function scriptedClient(answers: Record<string, unknown>) {
  const ops: string[] = []
  const client = new ShopifyClient({
    shop: "demo",
    fetch: async (req) => {
      const { query } = JSON.parse(req.body) as { query: string }
      const op = /(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? "?"
      ops.push(op)
      const out = answers[op]
      if (typeof out === "number") return { status: out, headers: {}, body: "refused" }
      if (out instanceof Error) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ errors: [{ message: out.message }] }),
        }
      }
      return { status: 200, headers: {}, body: JSON.stringify({ data: out ?? {} }) }
    },
  })
  return { client, ops }
}

const PATH = "/webhooks/org-1/shopify/carrier-rates"
const service = (over: Partial<CarrierService>): CarrierService => ({
  id: "gid://shopify/DeliveryCarrierService/9",
  name: "Liaison shipping rates",
  callbackUrl: null,
  active: true,
  supportsServiceDiscovery: true,
  ...over,
})

describe("finding this org's carrier service", () => {
  const other = service({ id: "gid://x/1", callbackUrl: "https://elsewhere.example.com/rates" })

  it("by the registered id, the callback path, else a name with no readable callback", () => {
    const mine = service({})
    expect(findOwnCarrier([other, mine], PATH, { id: mine.id })).toEqual({
      service: mine,
      matchedBy: "id",
    })
    const byUrl = service({ callbackUrl: `https://liaison.example.com${PATH}` })
    expect(findOwnCarrier([other, byUrl], PATH, {})?.matchedBy).toBe("callbackUrl")
    expect(findOwnCarrier([other, mine], PATH, {})?.matchedBy).toBe("name")
    expect(findOwnCarrier([other, mine], PATH, { name: "Rates" })).toBeNull()
  })

  it("never takes another server's service by its name", () => {
    const sameName = service({ callbackUrl: "https://other-server.example.com/webhooks/x" })
    expect(findOwnCarrier([sameName], PATH, {})).toBeNull()
  })
})

describe("carrier_service_status", () => {
  it("finds the service right after register although Shopify reads its callback back as null", async () => {
    const { ctx } = fakeShippingCtx({ carrier: { id: "gid://shopify/DeliveryCarrierService/9" } })
    const { client } = scriptedClient({
      ShippingCarrierServices: { carrierServices: { nodes: [service({ name: "Renamed" })] } },
    })
    expect(await carrierStatus(ctx, client, PATH)).toMatchObject({
      carrierService: { id: "gid://shopify/DeliveryCarrierService/9", active: true },
      matchedBy: "id",
      otherCarrierServices: [],
    })
  })

  it("gives Shopify's reason and the missing scope, never a bare failure", async () => {
    const { ctx } = fakeShippingCtx()
    const { client } = scriptedClient({
      ShippingCarrierServices: new Error(
        "Access denied for carrierServices field. Required access: `read_shipping` access scope.",
      ),
    })
    const out = (await carrierStatus(ctx, client, PATH)) as {
      error: { code: string; message: string }
    }
    expect(out.error.code).toBe("shopify_scope_missing")
    expect(out.error.message).toContain("Access denied for carrierServices field")
    expect(out.error.message).toContain("Reconnect")
    const denied = scriptedClient({ ShippingCarrierServices: 403 })
    expect(await carrierStatus(ctx, denied.client, PATH)).toMatchObject({
      error: { code: "shopify_scope_missing" },
    })
  })
})

describe("carrier_service_register", () => {
  const zone = (n: number, carrierId: string | null) => ({
    zone: { id: `gid://shopify/DeliveryZone/${n}`, name: `Zone ${n}`, countries: [] },
    methodDefinitions: {
      nodes: carrierId
        ? [
            {
              id: `m${n}`,
              name: "Liaison shipping rates",
              active: true,
              rateProvider: {
                __typename: "DeliveryParticipant",
                carrierService: { id: carrierId },
              },
              methodConditions: [],
            },
          ]
        : [],
    },
  })
  const profile = (zones: unknown[]) => ({
    shop: { currencyCode: "EUR" },
    deliveryProfile: {
      id: "gid://shopify/DeliveryProfile/1",
      name: "General",
      profileLocationGroups: [
        {
          locationGroup: { id: "gid://shopify/DeliveryLocationGroup/1" },
          locationGroupZones: { nodes: zones },
        },
      ],
    },
  })
  const created = service({ callbackUrl: `https://liaison.example.com${PATH}` })
  const opts = {
    path: PATH,
    callbackUrl: `https://liaison.example.com${PATH}`,
    name: "Liaison shipping rates",
    attach: true,
  }
  const base = {
    ShippingCarrierServices: { carrierServices: { nodes: [] } },
    ShippingCarrierCreate: { carrierServiceCreate: { carrierService: created, userErrors: [] } },
    ShippingDefaultProfile: {
      deliveryProfiles: { nodes: [{ id: "gid://shopify/DeliveryProfile/1", default: true }] },
    },
  }

  it("reports the zones Shopify attached by itself, and remembers the service", async () => {
    const { ctx, docs } = fakeShippingCtx()
    const { client, ops } = scriptedClient({
      ...base,
      ShippingProfileGrid: profile([zone(1, created.id), zone(2, created.id)]),
    })
    expect(await registerCarrier(ctx, client, opts)).toMatchObject({
      created: true,
      addedZones: [],
      attachedZones: ["Zone 1", "Zone 2"],
    })
    expect(ops).not.toContain("ShippingProfileAttachCarrier")
    expect(docs.get("carrier")?.data).toEqual({ id: created.id, name: created.name })
  })

  it("reports the zones it added with those already offering it", async () => {
    const { ctx } = fakeShippingCtx()
    const { client, ops } = scriptedClient({
      ...base,
      ShippingProfileGrid: profile([zone(1, created.id), zone(2, null)]),
      ShippingProfileAttachCarrier: { deliveryProfileUpdate: { userErrors: [] } },
    })
    expect(await registerCarrier(ctx, client, opts)).toMatchObject({
      addedZones: ["Zone 2"],
      attachedZones: ["Zone 1", "Zone 2"],
    })
    expect(ops).toContain("ShippingProfileAttachCarrier")
  })

  it("updates the service it registered before, found by id, instead of creating another", async () => {
    const { ctx } = fakeShippingCtx({ carrier: { id: created.id } })
    const { client, ops } = scriptedClient({
      ...base,
      ShippingCarrierServices: { carrierServices: { nodes: [service({})] } },
      ShippingCarrierUpdate: { carrierServiceUpdate: { carrierService: created, userErrors: [] } },
    })
    expect(await registerCarrier(ctx, client, { ...opts, attach: false })).toMatchObject({
      created: false,
      attachedZones: null,
    })
    expect(ops).toEqual(["ShippingCarrierServices", "ShippingCarrierUpdate"])
  })
})

describe("shipping_rules_set approval card", () => {
  it("lists each rule's conditions", async () => {
    const card = await summarizeShippingRulesSet({
      config: {
        grid: CONFIG.grid,
        rules: [
          {
            name: "home-free",
            services: ["standard"],
            when: {
              destination: { countries: ["FR", "BE"] },
              minItems: 2,
              countNonShipping: true,
              minSubtotal: { shopCurrency: 100, perCurrency: { USD: 120 } },
              excludeCustomerTags: ["wholesale"],
            },
            action: { type: "free" },
          },
          {
            name: "bulky",
            when: { anyLine: { tags: ["bulky"] } },
            action: { type: "surcharge", amount: 5 },
          },
          { name: "flat", action: { type: "fixed", price: 7 } },
        ],
      },
    })
    expect(card.lines).toEqual([
      "Price grid: written in the config",
      "1. home-free (standard): free when to FR, BE; at least 2 items (non-shipping lines counted); subtotal from 100 (shop) / USD 120 (non-shipping lines counted); not for customers tagged wholesale",
      "2. bulky: plus 5 when a line is tag bulky",
      "3. flat: price 7, always",
    ])
  })
})
