// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Per-app storage (host API 1.6): one store per app, person, workspace and
// server on this device, 256 KB each, wiped when the session ends.
import { describe, expect, it } from "vitest"
import {
  APP_STORAGE_MAX_BYTES,
  APP_STORAGE_PREFIX,
  type AppStorageScope,
  appStorage,
  clearAppStorage,
  type StorageLike,
} from "./app-storage"

function memory(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    key: (i) => [...map.keys()][i] ?? null,
    get length() {
      return map.size
    },
  }
}

const alice: AppStorageScope = { server: "https://box.example.com", orgId: "o1", userId: "u1" }

describe("per-app storage", () => {
  it("keeps each app's keys apart, and each person's", () => {
    const device = memory()
    const shipping = appStorage("shipping", { storage: () => device, owner: () => alice })
    const other = appStorage("invoicing", { storage: () => device, owner: () => alice })
    const bob = appStorage("shipping", {
      storage: () => device,
      owner: () => ({ ...alice, userId: "u2" }),
    })
    shipping.set("prep:filter", "open")
    expect(shipping.get("prep:filter")).toBe("open")
    expect(other.get("prep:filter")).toBeNull()
    expect(bob.get("prep:filter")).toBeNull()
    expect(shipping.keys()).toEqual(["prep:filter"])
    shipping.remove("prep:filter")
    expect(shipping.keys()).toEqual([])
    expect(device.map.size).toBe(0)
  })

  it("refuses a write past 256 KB and keeps the store as it was", () => {
    const device = memory()
    const store = appStorage("shipping", { storage: () => device, owner: () => alice })
    store.set("a", "kept")
    expect(() => store.set("b", "x".repeat(APP_STORAGE_MAX_BYTES))).toThrow(/full/)
    expect(store.keys()).toEqual(["a"])
  })

  it("refuses a bad key, a non-string value and a call with no session", () => {
    const device = memory()
    const store = appStorage("shipping", { storage: () => device, owner: () => alice })
    expect(() => store.set("", "v")).toThrow(/key/)
    expect(() => store.set("a b", "v")).toThrow(/key/)
    expect(() => store.set("k", 1 as unknown as string)).toThrow(/string/)
    const signedOut = appStorage("shipping", { storage: () => device, owner: () => null })
    expect(() => signedOut.get("k")).toThrow(/not available/)
  })

  it("is wiped, every app's, when the session ends; other keys stay", () => {
    const device = memory()
    device.setItem("liaison.theme", "dark")
    appStorage("shipping", { storage: () => device, owner: () => alice }).set("k", "v")
    appStorage("ads", { storage: () => device, owner: () => alice }).set("k", "v")
    clearAppStorage(device)
    expect([...device.map.keys()]).toEqual(["liaison.theme"])
    expect([...device.map.keys()].some((k) => k.startsWith(APP_STORAGE_PREFIX))).toBe(false)
  })
})
