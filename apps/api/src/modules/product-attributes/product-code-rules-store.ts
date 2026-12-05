// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The store half of product codes (the pure resolver is product-codes.ts): an org's code rules in
// kernel.product_code_rules (migration 0382) and the resolve read that joins them with the SKUs'
// own `short_code` attributes. Every read and write runs under the caller's RLS context.

import { eq } from "drizzle-orm"
import { HTTPException } from "hono/http-exception"
import type { RlsClient, RlsTx } from "~/db"
import { productCodeRules } from "~/db/schema/kernel"
import { UUID_RE } from "~/lib/uuid"
import {
  applyProductCodeRulesInput,
  type ProductCodeRules,
  type ProductCodeRulesInput,
  type ProductCodeRulesView,
  productCodeRulesFromValue,
  productCodeRulesView,
  type ResolvedProductCode,
  resolveProductCodesWith,
} from "./product-codes"
import { listProductAttributes, PRODUCT_ATTRIBUTES_BATCH_MAX, SHORT_CODE_KEY } from "./service"

type Db = RlsClient | RlsTx

/** The org's rules, and whether it ever stored any (false = the empty default). */
export async function loadProductCodeRules(
  db: Db,
  orgId: string,
): Promise<{ rules: ProductCodeRules; configured: boolean }> {
  const [row] = await db
    .select({
      stripPrefixes: productCodeRules.stripPrefixes,
      stripSuffixes: productCodeRules.stripSuffixes,
      aliases: productCodeRules.aliases,
      ranks: productCodeRules.ranks,
    })
    .from(productCodeRules)
    .where(eq(productCodeRules.orgId, orgId))
    .limit(1)
  if (!row) return { rules: productCodeRulesFromValue(null), configured: false }
  return {
    rules: productCodeRulesFromValue({
      strip_prefixes: row.stripPrefixes,
      strip_suffixes: row.stripSuffixes,
      aliases: row.aliases,
      ranks: row.ranks,
    }),
    configured: true,
  }
}

export type ProductCodeRulesResult = ProductCodeRulesView & { configured: boolean }

export async function getProductCodeRules(db: Db, orgId: string): Promise<ProductCodeRulesResult> {
  const { rules, configured } = await loadProductCodeRules(db, orgId)
  return { ...productCodeRulesView(rules), configured }
}

/** Write the rules: each field present replaces the stored one, an omitted field is kept. */
export async function setProductCodeRules(
  db: Db,
  params: { orgId: string; userId: string; input: ProductCodeRulesInput },
): Promise<ProductCodeRulesResult> {
  const { rules: current } = await loadProductCodeRules(db, params.orgId)
  const next = applyProductCodeRulesInput(current, params.input)
  const updatedBy = UUID_RE.test(params.userId) ? params.userId : null
  const values = {
    stripPrefixes: next.strip_prefixes,
    stripSuffixes: next.strip_suffixes,
    aliases: next.aliases,
    ranks: next.ranks,
    updatedBy,
  }
  await db
    .insert(productCodeRules)
    .values({ orgId: params.orgId, ...values })
    .onConflictDoUpdate({
      target: [productCodeRules.orgId],
      set: { ...values, updatedAt: new Date() },
    })
  return { ...productCodeRulesView(next), configured: true }
}

/**
 * Resolve SKUs to their product codes: the SKU's `short_code` attribute first, then the org's
 * rules. One row per distinct SKU, in first-asked order.
 */
export async function resolveProductCodes(
  db: Db,
  params: { orgId: string; skus: string[] },
): Promise<ResolvedProductCode[]> {
  if (params.skus.length > PRODUCT_ATTRIBUTES_BATCH_MAX) {
    throw new HTTPException(422, {
      message: `At most ${PRODUCT_ATTRIBUTES_BATCH_MAX} skus per call`,
    })
  }
  const asked = params.skus.filter((s) => s.trim() !== "")
  if (asked.length === 0) return []
  // One after the other: `db` may be a transaction, which runs one statement at a time.
  const { rules } = await loadProductCodeRules(db, params.orgId)
  const { attributes } = await listProductAttributes(db, {
    orgId: params.orgId,
    skus: asked,
    keys: [SHORT_CODE_KEY],
  })
  const attributeCodes = new Map(attributes.map((a) => [a.sku, a.value]))
  return resolveProductCodesWith(asked, rules, attributeCodes)
}
