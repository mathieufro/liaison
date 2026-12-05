// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Canonical variant of a product code: the ONE variant that sells it. One product code is one
// physical thing on a shelf (ACME-K1, the K1 keyboard), and a shop may carry several variants
// whose SKU reads as that code: the live retail variant, a legacy product kept archived, a demo
// unit. Stock is counted per code (stock_by_code); an order line on a legacy variant draws stock
// from an item nobody restocks, so every Liaison path that adds order lines sells the canonical
// variant, and the order webhook flags lines that do not.
//
// The definition is stock_by_code's own (`aggregateStockByCode` decides it, so the two can never
// disagree): the single variant of an ACTIVE or UNLISTED product, not marked `stock_exclude`.
// None = the code has no sellable variant; more than one = the code is ambiguous.
//
// Rules:
// - A `stock_exclude` SKU (demo or replacement unit) is never canonical and never flagged: an
//   order line on it is legitimate.
// - A variant of an ACTIVE/UNLISTED product is either the canonical one or one of an ambiguous
//   set: only a line on a variant of a non-sellable product (ARCHIVED, DRAFT) can have a
//   different canonical variant. So the whole-catalog scan runs only when such a line exists.
// - A SKU no code rule names is not a code: its line is never flagged, and a `sku` input resolves
//   to that exact variant.
// - Every failed read throws (no guess): a guard that cannot read refuses.

import { type AppContext, ToolError } from "@liaison/app-sdk"
import { getShopifyClient } from "./lib/get-client"
import {
  aggregateStockByCode,
  type CanonicalVariant,
  type CodeAnswer,
  type CrossAppCtx,
  type CrossAppEnvelope,
  excludedSkusOf,
  resolveCodes,
  type StockByCodeIo,
  type StockVariantInput,
} from "./stock-by-code"

export type { CanonicalVariant } from "./stock-by-code"

/** What the canonical reads talk to: Shopify's Admin GraphQL API and the kernel. */
export type ShopIo = StockByCodeIo

const LABEL = "Canonical variant check"
const SELLABLE = new Set(["ACTIVE", "UNLISTED"])
/** Variants per catalog page: the light scan (id, sku, product) costs about 2 points a variant. */
const CATALOG_PAGE = 250
/** Most variants the catalog scan reads (20 pages). Above it the check refuses, never guesses. */
export const CATALOG_MAX_VARIANTS = 5000
const SKU_MAX = 255

const CATALOG_COUNT = `
  query CanonicalCatalogCount {
    productVariantsCount { count precision }
  }`

const CATALOG_QUERY = `
  query CanonicalCatalog($first: Int!, $after: String) {
    productVariants(first: $first, after: $after) {
      nodes { id sku product { id title status } }
      pageInfo { hasNextPage endCursor }
    }
  }`

const FACTS_QUERY = `
  query CanonicalLineFacts($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on ProductVariant { id sku product { id title status } }
    }
  }`

/** One variant as the checks read it. */
export interface VariantFact {
  variantId: string
  sku: string | null
  productId: string | null
  productTitle: string | null
  /** Shopify product status: ACTIVE, UNLISTED, DRAFT or ARCHIVED. */
  productStatus: string | null
}

interface VariantNode {
  id?: string | null
  sku?: string | null
  product?: { id?: string | null; title?: string | null; status?: string | null } | null
}

/** The variant node a GraphQL answer carries, read into a fact; null when it is not one. */
export function factOf(node: VariantNode | null | undefined): VariantFact | null {
  if (!node || typeof node.id !== "string" || node.id === "") return null
  return {
    variantId: node.id,
    sku: typeof node.sku === "string" ? node.sku : null,
    productId: node.product?.id ?? null,
    productTitle: node.product?.title ?? null,
    productStatus: node.product?.status ?? null,
  }
}

function trimmed(sku: string | null): string | null {
  const t = sku?.trim() ?? ""
  return t === "" ? null : t
}

function incomplete(message: string): ToolError {
  return new ToolError(`${LABEL}: ${message}`, { code: "INCOMPLETE_READ", retryable: true })
}

