// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Canonical variant of a product code: catalog, line findings, sku/code inputs, and the draft-order
// guard, through a faked GraphQL and kernel boundary.
import { describe, expect, it } from "bun:test"
import {
  findNonCanonical,
  loadCodeCatalog,
  readVariantFacts,
  resolveVariantInput,
  type ShopIo,
  type VariantFact,
} from "./canonical"
import {
  ALL_VARIANTS,
  type FakeVariant,
  fakeShop,
  HC_A,
  HC_B,
  HC_OLD,
  K1_DEMO,
  K1_LEGACY,
  K1_LIVE,
  LOOSE,
  shopCtx,
} from "./canonical.testutil"
import { draft_orders_create_preflight } from "./mutations"

const ALL = ALL_VARIANTS

function fact(v: FakeVariant): VariantFact {
  return {
    variantId: v.id,
    sku: v.sku,
    productId: `${v.id}-p`,
    productTitle: v.title,
    productStatus: v.status,
  }
}

describe("canonical catalog", () => {
  it("pages every variant and decides canonical, ambiguous, excluded and unmapped like stock_by_code", async () => {
    const { io } = fakeShop(ALL)
    const cat = await loadCodeCatalog(io)
    expect(cat.byCode.get("K1")?.canonical?.variantId).toBe(K1_LIVE.id)
    expect(cat.byCode.get("HC")?.canonical).toBeNull()
    expect(cat.byCode.get("HC")?.ambiguous.map((v) => v.variantId)).toEqual([HC_A.id, HC_B.id])
    expect(cat.excluded.has(K1_DEMO.id)).toBe(true)
    expect(cat.codeOfVariant.has(LOOSE.id)).toBe(false)
  })

  it("refuses a shop above the bound before paging", async () => {
    const { io, ops } = fakeShop(ALL, (op) =>
      op === "CanonicalCatalogCount"
        ? { productVariantsCount: { count: 9000, precision: "EXACT" } }
        : undefined,
    )
    await expect(loadCodeCatalog(io)).rejects.toMatchObject({ code: "CATALOG_TOO_LARGE" })
    expect(ops).toEqual(["CanonicalCatalogCount"])
  })

  it("fails loud when the kernel cannot resolve codes", async () => {
    const { io } = fakeShop(ALL)
    const broken: ShopIo = {
      query: io.query,
      executeTool: async () => ({
        status: "error",
        error: { code: "DOWN", message: "kernel down" },
      }),
    }
    await expect(loadCodeCatalog(broken)).rejects.toMatchObject({ code: "KERNEL_READ_FAILED" })
  })
})

describe("findNonCanonical", () => {
  it("never scans the catalog when every line sells an active product", async () => {
    const { io, ops } = fakeShop(ALL)
    const out = await findNonCanonical(io, [fact(K1_LIVE), fact(HC_A)])
    expect(out.size).toBe(0)
    expect(ops).toEqual([])
  })

  it("flags a legacy variant, naming the canonical one", async () => {
    const { io } = fakeShop(ALL)
    const out = await findNonCanonical(io, [fact(K1_LEGACY)])
    const f = out.get(K1_LEGACY.id)
    expect(f?.kind).toBe("non_canonical")
    expect(f?.kind === "non_canonical" ? f.canonical.variantId : null).toBe(K1_LIVE.id)
    expect(f?.code).toBe("K1")
  })

  it("passes a stock_exclude (demo) variant and an unmapped SKU", async () => {
    const { io } = fakeShop(ALL)
    const out = await findNonCanonical(io, [fact(K1_DEMO), fact(LOOSE)])
    expect(out.size).toBe(0)
  })

  it("flags a legacy line of an ambiguous code with the candidates", async () => {
    const { io } = fakeShop(ALL)
    const f = (await findNonCanonical(io, [fact(HC_OLD)])).get(HC_OLD.id)
    expect(f?.kind).toBe("ambiguous")
  })

  it("reads facts for the given ids; an unknown id is absent", async () => {
    const { io } = fakeShop(ALL)
    const facts = await readVariantFacts(io, [K1_LIVE.id, "gid://shopify/ProductVariant/404"])
    expect([...facts.keys()]).toEqual([K1_LIVE.id])
  })
})

