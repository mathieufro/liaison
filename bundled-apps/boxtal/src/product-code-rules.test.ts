// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The upgrade step that moves the product-code rules this app kept in its own config into the
// kernel: a seeded org's stored rules land in the kernel (junk dropped, as the old reader dropped
// it), merged entry by entry with any rules set there since (the kernel's entry wins, nothing of
// the old value is lost), the old row goes, a second run does nothing, and a kernel that refuses
// for good sets the old value aside instead of failing every minute. The settings tools see the
// merge before the job ran, so no caller ever rebuilds the rules from an empty read.
import { describe, expect, it } from "bun:test"
import { type FakeRules, fakeProductCodesKernel } from "./__fixtures__/kernel-product-codes"
import {
  LEGACY_PRODUCT_CODES_KEY,
  legacyProductCodesInput,
  MAX_MIGRATION_FAILURES,
  migrateProductCodeRulesJobHandler,
  settingsProductCodesGet,
  settingsProductCodesSet,
  UNMIGRATED_PRODUCT_CODES_KEY,
} from "./product-code-rules"
import { createMockDb } from "./test-db"

// A fictional store's rules as an older version of this app stored them.
const STORED = {
  strip_prefixes: ["ACME-", ""],
  strip_suffixes: ["-B2B"],
  aliases: { "K1-BLACK": "K1", hardcover: "HC", BAD: 7, LONG: "THIRTEEN-CHAR" },
  ranks: { K1: 1, hc: 2, HALF: 2.5 },
}

const COPIED: FakeRules = {
  strip_prefixes: ["ACME-"],
  strip_suffixes: ["-B2B"],
  aliases: [
    { sku: "K1-BLACK", code: "K1" },
    { sku: "HARDCOVER", code: "HC" },
  ],
  ranks: [
    { code: "K1", rank: 1 },
    { code: "HC", rank: 2 },
  ],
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
  return {
    db,
    kernel,
    ctx: {
      db,
      executeTool: kernel.executeTool,
      hasScope: async (scope: string) => scope === "kernel:products:write",
    },
  }
}

const keys = (db: ReturnType<typeof createMockDb>) => db.__all("app_config").map((r) => r.key)

