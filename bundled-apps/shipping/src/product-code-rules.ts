// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The org's product-code rules as this app's settings tools and its upgrade step see them.
//
// The rules live in the kernel (`kernel:product_code_rules_get` / `_set`), the one copy every app
// and dashboard resolves codes with. `settings_product_codes_get` / `_set` keep their names and
// shapes and forward there. Writing them needs the kernel's own `kernel:products:write`: this
// app's declared cross-app call must not let a holder of `shipping:catalog:write` alone rewrite rules
// the kernel keeps under another scope. An agent's write parks the kernel's approval card.
//
// UPGRADE STEP (spec A14): an older version kept the rules in this app's `app_config`
// (`product_code_aliases`). They move to the kernel once, and never lose an entry:
//
//   - Merge, never "kernel wins whole": every prefix, suffix, alias and rank the old row holds that
//     the kernel lacks is copied. An entry the kernel already holds (an alias by its SKU, a rank by
//     its code, a prefix or suffix by its text, all compared case-insensitively as the old reader
//     matched them) keeps the kernel's value: a rule set since wins for that entry only.
//   - Inline: `settings_product_codes_set` merges the old row into the same kernel write, then
//     deletes it; `settings_product_codes_get` answers the merge without writing (a read stays a
//     read: on a read-only or untrusted turn a write would be refused or parked). No caller of
//     these tools sees the rules without the old ones, so none rebuilds a list from an empty read.
//   - The `migrate-product-code-rules` job does the same for an org nobody opens the settings of.
//     The app platform has no install or upgrade hook, so the job is the upgrade step: it runs
//     every minute for an org only while it still holds the old row (its `runsFor`), so it stops
//     on its own once the row is gone and costs nothing for every other org.
//   - Bounded: a kernel refusal that cannot change (the old value is malformed for the kernel), or
//     MAX_MIGRATION_FAILURES failed runs, moves the old value to `product_code_aliases_unmigrated`
//     (kept, never deleted) so the job stops, and `settings_product_codes_get` reports it in
//     `migration_problem` until someone sets the rules.
//
// The old value is read leniently, as the previous release read it: a junk entry is dropped, never
// fatal (the kernel refuses malformed entries, so they must not reach it).

import { ToolError } from "@liaison/app-sdk"
import type { CrossAppEnvelope } from "./ctx"

export const LEGACY_PRODUCT_CODES_KEY = "product_code_aliases"
/** Where an old value the kernel would not take is kept, out of the job's reach. */
export const UNMIGRATED_PRODUCT_CODES_KEY = "product_code_aliases_unmigrated"
/** Failed job runs after which the old value is set aside (about half an hour of retries). */
export const MAX_MIGRATION_FAILURES = 30
/** The scope the kernel keeps the rules under; a writer must hold it, whoever forwards the call. */
export const PRODUCT_CODES_WRITE_SCOPE = "kernel:products:write"

const MAX_CODE_LENGTH = 12
const MAX_SKU_LENGTH = 255
/** Kernel answers that the same value will never pass: retrying cannot help. */
const PERMANENT_REFUSALS = new Set(["invalid_params", "validation_error", "unprocessable"])

export interface ProductCodesInput {
  strip_prefixes?: string[]
  strip_suffixes?: string[]
  aliases?: Array<{ sku: string; code: string }>
  ranks?: Array<{ code: string; rank: number }>
}

export interface ProductCodesView {
  strip_prefixes: string[]
  strip_suffixes: string[]
  aliases: Array<{ sku: string; code: string }>
  ranks: Array<{ code: string; rank: number }>
}

/** The kernel's rules, as this app's settings tools answer them, plus whether any were stored. */
export interface KernelProductCodeRules extends ProductCodesView {
  configured: boolean
}

/** The settings read: the rules, and why an old value could not be moved, when it could not. */
export type ProductCodesReadView = ProductCodesView & { migration_problem?: string }

/** A write the kernel parked for a person's approval instead of running (an agent's write). */
export interface ProductCodesPending {
  status: "pending_approval"
  approval_id: string
  message: string
}

interface LegacyRow {
  id: string
  key: string
  value: unknown
}

