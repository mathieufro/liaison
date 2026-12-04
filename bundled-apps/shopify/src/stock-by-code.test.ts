// SPDX-License-Identifier: FSL-1.1-ALv2
//
// stock_by_code: physical stock per product code, through a faked Shopify GraphQL boundary
// (ctx.fetch) and a faked kernel (ctx.executeTool).

import { describe, expect, it } from "bun:test"
import type { AppContext } from "@liaison/app-sdk"
import { STOCK_BY_CODE_MAX_VARIANTS, stock_by_code } from "./stock-by-code"

interface FakeVariant {
  id: string
  sku: string | null
  status: string
  product?: string
  tracked?: boolean
  /** One entry per location: [on_hand, committed, available]. */
  levels: Array<[number, number, number]>
  /** True: the first page of levels says more follow (answered by a follow-up query). */
  moreLevels?: boolean
}

/** Location i of the fake shop: index 0 is the warehouse, 1 a marketplace-held stock. */
const LOCATION_NAMES = ["Warehouse", "Marketplace FBA", "Shop floor"]

function levelNodes(levels: Array<[number, number, number]>, offset = 0) {
  return levels.map(([on_hand, committed, available], i) => ({
    location: {
      id: `gid://shopify/Location/${i + offset}`,
      name: LOCATION_NAMES[i + offset] ?? `Location ${i + offset}`,
    },
    quantities: [
      { name: "on_hand", quantity: on_hand },
      { name: "committed", quantity: committed },
      { name: "available", quantity: available },
    ],
  }))
}

function variantsPage(variants: FakeVariant[], next: string | null) {
  return {
    data: {
      productVariants: {
        nodes: variants.map((v) => ({
          id: v.id,
          sku: v.sku,
          product: {
            id: `gid://shopify/Product/${v.product ?? v.id}`,
            title: `Title ${v.product ?? v.id}`,
            status: v.status,
          },
          inventoryItem: {
            id: `gid://shopify/InventoryItem/${v.id}`,
            tracked: v.tracked ?? true,
            inventoryLevels: {
              nodes: levelNodes(v.levels),
              pageInfo: {
                hasNextPage: v.moreLevels === true,
                endCursor: v.moreLevels ? "lvl1" : null,
              },
            },
          },
        })),
        pageInfo: { hasNextPage: next !== null, endCursor: next },
      },
    },
  }
}

type Envelope =
  | { status: "completed"; result: unknown }
  | { status: "error"; error: { code: string; message: string } }

interface KernelFake {
  /** Code rules: sku -> [code, source, rank]. A SKU absent here resolves raw (itself). */
  codes?: Record<string, [string, "attribute" | "alias" | "rule" | "raw", number | null]>
  excluded?: string[]
  failResolve?: boolean
  failAttributes?: boolean
}

function makeCtx(responses: unknown[], kernel: KernelFake = {}) {
  const queue = [...responses]
  const bodies: Array<{ query: string; variables: Record<string, unknown> }> = []
  const kernelCalls: Array<{ target: string; args: Record<string, unknown> }> = []
  const executeTool = async (target: string, args: Record<string, unknown>): Promise<Envelope> => {
    kernelCalls.push({ target, args })
    const skus = args.skus as string[]
    if (target === "kernel:product_codes_resolve") {
      if (kernel.failResolve)
        return { status: "error", error: { code: "internal", message: "boom" } }
      return {
        status: "completed",
        result: {
          rows: skus.map((sku) => {
            const rule = kernel.codes?.[sku]
            return rule
              ? { sku, code: rule[0], source: rule[1], rank: rule[2] }
              : { sku, code: sku, source: "raw", rank: null }
          }),
        },
      }
    }
    if (target === "kernel:product_attributes_list") {
      if (kernel.failAttributes) throw new Error("kernel down")
      return {
        status: "completed",
        result: {
          attributes: skus
            .filter((s) => kernel.excluded?.includes(s))
            .map((sku) => ({ sku, key: "stock_exclude", value: "true" })),
          truncated: false,
        },
      }
    }
    throw new Error(`unexpected target ${target}`)
  }
  const ctx = {
    userId: "u",
    orgId: "o",
    db: {
      findMany: async (entity: string) =>
        entity === "install_metadata"
          ? [
              {
                id: "i1",
                shopDomain: "demo.myshopify.com",
                connectionId: "ca1",
                apiVersion: "2026-04",
              },
            ]
          : [],
      findOne: async () => null,
    },
    connections: {
      shop: {
        getAccounts: async () => [
          {
            id: "ca1",
            ownerType: "org" as const,
            ownerId: null,
            identifier: "demo.myshopify.com",
            displayName: null,
          },
        ],
        getToken: async () => "test-token",
      },
    },
    fetch: async (_url: string, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? "{}"))
      const next = queue.shift()
      if (next === undefined) throw new Error("no more fake Shopify responses")
      return { status: 200, headers: {}, body: JSON.stringify(next) }
    },
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    executeTool,
  } as unknown as AppContext
  return { ctx, bodies, kernelCalls }
}

