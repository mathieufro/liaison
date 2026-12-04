// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `stock_by_code`: physical stock per product code, the "how many of X do we have / can we sell"
// read. One product code is one physical thing on a shelf; a shop may sell it through several
// variants (a retail SKU, a wholesale SKU, a legacy product kept archived). This read pages EVERY
// variant (archived products included), reads each inventory item's on_hand / committed / available
// over every location, resolves each SKU to its code through the kernel's product-code rules
// (`kernel:product_codes_resolve`) and adds the quantities up per code.
//
// Rules this read keeps:
// - All or nothing. A failed page, a failed code lookup or a failed exclusion lookup fails the whole
//   read: a partial sum would read as "we have fewer units" and nobody could tell.
// - A SKU the code rules do not know (source `raw`) is NOT folded into a code by guess: it is listed
//   under `unmapped` with its quantities. Only when its raw SKU is exactly a code some mapped SKU
//   resolved to does it count under that code (it is that code). Variants without a SKU are listed
//   under `unmapped` too.
// - SKUs carrying the product attribute `stock_exclude = "true"` (demo or replacement units) are
//   summed apart, in `excluded`, never in the sellable totals.
// - Untracked inventory items carry no meaningful quantity: they are listed (tracked:false) and add
//   nothing.
// - `available` is Shopify's own available quantity: on_hand minus committed, and minus the units
//   Shopify holds in another state (damaged, reserved, safety stock, quality control). With no such
//   units it is exactly on_hand - committed.
// - Codes merge case-insensitively ("K1" and "k1" are one shelf product); a row shows the first
//   spelling read.
// - Bounded before it spends anything. The read is throttle-bound: about 7 actual cost points per
//   variant (measured on the dev store, T3), and a standard Shopify plan holds 2000 points and
//   restores 100 per second, so about 1000 variants fit the tool's 60 s budget with time left for
//   the kernel calls (2000 + 50 s x 100 = 7000 points / 7). The read first asks Shopify how many
//   variants the shop has (one cheap count) and refuses at once, TOO_MANY_VARIANTS, above
//   STOCK_BY_CODE_MAX_VARIANTS: a large shop gets a clear refusal in a second, never a generic
//   timeout after a minute. (Beyond the bound the path is a Shopify bulk operation, async, which
//   a synchronous read and dashboard source cannot wait on; not built while no shop needs it.)

import { type AppContext, ToolError } from "@liaison/app-sdk"
import { getShopifyClient } from "./lib/get-client"

/** Variants per page and levels per variant: keeps the query's requested cost under 1000. */
const VARIANT_PAGE = 40
const LEVEL_PAGE = 5
const LEVEL_FOLLOWUP_PAGE = 50
/**
 * Most variants one read scans (archived included): what the 60 s budget covers on a standard
 * plan (see the header). Above it the read refuses before paging: never a partial sum.
 */
export const STOCK_BY_CODE_MAX_VARIANTS = 1000
/** Most SKUs one kernel call takes (product_codes_resolve and product_attributes_list). */
const KERNEL_BATCH = 500
const SKU_MAX = 255
const EXCLUDE_KEY = "stock_exclude"

const COUNT_QUERY = `
  query StockByCodeCount {
    productVariantsCount { count precision }
  }`

const VARIANTS_QUERY = `
  query StockByCode($first: Int!, $after: String, $levels: Int!) {
    productVariants(first: $first, after: $after) {
      nodes {
        id sku
        product { id title status }
        inventoryItem {
          id tracked
          inventoryLevels(first: $levels) {
            nodes {
              location { id name }
              quantities(names: ["on_hand", "committed", "available"]) { name quantity }
            }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`

const MORE_LEVELS_QUERY = `
  query StockByCodeLevels($id: ID!, $first: Int!, $after: String) {
    inventoryItem(id: $id) {
      id
      inventoryLevels(first: $first, after: $after) {
        nodes {
              location { id name }
              quantities(names: ["on_hand", "committed", "available"]) { name quantity }
            }
        pageInfo { hasNextPage endCursor }
      }
    }
  }`

