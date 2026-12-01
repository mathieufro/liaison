// SPDX-License-Identifier: FSL-1.1-ALv2
//
// PER-APP STORAGE (`app.storage`, host API 1.6).
//
// A sandboxed frame has no storage of its own (an opaque origin), and an app in
// the page must not read another app's keys. The host keeps a small key-value
// store per app, per person, per workspace and per server, on this device only
// (never synced: D30), and wipes every app's store when the session ends
// (sign-out, another server). Values are strings; an app serialises its own.
// One app's store holds at most 256 KB (keys and values together); a write past
// it is refused and the store is left as it was.

import { serverAddressOverride } from "~/lib/env"
import { onSessionTeardown } from "~/lib/session-lifecycle"
import { userFromToken } from "~/modules/auth/auth-store"

/** Every app store's key in `localStorage` starts with this. */
export const APP_STORAGE_PREFIX = "liaison.app-storage.v1:"

/** The most one app's store holds, keys and values together (UTF-16 code units). */
export const APP_STORAGE_MAX_BYTES = 256 * 1024

const KEY = /^[\w.:/-]{1,200}$/

/** The device storage the stores live in; a seam for tests. */
export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  key(index: number): string | null
  readonly length: number
}

function deviceStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage
  } catch {
    return null
  }
}

/** Who the store belongs to: server, workspace and person. Seam for tests. */
export interface AppStorageScope {
  server: string
  orgId: string
  userId: string
}

function sessionScope(): AppStorageScope | null {
  const user = userFromToken()
  if (!user?.orgId || !user.userId) return null
  const server =
    serverAddressOverride() ?? (typeof location !== "undefined" ? location.origin : "local")
  return { server, orgId: user.orgId, userId: user.userId }
}

export interface AppStorageDeps {
  storage?: () => StorageLike | null
  owner?: () => AppStorageScope | null
}

function storeKey(app: string, scope: AppStorageScope): string {
  return `${APP_STORAGE_PREFIX}${encodeURIComponent(scope.server)}:${scope.orgId}:${scope.userId}:${app}`
}

function checkKey(key: unknown): asserts key is string {
  if (typeof key !== "string" || !KEY.test(key)) {
    throw new Error("storage: a key of 1 to 200 letters, digits or . _ : / - is required")
  }
}

/** The storage calls bound to one app. Throws when there is no session to scope them to. */
export function appStorage(app: string, deps: AppStorageDeps = {}) {
  const device = deps.storage ?? deviceStorage
  const scopeOf = deps.owner ?? sessionScope

  const read = (): { storage: StorageLike; key: string; data: Record<string, string> } => {
    const storage = device()
    const scope = scopeOf()
    if (!storage || !scope) throw new Error("storage: not available here")
    const key = storeKey(app, scope)
    let data: Record<string, string> = {}
    try {
      const parsed = JSON.parse(storage.getItem(key) ?? "{}") as unknown
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        data = Object.fromEntries(
          Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === "string"),
        )
      }
    } catch {
      // A store that does not parse is started again.
    }
    return { storage, key, data }
  }

  const write = (storage: StorageLike, key: string, data: Record<string, string>) => {
    if (Object.keys(data).length === 0) {
      storage.removeItem(key)
      return
    }
    const text = JSON.stringify(data)
    if (text.length > APP_STORAGE_MAX_BYTES) {
      throw new Error(`storage: this app's store is full (${APP_STORAGE_MAX_BYTES / 1024} KB)`)
    }
    storage.setItem(key, text)
  }

  return {
    get: (key: string): string | null => {
      checkKey(key)
      return read().data[key] ?? null
    },
    set: (key: string, value: string): void => {
      checkKey(key)
      if (typeof value !== "string") throw new Error("storage: the value must be a string")
      const { storage, key: at, data } = read()
      write(storage, at, { ...data, [key]: value })
    },
    remove: (key: string): void => {
      checkKey(key)
      const { storage, key: at, data } = read()
      if (!(key in data)) return
      const { [key]: _gone, ...rest } = data
      write(storage, at, rest)
    },
    keys: (): string[] => Object.keys(read().data).sort(),
  }
}

/** Wipe every app's store on this device (sign-out, another server). */
export function clearAppStorage(storage: StorageLike | null = deviceStorage()): void {
  if (!storage) return
  const doomed: string[] = []
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i)
    if (key?.startsWith(APP_STORAGE_PREFIX)) doomed.push(key)
  }
  for (const key of doomed) storage.removeItem(key)
}

onSessionTeardown(() => clearAppStorage())
