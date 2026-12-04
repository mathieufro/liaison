// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The product-code resolver, as pure functions over an org's rules. These are the cases the
// shipping app pinned when it held its own copy of the resolver: every one must give the same
// code here (parity), plus the attribute precedence, the `source` of each code and the rank.
//
// Everything asserted is something an operator reads off a carton or a shelf, so nothing may be
// silently dropped: an unknown SKU survives in a readable form, and the default renames nothing.
import { describe, expect, it } from "bun:test"
import {
  applyProductCodeRulesInput,
  codeFromRules,
  DEFAULT_PRODUCT_CODE_RANK,
  EMPTY_PRODUCT_CODE_RULES,
  normalizeProductSku,
  type ProductCodeRules,
  productCodeRulesFromValue,
  productCodeRulesView,
  rankOfCode,
  resolveProductCodesWith,
} from "./product-codes"

// A fictional store: house prefix ACME-, wholesale suffix -B2B, main unit K1 and its accessories.
const ORG: ProductCodeRules = {
  strip_prefixes: ["ACME-", "ACME_"],
  strip_suffixes: ["-B2B", "_B2B"],
  aliases: {
    "K1-BLACK": "K1",
    BLACK: "K1",
    "K1-FABRICSKIN": "FS",
    FABRICSKIN: "FS",
    "K1-HARDCOVER": "HC",
    HARDCOVER: "HC",
    "K1-PLATE": "MP",
    PLATE: "MP",
    PSUSBCK1: "PS",
    USBC2M: "USBC",
    USBC: "USBC",
  },
  ranks: {},
}

const code = (sku: string, rules: ProductCodeRules = EMPTY_PRODUCT_CODE_RULES) =>
  codeFromRules(sku, rules).code

describe("the default rules", () => {
  it("are empty and rename nothing: a wrapped sku is only trimmed", () => {
    expect(EMPTY_PRODUCT_CODE_RULES).toEqual({
      strip_prefixes: [],
      strip_suffixes: [],
      aliases: {},
      ranks: {},
    })
    expect(normalizeProductSku("  ACME-K1-HARDCOVER-B2B ")).toBe("ACME-K1-HARDCOVER-B2B")
    expect(codeFromRules("  ACME-K1-HARDCOVER-B2B ")).toEqual({
      code: "ACME-K1-HARDCOVER-B2B",
      source: "raw",
    })
    expect(code("HARDCOVER")).toBe("HARDCOVER")
  })
})

describe("normalizeProductSku", () => {
  it("strips the org's house prefix and channel suffix, case-insensitively, keeping case", () => {
    expect(normalizeProductSku("ACME-K1-HARDCOVER-B2B", ORG)).toBe("K1-HARDCOVER")
    expect(normalizeProductSku("USBC2M-B2B", ORG)).toBe("USBC2M")
    expect(normalizeProductSku("acme-k1-plate-b2b", ORG)).toBe("k1-plate")
  })

  it("leaves a retail sku, a short code and a gid alone", () => {
    expect(normalizeProductSku("VARIANT-STAB", ORG)).toBe("VARIANT-STAB")
    expect(normalizeProductSku("K1", ORG)).toBe("K1")
    expect(normalizeProductSku("gid://shopify/ProductVariant/50468186128715", ORG)).toBe(
      "gid://shopify/ProductVariant/50468186128715",
    )
  })
})

describe("codeFromRules (parity with the shipping app's former resolver)", () => {
  it("resolves every wholesale sku of the row to its retail code", () => {
    expect(code("ACME-K1-BLACK-B2B", ORG)).toBe("K1")
    expect(code("ACME-K1-FABRICSKIN-B2B", ORG)).toBe("FS")
    expect(code("ACME-K1-HARDCOVER-B2B", ORG)).toBe("HC")
    expect(code("ACME-K1-PLATE-B2B", ORG)).toBe("MP")
    expect(code("PSUSBCK1-B2B", ORG)).toBe("PS")
    expect(code("USBC2M-B2B", ORG)).toBe("USBC")
  })

  it("resolves the retail sku to the SAME code as its wholesale variant", () => {
    expect(code("K1-HARDCOVER", ORG)).toBe(code("ACME-K1-HARDCOVER-B2B", ORG))
    expect(code("hardcover", ORG)).toBe("HC")
  })

  it("falls through an unlisted family prefix to the accessory word", () => {
    expect(code("ACME-K2-FABRICSKIN-B2B", ORG)).toBe("FS")
  })

  it("keeps an UNKNOWN sku, in a shorter readable form, rather than dropping it", () => {
    expect(code("ACME-K1-MYSTERY-B2B", ORG)).toBe("K1-MYSTERY")
    expect(code("VARIANT-STAB", ORG)).toBe("VARIANT-STAB")
    expect(code("E2C", ORG)).toBe("E2C")
  })

  it("gives the codes of the to-ship fixtures their former values", () => {
    const toShip: ProductCodeRules = {
      strip_prefixes: ["ACME-"],
      strip_suffixes: ["-B2B"],
      aliases: { "K1-BLACK": "K1", "K1-HARDCOVER": "HC", HARDCOVER: "HC" },
      ranks: {},
    }
    expect(code("K1", toShip)).toBe("K1")
    expect(code("ACME-K1-BLACK-B2B", toShip)).toBe("K1")
    expect(code("ACME-K1-HARDCOVER-B2B", toShip)).toBe("HC")
    expect(code("HC", toShip)).toBe("HC")
    expect(code("ACME-WIDGET-B2B", toShip)).toBe("WIDGET")
  })

  it("names the step that gave each code", () => {
    expect(codeFromRules("ACME-K1-BLACK-B2B", ORG).source).toBe("alias")
    expect(codeFromRules("ACME-K2-FABRICSKIN-B2B", ORG).source).toBe("alias")
    expect(codeFromRules("ACME-K1-MYSTERY-B2B", ORG).source).toBe("rule")
    expect(codeFromRules("VARIANT-STAB", ORG).source).toBe("raw")
  })
})