interface QuantityNode {
  name?: string | null
  quantity?: number | null
}
interface LevelsConnection {
  nodes?: Array<{
    location?: { id?: string | null; name?: string | null } | null
    quantities?: QuantityNode[] | null
  }> | null
  pageInfo?: { hasNextPage?: boolean | null; endCursor?: string | null } | null
}
interface VariantNode {
  id?: string | null
  sku?: string | null
  product?: { id?: string | null; title?: string | null; status?: string | null } | null
  inventoryItem?: {
    id?: string | null
    tracked?: boolean | null
    inventoryLevels?: LevelsConnection | null
  } | null
}
interface VariantsPage {
  productVariants?: {
    nodes?: VariantNode[] | null
    pageInfo?: { hasNextPage?: boolean | null; endCursor?: string | null } | null
  } | null
}
interface CountPage {
  productVariantsCount?: { count?: number | null; precision?: string | null } | null
}
interface MoreLevelsPage {
  inventoryItem?: { id?: string | null; inventoryLevels?: LevelsConnection | null } | null
}

export interface Quantities {
  on_hand: number
  committed: number
  available: number
}

/** One location's quantities. A marketplace-held stock (e.g. FBA) is a location of its own. */
export interface LocationQuantities extends Quantities {
  locationId: string
  name: string | null
}

/** One variant as read from Shopify, its quantities summed over every location. */
export interface StockVariantInput {
  variantId: string
  sku: string | null
  productId: string | null
  productTitle: string | null
  /** Shopify product status: ACTIVE, UNLISTED, DRAFT or ARCHIVED. */
  productStatus: string | null
  tracked: boolean
  /** Summed over every location. */
  quantities: Quantities
  /** The same, per location (one entry per location id). */
  locations: LocationQuantities[]
}

/** What the kernel said about one SKU. */
export interface CodeAnswer {
  code: string
  source: "attribute" | "alias" | "rule" | "raw"
  rank: number | null
}

export interface StockVariantOut extends Quantities {
  sku: string | null
  variantId: string
  productId: string | null
  productTitle: string | null
  productStatus: string | null
  tracked: boolean
  /** True for a `stock_exclude` SKU: its units are in the code's `excluded`, not its totals. */
  excluded: boolean
  /** Its quantities per location (empty when untracked). */
  locations: LocationQuantities[]
}

export interface CanonicalVariant {
  variantId: string
  sku: string | null
  productId: string | null
  productTitle: string | null
  productStatus: string | null
}

export interface StockCodeRow extends Quantities {
  code: string
  /** The code's display rank (lower first), null when the org declares no order. */
  rank: number | null
  excluded: Quantities
  /** The totals per location (what `on_hand`, `committed`, `available` add up), by location name. */
  locations: LocationQuantities[]
  variants: StockVariantOut[]
  /** The single sellable variant (ACTIVE or UNLISTED product, not excluded); null when none or several. */
  canonical_variant: CanonicalVariant | null
  /** The candidates when several sellable variants carry the code; empty otherwise. */
  ambiguous: CanonicalVariant[]
}

export interface UnmappedVariant extends StockVariantOut {
  /** `no_sku`: the variant has no SKU. `no_code_rule`: no code rule or attribute names its SKU. */
  reason: "no_sku" | "no_code_rule"
}

export interface StockByCode {
  rows: StockCodeRow[]
  unmapped: UnmappedVariant[]
  variants_scanned: number
}

const SELLABLE_STATUSES = new Set(["ACTIVE", "UNLISTED"])

function zero(): Quantities {
  return { on_hand: 0, committed: 0, available: 0 }
}

function addInto(into: Quantities, q: Quantities): void {
  into.on_hand += q.on_hand
  into.committed += q.committed
  into.available += q.available
}

