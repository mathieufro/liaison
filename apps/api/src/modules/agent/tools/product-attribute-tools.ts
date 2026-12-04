// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Kernel tools over kernel.product_attributes (modules/product-attributes):
// `product_attributes_list` (read only) and `product_attributes_upsert` (gated,
// auto-approvable). Bundled apps reach them through a `cross_app_calls` entry
// (`kernel:product_attributes_list` / `kernel:product_attributes_upsert`).
//
// And the product-code tools (modules/product-attributes/product-codes.ts): `product_codes_resolve`
// (read only, a dashboard source: SKU -> short code), `product_code_rules_get` (read only) and
// `product_code_rules_set` (the org's strip/alias/rank rules; gated like the per-SKU upsert, since
// one alias overrides many SKUs' codes, stock totals and order checks; a shipping app's settings
// tools forward to these two).

import type { ApprovalSummary } from "@liaison/shared"
import type { RlsClient } from "~/db"
import {
  getProductCodeRules,
  resolveProductCodes,
  setProductCodeRules,
} from "~/modules/product-attributes/product-code-rules-store"
import type { ProductCodeRulesInput } from "~/modules/product-attributes/product-codes"
import {
  listProductAttributes,
  normalizeAttributeWrites,
  type ProductAttributeWrite,
  upsertProductAttributes,
} from "~/modules/product-attributes/service"

interface ProductAttributeToolContext {
  userId: string
  orgId: string
  db: RlsClient
}

export async function handleProductAttributesList(
  params: { skus?: string[]; keys?: string[]; limit?: number },
  ctx: ProductAttributeToolContext,
) {
  return listProductAttributes(ctx.db, {
    orgId: ctx.orgId,
    ...(params.skus !== undefined ? { skus: params.skus } : {}),
    ...(params.keys !== undefined ? { keys: params.keys } : {}),
    ...(params.limit !== undefined ? { limit: params.limit } : {}),
  })
}

export async function handleProductAttributesUpsert(
  params: { items: ProductAttributeWrite[] },
  ctx: ProductAttributeToolContext,
) {
  return upsertProductAttributes(ctx.db, {
    orgId: ctx.orgId,
    userId: ctx.userId,
    items: params.items,
  })
}

export async function handleProductCodesResolve(
  params: { skus: string[] },
  ctx: ProductAttributeToolContext,
) {
  return { rows: await resolveProductCodes(ctx.db, { orgId: ctx.orgId, skus: params.skus }) }
}

export async function handleProductCodeRulesGet(
  _params: Record<string, never>,
  ctx: ProductAttributeToolContext,
) {
  return getProductCodeRules(ctx.db, ctx.orgId)
}

export async function handleProductCodeRulesSet(
  params: ProductCodeRulesInput,
  ctx: ProductAttributeToolContext,
) {
  return setProductCodeRules(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, input: params })
}

/** Approval card: every attribute the call sets or removes, at most 20 lines. */
export async function summarizeProductAttributesUpsert(params: unknown): Promise<ApprovalSummary> {
  const raw = (params as { items?: ProductAttributeWrite[] })?.items
  let items: ProductAttributeWrite[] = []
  try {
    items = normalizeAttributeWrites(Array.isArray(raw) ? raw : [])
  } catch {
    items = Array.isArray(raw) ? raw : []
  }
  const shown = items
    .slice(0, 20)
    .map((i) =>
      i.value === null || String(i.value).trim() === ""
        ? `${i.sku}: remove ${i.key}`
        : `${i.sku}: ${i.key} = ${i.value}`,
    )
  if (items.length > shown.length) shown.push(`and ${items.length - shown.length} more`)
  return {
    kind: "product_attributes_upsert",
    title: `Update ${items.length} product attribute${items.length === 1 ? "" : "s"}`,
    lines: shown,
  }
}

/** Approval card: each part of the org's code rules the call replaces, at most 20 lines. */
export async function summarizeProductCodeRulesSet(params: unknown): Promise<ApprovalSummary> {
  const p = (params ?? {}) as ProductCodeRulesInput
  const lines: string[] = []
  const list = (label: string, items: string[] | undefined) => {
    if (items === undefined) return
    lines.push(items.length ? `${label}: ${items.slice(0, 20).join(", ")}` : `${label}: cleared`)
  }
  list("Strip prefixes", p.strip_prefixes)
  list("Strip suffixes", p.strip_suffixes)
  list(
    "Aliases",
    Array.isArray(p.aliases) ? p.aliases.map((a) => `${a.sku} -> ${a.code}`) : undefined,
  )
  list("Ranks", Array.isArray(p.ranks) ? p.ranks.map((r) => `${r.code} = ${r.rank}`) : undefined)
  return {
    kind: "product_code_rules_set",
    title: "Change the organisation's product-code rules",
    lines: lines.slice(0, 20),
  }
}
