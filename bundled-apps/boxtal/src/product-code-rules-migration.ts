// SPDX-License-Identifier: FSL-1.1-ALv2
//
// UPGRADE STEP: the product-code rules this app used to keep in its own `app_config`
// (`product_code_aliases`) move to the kernel (`kernel:product_code_rules_set`), where every app
// and dashboard resolves codes from one copy. The `migrate-product-code-rules` job runs for an org
// only while it still holds the old row (its `runsFor`), and:
//
//   - copies the stored value when the kernel holds no rules for the org yet; when it already does
//     (set since through the settings tools), the kernel's newer rules win and nothing is copied;
//   - then deletes the old row, so the job stops running for that org.
//
// Idempotent: a run that copied but failed to delete finds the kernel configured next time and
// only deletes. A kernel that refuses or does not answer leaves the row in place, and the next
// tick retries; nothing is half-moved.
//
// The old value is read leniently, as the previous release read it: a junk entry is dropped, never
// fatal (the kernel refuses malformed entries, so they must not reach it).

import type { CrossAppEnvelope } from "./ctx"
import { loadKernelProductCodeRules, type ProductCodesInput } from "./settings"

export const LEGACY_PRODUCT_CODES_KEY = "product_code_aliases"
const MAX_CODE_LENGTH = 12

export interface ProductCodeRulesMigrationCtx {
  db: {
    findMany(
      entity: string,
      opts?: { where?: Record<string, unknown>; limit?: number },
    ): Promise<unknown[]>
    delete(entity: string, id: string): Promise<void>
  }
  executeTool: (target: string, args: string | Record<string, unknown>) => Promise<CrossAppEnvelope>
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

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

/** The old stored value as a kernel rules write, junk dropped. */
export function legacyProductCodesInput(value: unknown): Required<ProductCodesInput> {
  const v = isRecord(value) ? value : {}
  const aliases: Array<{ sku: string; code: string }> = []
  if (isRecord(v.aliases)) {
    for (const [k, code] of Object.entries(v.aliases)) {
      if (typeof code !== "string") continue
      const sku = k.trim().toUpperCase()
      const c = code.trim()
      if (sku !== "" && c !== "" && c.length <= MAX_CODE_LENGTH) aliases.push({ sku, code: c })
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

export interface ProductCodeRulesMigrationResult {
  /** True when this run wrote the old value into the kernel. */
  copied: boolean
  /** Old rows deleted by this run. */
  removed: number
}

export async function migrateLegacyProductCodeRules(
  ctx: ProductCodeRulesMigrationCtx,
): Promise<ProductCodeRulesMigrationResult> {
  const rows = (await ctx.db.findMany("app_config", {
    where: { key: LEGACY_PRODUCT_CODES_KEY },
    limit: 10,
  })) as Array<{ id: string; value: unknown }>
  if (rows.length === 0) return { copied: false, removed: 0 }
  let copied = false
  const current = await loadKernelProductCodeRules(ctx)
  const first = rows[0]
  if (!current.configured && first) {
    const target = "kernel:product_code_rules_set"
    const env = await ctx.executeTool(target, legacyProductCodesInput(first.value))
    if (env.status !== "completed") {
      const why =
        env.status === "error"
          ? `${env.error.code}: ${env.error.message}`
          : `parked for approval ${env.approval_id}`
      throw new Error(`Copying the product-code rules to the kernel failed (${target}, ${why})`)
    }
    copied = true
  }
  for (const row of rows) await ctx.db.delete("app_config", row.id)
  return { copied, removed: rows.length }
}

/** The `migrate-product-code-rules` job. */
export const migrateProductCodeRulesJobHandler = (
  _payload: unknown,
  ctx: ProductCodeRulesMigrationCtx,
) => migrateLegacyProductCodeRules(ctx)