/** The io the checks use from a tool or job context. */
export async function shopIo(ctx: AppContext): Promise<ShopIo> {
  const client = await getShopifyClient(ctx)
  const cross = ctx as Partial<CrossAppCtx>
  return {
    query: <T>(query: string, variables: Record<string, unknown>) =>
      client.query<T>(query, variables),
    executeTool: (target: string, args: Record<string, unknown>): Promise<CrossAppEnvelope> => {
      if (typeof cross.executeTool !== "function") {
        return Promise.reject(new Error("cross-app calls are not available in this context"))
      }
      return cross.executeTool(target, args)
    },
  }
}

// ── Catalog ─────────────────────────────────────────────────────────────────

/** One code's sellable variants, as stock_by_code decides them. */
export interface CodeEntry {
  code: string
  canonical: CanonicalVariant | null
  /** The candidates when several sellable variants carry the code. */
  ambiguous: CanonicalVariant[]
}

/** Every variant of the shop placed under its code. */
export interface CodeCatalog {
  /** Upper-cased code -> its entry. */
  byCode: Map<string, CodeEntry>
  /** Variant id -> upper-cased code (absent: no code rule names its SKU, or no SKU). */
  codeOfVariant: Map<string, string>
  /** Variant ids whose SKU is marked stock_exclude. */
  excluded: Set<string>
  /** Trimmed SKU -> the variants carrying it exactly. */
  bySku: Map<string, VariantFact[]>
}

async function readCatalogVariants(io: ShopIo): Promise<VariantFact[]> {
  const count = await io.query<{
    productVariantsCount?: { count?: number | null; precision?: string | null } | null
  }>(CATALOG_COUNT, {})
  const n = count.productVariantsCount?.count
  if (typeof n !== "number" || !Number.isFinite(n)) {
    throw incomplete("Shopify answered no variant count: try again")
  }
  if (n > CATALOG_MAX_VARIANTS || count.productVariantsCount?.precision === "AT_LEAST") {
    throw new ToolError(
      `${LABEL}: the shop has ${n} variants or more (archived products included); the check reads at most ${CATALOG_MAX_VARIANTS}. Nothing was changed. Pass the variant itself (variantId) of an active product.`,
      { code: "CATALOG_TOO_LARGE", retryable: false },
    )
  }
  const seen = new Map<string, VariantFact>()
  let cursor: string | null = null
  for (;;) {
    const data: {
      productVariants?: {
        nodes?: VariantNode[] | null
        pageInfo?: { hasNextPage?: boolean | null; endCursor?: string | null } | null
      } | null
    } = await io.query(CATALOG_QUERY, { first: CATALOG_PAGE, after: cursor })
    const conn = data.productVariants
    if (!conn || !Array.isArray(conn.nodes)) throw incomplete("Shopify answered no variant list")
    for (const node of conn.nodes) {
      const fact = factOf(node)
      if (!fact) throw incomplete("Shopify answered a variant without an id")
      seen.set(fact.variantId, fact)
    }
    if (seen.size > CATALOG_MAX_VARIANTS) {
      throw new ToolError(`${LABEL}: the shop has more than ${CATALOG_MAX_VARIANTS} variants.`, {
        code: "CATALOG_TOO_LARGE",
        retryable: false,
      })
    }
    if (!conn.pageInfo?.hasNextPage) break
    if (!conn.pageInfo.endCursor) throw incomplete("Shopify answered a variant page with no cursor")
    cursor = conn.pageInfo.endCursor
  }
  return [...seen.values()]
}

/** Builds the catalog from variants and the kernel's answers (pure). */
export function buildCatalog(
  variants: VariantFact[],
  codes: ReadonlyMap<string, CodeAnswer>,
  excludedSkus: ReadonlySet<string>,
): CodeCatalog {
  const inputs: StockVariantInput[] = variants.map((v) => ({
    ...v,
    tracked: false,
    quantities: { on_hand: 0, committed: 0, available: 0 },
    locations: [],
  }))
  const stock = aggregateStockByCode(inputs, codes, excludedSkus)
  const byCode = new Map<string, CodeEntry>()
  const codeOfVariant = new Map<string, string>()
  const excluded = new Set<string>()
  for (const row of stock.rows) {
    const key = row.code.toUpperCase()
    byCode.set(key, { code: row.code, canonical: row.canonical_variant, ambiguous: row.ambiguous })
    for (const v of row.variants) {
      codeOfVariant.set(v.variantId, key)
      if (v.excluded) excluded.add(v.variantId)
    }
  }
  for (const u of stock.unmapped) if (u.excluded) excluded.add(u.variantId)
  const bySku = new Map<string, VariantFact[]>()
  for (const v of variants) {
    const sku = trimmed(v.sku)
    if (sku === null) continue
    const list = bySku.get(sku) ?? []
    list.push(v)
    bySku.set(sku, list)
  }
  return { byCode, codeOfVariant, excluded, bySku }
}