describe("resolveProductCodesWith", () => {
  it("lets a SKU's own short_code attribute win over every rule", () => {
    const attrs = new Map([["ACME-K1-BLACK-B2B", "ET2"]])
    expect(resolveProductCodesWith(["ACME-K1-BLACK-B2B", "K1-BLACK"], ORG, attrs)).toEqual([
      { sku: "ACME-K1-BLACK-B2B", code: "ET2", source: "attribute", rank: null },
      { sku: "K1-BLACK", code: "K1", source: "alias", rank: null },
    ])
  })

  it("matches the attribute on the trimmed sku and answers each distinct sku once", () => {
    const attrs = new Map([["W-1", "W"]])
    expect(resolveProductCodesWith([" W-1 ", " W-1 ", "Z"], ORG, attrs)).toEqual([
      { sku: " W-1 ", code: "W", source: "attribute", rank: null },
      { sku: "Z", code: "Z", source: "raw", rank: null },
    ])
  })

  it("carries each code's rank once the org declares any, the default for unranked codes", () => {
    const ranked: ProductCodeRules = { ...ORG, ranks: { K1: 1, HC: 2 } }
    expect(
      resolveProductCodesWith(["ACME-K1-BLACK-B2B", "HARDCOVER", "OTHER"], ranked).map(
        (r) => r.rank,
      ),
    ).toEqual([1, 2, DEFAULT_PRODUCT_CODE_RANK])
    expect(DEFAULT_PRODUCT_CODE_RANK).toBe(100)
    expect(rankOfCode("k1", ranked)).toBe(1)
    expect(rankOfCode("K1", ORG)).toBeNull()
  })
})

describe("productCodeRulesFromValue", () => {
  it("reads a stored value, upper-casing keys and dropping junk entries", () => {
    expect(
      productCodeRulesFromValue({
        strip_prefixes: ["ACME-", 3, ""],
        strip_suffixes: "nope",
        aliases: { "k1-black": "K1", bad: 7, EMPTY: "", LONG: "THIRTEEN-CHAR" },
        ranks: { et2: 1, mp: 2.5, X: "3", SOUND: 1000 },
      }),
    ).toEqual({
      strip_prefixes: ["ACME-"],
      strip_suffixes: [],
      aliases: { "K1-BLACK": "K1" },
      ranks: { ET2: 1, SOUND: 1000 },
    })
  })

  it("degrades anything that is not an object to the empty rules", () => {
    for (const v of [null, undefined, "x", 4, ["a"]]) {
      expect(productCodeRulesFromValue(v)).toEqual(EMPTY_PRODUCT_CODE_RULES)
    }
  })
})

describe("applyProductCodeRulesInput", () => {
  it("replaces only the fields sent and upper-cases alias and rank keys", () => {
    const first = applyProductCodeRulesInput(EMPTY_PRODUCT_CODE_RULES, {
      strip_prefixes: ["ACME-", "ACME-"],
      strip_suffixes: ["-B2B"],
      aliases: [{ sku: "k1-hardcover", code: "HC" }],
    })
    const next = applyProductCodeRulesInput(first, {
      aliases: [{ sku: "PLATE", code: "MP" }],
      ranks: [
        { code: "sound", rank: 1000 },
        { code: "ET2", rank: 1 },
      ],
    })
    expect(next).toEqual({
      strip_prefixes: ["ACME-"],
      strip_suffixes: ["-B2B"],
      aliases: { PLATE: "MP" },
      ranks: { SOUND: 1000, ET2: 1 },
    })
    expect(productCodeRulesView(next).ranks).toEqual([
      { code: "ET2", rank: 1 },
      { code: "SOUND", rank: 1000 },
    ])
    expect(applyProductCodeRulesInput(next, { ranks: [] }).ranks).toEqual({})
  })

  it("refuses a malformed alias or rank with every offending entry named", () => {
    expect(() =>
      applyProductCodeRulesInput(EMPTY_PRODUCT_CODE_RULES, {
        aliases: [
          { sku: "K1", code: "" },
          { sku: "K2", code: "WAY-TOO-LONG-CODE" },
        ],
      }),
    ).toThrow(/Invalid alias\(es\).*"K1".*"K2"/)
    expect(() =>
      applyProductCodeRulesInput(EMPTY_PRODUCT_CODE_RULES, {
        ranks: [
          { code: "ET2", rank: 1.5 },
          { code: "", rank: 1 },
        ],
      }),
    ).toThrow(/Invalid rank\(s\).*"ET2"/)
    expect(() =>
      applyProductCodeRulesInput(EMPTY_PRODUCT_CODE_RULES, { strip_prefixes: [" "] }),
    ).toThrow(/strip_prefixes must be a list of non-empty strings/)
  })
})
