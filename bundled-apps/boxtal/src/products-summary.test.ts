// SPDX-License-Identifier: FSL-1.1-ALv2
//
// products-summary: the worklists' PRODUCTS column. Which code a raw sku reads as is the kernel's
// answer (`kernel:product_codes_resolve`, its resolver tested with this app's former cases in
// apps/api product-codes.test.ts); here the answers are declared by the test, and what is pinned
// is this app's part: one call per list with every token, the arithmetic merge (never a
// de-duplication), the rank order, the verbatim non-lists, and a loud error when the kernel does
// not answer instead of a silent fall back to raw skus.
import { describe, expect, it } from "bun:test"
import { fakeProductCodesKernel } from "./__fixtures__/kernel-product-codes"
import {
  DEFAULT_PRODUCT_CODE_RANK,
  IDENTITY_CODE_BOOK,
  loadProductCodeBook,
  mergeProductCodes,
  orderProductsSummary,
  summaryTokens,
} from "./products-summary"
import { formatProductCode, productChipLabel } from "./ui/product-codes"

// A fictional store's wholesale row: long wrapped skus, one product listed twice.
const WHOLESALE_SUMMARY =
  "2xACME-K1-BLACK-B2B, 1xACME-K1-FABRICSKIN-B2B, 1xACME-K1-HARDCOVER-B2B, " +
  "1xACME-K1-PLATE-B2B, 2xPSUSBCK1-B2B, 2xUSBC2M-B2B, 1xACME-K1-BLACK-B2B"
const CODES = {
  "ACME-K1-BLACK-B2B": "K1",
  "ACME-K1-FABRICSKIN-B2B": "FS",
  "ACME-K1-HARDCOVER-B2B": "HC",
  "ACME-K1-PLATE-B2B": "MP",
  "PSUSBCK1-B2B": "PS",
  "USBC2M-B2B": "USBC",
  "K1-HARDCOVER": "HC",
}

describe("loadProductCodeBook", () => {
  it("asks the kernel once, with each distinct trimmed token", async () => {
    const kernel = fakeProductCodesKernel({ codes: CODES })
    const book = await loadProductCodeBook(kernel, [
      ...summaryTokens(WHOLESALE_SUMMARY),
      " K1-HARDCOVER ",
    ])
    expect(kernel.calls).toEqual([
      {
        target: "kernel:product_codes_resolve",
        args: {
          skus: [
            "ACME-K1-BLACK-B2B",
            "ACME-K1-FABRICSKIN-B2B",
            "ACME-K1-HARDCOVER-B2B",
            "ACME-K1-PLATE-B2B",
            "PSUSBCK1-B2B",
            "USBC2M-B2B",
            "K1-HARDCOVER",
          ],
        },
      },
    ])
    expect(book.codeOf("ACME-K1-BLACK-B2B")).toBe("K1")
    expect(book.codeOf("NOT-ASKED")).toBe("NOT-ASKED")
    expect(book.ranked).toBe(false)
  })

  it("makes no call for a list with no product token", async () => {
    const kernel = fakeProductCodesKernel()
    expect(await loadProductCodeBook(kernel, summaryTokens("-"))).toBe(IDENTITY_CODE_BOOK)
    expect(kernel.calls).toEqual([])
  })

  it("asks in batches of at most 500 skus", async () => {
    const kernel = fakeProductCodesKernel()
    const tokens = Array.from({ length: 1201 }, (_, i) => `SKU-${i}`)
    await loadProductCodeBook(kernel, tokens)
    expect(kernel.calls.map((c) => (c.args.skus as string[]).length)).toEqual([500, 500, 201])
  })

  it("fails loudly, naming the kernel's error, when the codes cannot be read", async () => {
    const kernel = fakeProductCodesKernel({
      failWith: { code: "forbidden", message: "missing scope" },
    })
    await expect(loadProductCodeBook(kernel, ["K1"])).rejects.toThrow(
      /kernel:product_codes_resolve, forbidden: missing scope/,
    )
  })
})