export interface ProductCodesCtx {
  db: {
    findMany(
      entity: string,
      opts?: { where?: Record<string, unknown>; limit?: number },
    ): Promise<unknown[]>
    update(entity: string, id: string, data: Record<string, unknown>): Promise<unknown>
    delete(entity: string, id: string): Promise<void>
  }
  executeTool: (target: string, args: string | Record<string, unknown>) => Promise<CrossAppEnvelope>
  /** Whether this call's actor holds a scope (the host bridge); absent answers no. */
  hasScope?: (scope: string) => Promise<boolean>
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)
const isStringList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string")
const isAliasList = (v: unknown): v is Array<{ sku: string; code: string }> =>
  Array.isArray(v) &&
  v.every((a) => isRecord(a) && typeof a.sku === "string" && typeof a.code === "string")
const isRankList = (v: unknown): v is Array<{ code: string; rank: number }> =>
  Array.isArray(v) &&
  v.every((r) => isRecord(r) && typeof r.code === "string" && typeof r.rank === "number")

const stringList = (v: unknown): string[] =>
  Array.isArray(v)
    ? [
        ...new Set(
          v
            .filter((x): x is string => typeof x === "string" && x.trim() !== "")
            .map((x) => x.trim())
            .filter((x) => x.length <= MAX_SKU_LENGTH),
        ),
      ]
    : []

// — the kernel —

function envelopeProblem(env: CrossAppEnvelope): string {
  if (env.status === "error") return `${env.error.code}: ${env.error.message}`
  if (env.status === "pending_approval") return `parked for approval ${env.approval_id}`
  return "an unexpected answer"
}

function kernelRules(target: string, result: unknown): KernelProductCodeRules {
  const r = result
  if (
    !isRecord(r) ||
    !isStringList(r.strip_prefixes) ||
    !isStringList(r.strip_suffixes) ||
    !isAliasList(r.aliases) ||
    !isRankList(r.ranks)
  ) {
    throw new Error(`${target} answered an unexpected shape`)
  }
  return {
    strip_prefixes: r.strip_prefixes,
    strip_suffixes: r.strip_suffixes,
    aliases: r.aliases.map(({ sku, code }) => ({ sku, code })),
    ranks: r.ranks.map(({ code, rank }) => ({ code, rank })),
    configured: r.configured === true,
  }
}

const view = ({ configured: _c, ...rest }: KernelProductCodeRules): ProductCodesView => rest

/** The kernel's rules, `configured` included (false: the org never set any). */
export async function loadKernelProductCodeRules(
  ctx: Pick<ProductCodesCtx, "executeTool">,
): Promise<KernelProductCodeRules> {
  const target = "kernel:product_code_rules_get"
  const env = await ctx.executeTool(target, {})
  if (env.status !== "completed") throw new Error(`${target}: ${envelopeProblem(env)}`)
  return kernelRules(target, env.result)
}

// — the old value —

