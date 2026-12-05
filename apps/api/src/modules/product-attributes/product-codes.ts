// SPDX-License-Identifier: FSL-1.1-ALv2
//
// PRODUCT CODES: the short code a raw SKU reads as ("ACME-K1-HARDCOVER-B2B" -> "HC"), one physical
// product per code. The ONE resolver of the platform: a shipping app's worklist, a store app's stock
// per code and a dashboard all ask `kernel:product_codes_resolve`, never their own copy.
//
// A code comes, in this order, from:
//   attribute  the SKU's own `short_code` product attribute (kernel.product_attributes): an explicit
//              per-SKU code always wins;
//   alias      the org's code rules: the SKU with one channel suffix then one house prefix stripped
//              (case-insensitive), or that result's trailing product word, looked up in `aliases`;
//   rule       no alias, but a prefix or suffix was stripped: the shorter form is the code;
//   raw        nothing applied: the trimmed SKU itself.
//
// Deliberately NOT a heuristic. A wrong guess silently mislabels what is in a carton or on a shelf,
// so a code comes only from what the org declared; an unknown SKU keeps a readable form and is never
// dropped. The rules are org data (kernel.product_code_rules, empty by default: a SKU is only
// trimmed). `ranks` is the display order of codes (lower first, an unranked code counts as
// DEFAULT_PRODUCT_CODE_RANK, ties alphabetical); an org that declares none keeps its own order.
//
// This file is pure (no database): the store is product-code-rules-store.ts.

import { HTTPException } from "hono/http-exception"

/** Longest code an alias may map to, and longest ranked code (a summary chip). */
export const MAX_PRODUCT_CODE_LENGTH = 12
/** The rank a code with no declared rank sorts at, when the org declares any rank. */
export const DEFAULT_PRODUCT_CODE_RANK = 100

/** The org's SKU to code rules. Alias and rank keys are stored upper-cased. */
export interface ProductCodeRules {
  /** House prefixes stripped from the front of a SKU (case-insensitive), e.g. "ACME-". */
  strip_prefixes: string[]
  /** Channel suffixes stripped from the end of a SKU (case-insensitive), e.g. "-B2B". */
  strip_suffixes: string[]
  /** Normalized SKU (or its trailing product word), upper-cased -> code. */
  aliases: Record<string, string>
  /** Upper-cased code -> display rank. Empty: no declared order. */
  ranks: Record<string, number>
}

export const EMPTY_PRODUCT_CODE_RULES: Readonly<ProductCodeRules> = Object.freeze({
  strip_prefixes: [],
  strip_suffixes: [],
  aliases: {},
  ranks: {},
})

export type ProductCodeSource = "attribute" | "alias" | "rule" | "raw"

export interface ResolvedProductCode {
  /** The SKU as asked (untrimmed). */
  sku: string
  /** Never empty for a non-empty SKU. */
  code: string
  source: ProductCodeSource
  /** The code's display rank, or null when the org declares no rank at all. */
  rank: number | null
}

/** One channel suffix, then one house prefix, stripped case-insensitively; case is kept. */
export function normalizeProductSku(
  raw: string,
  rules: Pick<ProductCodeRules, "strip_prefixes" | "strip_suffixes"> = EMPTY_PRODUCT_CODE_RULES,
): string {
  let s = raw.trim()
  if (s === "") return s
  const upper = () => s.toUpperCase()
  const suffix = rules.strip_suffixes.find((x) => x !== "" && upper().endsWith(x.toUpperCase()))
  if (suffix) s = s.slice(0, s.length - suffix.length)
  const prefix = rules.strip_prefixes.find((x) => x !== "" && upper().startsWith(x.toUpperCase()))
  if (prefix) s = s.slice(prefix.length)
  return s.trim()
}

/** The code the org's rules give a SKU (no attribute considered), and which step gave it. */
export function codeFromRules(
  raw: string,
  rules: ProductCodeRules = EMPTY_PRODUCT_CODE_RULES,
): { code: string; source: Exclude<ProductCodeSource, "attribute"> } {
  const trimmed = raw.trim()
  const normalized = normalizeProductSku(raw, rules)
  if (normalized === "") return { code: trimmed, source: "raw" }
  const key = normalized.toUpperCase()
  const direct = rules.aliases[key]
  if (direct) return { code: direct, source: "alias" }
  // "<family>-<product>": the product word alone, so a family prefix the org never listed
  // ("K2-HARDCOVER") still lands on the accessory's code.
  const tail = key.split(/[-_]/).pop() ?? ""
  const byTail = tail && tail !== key ? rules.aliases[tail] : undefined
  if (byTail) return { code: byTail, source: "alias" }
  return { code: normalized, source: normalized === trimmed ? "raw" : "rule" }
}

/** The display rank of a code under these rules: null when the org declares no rank. */
export function rankOfCode(code: string, rules: ProductCodeRules): number | null {
  if (Object.keys(rules.ranks).length === 0) return null
  return rules.ranks[code.trim().toUpperCase()] ?? DEFAULT_PRODUCT_CODE_RANK
}

/**
 * Resolve SKUs to codes. `attributeCodes` maps an exact (trimmed) SKU to its `short_code`
 * attribute, which wins over every rule. One answer per distinct SKU asked, in first-asked order.
 */
export function resolveProductCodesWith(
  skus: readonly string[],
  rules: ProductCodeRules,
  attributeCodes: ReadonlyMap<string, string> = new Map(),
): ResolvedProductCode[] {
  const out: ResolvedProductCode[] = []
  const seen = new Set<string>()
  for (const sku of skus) {
    if (seen.has(sku)) continue
    seen.add(sku)
    const attribute = attributeCodes.get(sku.trim())?.trim()
    const { code, source } =
      attribute && attribute !== ""
        ? { code: attribute, source: "attribute" as const }
        : codeFromRules(sku, rules)
    out.push({ sku, code, source, rank: rankOfCode(code, rules) })
  }
  return out
}