describe("mergeProductCodes", () => {
  it("codes and MERGES the wholesale row: the twice-listed unit becomes 3x", async () => {
    const book = await loadProductCodeBook(
      fakeProductCodesKernel({ codes: CODES }),
      summaryTokens(WHOLESALE_SUMMARY),
    )
    expect(mergeProductCodes(WHOLESALE_SUMMARY, book)).toEqual([
      { code: "K1", qty: 3 },
      { code: "FS", qty: 1 },
      { code: "HC", qty: 1 },
      { code: "MP", qty: 1 },
      { code: "PS", qty: 2 },
      { code: "USBC", qty: 2 },
    ])
  })

  it("merges a retail entry and a wholesale entry of the same product into one", async () => {
    const summary = "1xK1-HARDCOVER, 2xACME-K1-HARDCOVER-B2B"
    const book = await loadProductCodeBook(
      fakeProductCodesKernel({ codes: CODES }),
      summaryTokens(summary),
    )
    expect(mergeProductCodes(summary, book)).toEqual([{ code: "HC", qty: 3 }])
  })

  it("still merges with no codes at all, keeping first-appearance order", () => {
    expect(mergeProductCodes("2xK1, 1xHC, 1xK1")).toEqual([
      { code: "K1", qty: 3 },
      { code: "HC", qty: 1 },
    ])
  })

  it("reads the invoicing decimal quantity form and keeps an unknown entry", () => {
    expect(mergeProductCodes("01.000xK1, 4xWHO-KNOWS")).toEqual([
      { code: "K1", qty: 1 },
      { code: "WHO-KNOWS", qty: 4 },
    ])
  })

  it("returns nothing for a summary that is not a quantity list", () => {
    expect(mergeProductCodes("-")).toEqual([])
    expect(mergeProductCodes("2 parcels")).toEqual([])
    expect(mergeProductCodes("")).toEqual([])
    expect(summaryTokens("2 parcels")).toEqual([])
  })
})

describe("display rank", () => {
  const rankedBook = (summary: string, ranks: Record<string, number>, codes = {}) =>
    loadProductCodeBook(fakeProductCodesKernel({ codes, ranks }), summaryTokens(summary))

  it("orders identical orders the same way whatever the invoice-line order", async () => {
    const ranks = { ET2: 1, MP: 2, SOUND: 1000 }
    const a = "1xMP, 1xBSkin, 1xHC, 1xET2, 1xSOUND"
    const b = "1xSOUND, 1xHC, 1xET2, 1xBSkin, 1xMP"
    const ordered = orderProductsSummary(a, await rankedBook(a, ranks))
    expect(ordered).toBe("1xET2, 1xMP, 1xBSkin, 1xHC, 1xSOUND")
    expect(orderProductsSummary(b, await rankedBook(b, ranks))).toBe(ordered)
  })

  it("puts unranked codes at the default rank, alphabetically between low and high", async () => {
    expect(DEFAULT_PRODUCT_CODE_RANK).toBe(100)
    const s = "1xLATE, 1xZED, 1xTIE, 1xALPHA, 1xEARLY"
    expect(orderProductsSummary(s, await rankedBook(s, { LATE: 101, EARLY: 99, TIE: 100 }))).toBe(
      "1xEARLY, 1xALPHA, 1xTIE, 1xZED, 1xLATE",
    )
  })

  it("ranks by the code an sku resolves to, and keeps each entry's text", async () => {
    const s = "1xACME-K1-HARDCOVER-B2B, 2xUSBC2M-B2B, 1xACME-K1-BLACK-B2B"
    expect(orderProductsSummary(s, await rankedBook(s, { K1: 1, HC: 2 }, CODES))).toBe(
      "1xACME-K1-BLACK-B2B, 1xACME-K1-HARDCOVER-B2B, 2xUSBC2M-B2B",
    )
    const merged = "1xHC, 2xUSBC, 1xK1, 1xK1"
    expect(mergeProductCodes(merged, await rankedBook(merged, { K1: 1, HC: 2 }))).toEqual([
      { code: "K1", qty: 2 },
      { code: "HC", qty: 1 },
      { code: "USBC", qty: 2 },
    ])
  })

  it("changes nothing for an org with no rank, and leaves a non-list verbatim", async () => {
    expect(orderProductsSummary("1xMP, 1xBSkin, 1xET2")).toBe("1xMP, 1xBSkin, 1xET2")
    const book = await rankedBook("1xET2", { ET2: 1 })
    expect(orderProductsSummary("-", book)).toBe("-")
    expect(orderProductsSummary("2 parcels", book)).toBe("2 parcels")
  })
})

describe("productChipLabel", () => {
  it("passes a short code through untouched", () => {
    expect(productChipLabel("K1")).toBe("K1")
    expect(productChipLabel("VARIANT-STAB")).toBe("VARIANT-STAB")
  })

  it("elides a long code and names a gid by its tail", () => {
    expect(productChipLabel("K1-SOMETHING-VERY-LONG")).toBe("K1-SOMETHIN…")
    expect(productChipLabel("gid://shopify/ProductVariant/50468186128715")).toBe("V128715")
  })
})

describe("formatProductCode", () => {
  it("shows a quantity only when it is not one", () => {
    expect(formatProductCode({ code: "K1", qty: 1 })).toBe("K1")
    expect(formatProductCode({ code: "K1", qty: 3 })).toBe("3xK1")
  })
})
