// SPDX-License-Identifier: FSL-1.1-ALv2
//
// PRODUCTS SUMMARY: the merged quantity list the worklists' products column shows ("3xK1, 1xHC"),
// and the order it reads in.
//
// A row's `products` field is a quantity list. For a row with a cached draft it is built from the
// line summaries, which already resolve each line through its shipping profile's `short_code`. For
// a row with no document yet it is built from the Shopify order's line items, which carry the RAW
// sku. Which code a raw sku reads as is NOT decided here: the kernel holds the org's product-code
// rules and the one resolver (`kernel:product_codes_resolve`, the same code every app and
// dashboard shows). This file only asks it once per list for every token the list holds
// (`loadProductCodeBook`), then merges and orders with the answers, synchronously.
//
// An sku the kernel has no rule for comes back as itself (trimmed), never dropped: an unnamable
// item in a carton is exactly what an operator must be able to read.

import type { CrossAppEnvelope } from "./ctx"

/** The rank a code with no declared rank sorts at, when the org declares any. */
export const DEFAULT_PRODUCT_CODE_RANK = 100
/** Most SKUs one `kernel:product_codes_resolve` call takes, and the longest SKU it accepts. */
const RESOLVE_BATCH = 500
const SKU_MAX = 255

/** One merged entry of the products summary: a display code and its total quantity. */
export interface ProductCode {
  /** Short operator-facing code, e.g. "K1". Never empty. */
  code: string
  /** Total units across every entry that resolved to `code`. */
  qty: number
}

/** The kernel's answers for one list: each token's code and each code's display rank. */
export interface ProductCodeBook {
  /** The code a summary token (a raw sku or an already short code) reads as. */
  codeOf(token: string): string
  /** The code's display rank; only meaningful when `ranked`. */
  rankOf(code: string): number
  /** True when the org declares a display order: lists sort by rank. False keeps their order. */
  readonly ranked: boolean
}

/** No rules: a token reads as itself (trimmed), lists keep their order. */
export const IDENTITY_CODE_BOOK: ProductCodeBook = Object.freeze({
  codeOf: (token: string) => token.trim(),
  rankOf: () => DEFAULT_PRODUCT_CODE_RANK,
  ranked: false,
})

const QTY_PREFIX = /^(\d+(?:[.,]\d+)?)\s*x(.+)$/i

/** The product tokens of a `products` summary ("2xACME-K1, 1xHC" -> ["ACME-K1", "HC"]). */
export function summaryTokens(summary: string): string[] {
  const out: string[] = []
  for (const part of summary.split(",")) {
    const m = QTY_PREFIX.exec(part.trim())
    const token = (m?.[2] ?? "").trim()
    if (token !== "") out.push(token)
  }
  return out
}

/** The envelope's own words when the kernel did not answer. */
function envelopeProblem(env: CrossAppEnvelope): string {
  if (env.status === "error") return `${env.error.code}: ${env.error.message}`
  if (env.status === "pending_approval") return `parked for approval ${env.approval_id}`
  return "no rows in the answer"
}

interface ResolvedRow {
  sku: string
  code: string
  rank: number | null
}

function resolvedRows(result: unknown): ResolvedRow[] | null {
  if (typeof result !== "object" || result === null || !("rows" in result)) return null
  const rows = (result as { rows: unknown }).rows
  if (!Array.isArray(rows)) return null
  const out: ResolvedRow[] = []
  for (const r of rows) {
    if (typeof r !== "object" || r === null) continue
    const { sku, code, rank } = r as { sku?: unknown; code?: unknown; rank?: unknown }
    if (typeof sku !== "string" || typeof code !== "string" || code === "") continue
    out.push({ sku, code, rank: typeof rank === "number" ? rank : null })
  }
  return out
}

/**
 * Ask the kernel for the code of every token (deduped, in batches) and return the book a list
 * renders with. No token: no call, the identity book. A kernel that does not answer is an error,
 * never a silent fall back to raw skus: a worklist with mislabelled products is worse than one
 * that says why it could not read them.
 */