/** Adds `q` into the entry for its location in `into` (created at zero). */
function addAt(into: Map<string, LocationQuantities>, q: LocationQuantities): void {
  let at = into.get(q.locationId)
  if (!at) {
    at = { locationId: q.locationId, name: q.name, ...zero() }
    into.set(q.locationId, at)
  }
  addInto(at, q)
}

function byName(a: LocationQuantities, b: LocationQuantities): number {
  return (a.name ?? a.locationId).localeCompare(b.name ?? b.locationId)
}

function trimmedSku(sku: string | null): string | null {
  const t = sku?.trim() ?? ""
  return t === "" ? null : t
}

function canonicalOf(v: StockVariantInput): CanonicalVariant {
  return {
    variantId: v.variantId,
    sku: v.sku,
    productId: v.productId,
    productTitle: v.productTitle,
    productStatus: v.productStatus,
  }
}

/**
 * Pure aggregation: variants plus the kernel's answers (code per trimmed SKU) and the excluded
 * SKUs -> rows per code and the unmapped list. A SKU missing from `codes` is a programming error
 * on the caller's side (every SKU is resolved before this runs), so it throws.
 */
export function aggregateStockByCode(
  variants: StockVariantInput[],
  codes: ReadonlyMap<string, CodeAnswer>,
  excludedSkus: ReadonlySet<string>,
): StockByCode {
  // A raw SKU counts under a code only when that exact code is one some mapped SKU resolved to.
  const mappedCodes = new Set<string>()
  for (const answer of codes.values()) {
    if (answer.source !== "raw") mappedCodes.add(answer.code.toUpperCase())
  }

  const byCode = new Map<
    string,
    { row: StockCodeRow; sellable: StockVariantInput[]; at: Map<string, LocationQuantities> }
  >()
  const unmapped: UnmappedVariant[] = []

  for (const v of variants) {
    const sku = trimmedSku(v.sku)
    const excluded = sku !== null && excludedSkus.has(sku)
    const out: StockVariantOut = {
      sku: v.sku,
      variantId: v.variantId,
      productId: v.productId,
      productTitle: v.productTitle,
      productStatus: v.productStatus,
      tracked: v.tracked,
      excluded,
      ...(v.tracked ? v.quantities : zero()),
      locations: v.tracked ? v.locations : [],
    }
    if (sku === null) {
      unmapped.push({ ...out, reason: "no_sku" })
      continue
    }
    const answer = codes.get(sku)
    if (!answer) throw new Error(`stock_by_code: no code answer for SKU ${sku}`)
    const key = answer.code.toUpperCase()
    if (answer.source === "raw" && !mappedCodes.has(key)) {
      unmapped.push({ ...out, reason: "no_code_rule" })
      continue
    }
    let entry = byCode.get(key)
    if (!entry) {
      entry = {
        row: {
          code: answer.code,
          rank: answer.rank,
          ...zero(),
          excluded: zero(),
          locations: [],
          variants: [],
          canonical_variant: null,
          ambiguous: [],
        },
        sellable: [],
        at: new Map(),
      }
      byCode.set(key, entry)
    }
    if (entry.row.rank === null && answer.rank !== null) entry.row.rank = answer.rank
    entry.row.variants.push(out)
    if (v.tracked) addInto(excluded ? entry.row.excluded : entry.row, v.quantities)
    if (v.tracked && !excluded) for (const l of v.locations) addAt(entry.at, l)
    if (!excluded && v.productStatus !== null && SELLABLE_STATUSES.has(v.productStatus)) {
      entry.sellable.push(v)
    }
  }

  const rows: StockCodeRow[] = []
  for (const { row, sellable, at } of byCode.values()) {
    row.locations = [...at.values()].sort(byName)
    if (sellable.length === 1 && sellable[0]) row.canonical_variant = canonicalOf(sellable[0])
    else if (sellable.length > 1) row.ambiguous = sellable.map(canonicalOf)
    rows.push(row)
  }
  const ranked = rows.some((r) => r.rank !== null)
  rows.sort((a, b) =>
    ranked && (a.rank ?? 100) !== (b.rank ?? 100)
      ? (a.rank ?? 100) - (b.rank ?? 100)
      : a.code.localeCompare(b.code),
  )
  return { rows, unmapped, variants_scanned: variants.length }
}

