// SPDX-License-Identifier: FSL-1.1-ALv2
//
// to_ship_by_product: the To prepare worklist folded into units per product code. Pins that a
// wholesale variant folds into its retail code, that quantities add up across rows and within one
// row, that `orders` counts worklist rows (not lines), that a fully covered partial row counts
// nothing, that a non-quantity summary is skipped, the rank order, and the empty worklist.
//
// The codes come from the kernel (`kernel:product_codes_resolve`). A fictional store: house prefix
// ACME-, wholesale suffix -B2B, aliases K1-BLACK -> K1 and (K1-)HARDCOVER -> HC; the codes those
// rules give each sku below are the kernel's, pinned in apps/api product-codes.test.ts ("gives the
// codes of the to-ship fixtures their former values"), so every expected output here is the one
// this app's own resolver gave before the rules moved.
import { describe, expect, it } from "bun:test"
import { fakeProductCodesKernel } from "./__fixtures__/kernel-product-codes"
import { loadProductCodeBook, type ProductCodeBook, summaryTokens } from "./products-summary"
import { aggregateToShipByProduct, type ToShipSourceRow } from "./to-ship-by-product"

const CODES = {
  "ACME-K1-BLACK-B2B": "K1",
  "ACME-K1-HARDCOVER-B2B": "HC",
  "ACME-WIDGET-B2B": "WIDGET",
}

async function bookFor(
  rows: readonly ToShipSourceRow[],
  ranks?: Record<string, number>,
): Promise<ProductCodeBook> {
  return loadProductCodeBook(
    fakeProductCodesKernel({ codes: CODES, ...(ranks ? { ranks } : {}) }),
    rows.flatMap((r) => summaryTokens(r.products)),
  )
}

describe("aggregateToShipByProduct", () => {
  it("returns no rows and zero units for an empty worklist", async () => {
    expect(aggregateToShipByProduct([], await bookFor([]))).toEqual({ rows: [], total_units: 0 })
  })

  it("folds sku variants into one code and sums units across rows", async () => {
    const rows = [
      { products: "2xK1" },
      { products: "3xACME-K1-BLACK-B2B, 1xACME-K1-HARDCOVER-B2B" },
      { products: "1xHC" },
    ]
    const out = aggregateToShipByProduct(rows, await bookFor(rows))
    expect(out.rows).toEqual([
      { code: "HC", units: 2, orders: 2 },
      { code: "K1", units: 5, orders: 2 },
    ])
    expect(out.total_units).toBe(7)
  })

  it("counts an order once when it lists the same code on two lines", async () => {
    const rows = [{ products: "1xK1, 2xACME-K1-BLACK-B2B" }]
    const out = aggregateToShipByProduct(rows, await bookFor(rows))
    expect(out.rows).toEqual([{ code: "K1", units: 3, orders: 1 }])
  })

  it("skips a partial row with nothing left and keeps one with remaining units", async () => {
    const rows = [
      { products: "4xK1", partially_shipped: true, remaining_units: 0 },
      { products: "1xK1", partially_shipped: true, remaining_units: 1 },
    ]
    const out = aggregateToShipByProduct(rows, await bookFor(rows))
    expect(out.rows).toEqual([{ code: "K1", units: 1, orders: 1 }])
  })

  it("ignores summaries that are not a quantity list", async () => {
    const rows = [{ products: "-" }, { products: "2 parcels" }]
    const out = aggregateToShipByProduct(rows, await bookFor(rows))
    expect(out).toEqual({ rows: [], total_units: 0 })
  })

  it("orders rows by the org's code rank, then alphabetically", async () => {
    const rows = [{ products: "1xZZ, 1xHC, 1xK1, 1xAA" }]
    expect(
      aggregateToShipByProduct(rows, await bookFor(rows, { K1: 1 })).rows.map((r) => r.code),
    ).toEqual(["K1", "AA", "HC", "ZZ"])
    // No rank declared: alphabetical.
    expect(aggregateToShipByProduct(rows, await bookFor(rows)).rows.map((r) => r.code)).toEqual([
      "AA",
      "HC",
      "K1",
      "ZZ",
    ])
  })

  it("leaves an sku with no alias under its trimmed form, never drops it", async () => {
    const rows = [{ products: "2xACME-WIDGET-B2B" }]
    const out = aggregateToShipByProduct(rows, await bookFor(rows))
    expect(out.rows).toEqual([{ code: "WIDGET", units: 2, orders: 1 }])
  })
})