describe("stock_by_code", () => {
  it("sums an archived and an active variant of the same code, over every location; the active one is canonical", async () => {
    const { ctx } = makeCtx(
      [
        variantsPage(
          [
            {
              id: "v1",
              sku: "ACME-K1",
              status: "ACTIVE",
              levels: [
                [10, 2, 8],
                [5, 0, 5],
              ],
            },
            { id: "v2", sku: "OLD-K1", status: "ARCHIVED", levels: [[3, 1, 2]] },
          ],
          null,
        ),
      ],
      { codes: { "ACME-K1": ["K1", "rule", null], "OLD-K1": ["K1", "alias", null] } },
    )
    const out = await stock_by_code({}, ctx)
    expect(out.unmapped).toEqual([])
    expect(out.rows).toHaveLength(1)
    const row = out.rows[0]
    expect(row?.code).toBe("K1")
    expect([row?.on_hand, row?.committed, row?.available]).toEqual([18, 3, 15])
    expect(row?.excluded).toEqual({ on_hand: 0, committed: 0, available: 0 })
    // Per location, adding up to the totals; a marketplace-held stock is a location of its own.
    expect(row?.locations).toEqual([
      {
        locationId: "gid://shopify/Location/1",
        name: "Marketplace FBA",
        on_hand: 5,
        committed: 0,
        available: 5,
      },
      {
        locationId: "gid://shopify/Location/0",
        name: "Warehouse",
        on_hand: 13,
        committed: 3,
        available: 10,
      },
    ])
    expect(row?.variants[0]?.locations.map((l) => [l.name, l.on_hand])).toEqual([
      ["Marketplace FBA", 5],
      ["Warehouse", 10],
    ])
    expect(row?.variants.map((v) => [v.sku, v.productStatus, v.on_hand])).toEqual([
      ["ACME-K1", "ACTIVE", 15],
      ["OLD-K1", "ARCHIVED", 3],
    ])
    expect(row?.canonical_variant?.variantId).toBe("v1")
    expect(row?.ambiguous).toEqual([])
  })

  it("keeps stock_exclude SKUs out of the totals, summed apart, and never canonical", async () => {
    const { ctx } = makeCtx(
      [
        variantsPage(
          [
            { id: "v1", sku: "K1", status: "ACTIVE", levels: [[10, 1, 9]] },
            { id: "v2", sku: "K1-DEMO", status: "ACTIVE", levels: [[2, 0, 2]] },
          ],
          null,
        ),
      ],
      {
        codes: { K1: ["K1", "attribute", null], "K1-DEMO": ["K1", "rule", null] },
        excluded: ["K1-DEMO"],
      },
    )
    const row = (await stock_by_code({}, ctx)).rows[0]
    expect([row?.on_hand, row?.committed, row?.available]).toEqual([10, 1, 9])
    expect(row?.excluded).toEqual({ on_hand: 2, committed: 0, available: 2 })
    expect(row?.variants.find((v) => v.sku === "K1-DEMO")?.excluded).toBe(true)
    // The per-location breakdown adds up the totals: the excluded units are not in it.
    expect(row?.locations.map((l) => [l.name, l.on_hand])).toEqual([["Warehouse", 10]])
    expect(row?.canonical_variant?.variantId).toBe("v1")
  })

  it("lists unmapped SKUs and SKU-less variants apart; a raw SKU that IS a mapped code merges", async () => {
    const { ctx } = makeCtx(
      [
        variantsPage(
          [
            { id: "v1", sku: "ACME-HC", status: "ACTIVE", levels: [[4, 0, 4]] },
            { id: "v2", sku: "HC", status: "ARCHIVED", levels: [[1, 0, 1]] },
            { id: "v3", sku: "MYSTERY-9", status: "ACTIVE", levels: [[7, 1, 6]] },
            { id: "v4", sku: "  ", status: "DRAFT", levels: [[2, 0, 2]] },
          ],
          null,
        ),
      ],
      { codes: { "ACME-HC": ["HC", "rule", null] } },
    )
    const out = await stock_by_code({}, ctx)
    expect(out.rows.map((r) => [r.code, r.on_hand])).toEqual([["HC", 5]])
    expect(out.unmapped.map((u) => [u.variantId, u.reason, u.on_hand])).toEqual([
      ["v3", "no_code_rule", 7],
      ["v4", "no_sku", 2],
    ])
  })

  it("two sellable variants of one code: no canonical variant, both listed as ambiguous", async () => {
    const { ctx } = makeCtx(
      [
        variantsPage(
          [
            { id: "v1", sku: "A-K1", status: "ACTIVE", levels: [[1, 0, 1]] },
            { id: "v2", sku: "B-K1", status: "UNLISTED", levels: [[1, 0, 1]] },
            { id: "v3", sku: "C-K1", status: "DRAFT", levels: [[1, 0, 1]] },
          ],
          null,
        ),
      ],
      {
        codes: { "A-K1": ["K1", "rule", 1], "B-K1": ["K1", "rule", 1], "C-K1": ["K1", "rule", 1] },
      },
    )
    const row = (await stock_by_code({}, ctx)).rows[0]
    expect(row?.canonical_variant).toBeNull()
    expect(row?.ambiguous.map((a) => a.variantId)).toEqual(["v1", "v2"])
    expect(row?.on_hand).toBe(3)
  })

  it("a code with no sellable variant has no canonical variant and no ambiguity", async () => {
    const { ctx } = makeCtx(
      [variantsPage([{ id: "v1", sku: "K1", status: "ARCHIVED", levels: [[1, 0, 1]] }], null)],
      { codes: { K1: ["K1", "attribute", null] } },
    )
    const row = (await stock_by_code({}, ctx)).rows[0]
    expect(row?.canonical_variant).toBeNull()
    expect(row?.ambiguous).toEqual([])
  })

  it("pages variants and levels, batches kernel calls by 500, counts a replayed variant once, sorts by rank", async () => {
    const many: FakeVariant[] = Array.from({ length: 501 }, (_, i) => ({
      id: `m${i}`,
      sku: `BULK-${i}`,
      status: "ARCHIVED",
      levels: [[1, 0, 1]],
    }))
    const { ctx, bodies, kernelCalls } = makeCtx(
      [
        variantsPage(
          [{ id: "v1", sku: "Z-1", status: "ACTIVE", levels: [[1, 0, 1]], moreLevels: true }],
          "c1",
        ),
        // follow-up levels page for v1
        {
          data: {
            inventoryItem: {
              id: "gid://shopify/InventoryItem/v1",
              inventoryLevels: {
                nodes: levelNodes([[6, 2, 4]]),
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          },
        },
        variantsPage(
          [...many, { id: "v1", sku: "Z-1", status: "ACTIVE", levels: [[7, 2, 5]] }],
          null,
        ),
      ],
      {
        codes: {
          "Z-1": ["Z", "rule", 1],
          ...Object.fromEntries(
            many.map((m) => [m.sku as string, ["A", "rule", 2] as ["A", "rule", number]]),
          ),
        },
      },
    )
    const out = await stock_by_code({}, ctx)
    expect(bodies[0]?.variables.after).toBeNull()
    expect(bodies[1]?.variables).toMatchObject({
      id: "gid://shopify/InventoryItem/v1",
      after: "lvl1",
    })
    expect(bodies[2]?.variables.after).toBe("c1")
    // v1 replayed on page 2 counts once (the later read wins).
    expect(out.variants_scanned).toBe(502)
    expect(out.rows.map((r) => [r.code, r.on_hand])).toEqual([
      ["Z", 7],
      ["A", 501],
    ])
    const resolves = kernelCalls.filter((c) => c.target === "kernel:product_codes_resolve")
    expect(resolves.map((c) => (c.args.skus as string[]).length)).toEqual([500, 2])
    const attrs = kernelCalls.filter((c) => c.target === "kernel:product_attributes_list")
    expect(attrs[0]?.args.keys).toEqual(["stock_exclude"])
    expect(attrs).toHaveLength(2)
  })

  it("untracked variants are listed but add nothing", async () => {
    const { ctx } = makeCtx(
      [
        variantsPage(
          [
            { id: "v1", sku: "K1", status: "ACTIVE", levels: [[5, 0, 5]] },
            { id: "v2", sku: "K1-B", status: "ARCHIVED", tracked: false, levels: [[9, 0, 9]] },
          ],
          null,
        ),
      ],
      { codes: { K1: ["K1", "attribute", null], "K1-B": ["K1", "rule", null] } },
    )
    const row = (await stock_by_code({}, ctx)).rows[0]
    expect(row?.on_hand).toBe(5)
    expect(row?.variants.find((v) => v.sku === "K1-B")).toMatchObject({
      tracked: false,
      on_hand: 0,
    })
  })

  it("a failed code lookup fails the read: never partial sums", async () => {
    const { ctx } = makeCtx(
      [variantsPage([{ id: "v1", sku: "K1", status: "ACTIVE", levels: [[1, 0, 1]] }], null)],
      {
        failResolve: true,
      },
    )
    await expect(stock_by_code({}, ctx)).rejects.toMatchObject({
      code: "KERNEL_READ_FAILED",
      message: expect.stringContaining("kernel:product_codes_resolve"),
    })
  })

  it("a failed exclusion lookup fails the read", async () => {
    const { ctx } = makeCtx(
      [variantsPage([{ id: "v1", sku: "K1", status: "ACTIVE", levels: [[1, 0, 1]] }], null)],
      {
        failAttributes: true,
      },
    )
    await expect(stock_by_code({}, ctx)).rejects.toMatchObject({ code: "KERNEL_READ_FAILED" })
  })

  it("a Shopify page with no variant list fails the read", async () => {
    const { ctx } = makeCtx([{ data: { productVariants: null } }])
    await expect(stock_by_code({}, ctx)).rejects.toMatchObject({ code: "INCOMPLETE_READ" })
  })

  it("a later page that fails fails the whole read", async () => {
    const { ctx } = makeCtx([
      variantsPage([{ id: "v1", sku: "K1", status: "ACTIVE", levels: [[1, 0, 1]] }], "c1"),
      { data: {} },
    ])
    await expect(stock_by_code({}, ctx)).rejects.toMatchObject({ code: "INCOMPLETE_READ" })
  })

  it("refuses a shop beyond the scan bound instead of answering a partial total", async () => {
    const page = (start: number, next: string | null) =>
      variantsPage(
        Array.from({ length: 1001 }, (_, i) => ({
          id: `p${start + i}`,
          sku: null,
          status: "ACTIVE",
          levels: [] as Array<[number, number, number]>,
        })),
        next,
      )
    const pages = Array.from({ length: Math.ceil(STOCK_BY_CODE_MAX_VARIANTS / 1001) + 1 }, (_, i) =>
      page(i * 1001, `c${i}`),
    )
    const { ctx } = makeCtx(pages)
    await expect(stock_by_code({}, ctx)).rejects.toMatchObject({ code: "TOO_MANY_VARIANTS" })
  })
})
