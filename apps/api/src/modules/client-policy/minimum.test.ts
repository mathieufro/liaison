// SPDX-License-Identifier: FSL-1.1-ALv2
//
// S10: a native app below this server's minimum gets 426 with the update
// shape, on every /api route but the few an outdated app still needs; nobody
// else (web, Capacitor, Tauri, a forged header without native mode) ever does.
// The app-level mount (before auth) is pinned in client-minimum-routes.test.ts.
import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { Hono } from "hono"
import type { AppEnv } from "~/app-env"
import { env } from "~/lib/env"
import { NATIVE_MODE_HEADER } from "~/lib/response"
import {
  CLIENT_UPDATE_REQUIRED,
  clientMinimumMiddleware,
  isBelowMinimum,
  isUpdateExempt,
  parseNativeClient,
} from "~/modules/client-policy/minimum"

describe("parseNativeClient", () => {
  it("reads ios/android semver and nothing else", () => {
    expect(parseNativeClient("ios/2.1.0")).toEqual({ platform: "ios", version: [2, 1, 0] })
    expect(parseNativeClient("android/2.0.13")).toEqual({
      platform: "android",
      version: [2, 0, 13],
    })
    for (const v of [undefined, "desktop/0.1.40", "ios/2.1", "ios/v2.1.0", "ios/2.1.0-beta", ""]) {
      expect(parseNativeClient(v)).toBeNull()
    }
  })
})

describe("isBelowMinimum", () => {
  it("compares numerically, per part", () => {
    expect(isBelowMinimum([2, 0, 9], "2.0.10")).toBe(true)
    expect(isBelowMinimum([2, 0, 10], "2.0.10")).toBe(false)
    expect(isBelowMinimum([2, 1, 0], "2.0.10")).toBe(false)
    expect(isBelowMinimum([1, 9, 99], "2.0.0")).toBe(true)
  })
  it("0.0.0 sets no minimum, and an unreadable one refuses nothing", () => {
    expect(isBelowMinimum([0, 0, 1], "0.0.0")).toBe(false)
    expect(isBelowMinimum([0, 0, 0], "0.0.0")).toBe(false)
    expect(isBelowMinimum([0, 0, 1], "garbage")).toBe(false)
  })
})

describe("isUpdateExempt", () => {
  it("exempts exactly the calls an outdated app still makes", () => {
    expect(isUpdateExempt("GET", "/api/client-policy")).toBe(true)
    expect(isUpdateExempt("GET", "/api/shell/info")).toBe(true)
    expect(isUpdateExempt("GET", "/api/health")).toBe(true)
    expect(isUpdateExempt("POST", "/api/auth/logout")).toBe(true)
    expect(isUpdateExempt("DELETE", "/api/push/tokens")).toBe(true)
    expect(isUpdateExempt("POST", "/api/push/unregister")).toBe(true)
    expect(isUpdateExempt("POST", "/api/notifications/receipts")).toBe(true)
  })
  it("refuses the rest, the WebSocket ticket and push registration included", () => {
    expect(isUpdateExempt("GET", "/api/threads")).toBe(false)
    expect(isUpdateExempt("POST", "/api/auth/ws-ticket")).toBe(false)
    expect(isUpdateExempt("POST", "/api/push/tokens")).toBe(false)
    expect(isUpdateExempt("POST", "/api/auth/refresh")).toBe(false)
    expect(isUpdateExempt("GET", "/api/client-policy/x")).toBe(false)
  })
})

describe("clientMinimumMiddleware", () => {
  const saved = { ios: env.LIAISON_MIN_CLIENT_IOS, android: env.LIAISON_MIN_CLIENT_ANDROID }
  beforeEach(() => {
    env.LIAISON_MIN_CLIENT_IOS = "2.3.0"
    env.LIAISON_MIN_CLIENT_ANDROID = "2.1.0"
  })
  afterEach(() => {
    env.LIAISON_MIN_CLIENT_IOS = saved.ios
    env.LIAISON_MIN_CLIENT_ANDROID = saved.android
  })

  // The middleware ahead of a stand-in for the auth chain: a request that
  // passes gets 401 here, like an expired token would on the real app.
  const app = new Hono<AppEnv>()
  app.use("/api/*", clientMinimumMiddleware)
  app.all("/api/*", (c) => c.json({ error: { message: "Unauthorized" } }, 401))

  const native = (client: string, extra: Record<string, string> = {}) => ({
    [NATIVE_MODE_HEADER]: "1",
    "X-Liaison-Client": client,
    ...extra,
  })

  it("answers a below-minimum native app 426 with the update shape, before auth", async () => {
    const res = await app.request("/api/threads", { headers: native("ios/2.2.9") })
    expect(res.status).toBe(426)
    expect(await res.json()).toEqual({
      error: {
        code: CLIENT_UPDATE_REQUIRED,
        message: expect.any(String),
        minimum: "2.3.0",
      },
    })
    const android = await app.request("/api/threads", { headers: native("android/2.0.5") })
    expect(android.status).toBe(426)
    expect(((await android.json()) as { error: { minimum: string } }).error.minimum).toBe("2.1.0")
  })

  it("lets an app at or above the minimum through", async () => {
    expect((await app.request("/api/threads", { headers: native("ios/2.3.0") })).status).toBe(401)
    expect((await app.request("/api/threads", { headers: native("ios/3.0.0") })).status).toBe(401)
  })

  it("never refuses client-policy, logout, push DELETE, unregister or receipts", async () => {
    const h = native("ios/2.0.0")
    expect((await app.request("/api/client-policy", { headers: h })).status).toBe(401)
    for (const [method, path] of [
      ["POST", "/api/auth/logout"],
      ["DELETE", "/api/push/tokens"],
      ["POST", "/api/push/unregister"],
      ["POST", "/api/notifications/receipts"],
    ] as const) {
      expect((await app.request(path, { method, headers: h })).status).toBe(401)
    }
    expect((await app.request("/api/auth/ws-ticket", { method: "POST", headers: h })).status).toBe(
      426,
    )
  })

  it("never refuses a request outside native mode: web, Capacitor, a marker with a browser signal", async () => {
    // The wrapped Capacitor app: its own origin, an old 1.0.x version.
    const capacitor = await app.request("/api/threads", {
      headers: { Origin: "capacitor://localhost", "X-Liaison-Client": "ios/1.0.1" },
    })
    expect(capacitor.status).toBe(401)
    // A browser forging the version header, with or without the marker.
    const web = await app.request("/api/threads", {
      headers: { "X-Liaison-Client": "ios/0.0.1", "Sec-Fetch-Site": "same-origin" },
    })
    expect(web.status).toBe(401)
    const forged = await app.request("/api/threads", {
      headers: native("ios/0.0.1", { Origin: "https://liaison.example.com" }),
    })
    expect(forged.status).toBe(401)
    // Native mode with no version, or a desktop one: nothing to compare.
    expect(
      (await app.request("/api/threads", { headers: { [NATIVE_MODE_HEADER]: "1" } })).status,
    ).toBe(401)
    expect((await app.request("/api/threads", { headers: native("desktop/0.0.1") })).status).toBe(
      401,
    )
  })

  it("the shipped defaults refuse no native build (0.0.0 Android, 1.0.34 iOS under 2.x)", async () => {
    env.LIAISON_MIN_CLIENT_IOS = saved.ios
    env.LIAISON_MIN_CLIENT_ANDROID = saved.android
    expect((await app.request("/api/threads", { headers: native("ios/2.0.0") })).status).toBe(401)
    expect((await app.request("/api/threads", { headers: native("android/0.0.1") })).status).toBe(
      401,
    )
  })
})
