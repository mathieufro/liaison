// SPDX-License-Identifier: FSL-1.1-ALv2
//
// An in-memory ctx.store with the data store's semantics (data-store/service.ts): ifVersion 0 =
// must not exist yet, otherwise the version last read, a mismatch rejects with version_conflict;
// update on a missing document is not_found; query filters by equality on the document's fields.
import type { StoreClient, StoreDocument, StoreQuery } from "@liaison/app-sdk"

export function memStoreClient(): {
  store: StoreClient
  docs: Map<string, StoreDocument<Record<string, unknown>>>
} {
  const docs = new Map<string, StoreDocument<Record<string, unknown>>>()
  const key = (c: string, id: string) => `${c}/${id}`
  const conflict = () => Object.assign(new Error("version_conflict"), { code: "version_conflict" })
  const check = (c: string, id: string, ifVersion: number | undefined) => {
    if (ifVersion === undefined) return
    if ((docs.get(key(c, id))?.version ?? 0) !== ifVersion) throw conflict()
  }
  const put = (c: string, id: string, data: Record<string, unknown>) => {
    const doc = {
      id,
      data,
      version: (docs.get(key(c, id))?.version ?? 0) + 1,
      updatedAt: new Date().toISOString(),
    }
    docs.set(key(c, id), doc)
    return doc
  }
  const matches = (data: Record<string, unknown>, where: StoreQuery["where"]) =>
    Object.entries(where ?? {}).every(([k, v]) => data[k] === v)
  const store: StoreClient = {
    async get<T>(c: string, id: string) {
      return (docs.get(key(c, id)) ?? null) as StoreDocument<T> | null
    },
    async set<T>(c: string, id: string, data: T, opts?: { ifVersion?: number }) {
      check(c, id, opts?.ifVersion)
      return put(c, id, data as Record<string, unknown>) as StoreDocument<T>
    },
    async update<T>(c: string, id: string, patch: Partial<T>, opts?: { ifVersion?: number }) {
      const cur = docs.get(key(c, id))
      if (!cur) throw Object.assign(new Error("not_found"), { code: "not_found" })
      check(c, id, opts?.ifVersion)
      return put(c, id, { ...cur.data, ...(patch as Record<string, unknown>) }) as StoreDocument<T>
    },
    async delete(c: string, id: string, opts?: { ifVersion?: number }) {
      check(c, id, opts?.ifVersion)
      return { deleted: docs.delete(key(c, id)) }
    },
    async query<T>(c: string, q?: StoreQuery) {
      const items = [...docs.entries()]
        .filter(([k, d]) => k.startsWith(`${c}/`) && matches(d.data, q?.where))
        .map(([, d]) => d)
      return { items: items as StoreDocument<T>[], nextCursor: null }
    },
    async count(c: string, where?: StoreQuery["where"]) {
      return [...docs.entries()].filter(([k, d]) => k.startsWith(`${c}/`) && matches(d.data, where))
        .length
    },
  }
  return { store, docs }
}