/** Reads every variant of the shop and places it under its code (fails loud). */
export async function loadCodeCatalog(io: ShopIo): Promise<CodeCatalog> {
  const variants = await readCatalogVariants(io)
  const skus = [
    ...new Set(
      variants
        .map((v) => trimmed(v.sku))
        .filter((s): s is string => s !== null && s.length <= SKU_MAX),
    ),
  ]
  const codes =
    skus.length > 0 ? await resolveCodes(io, skus, LABEL) : new Map<string, CodeAnswer>()
  const excluded = skus.length > 0 ? await excludedSkusOf(io, skus, LABEL) : new Set<string>()
  for (const v of variants) {
    const sku = trimmed(v.sku)
    if (sku !== null && !codes.has(sku)) codes.set(sku, { code: sku, source: "raw", rank: null })
  }
  return buildCatalog(variants, codes, excluded)
}

// ── Line checks ─────────────────────────────────────────────────────────────

/** A line whose variant is not the one that sells its code. */
export type LineFinding =
  | {
      kind: "non_canonical"
      variant: VariantFact
      code: string
      canonical: CanonicalVariant
    }
  | {
      kind: "ambiguous"
      variant: VariantFact
      code: string
      candidates: CanonicalVariant[]
    }

/** Reads the facts of the given variants (one query); a gid that resolves to nothing is absent. */
export async function readVariantFacts(
  io: ShopIo,
  variantIds: string[],
): Promise<Map<string, VariantFact>> {
  const out = new Map<string, VariantFact>()
  const ids = [...new Set(variantIds)]
  for (let i = 0; i < ids.length; i += 250) {
    const data = await io.query<{ nodes?: Array<VariantNode | null> | null }>(FACTS_QUERY, {
      ids: ids.slice(i, i + 250),
    })
    if (!Array.isArray(data.nodes)) throw incomplete("Shopify answered no variant facts")
    for (const n of data.nodes) {
      const f = factOf(n)
      if (f) out.set(f.variantId, f)
    }
  }
  return out
}

/** True when the variant cannot be the canonical one of any code (its product does not sell). */
function notSellable(v: VariantFact): boolean {
  return trimmed(v.sku) !== null && (v.productStatus === null || !SELLABLE.has(v.productStatus))
}

/**
 * The findings for a set of line variants. Loads the catalog only when a line sits on a variant of
 * a product that does not sell (`catalog` is loaded at most once, lazily, and shared when given).
 */
export async function findNonCanonical(
  io: ShopIo,
  variants: VariantFact[],
  catalog?: () => Promise<CodeCatalog>,
): Promise<Map<string, LineFinding>> {
  const out = new Map<string, LineFinding>()
  const suspects = variants.filter(notSellable)
  if (suspects.length === 0) return out
  const cat = await (catalog ?? (() => loadCodeCatalog(io)))()
  for (const v of suspects) {
    if (cat.excluded.has(v.variantId)) continue
    const key = cat.codeOfVariant.get(v.variantId)
    if (!key) continue
    const entry = cat.byCode.get(key)
    if (!entry) continue
    if (entry.canonical && entry.canonical.variantId !== v.variantId) {
      out.set(v.variantId, {
        kind: "non_canonical",
        variant: v,
        code: entry.code,
        canonical: entry.canonical,
      })
    } else if (entry.ambiguous.length > 0) {
      out.set(v.variantId, {
        kind: "ambiguous",
        variant: v,
        code: entry.code,
        candidates: entry.ambiguous,
      })
    }
  }
  return out
}

/** "ACME-K1 (K1 keyboard, gid://shopify/ProductVariant/1)" */
export function describeVariant(v: {
  variantId: string
  sku: string | null
  productTitle: string | null
}): string {
  return `${v.sku ?? "(no SKU)"} (${v.productTitle ?? "untitled product"}, ${v.variantId})`
}