describe("resolveVariantInput", () => {
  it("a code resolves to its canonical variant", async () => {
    const { io } = fakeShop(ALL)
    const cat = await loadCodeCatalog(io)
    expect((await resolveVariantInput(io, cat, { code: "k1" }, "line 1")).variantId).toBe(
      K1_LIVE.id,
    )
  })

  it("a legacy SKU resolves to the canonical variant of its code", async () => {
    const { io } = fakeShop(ALL)
    const cat = await loadCodeCatalog(io)
    expect((await resolveVariantInput(io, cat, { sku: "K1-OLD" }, "line 1")).variantId).toBe(
      K1_LIVE.id,
    )
  })

  it("an excluded SKU is sold as itself", async () => {
    const { io } = fakeShop(ALL)
    const cat = await loadCodeCatalog(io)
    expect((await resolveVariantInput(io, cat, { sku: "K1-DEMO" }, "line 1")).variantId).toBe(
      K1_DEMO.id,
    )
  })

  it("an unmapped SKU is the variant carrying it", async () => {
    const { io } = fakeShop(ALL)
    const cat = await loadCodeCatalog(io)
    expect((await resolveVariantInput(io, cat, { sku: "CABLE-X" }, "line 1")).variantId).toBe(
      LOOSE.id,
    )
  })

  it("refuses an ambiguous code, listing the candidates", async () => {
    const { io } = fakeShop(ALL)
    const cat = await loadCodeCatalog(io)
    const err = await resolveVariantInput(io, cat, { code: "HC" }, "line 2").catch(
      (e: unknown) => e,
    )
    expect(err).toMatchObject({ code: "AMBIGUOUS_CODE" })
    expect(String((err as Error).message)).toContain("ACME-HC")
    expect(String((err as Error).message)).toContain("HC-BUNDLE")
  })

  it("an exact SKU of one of the code's active variants is that variant, not ambiguous", async () => {
    const { io } = fakeShop(ALL)
    const cat = await loadCodeCatalog(io)
    expect((await resolveVariantInput(io, cat, { sku: "HC-BUNDLE" }, "line 1")).variantId).toBe(
      HC_B.id,
    )
    expect((await resolveVariantInput(io, cat, { sku: "ACME-HC" }, "line 1")).variantId).toBe(
      HC_A.id,
    )
    // A legacy SKU of that code still names no one variant.
    await expect(resolveVariantInput(io, cat, { sku: "HC-OLD" }, "line 1")).rejects.toMatchObject({
      code: "AMBIGUOUS_CODE",
    })
  })

  it("refuses an unknown code", async () => {
    const { io } = fakeShop(ALL)
    const cat = await loadCodeCatalog(io)
    await expect(resolveVariantInput(io, cat, { code: "ZZ" }, "line 1")).rejects.toMatchObject({
      code: "UNKNOWN_CODE",
    })
  })
})

// ── The draft-order guard, end to end through the preflight ───────────────────

const ADDRESS = {
  firstName: "Dana",
  lastName: "Reed",
  address1: "1 Main St",
  city: "Berlin",
  countryCode: "DE",
  zip: "10115",
}

describe("draft orders sell the canonical variant", () => {
  it("refuses a line on a legacy variant, naming the canonical one", async () => {
    const { io } = fakeShop(ALL)
    const out = await draft_orders_create_preflight(
      {
        input: { lineItems: [{ variantId: K1_LEGACY.id, quantity: 1 }], shippingAddress: ADDRESS },
      },
      shopCtx(io),
    )
    expect(out).toMatchObject({ error: { code: "NON_CANONICAL_VARIANT" } })
    const msg = "error" in out ? out.error.message : ""
    expect(msg).toContain("ACME-K1")
    expect(msg).toContain(K1_LIVE.id)
  })

  it("passes a line on the canonical variant and on a demo (excluded) variant", async () => {
    const { io } = fakeShop(ALL)
    const out = await draft_orders_create_preflight(
      {
        input: {
          lineItems: [
            { variantId: K1_LIVE.id, quantity: 1 },
            { variantId: K1_DEMO.id, quantity: 1 },
          ],
          shippingAddress: ADDRESS,
        },
      },
      shopCtx(io),
    )
    expect(out).toEqual({ ok: true })
  })

  it("resolves a code line to the canonical variant", async () => {
    const { io } = fakeShop(ALL, (op) =>
      op === "anonymous"
        ? { nodes: [{ id: K1_LIVE.id, inventoryItem: { requiresShipping: true } }] }
        : undefined,
    )
    const sent: string[] = []
    const out = await draft_orders_create_preflight(
      { input: { lineItems: [{ code: "K1", quantity: 2 }], shippingAddress: ADDRESS } },
      shopCtx(io, sent),
    )
    expect(out).toEqual({ ok: true })
    expect(sent.some((q) => q.includes("CanonicalCatalog"))).toBe(true)
  })

  it("refuses an ambiguous code line with the candidates", async () => {
    const { io } = fakeShop(ALL)
    const out = await draft_orders_create_preflight(
      { input: { lineItems: [{ code: "HC", quantity: 1 }], shippingAddress: ADDRESS } },
      shopCtx(io),
    )
    expect(out).toMatchObject({ error: { code: "AMBIGUOUS_CODE" } })
  })
})
