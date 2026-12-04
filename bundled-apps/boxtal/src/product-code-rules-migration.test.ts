// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The upgrade step that moves the product-code rules this app kept in its own config into the
// kernel: a seeded org's stored rules land in the kernel unchanged (junk dropped, as the old reader
// dropped it), the old row goes, a second run does nothing, newer kernel rules are never
// overwritten, and a kernel refusal leaves the old row for the next tick.
import { describe, expect, it } from "bun:test"
import { fakeProductCodesKernel } from "./__fixtures__/kernel-product-codes"
import {
  LEGACY_PRODUCT_CODES_KEY,
  legacyProductCodesInput,
  migrateProductCodeRulesJobHandler,
} from "./product-code-rules-migration"
import { createMockDb } from "./test-db"

// A fictional store's rules as an older version of this app stored them.
const STORED = {
  strip_prefixes: ["ACME-", ""],
  strip_suffixes: ["-B2B"],
  aliases: { "K1-BLACK": "K1", hardcover: "HC", BAD: 7, LONG: "THIRTEEN-CHAR" },
  ranks: { K1: 1, et2: 2, HALF: 2.5 },
}

function seeded(kernel = fakeProductCodesKernel()) {
  const db = createMockDb({
    seed: {
      app_config: [
        { id: "pc", key: LEGACY_PRODUCT_CODES_KEY, value: STORED },
        { id: "other", key: "label_format", value: "PDF_A4" },
      ],
    },
  })
  return { db, kernel, ctx: { db, executeTool: kernel.executeTool } }
}

describe("migrate-product-code-rules", () => {
  it("copies a seeded org's stored rules into the kernel and removes the old row", async () => {
    const { db, kernel, ctx } = seeded()
    expect(await migrateProductCodeRulesJobHandler({}, ctx)).toEqual({ copied: true, removed: 1 })
    expect(kernel.rules).toEqual({
      strip_prefixes: ["ACME-"],
      strip_suffixes: ["-B2B"],
      aliases: [
        { sku: "K1-BLACK", code: "K1" },
        { sku: "HARDCOVER", code: "HC" },
      ],
      ranks: [
        { code: "K1", rank: 1 },
        { code: "ET2", rank: 2 },
      ],
    })
    expect(db.__all("app_config").map((r) => r.key)).toEqual(["label_format"])
  })

  it("is idempotent: a second run finds no old row and calls nothing", async () => {
    const { kernel, ctx } = seeded()
    await migrateProductCodeRulesJobHandler({}, ctx)
    const calls = kernel.calls.length
    expect(await migrateProductCodeRulesJobHandler({}, ctx)).toEqual({ copied: false, removed: 0 })
    expect(kernel.calls.length).toBe(calls)
  })

  it("never overwrites rules already set in the kernel, and still removes the old row", async () => {
    const newer = {
      strip_prefixes: [],
      strip_suffixes: [],
      aliases: [{ sku: "PLATE", code: "MP" }],
      ranks: [],
    }
    const { db, kernel, ctx } = seeded(fakeProductCodesKernel({ rules: newer }))
    expect(await migrateProductCodeRulesJobHandler({}, ctx)).toEqual({ copied: false, removed: 1 })
    expect(kernel.rules).toEqual(newer)
    expect(kernel.calls.map((c) => c.target)).toEqual(["kernel:product_code_rules_get"])
    expect(db.__all("app_config").filter((r) => r.key === LEGACY_PRODUCT_CODES_KEY)).toEqual([])
  })

  it("keeps the old row when the kernel refuses, so the next tick retries", async () => {
    const { db, ctx } = seeded(
      fakeProductCodesKernel({ failWith: { code: "forbidden", message: "missing scope" } }),
    )
    await expect(migrateProductCodeRulesJobHandler({}, ctx)).rejects.toThrow(/missing scope/)
    expect(db.__all("app_config").filter((r) => r.key === LEGACY_PRODUCT_CODES_KEY)).toHaveLength(1)
  })

  it("reads anything that is not an object as empty rules", () => {
    for (const v of [null, "x", 4, ["a"]]) {
      expect(legacyProductCodesInput(v)).toEqual({
        strip_prefixes: [],
        strip_suffixes: [],
        aliases: [],
        ranks: [],
      })
    }
  })
})
