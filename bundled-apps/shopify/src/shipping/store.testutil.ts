// SPDX-License-Identifier: FSL-1.1-ALv2
// Test helper: the part of the app context the shipping code reads, in memory.
import type { StoreClient, StoreDocument } from "@liaison/app-sdk"
import type { ShippingStoreCtx } from "./grid-source"

/** An in-memory `ctx.store` and logger: what the shipping code reads of the app context. */
export function fakeShippingCtx(initial: Record<string, Record<string, unknown>> = {}) {
  const docs = new Map<string, StoreDocument<Record<string, unknown>>>()
  for (const [id, data] of Object.entries(initial)) {
    docs.set(id, { id, data, version: 1, updatedAt: "2026-01-01T00:00:00.000Z" })
  }
  const logged: string[] = []
  const store: StoreClient = {
    get: async <T>(_c: string, id: string) =>
      (docs.get(id) as StoreDocument<T> | undefined) ?? null,
    set: async <T>(_c: string, id: string, data: T) => {
      const doc = { id, data, version: 1, updatedAt: new Date().toISOString() }
      docs.set(id, doc as StoreDocument<Record<string, unknown>>)
      return doc
    },
    update: async () => {
      throw new Error("not used")
    },
    delete: async (_c: string, id: string) => ({ deleted: docs.delete(id) }),
    query: async () => ({ items: [], nextCursor: null }),
    count: async () => docs.size,
  }
  const log = (m: string) => {
    logged.push(m)
  }
  const ctx: ShippingStoreCtx = { store, logger: { info: log, warn: log, error: log, debug: log } }
  return { ctx, docs, logged }
}
