// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Draft-order lines sell the canonical variant of their product code (see ../canonical.ts).
//
// - A line may name its product by `code` (a product code, e.g. "K1") or by `sku` alone (no
//   variantId, no title, no custom price): it resolves to the code's canonical variant, or to a
//   stock_exclude variant carrying exactly that SKU. An ambiguous code is refused with its
//   candidates.
// - A line on a variant whose code has a different canonical variant is refused, naming the one
//   to use. A stock_exclude variant (demo or replacement unit) passes.
// Runs inside normalizeDraftOrderInput, so the stage-time preflight and the handler refuse alike.

import type { AppContext } from "@liaison/app-sdk"
import {
  type CodeCatalog,
  findingRefusal,
  findNonCanonical,
  loadCodeCatalog,
  readVariantFacts,
  resolveVariantInput,
  type ShopIo,
  shopIo,
} from "../canonical"
import { isRec } from "./shared"

/** A line naming its product by code or SKU only (to resolve to a variant). */
function lineInput(li: Record<string, unknown>): { sku?: string; code?: string } | null {
  if (li.variantId != null || li.productId != null) return null
  if (typeof li.code === "string") return { code: li.code }
  const custom =
    li.title != null || li.originalUnitPriceWithCurrency != null || li.originalUnitPrice != null
  if (typeof li.sku === "string" && !custom) return { sku: li.sku }
  return null
}

/** Lazily-built io and catalog shared by one normalisation. */
function lazy(ctx: AppContext): { io: () => Promise<ShopIo>; catalog: () => Promise<CodeCatalog> } {
  let io: Promise<ShopIo> | undefined
  let catalog: Promise<CodeCatalog> | undefined
  const getIo = (): Promise<ShopIo> => {
    io ??= shopIo(ctx)
    return io
  }
  return {
    io: getIo,
    catalog: () => {
      catalog ??= getIo().then(loadCodeCatalog)
      return catalog
    },
  }
}

/**
 * Resolves `code` / SKU-only lines to their variant (mutates the lines), and returns a check to
 * run on the normalised lines.
 */
export async function resolveCanonicalLineInputs(
  lines: unknown[],
  ctx: AppContext,
): Promise<(normalised: unknown[]) => Promise<void>> {
  const shared = lazy(ctx)
  for (const [i, li] of lines.entries()) {
    if (!isRec(li)) continue
    const input = lineInput(li)
    if (input) {
      const v = await resolveVariantInput(
        await shared.io(),
        await shared.catalog(),
        input,
        `line ${i + 1}`,
      )
      li.variantId = v.variantId
      delete li.sku
    }
    delete li.code
  }
  return async (normalised) => {
    const ids = normalised.flatMap((li) =>
      isRec(li) && typeof li.variantId === "string" ? [li.variantId] : [],
    )
    if (ids.length === 0) return
    const io = await shared.io()
    const facts = await readVariantFacts(io, ids)
    const findings = await findNonCanonical(io, [...facts.values()], shared.catalog)
    for (const [i, li] of normalised.entries()) {
      if (!isRec(li) || typeof li.variantId !== "string") continue
      const f = findings.get(li.variantId)
      if (f) throw findingRefusal(`line ${i + 1}`, f)
    }
  }
}