// ── Shopify reads ───────────────────────────────────────────────────────────

function sumLevels(
  into: Map<string, LocationQuantities>,
  levels: LevelsConnection | null | undefined,
): void {
  for (const level of levels?.nodes ?? []) {
    const id = level.location?.id
    if (typeof id !== "string" || id === "") {
      throw incomplete("Shopify answered an inventory level without its location: try again")
    }
    const at: LocationQuantities = { locationId: id, name: level.location?.name ?? null, ...zero() }
    for (const q of level.quantities ?? []) {
      const n = typeof q.quantity === "number" && Number.isFinite(q.quantity) ? q.quantity : null
      if (n === null) continue
      if (q.name === "on_hand") at.on_hand += n
      else if (q.name === "committed") at.committed += n
      else if (q.name === "available") at.available += n
    }
    addAt(into, at)
  }
}

function incomplete(message: string): ToolError {
  return new ToolError(message, { code: "INCOMPLETE_READ", retryable: true })
}

export type CrossAppEnvelope =
  | { status: "completed"; result: unknown }
  | { status: "pending_approval"; approval_id: string }
  | { status: "error"; error: { code: string; message: string; retryable?: boolean } }

/** What the read talks to: Shopify's Admin GraphQL API and the kernel's cross-app tools. */
export interface StockByCodeIo {
  /** One Admin GraphQL query; its `data`, or a throw on a transport or GraphQL error. */
  query<T>(query: string, variables: Record<string, unknown>): Promise<T>
  /** One cross-app call (a declared `cross_app_calls` target). */
  executeTool(target: string, args: Record<string, unknown>): Promise<CrossAppEnvelope>
}

function tooMany(count: string): ToolError {
  return new ToolError(
    `The shop has ${count} variants (archived products included); one stock read covers at most ${STOCK_BY_CODE_MAX_VARIANTS} within Shopify's rate limit. Nothing was read and no partial totals are given. For one product's stock use inventory_levels_list; archiving or deleting unused variants does not help, they count too.`,
    { code: "TOO_MANY_VARIANTS", retryable: false },
  )
}

/** Asks Shopify how many variants the shop has and refuses above the bound, before any page. */
async function checkVariantCount(io: StockByCodeIo): Promise<void> {
  const data = await io.query<CountPage>(COUNT_QUERY, {})
  const count = data.productVariantsCount?.count
  if (typeof count !== "number" || !Number.isFinite(count)) {
    throw incomplete("Shopify answered no variant count: try again")
  }
  // A count Shopify capped (precision AT_LEAST) is far above the bound anyway.
  const exact = data.productVariantsCount?.precision !== "AT_LEAST"
  if (count > STOCK_BY_CODE_MAX_VARIANTS || !exact) {
    throw tooMany(exact ? String(count) : `at least ${count}`)
  }
}

async function readMoreLevels(
  io: StockByCodeIo,
  itemId: string,
  after: string,
  into: Map<string, LocationQuantities>,
): Promise<void> {
  let cursor: string | null = after
  while (cursor !== null) {
    const data: MoreLevelsPage = await io.query<MoreLevelsPage>(MORE_LEVELS_QUERY, {
      id: itemId,
      first: LEVEL_FOLLOWUP_PAGE,
      after: cursor,
    })
    const levels = data.inventoryItem?.inventoryLevels
    if (!levels) throw incomplete("Shopify answered no inventory levels for an item: try again")
    sumLevels(into, levels)
    cursor = levels.pageInfo?.hasNextPage ? (levels.pageInfo.endCursor ?? null) : null
    if (levels.pageInfo?.hasNextPage && cursor === null) {
      throw incomplete("Shopify answered a level page with no cursor: try again")
    }
  }
}