/** The refusal for a finding, naming the variant to use instead. */
export function findingRefusal(where: string, f: LineFinding): ToolError {
  if (f.kind === "non_canonical") {
    return new ToolError(
      `${where}: variant ${describeVariant(f.variant)} of a ${f.variant.productStatus ?? "non-selling"} product is not the variant that sells product code ${f.code}. Use ${describeVariant(f.canonical)}: pass that variantId, or code "${f.code}".`,
      { code: "NON_CANONICAL_VARIANT", retryable: false },
    )
  }
  return new ToolError(
    `${where}: product code ${f.code} is sold by several active variants, so none is the canonical one: ${f.candidates.map(describeVariant).join("; ")}. Archive the extra products, or mark demo units stock_exclude, then try again.`,
    { code: "AMBIGUOUS_CODE", retryable: false },
  )
}

// ── SKU / code inputs ───────────────────────────────────────────────────────

/**
 * The variant a `sku` or `code` input sells. A SKU carried by a stock_exclude variant is that
 * variant (a demo unit is sold as itself). Otherwise the input reads as its product code (the
 * kernel's rules) and the code's canonical variant is the answer; when several active variants
 * sell the code, an exact SKU of one of them is that variant. A SKU no rule names is the
 * variant carrying exactly that SKU. Refuses an ambiguous code (listing the candidates) and a code
 * no active product sells.
 */
export async function resolveVariantInput(
  io: ShopIo,
  catalog: CodeCatalog,
  input: { sku?: string; code?: string },
  where: string,
): Promise<VariantFact> {
  const raw = (input.code ?? input.sku ?? "").trim()
  if (raw === "" || raw.length > SKU_MAX) {
    throw new ToolError(`${where}: a sku or code must be 1-${SKU_MAX} characters.`, {
      code: "BAD_PARAM",
      retryable: false,
    })
  }
  const exact = input.sku !== undefined ? (catalog.bySku.get(raw) ?? []) : []
  const excludedExact = exact.filter((v) => catalog.excluded.has(v.variantId))
  if (excludedExact.length === 1 && excludedExact[0]) return excludedExact[0]
  let key = exact.map((v) => catalog.codeOfVariant.get(v.variantId)).find((k) => k !== undefined)
  if (key === undefined) {
    const answer = (await resolveCodes(io, [raw], LABEL)).get(raw)
    const candidate = answer?.code.toUpperCase()
    if (candidate !== undefined && catalog.byCode.has(candidate)) key = candidate
  }
  if (key === undefined) {
    const plain = exact.filter((v) => !catalog.excluded.has(v.variantId))
    if (plain.length === 1 && plain[0]) return plain[0]
    throw new ToolError(
      `${where}: no variant sells ${input.code !== undefined ? "product code" : "SKU"} "${raw}". Check it with stock_by_code or variants_search.`,
      { code: "UNKNOWN_CODE", retryable: false },
    )
  }
  const entry = catalog.byCode.get(key)
  if (entry?.canonical) {
    return {
      variantId: entry.canonical.variantId,
      sku: entry.canonical.sku,
      productId: entry.canonical.productId,
      productTitle: entry.canonical.productTitle,
      productStatus: entry.canonical.productStatus,
    }
  }
  if (entry && entry.ambiguous.length > 0) {
    // An exact SKU of one of the variants that sell the code (a retail and a B2B listing) names
    // the one the caller means: only a code, or a legacy SKU, is ambiguous.
    const named = exact.filter((v) => entry.ambiguous.some((a) => a.variantId === v.variantId))
    if (named.length === 1 && named[0]) return named[0]
    throw new ToolError(
      `${where}: product code ${entry.code} is sold by several active variants: ${entry.ambiguous.map(describeVariant).join("; ")}. Pass the variantId you mean, or archive the extra products.`,
      { code: "AMBIGUOUS_CODE", retryable: false },
    )
  }
  throw new ToolError(
    `${where}: product code ${entry?.code ?? raw} has no variant of an active product to sell. Activate its product, or pass a variantId.`,
    { code: "NO_CANONICAL_VARIANT", retryable: false },
  )
}