export async function loadProductCodeBook(
  ctx: {
    executeTool: (
      target: string,
      args: string | Record<string, unknown>,
    ) => Promise<CrossAppEnvelope>
  },
  tokens: Iterable<string>,
): Promise<ProductCodeBook> {
  const unique = [...new Set([...tokens].map((t) => t.trim()))].filter(
    (t) => t !== "" && t.length <= SKU_MAX,
  )
  if (unique.length === 0) return IDENTITY_CODE_BOOK
  const codes = new Map<string, string>()
  const ranks = new Map<string, number>()
  let ranked = false
  for (let i = 0; i < unique.length; i += RESOLVE_BATCH) {
    const batch = unique.slice(i, i + RESOLVE_BATCH)
    const env = await ctx.executeTool("kernel:product_codes_resolve", { skus: batch })
    const rows = env.status === "completed" ? resolvedRows(env.result) : null
    if (!rows) {
      throw new Error(
        `Product codes could not be read (kernel:product_codes_resolve, ${envelopeProblem(env)})`,
      )
    }
    for (const r of rows) {
      codes.set(r.sku.trim(), r.code)
      if (r.rank !== null) {
        ranked = true
        ranks.set(r.code.toUpperCase(), r.rank)
      }
    }
  }
  return {
    codeOf: (token) => {
      const t = token.trim()
      return codes.get(t) ?? t
    },
    rankOf: (code) => ranks.get(code.toUpperCase()) ?? DEFAULT_PRODUCT_CODE_RANK,
    ranked,
  }
}

/**
 * Parse a `products` summary ("2xACME-K1-BLACK-B2B, 1xK1") into merged, coded entries in
 * first-appearance order, or in the org's rank order when it declares one. Returns an EMPTY array
 * when the string is not a quantity list at all (the "-" placeholder, or the "2 parcels" fallback
 * `summarizeProducts` emits for a draft with no goods lines), which is the renderer's signal to
 * show the string verbatim instead.
 */
export function mergeProductCodes(
  summary: string,
  book: ProductCodeBook = IDENTITY_CODE_BOOK,
): ProductCode[] {
  const out: ProductCode[] = []
  const byCode = new Map<string, ProductCode>()
  for (const part of summary.split(",")) {
    const m = QTY_PREFIX.exec(part.trim())
    if (!m) continue
    const qty = Number((m[1] ?? "1").replace(",", "."))
    const token = (m[2] ?? "").trim()
    if (token === "" || !Number.isFinite(qty)) continue
    const code = book.codeOf(token)
    if (code === "") continue
    const existing = byCode.get(code)
    if (existing) {
      existing.qty += qty
      continue
    }
    const entry: ProductCode = { code, qty }
    byCode.set(code, entry)
    out.push(entry)
  }
  return sortByProductRank(out, book)
}

/**
 * Order entries by the org's display rank: ascending rank, then the code alphabetically. With no
 * rank declared the input order is returned untouched, so nothing changes until an org sets one.
 */
export function sortByProductRank<T extends { code: string }>(
  entries: T[],
  book: ProductCodeBook,
): T[] {
  if (!book.ranked) return entries
  return [...entries].sort((a, b) => {
    const d = book.rankOf(a.code) - book.rankOf(b.code)
    if (d !== 0) return d
    const ua = a.code.toUpperCase()
    const ub = b.code.toUpperCase()
    return ua < ub ? -1 : ua > ub ? 1 : 0
  })
}

/**
 * Reorder a `products` summary string ("1xMP, 1xBSkin, 1xET2") by the org's display rank, keeping
 * each entry's text as it is. Every queue's products column goes through this at read time, so a
 * stored summary follows a rank set after it was written. A string that is not a quantity list
 * ("-", "2 parcels"), or an org with no rank, comes back unchanged.
 */
export function orderProductsSummary(
  summary: string,
  book: ProductCodeBook = IDENTITY_CODE_BOOK,
): string {
  if (!book.ranked) return summary
  const parts = summary
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p !== "")
  const entries: Array<{ code: string; text: string }> = []
  for (const text of parts) {
    const m = QTY_PREFIX.exec(text)
    if (!m) return summary
    entries.push({ code: book.codeOf((m[2] ?? "").trim()), text })
  }
  if (entries.length < 2) return summary
  return sortByProductRank(entries, book)
    .map((e) => e.text)
    .join(", ")
}