describe("migrate-product-code-rules", () => {
  it("copies a seeded org's stored rules into the kernel and removes the old row", async () => {
    const { db, kernel, ctx } = seeded()
    expect(await migrateProductCodeRulesJobHandler({}, ctx)).toEqual({ copied: true, removed: 1 })
    expect(kernel.rules).toEqual(COPIED)
    expect(keys(db)).toEqual(["label_format"])
  })

  it("is idempotent: a second run finds no old row and calls nothing", async () => {
    const { kernel, ctx } = seeded()
    await migrateProductCodeRulesJobHandler({}, ctx)
    const calls = kernel.calls.length
    expect(await migrateProductCodeRulesJobHandler({}, ctx)).toEqual({ copied: false, removed: 0 })
    expect(kernel.calls.length).toBe(calls)
  })

  it("merges entry by entry into rules set since: the kernel's entry wins, no old entry is lost", async () => {
    // Set in the kernel before the job ran (e.g. only ranks, or one alias written over an empty read).
    const newer: FakeRules = {
      strip_prefixes: [],
      strip_suffixes: ["-b2b"],
      aliases: [
        { sku: "PLATE", code: "MP" },
        { sku: "k1-black", code: "KB" },
      ],
      ranks: [{ code: "k1", rank: 5 }],
    }
    const { db, kernel, ctx } = seeded(fakeProductCodesKernel({ rules: newer }))
    expect(await migrateProductCodeRulesJobHandler({}, ctx)).toEqual({ copied: true, removed: 1 })
    expect(kernel.rules).toEqual({
      strip_prefixes: ["ACME-"],
      // Compared case-insensitively, as the old reader matched them: no duplicate entry.
      strip_suffixes: ["-b2b"],
      aliases: [
        { sku: "PLATE", code: "MP" },
        { sku: "k1-black", code: "KB" },
        { sku: "HARDCOVER", code: "HC" },
      ],
      ranks: [
        { code: "k1", rank: 5 },
        { code: "HC", rank: 2 },
      ],
    })
    expect(keys(db)).toEqual(["label_format"])
  })

  it("keeps the old row when the kernel refuses for now, so the next run retries", async () => {
    const { db, ctx } = seeded(
      fakeProductCodesKernel({ failSetWith: { code: "rate_limited", message: "try later" } }),
    )
    await expect(migrateProductCodeRulesJobHandler({}, ctx)).rejects.toThrow(/try later/)
    expect(keys(db)).toContain(LEGACY_PRODUCT_CODES_KEY)
  })

  it("sets the old value aside after a bounded number of failed runs, and the job stops", async () => {
    const { db, ctx } = seeded(
      fakeProductCodesKernel({ failSetWith: { code: "rate_limited", message: "try later" } }),
    )
    for (let i = 1; i < MAX_MIGRATION_FAILURES; i++) {
      await expect(migrateProductCodeRulesJobHandler({}, ctx)).rejects.toThrow(/try later/)
    }
    expect(await migrateProductCodeRulesJobHandler({}, ctx)).toEqual({
      copied: false,
      removed: 0,
      setAside: true,
    })
    // The job's runsFor matches the old key only: nothing left to run for.
    expect(keys(db)).not.toContain(LEGACY_PRODUCT_CODES_KEY)
    const aside = db.__all("app_config").find((r) => r.key === UNMIGRATED_PRODUCT_CODES_KEY)
    expect(aside?.value).toMatchObject({
      rules: COPIED,
      error: expect.stringContaining("try later"),
    })
  })

  it("sets a value the kernel will never take aside at once, and the settings read says so", async () => {
    const { db, ctx } = seeded(
      fakeProductCodesKernel({ failSetWith: { code: "invalid_params", message: "too many" } }),
    )
    expect(await migrateProductCodeRulesJobHandler({}, ctx)).toMatchObject({ setAside: true })
    expect(keys(db)).toContain(UNMIGRATED_PRODUCT_CODES_KEY)
    const read = await settingsProductCodesGet(ctx)
    expect(read.migration_problem).toContain("too many")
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

describe("the settings tools before the job ran", () => {
  it("read the old rules merged in, without writing anything", async () => {
    const { db, kernel, ctx } = seeded()
    expect(await settingsProductCodesGet(ctx)).toEqual(COPIED)
    expect(kernel.calls.map((c) => c.target)).toEqual(["kernel:product_code_rules_get"])
    expect(keys(db)).toContain(LEGACY_PRODUCT_CODES_KEY)
  })

  it("a partial write keeps every old entry it does not replace, and the old row goes", async () => {
    const { db, kernel, ctx } = seeded()
    const after = await settingsProductCodesSet(ctx, { ranks: [{ code: "MP", rank: 1 }] })
    expect(after).toEqual({ ...COPIED, ranks: [{ code: "MP", rank: 1 }] })
    expect(kernel.rules).toEqual({ ...COPIED, ranks: [{ code: "MP", rank: 1 }] })
    expect(keys(db)).toEqual(["label_format"])
    // Nothing left for the job.
    expect(await migrateProductCodeRulesJobHandler({}, ctx)).toEqual({ copied: false, removed: 0 })
  })

  it("a write parked for approval leaves the old row for the job", async () => {
    const { db, ctx } = seeded(fakeProductCodesKernel({ parkSetAs: "appr-2" }))
    expect(await settingsProductCodesSet(ctx, { ranks: [] })).toMatchObject({
      status: "pending_approval",
    })
    expect(keys(db)).toContain(LEGACY_PRODUCT_CODES_KEY)
  })
})
