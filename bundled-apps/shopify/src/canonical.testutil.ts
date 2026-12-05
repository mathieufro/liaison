// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Test fixtures: a fake shop (variants of generic products under product codes K1 and HC, one demo
// unit marked stock_exclude) behind a faked GraphQL and kernel boundary, and a tool ctx over it.
import type { AppContext } from "@liaison/app-sdk"
import type { ShopIo } from "./canonical"
import type { CrossAppEnvelope } from "./stock-by-code"

/** A shop variant of the fake catalog. */
export interface FakeVariant {
  id: string
  sku: string | null
  title: string
  status: "ACTIVE" | "UNLISTED" | "DRAFT" | "ARCHIVED"
}

export const K1_LIVE: FakeVariant = {
  id: "gid://shopify/ProductVariant/1",
  sku: "ACME-K1",
  title: "K1 keyboard",
  status: "ACTIVE",
}
export const K1_LEGACY: FakeVariant = {
  id: "gid://shopify/ProductVariant/2",
  sku: "K1-OLD",
  title: "K1 keyboard (old listing)",
  status: "ARCHIVED",
}
export const K1_DEMO: FakeVariant = {
  id: "gid://shopify/ProductVariant/3",
  sku: "K1-DEMO",
  title: "K1 keyboard demo unit",
  status: "ARCHIVED",
}
export const HC_A: FakeVariant = {
  id: "gid://shopify/ProductVariant/4",
  sku: "ACME-HC",
  title: "Hard case",
  status: "ACTIVE",
}
export const HC_B: FakeVariant = {
  id: "gid://shopify/ProductVariant/5",
  sku: "HC-BUNDLE",
  title: "Hard case (bundle listing)",
  status: "ACTIVE",
}
export const HC_OLD: FakeVariant = {
  id: "gid://shopify/ProductVariant/6",
  sku: "HC-OLD",
  title: "Hard case (old)",
  status: "ARCHIVED",
}
export const LOOSE: FakeVariant = {
  id: "gid://shopify/ProductVariant/7",
  sku: "CABLE-X",
  title: "Cable",
  status: "ARCHIVED",
}

/** The org's code rules, as the kernel answers them. */
export const CODES: Record<string, string> = {
  "ACME-K1": "K1",
  "K1-OLD": "K1",
  "K1-DEMO": "K1",
  K1: "K1",
  "ACME-HC": "HC",
  "HC-BUNDLE": "HC",
  "HC-OLD": "HC",
  HC: "HC",
}
export const EXCLUDED = new Set(["K1-DEMO"])

function node(v: FakeVariant): Record<string, unknown> {
  return {
    id: v.id,
    sku: v.sku,
    product: { id: `${v.id}-p`, title: v.title, status: v.status },
  }
}

/** A fake Shopify + kernel boundary over a variant list; records every operation it serves. */
export function fakeShop(
  variants: FakeVariant[],
  extra: (op: string, variables: Record<string, unknown>) => unknown = () => undefined,
): { io: ShopIo; ops: string[] } {
  const ops: string[] = []
  const io: ShopIo = {
    query: async <T>(query: string, variables: Record<string, unknown>): Promise<T> => {
      const op = /(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? "anonymous"
      ops.push(op)
      const custom = extra(op, variables)
      if (custom !== undefined) return custom as T
      if (op === "CanonicalCatalogCount")
        return { productVariantsCount: { count: variants.length, precision: "EXACT" } } as T
      if (op === "CanonicalCatalog") {
        const after = typeof variables.after === "string" ? Number(variables.after) : 0
        const page = variants.slice(after, after + 2)
        const next = after + 2 < variants.length
        return {
          productVariants: {
            nodes: page.map(node),
            pageInfo: { hasNextPage: next, endCursor: next ? String(after + 2) : null },
          },
        } as T
      }
      if (op === "CanonicalLineFacts") {
        const ids = variables.ids as string[]
        return {
          nodes: ids
            .map((id) => variants.find((v) => v.id === id))
            .map((v) => (v ? node(v) : null)),
        } as T
      }
      throw new Error(`unexpected query ${op}`)
    },
    executeTool: async (
      target: string,
      args: Record<string, unknown>,
    ): Promise<CrossAppEnvelope> => {
      ops.push(target)
      const skus = (args.skus as string[]) ?? []
      if (target === "kernel:product_codes_resolve") {
        return {
          status: "completed",
          result: {
            rows: skus.map((sku) =>
              CODES[sku]
                ? { sku, code: CODES[sku], source: "rule", rank: null }
                : { sku, code: sku, source: "raw", rank: null },
            ),
          },
        }
      }
      if (target === "kernel:product_attributes_list") {
        return {
          status: "completed",
          result: {
            attributes: skus
              .filter((s) => EXCLUDED.has(s))
              .map((sku) => ({ sku, key: "stock_exclude", value: "true" })),
            truncated: false,
          },
        }
      }
      return { status: "error", error: { code: "UNKNOWN", message: target } }
    },
  }
  return { io, ops }
}

export const ALL_VARIANTS = [K1_LIVE, K1_LEGACY, K1_DEMO, HC_A, HC_B, HC_OLD, LOOSE]

/** A tool ctx whose Shopify fetch serves the fake shop and whose executeTool is the fake kernel. */
export function shopCtx(io: ShopIo, sent: string[] = []): AppContext {
  return {
    userId: "u",
    orgId: "o",
    db: {
      findMany: async (entity: string) =>
        entity === "install_metadata"
          ? [
              {
                id: "i1",
                shopDomain: "demo.myshopify.com",
                connectionId: "ca1",
                apiVersion: "2026-04",
              },
            ]
          : [],
      findOne: async () => null,
      insert: async () => ({ id: "x" }),
      update: async () => undefined,
      updateMany: async () => ({ count: 0 }),
      delete: async () => undefined,
      count: async () => 0,
    },
    emit: async () => undefined,
    enqueueJob: async () => undefined,
    connections: {
      shop: {
        getAccounts: async () => [
          {
            id: "ca1",
            ownerType: "org",
            ownerId: null,
            identifier: "demo.myshopify.com",
            displayName: null,
          },
        ],
        getToken: async () => "t",
      },
    },
    fetch: async (_url: string, init?: { body?: string }) => {
      const body = JSON.parse(init?.body ?? "{}") as {
        query: string
        variables?: Record<string, unknown>
      }
      sent.push(body.query)
      try {
        const data = await io.query(body.query, body.variables ?? {})
        return { status: 200, headers: {}, body: JSON.stringify({ data }) }
      } catch {
        return { status: 200, headers: {}, body: JSON.stringify({ data: {} }) }
      }
    },
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    config: { get: async () => null },
    executeTool: io.executeTool,
  } as unknown as AppContext
}