// --- stored value and writes ---

const stringList = (v: unknown): string[] =>
  Array.isArray(v)
    ? [
        ...new Set(
          v
            .filter((x): x is string => typeof x === "string" && x.trim() !== "")
            .map((x) => x.trim()),
        ),
      ]
    : []

/**
 * Coerce a stored (or legacy) rules value. Junk entries are dropped and anything that is not an
 * object reads as the empty rules: a corrupt value must never take a worklist or a board down.
 */
export function productCodeRulesFromValue(value: unknown): ProductCodeRules {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { strip_prefixes: [], strip_suffixes: [], aliases: {}, ranks: {} }
  }
  const v = value as Record<string, unknown>
  const aliases: Record<string, string> = {}
  if (typeof v.aliases === "object" && v.aliases !== null && !Array.isArray(v.aliases)) {
    for (const [k, code] of Object.entries(v.aliases)) {
      if (typeof code !== "string") continue
      const key = k.trim().toUpperCase()
      const c = code.trim()
      if (key !== "" && c !== "" && c.length <= MAX_PRODUCT_CODE_LENGTH) aliases[key] = c
    }
  }
  const ranks: Record<string, number> = {}
  if (typeof v.ranks === "object" && v.ranks !== null && !Array.isArray(v.ranks)) {
    for (const [k, rank] of Object.entries(v.ranks)) {
      const key = k.trim().toUpperCase()
      if (
        key !== "" &&
        key.length <= MAX_PRODUCT_CODE_LENGTH &&
        typeof rank === "number" &&
        Number.isInteger(rank)
      ) {
        ranks[key] = rank
      }
    }
  }
  return {
    strip_prefixes: stringList(v.strip_prefixes),
    strip_suffixes: stringList(v.strip_suffixes),
    aliases,
    ranks,
  }
}

/** The tool-facing form of the rules: lists, ranks sorted by rank then code. */
export interface ProductCodeRulesView {
  strip_prefixes: string[]
  strip_suffixes: string[]
  aliases: Array<{ sku: string; code: string }>
  ranks: Array<{ code: string; rank: number }>
}

export function productCodeRulesView(rules: ProductCodeRules): ProductCodeRulesView {
  return {
    strip_prefixes: rules.strip_prefixes,
    strip_suffixes: rules.strip_suffixes,
    aliases: Object.entries(rules.aliases).map(([sku, code]) => ({ sku, code })),
    ranks: Object.entries(rules.ranks)
      .map(([code, rank]) => ({ code, rank }))
      .sort((a, b) => a.rank - b.rank || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)),
  }
}

/** A rules write: each field present REPLACES the stored one, an omitted field is kept. */
export interface ProductCodeRulesInput {
  strip_prefixes?: string[]
  strip_suffixes?: string[]
  aliases?: Array<{ sku: string; code: string }>
  ranks?: Array<{ code: string; rank: number }>
}

function invalid(message: string): HTTPException {
  return new HTTPException(422, { message })
}

/**
 * The rules after a write. A malformed entry is refused with every offending entry named, never
 * silently dropped: the caller fixes its input, nothing is half-written.
 */
export function applyProductCodeRulesInput(
  current: ProductCodeRules,
  input: ProductCodeRulesInput,
): ProductCodeRules {
  const next: ProductCodeRules = {
    strip_prefixes: current.strip_prefixes,
    strip_suffixes: current.strip_suffixes,
    aliases: current.aliases,
    ranks: current.ranks,
  }
  const cleanList = (field: string, v: unknown): string[] => {
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || x.trim() === "")) {
      throw invalid(`${field} must be a list of non-empty strings`)
    }
    return [...new Set(v.map((x) => String(x).trim()))]
  }
  if (input.strip_prefixes !== undefined)
    next.strip_prefixes = cleanList("strip_prefixes", input.strip_prefixes)
  if (input.strip_suffixes !== undefined)
    next.strip_suffixes = cleanList("strip_suffixes", input.strip_suffixes)
  if (input.aliases !== undefined) {
    const aliases: Record<string, string> = {}
    const bad: string[] = []
    for (const a of input.aliases) {
      const sku = typeof a?.sku === "string" ? a.sku.trim().toUpperCase() : ""
      const code = typeof a?.code === "string" ? a.code.trim() : ""
      if (sku === "" || code === "" || code.length > MAX_PRODUCT_CODE_LENGTH) {
        bad.push(JSON.stringify(a))
        continue
      }
      aliases[sku] = code
    }
    if (bad.length > 0) {
      throw invalid(
        `Invalid alias(es): ${bad.join(", ")}. Each needs a non-empty sku and a code of 1 to ${MAX_PRODUCT_CODE_LENGTH} characters.`,
      )
    }
    next.aliases = aliases
  }
  if (input.ranks !== undefined) {
    const ranks: Record<string, number> = {}
    const bad: string[] = []
    for (const r of input.ranks) {
      const code = typeof r?.code === "string" ? r.code.trim().toUpperCase() : ""
      const rank = r?.rank
      if (
        code === "" ||
        code.length > MAX_PRODUCT_CODE_LENGTH ||
        typeof rank !== "number" ||
        !Number.isInteger(rank)
      ) {
        bad.push(JSON.stringify(r))
        continue
      }
      ranks[code] = rank
    }
    if (bad.length > 0) {
      throw invalid(
        `Invalid rank(s): ${bad.join(", ")}. Each needs a code of 1 to ${MAX_PRODUCT_CODE_LENGTH} characters and an integer rank.`,
      )
    }
    next.ranks = ranks
  }
  return next
}