/** Every variant of the shop (archived products included) with its quantities over all locations. */
async function readAllVariants(io: StockByCodeIo): Promise<StockVariantInput[]> {
  const seen = new Map<string, StockVariantInput>()
  let cursor: string | null = null
  for (;;) {
    const data: VariantsPage = await io.query<VariantsPage>(VARIANTS_QUERY, {
      first: VARIANT_PAGE,
      after: cursor,
      levels: LEVEL_PAGE,
    })
    const conn = data.productVariants
    if (!conn || !Array.isArray(conn.nodes)) {
      throw incomplete("Shopify answered no variant list: try again")
    }
    for (const node of conn.nodes) {
      if (typeof node.id !== "string" || node.id === "") {
        throw incomplete("Shopify answered a variant without an id: try again")
      }
      const item = node.inventoryItem
      if (!item || typeof item.id !== "string") {
        throw incomplete(
          `Shopify answered variant ${node.id} without its inventory item: try again`,
        )
      }
      const at = new Map<string, LocationQuantities>()
      sumLevels(at, item.inventoryLevels)
      const more = item.inventoryLevels?.pageInfo
      if (more?.hasNextPage) {
        if (!more.endCursor)
          throw incomplete("Shopify answered a level page with no cursor: try again")
        await readMoreLevels(io, item.id, more.endCursor, at)
      }
      const locations = [...at.values()].sort(byName)
      const quantities = zero()
      for (const l of locations) addInto(quantities, l)
      // A cursor fallback in the client can replay a page: a variant counts once.
      seen.set(node.id, {
        variantId: node.id,
        sku: typeof node.sku === "string" ? node.sku : null,
        productId: node.product?.id ?? null,
        productTitle: node.product?.title ?? null,
        productStatus: node.product?.status ?? null,
        tracked: item.tracked === true,
        quantities,
        locations,
      })
    }
    // Variants created while the read pages: the count said fewer, the pages say more.
    if (seen.size > STOCK_BY_CODE_MAX_VARIANTS)
      throw tooMany(`more than ${STOCK_BY_CODE_MAX_VARIANTS}`)
    const pageInfo = conn.pageInfo
    if (!pageInfo?.hasNextPage) break
    if (!pageInfo.endCursor)
      throw incomplete("Shopify answered a variant page with no cursor: try again")
    cursor = pageInfo.endCursor
  }
  return [...seen.values()]
}

// ── Kernel reads ────────────────────────────────────────────────────────────

/** `AppContext` does not declare `executeTool`: the host adds it for apps with cross_app_calls. */
export type CrossAppCtx = AppContext & {
  executeTool: (target: string, args: Record<string, unknown>) => Promise<CrossAppEnvelope>
}

function envelopeProblem(env: CrossAppEnvelope): string {
  if (env.status === "error") return `${env.error.code}: ${env.error.message}`
  if (env.status === "pending_approval") return "parked for approval"
  return "malformed answer"
}

async function kernelCall(
  io: StockByCodeIo,
  target: string,
  args: Record<string, unknown>,
  label: string,
): Promise<unknown> {
  let env: CrossAppEnvelope
  try {
    env = await io.executeTool(target, args)
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err)
    throw new ToolError(`${label} could not be read: ${target} failed (${why})`, {
      code: "KERNEL_READ_FAILED",
      retryable: true,
    })
  }
  if (env.status !== "completed") {
    throw new ToolError(
      `${label} could not be read: ${target} did not answer (${envelopeProblem(env)})`,
      { code: "KERNEL_READ_FAILED", retryable: true },
    )
  }
  return env.result
}

function malformed(target: string, label: string): ToolError {
  return new ToolError(`${label} could not be read: ${target} answered an unexpected shape`, {
    code: "KERNEL_READ_FAILED",
    retryable: true,
  })
}

const SOURCES = new Set<CodeAnswer["source"]>(["attribute", "alias", "rule", "raw"])

/**
 * The kernel's code for each SKU (trimmed SKU -> answer), in batches. `label` names the read in
 * its errors ("Stock by code", "Canonical variant check"). Any failure throws: never a guess.
 */
