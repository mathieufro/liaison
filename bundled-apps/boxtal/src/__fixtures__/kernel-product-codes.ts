// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A stand-in for the kernel's product-code tools, for tests of this app's side of them. The
// resolver itself is the kernel's (and tested there, with the cases this app used to pin): here a
// SKU's code is whatever the test declares in `codes` (an undeclared SKU reads as itself, as the
// kernel answers a SKU no rule touches), and the rules are a stored value the set call replaces
// field by field, the way the kernel does.

import type { CrossAppEnvelope } from "../ctx"

export interface FakeRules {
  strip_prefixes: string[]
  strip_suffixes: string[]
  aliases: Array<{ sku: string; code: string }>
  ranks: Array<{ code: string; rank: number }>
}

export interface FakeProductCodesKernel {
  executeTool: (target: string, args: string | Record<string, unknown>) => Promise<CrossAppEnvelope>
  calls: Array<{ target: string; args: Record<string, unknown> }>
  /** The stored rules, null until a set call (or the initial value) configured them. */
  rules: FakeRules | null
}

export function fakeProductCodesKernel(
  opts: {
    codes?: Record<string, string>
    /** Upper-cased code -> rank; given (even empty-valued) means the org declares an order. */
    ranks?: Record<string, number>
    rules?: FakeRules | null
    /** Answer every call with this error envelope instead. */
    failWith?: { code: string; message: string }
    /** Answer a set call with this error envelope (reads still answer). */
    failSetWith?: { code: string; message: string }
    /** Park a set call for approval with this id, as the kernel does for an agent's write. */
    parkSetAs?: string
  } = {},
): FakeProductCodesKernel {
  const codes = opts.codes ?? {}
  const fake: FakeProductCodesKernel = {
    calls: [],
    rules: opts.rules ?? null,
    executeTool: async (target, rawArgs) => {
      const args: Record<string, unknown> =
        typeof rawArgs === "string" ? (JSON.parse(rawArgs) as Record<string, unknown>) : rawArgs
      fake.calls.push({ target, args })
      if (opts.failWith) return { status: "error", error: opts.failWith }
      if (target === "kernel:product_codes_resolve") {
        const skus = Array.isArray(args.skus)
          ? args.skus.filter((s): s is string => typeof s === "string")
          : []
        const rows = skus.map((sku) => {
          const code = codes[sku.trim()] ?? sku.trim()
          const rank = opts.ranks ? (opts.ranks[code.toUpperCase()] ?? 100) : null
          return { sku, code, source: code === sku.trim() ? "raw" : "alias", rank }
        })
        return { status: "completed", result: { rows } }
      }
      if (target === "kernel:product_code_rules_get") {
        const r = fake.rules
        return {
          status: "completed",
          result: r
            ? { ...r, configured: true }
            : { strip_prefixes: [], strip_suffixes: [], aliases: [], ranks: [], configured: false },
        }
      }
      if (target === "kernel:product_code_rules_set") {
        if (opts.failSetWith) return { status: "error", error: opts.failSetWith }
        if (opts.parkSetAs) return { status: "pending_approval", approval_id: opts.parkSetAs }
        const current: FakeRules = fake.rules ?? {
          strip_prefixes: [],
          strip_suffixes: [],
          aliases: [],
          ranks: [],
        }
        const aliases = args.aliases as FakeRules["aliases"] | undefined
        if (aliases?.some((a) => a.code === "" || a.code.length > 12)) {
          return {
            status: "error",
            error: {
              code: "validation_error",
              message: `Invalid alias(es): ${aliases
                .filter((a) => a.code === "" || a.code.length > 12)
                .map((a) => JSON.stringify(a))
                .join(", ")}.`,
            },
          }
        }
        fake.rules = {
          strip_prefixes: (args.strip_prefixes as string[] | undefined) ?? current.strip_prefixes,
          strip_suffixes: (args.strip_suffixes as string[] | undefined) ?? current.strip_suffixes,
          aliases: aliases ?? current.aliases,
          ranks: (args.ranks as FakeRules["ranks"] | undefined) ?? current.ranks,
        }
        return { status: "completed", result: { ...fake.rules, configured: true } }
      }
      return {
        status: "error",
        error: { code: "unknown_tool", message: `no fake for ${target}` },
      }
    },
  }
  return fake
}