/** The old stored value as kernel rules, junk dropped. */
export function legacyProductCodesInput(value: unknown): ProductCodesView {
  const v = isRecord(value) ? value : {}
  const aliases: Array<{ sku: string; code: string }> = []
  if (isRecord(v.aliases)) {
    for (const [k, code] of Object.entries(v.aliases)) {
      if (typeof code !== "string") continue
      const sku = k.trim().toUpperCase()
      const c = code.trim()
      if (sku !== "" && sku.length <= MAX_SKU_LENGTH && c !== "" && c.length <= MAX_CODE_LENGTH) {
        aliases.push({ sku, code: c })
      }
    }
  }
  const ranks: Array<{ code: string; rank: number }> = []
  if (isRecord(v.ranks)) {
    for (const [k, rank] of Object.entries(v.ranks)) {
      const code = k.trim().toUpperCase()
      if (
        code !== "" &&
        code.length <= MAX_CODE_LENGTH &&
        typeof rank === "number" &&
        Number.isInteger(rank)
      ) {
        ranks.push({ code, rank })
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

/** The org's old rows: the value still to move, and one set aside. */
async function legacyRows(
  ctx: Pick<ProductCodesCtx, "db">,
): Promise<{ pending: LegacyRow[]; unmigrated: LegacyRow | null }> {
  const rows = (await ctx.db.findMany("app_config", {
    where: { key: { in: [LEGACY_PRODUCT_CODES_KEY, UNMIGRATED_PRODUCT_CODES_KEY] } },
    limit: 10,
  })) as LegacyRow[]
  return {
    pending: rows.filter((r) => r.key === LEGACY_PRODUCT_CODES_KEY),
    unmigrated: rows.find((r) => r.key === UNMIGRATED_PRODUCT_CODES_KEY) ?? null,
  }
}

/** Every old row's rules, merged (an org should hold one; a duplicate loses nothing either). */
function legacyRules(rows: readonly LegacyRow[]): ProductCodesView {
  return rows.reduce<ProductCodesView>(
    (acc, row) => mergeProductCodeRules(acc, legacyProductCodesInput(row.value)),
    { strip_prefixes: [], strip_suffixes: [], aliases: [], ranks: [] },
  )
}

/**
 * The kernel's rules with every entry of `legacy` they lack added, entry by entry: a prefix or
 * suffix by its text, an alias by its SKU, a rank by its code, compared case-insensitively. An
 * entry both hold keeps `kernel`'s value. Order: the kernel's entries, then the old ones added.
 */
export function mergeProductCodeRules(
  kernel: ProductCodesView,
  legacy: ProductCodesView,
): ProductCodesView {
  const union = <T>(a: readonly T[], b: readonly T[], key: (x: T) => string): T[] => {
    const seen = new Set(a.map(key))
    const out = [...a]
    for (const x of b) {
      const k = key(x)
      if (seen.has(k)) continue
      seen.add(k)
      out.push(x)
    }
    return out
  }
  const upper = (s: string) => s.trim().toUpperCase()
  return {
    strip_prefixes: union(kernel.strip_prefixes, legacy.strip_prefixes, upper),
    strip_suffixes: union(kernel.strip_suffixes, legacy.strip_suffixes, upper),
    aliases: union(kernel.aliases, legacy.aliases, (a) => upper(a.sku)),
    ranks: union(kernel.ranks, legacy.ranks, (r) => upper(r.code)),
  }
}

const sameRules = (a: ProductCodesView, b: ProductCodesView): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

async function deleteRows(ctx: Pick<ProductCodesCtx, "db">, rows: readonly LegacyRow[]) {
  for (const row of rows) await ctx.db.delete("app_config", row.id)
}

function problemOf(row: LegacyRow | null): string | undefined {
  if (!row || !isRecord(row.value)) return undefined
  const why = row.value.error
  return `The product-code rules an older version of this app kept could not be moved to the organisation's rules (${
    typeof why === "string" ? why : "the kernel refused them"
  }). They are kept aside; set the rules here to replace them.`
}

// — the settings tools —

/** The rules as the settings page and agents read them: the kernel's, with any old value merged. */
export async function settingsProductCodesGet(ctx: ProductCodesCtx): Promise<ProductCodesReadView> {
  const kernel = view(await loadKernelProductCodeRules(ctx))
  const { pending, unmigrated } = await legacyRows(ctx)
  const rules = pending.length ? mergeProductCodeRules(kernel, legacyRules(pending)) : kernel
  const problem = problemOf(unmigrated)
  return problem ? { ...rules, migration_problem: problem } : rules
}

/** Persist the org's product-code rules. Each field present in `input` REPLACES the stored one;
 *  an omitted field is kept. An empty list clears that part. A malformed entry is refused by the
 *  kernel with the offending entry named, never silently dropped. An old value still waiting to
 *  move is merged into the same write (so an omitted field keeps its old entries) and removed. */
export async function settingsProductCodesSet(
  ctx: ProductCodesCtx,
  input: ProductCodesInput,
): Promise<ProductCodesView | ProductCodesPending> {
  if (!ctx.hasScope || !(await ctx.hasScope(PRODUCT_CODES_WRITE_SCOPE))) {
    throw new ToolError(
      `Changing the product-code rules needs ${PRODUCT_CODES_WRITE_SCOPE}: they are the organisation's rules, read by every app and dashboard.`,
      { code: "forbidden", retryable: false },
    )
  }
  const target = "kernel:product_code_rules_set"
  const { pending, unmigrated } = await legacyRows(ctx)
  const args: Record<string, unknown> = {}
  if (pending.length) {
    const base = mergeProductCodeRules(
      view(await loadKernelProductCodeRules(ctx)),
      legacyRules(pending),
    )
    Object.assign(args, base)
  }
  for (const key of ["strip_prefixes", "strip_suffixes", "aliases", "ranks"] as const) {
    if (input[key] !== undefined) args[key] = input[key]
  }
  const env = await ctx.executeTool(target, args)
  if (env.status === "pending_approval") {
    return {
      status: "pending_approval",
      approval_id: env.approval_id,
      message: `The change waits for approval ${env.approval_id}: a person holding ${PRODUCT_CODES_WRITE_SCOPE} approves it. Nothing changed yet.`,
    }
  }
  if (env.status !== "completed") {
    if (env.status === "error") throw new Error(env.error.message)
    throw new Error(`${target}: ${envelopeProblem(env)}`)
  }
  const rules = view(kernelRules(target, env.result))
  await deleteRows(ctx, unmigrated ? [...pending, unmigrated] : pending)
  return rules
}

// — the upgrade step —

export interface ProductCodeRulesMigrationResult {
  /** True when this run wrote the old value into the kernel. */
  copied: boolean
  /** Old rows deleted by this run. */
  removed: number
  /** True when this run set the old value aside (the kernel will not take it). */
  setAside?: boolean
}

export type ProductCodeRulesMigrationCtx = Pick<ProductCodesCtx, "db" | "executeTool">

async function recordFailure(
  ctx: ProductCodeRulesMigrationCtx,
  rows: readonly LegacyRow[],
  why: string,
  permanent: boolean,
): Promise<boolean> {
  const first = rows[0]
  if (!first) return false
  const meta =
    isRecord(first.value) && isRecord(first.value._migration) ? first.value._migration : {}
  const failures = (typeof meta.failures === "number" ? meta.failures : 0) + 1
  if (permanent || failures >= MAX_MIGRATION_FAILURES) {
    // Kept, out of the job's reach: the job's runsFor no longer matches, so it stops.
    await ctx.db.update("app_config", first.id, {
      key: UNMIGRATED_PRODUCT_CODES_KEY,
      value: { rules: legacyRules(rows), error: why },
    })
    for (const row of rows.slice(1)) await ctx.db.delete("app_config", row.id)
    return true
  }
  const value = isRecord(first.value) ? first.value : {}
  await ctx.db.update("app_config", first.id, {
    value: { ...value, _migration: { failures, error: why } },
  })
  return false
}

export async function migrateLegacyProductCodeRules(
  ctx: ProductCodeRulesMigrationCtx,
): Promise<ProductCodeRulesMigrationResult> {
  const rows = (await ctx.db.findMany("app_config", {
    where: { key: LEGACY_PRODUCT_CODES_KEY },
    limit: 10,
  })) as LegacyRow[]
  if (rows.length === 0) return { copied: false, removed: 0 }
  const target = "kernel:product_code_rules_set"
  const kernel = view(await loadKernelProductCodeRules(ctx))
  const merged = mergeProductCodeRules(kernel, legacyRules(rows))
  let copied = false
  if (!sameRules(merged, kernel)) {
    const env = await ctx.executeTool(target, { ...merged })
    if (env.status !== "completed") {
      const why = envelopeProblem(env)
      const permanent = env.status === "error" && PERMANENT_REFUSALS.has(env.error.code)
      if (await recordFailure(ctx, rows, why, permanent)) {
        return { copied: false, removed: 0, setAside: true }
      }
      throw new Error(`Copying the product-code rules to the kernel failed (${target}, ${why})`)
    }
    copied = true
  }
  await deleteRows(ctx, rows)
  return { copied, removed: rows.length }
}

/** The `migrate-product-code-rules` job. */
export const migrateProductCodeRulesJobHandler = (
  _payload: unknown,
  ctx: ProductCodeRulesMigrationCtx,
) => migrateLegacyProductCodeRules(ctx)