export async function resolveCodes(
  io: StockByCodeIo,
  skus: string[],
  label = "Stock by code",
): Promise<Map<string, CodeAnswer>> {
  const target = "kernel:product_codes_resolve"
  const out = new Map<string, CodeAnswer>()
  for (let i = 0; i < skus.length; i += KERNEL_BATCH) {
    const batch = skus.slice(i, i + KERNEL_BATCH)
    const result = (await kernelCall(io, target, { skus: batch }, label)) as {
      rows?: unknown
    } | null
    if (!result || !Array.isArray(result.rows)) throw malformed(target, label)
    for (const raw of result.rows as Array<Record<string, unknown>>) {
      const source = raw.source as CodeAnswer["source"]
      if (
        typeof raw.sku !== "string" ||
        typeof raw.code !== "string" ||
        raw.code.trim() === "" ||
        !SOURCES.has(source)
      ) {
        throw malformed(target, label)
      }
      out.set(raw.sku.trim(), {
        code: raw.code,
        source,
        rank: typeof raw.rank === "number" ? raw.rank : null,
      })
    }
    for (const sku of batch) if (!out.has(sku)) throw malformed(target, label)
  }
  return out
}

/** The SKUs marked `stock_exclude = "true"` (demo or replacement units) among `skus`. */
export async function excludedSkusOf(
  io: StockByCodeIo,
  skus: string[],
  label = "Stock by code",
): Promise<Set<string>> {
  const target = "kernel:product_attributes_list"
  const out = new Set<string>()
  for (let i = 0; i < skus.length; i += KERNEL_BATCH) {
    const batch = skus.slice(i, i + KERNEL_BATCH)
    const result = (await kernelCall(
      io,
      target,
      {
        skus: batch,
        keys: [EXCLUDE_KEY],
        limit: 2000,
      },
      label,
    )) as { attributes?: unknown; truncated?: unknown } | null
    if (!result || !Array.isArray(result.attributes)) throw malformed(target, label)
    if (result.truncated === true) {
      throw new ToolError(`${label} could not be read: ${target} cut its answer short`, {
        code: "KERNEL_READ_FAILED",
        retryable: false,
      })
    }
    for (const a of result.attributes as Array<Record<string, unknown>>) {
      if (a.key !== EXCLUDE_KEY || typeof a.sku !== "string" || typeof a.value !== "string")
        continue
      if (a.value.trim().toLowerCase() === "true") out.add(a.sku.trim())
    }
  }
  return out
}

/** The whole read: count, pages, code and exclusion lookups, then the sums per code. */
export async function readStockByCode(io: StockByCodeIo): Promise<StockByCode> {
  await checkVariantCount(io)
  const variants = await readAllVariants(io)
  const skus = [
    ...new Set(
      variants
        .map((v) => trimmedSku(v.sku))
        .filter((s): s is string => s !== null && s.length <= SKU_MAX),
    ),
  ]
  const codes = skus.length > 0 ? await resolveCodes(io, skus) : new Map<string, CodeAnswer>()
  const excluded = skus.length > 0 ? await excludedSkusOf(io, skus) : new Set<string>()
  // A SKU too long to resolve reads as itself, never as a mapped code.
  for (const v of variants) {
    const sku = trimmedSku(v.sku)
    if (sku !== null && !codes.has(sku)) codes.set(sku, { code: sku, source: "raw", rank: null })
  }
  return aggregateStockByCode(variants, codes, excluded)
}

export async function stock_by_code(
  _params: Record<string, unknown>,
  ctx: AppContext,
): Promise<StockByCode> {
  const client = await getShopifyClient(ctx)
  const crossCtx = ctx as CrossAppCtx
  return readStockByCode({
    query: <T>(query: string, variables: Record<string, unknown>) =>
      client.query<T>(query, variables),
    executeTool: (target, args) => crossCtx.executeTool(target, args),
  })
}
