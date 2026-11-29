// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Hono } from "hono"
import { parseOriginAllowlist } from "~/lib/app-origins"
import { env } from "~/lib/env"
import {
  deliveryWithNativeMode,
  getRefreshTokenFromCookie,
  getRefreshTokenFromHeader,
  isNativeMode,
  NATIVE_MODE_HEADER,
  nativeModeFor,
  refreshCookieSpec,
  refreshTokenDelivery,
  requestRefreshTokenDelivery,
} from "~/lib/response"

const appOriginsFromEnv = () => parseOriginAllowlist(env.LIAISON_APP_ORIGINS)

describe("getRefreshTokenFromCookie", () => {
  test("rejects cookie header exceeding 4096 bytes", () => {
    const cookie = `liaison_rt=${"a".repeat(5000)}`
    expect(getRefreshTokenFromCookie(cookie)).toBeUndefined()
  })

  test("extracts token from valid cookie", () => {
    const cookie = "liaison_rt=mytoken123"
    expect(getRefreshTokenFromCookie(cookie)).toBe("mytoken123")
  })

  test("returns undefined for missing cookie", () => {
    expect(getRefreshTokenFromCookie(undefined)).toBeUndefined()
  })

  // A sibling subdomain can plant a plain cookie (Domain=parent) but never a
  // __Host- one, so production reads only the __Host- name.
  test("production uses a __Host- cookie and never reads a planted plain one", () => {
    const prod = refreshCookieSpec(true)
    expect(prod).toEqual({ name: "__Host-liaison_rt", path: "/" })
    expect(getRefreshTokenFromCookie("liaison_rt=planted", prod.name)).toBeUndefined()
    expect(getRefreshTokenFromCookie("liaison_rt=planted; __Host-liaison_rt=real", prod.name)).toBe(
      "real",
    )
    expect(getRefreshTokenFromCookie("x__Host-liaison_rt=nope", prod.name)).toBeUndefined()
  })
})

// A wrapped shell's page is served from capacitor://localhost or
// tauri://localhost, so EVERY call it makes to the server is cross site and a
// SameSite=Strict cookie is never attached. The refresh token therefore
// travels in the body for those origins, and nowhere else.
describe("refreshTokenDelivery", () => {
  const appOrigins = ["capacitor://localhost", "tauri://localhost"]

  test("an app origin gets the token in the body and no cookie", () => {
    expect(refreshTokenDelivery("capacitor://localhost", appOrigins, false)).toEqual({
      cookie: false,
      body: true,
    })
    expect(refreshTokenDelivery("tauri://localhost", appOrigins, false)).toEqual({
      cookie: false,
      body: true,
    })
  })

  test("a browser origin gets the cookie and no body token", () => {
    expect(refreshTokenDelivery("https://app.example.com", appOrigins, false)).toEqual({
      cookie: true,
      body: false,
    })
  })

  test("a missing origin is a browser, never an app", () => {
    expect(refreshTokenDelivery(undefined, appOrigins, false)).toEqual({
      cookie: true,
      body: false,
    })
  })

  test("a lookalike origin is not an app origin", () => {
    expect(refreshTokenDelivery("capacitor://localhost.evil.com", appOrigins, false)).toEqual({
      cookie: true,
      body: false,
    })
  })

  test("the non-browser escape hatch still adds the body token for browsers", () => {
    expect(refreshTokenDelivery("https://app.example.com", appOrigins, true)).toEqual({
      cookie: true,
      body: true,
    })
  })
})

describe("getRefreshTokenFromHeader", () => {
  test("reads the header value", () => {
    expect(getRefreshTokenFromHeader("  mytoken123 ")).toBe("mytoken123")
  })

  test("refuses an absent, empty or oversized value", () => {
    expect(getRefreshTokenFromHeader(undefined)).toBeUndefined()
    expect(getRefreshTokenFromHeader("   ")).toBeUndefined()
    expect(getRefreshTokenFromHeader("a".repeat(600))).toBeUndefined()
  })
})

// NATIVE MODE: a delivery decision, never an authorization one. The marker
// counts only with no browser signal at all; with any, the request is a
// browser's and may never see a refresh token in the body.
describe("nativeModeFor", () => {
  const native = {
    marker: "1",
    origin: undefined,
    secFetchSite: undefined,
    secFetchMode: undefined,
    cookie: undefined,
  }

  test("the marker with no browser signal is native mode", () => {
    expect(nativeModeFor(native)).toBe("native")
    expect(nativeModeFor({ ...native, cookie: "other=1" })).toBe("native")
  })

  test("no marker is no native mode, whatever else", () => {
    expect(nativeModeFor({ ...native, marker: undefined })).toBe("absent")
  })

  test("the marker with an Origin (same origin, cross origin, empty, null) is refused", () => {
    for (const origin of ["https://liaison.example.com", "https://evil.example", "", "null"]) {
      expect(nativeModeFor({ ...native, origin })).toBe("refused")
    }
    expect(nativeModeFor({ ...native, origin: "capacitor://localhost" })).toBe("refused")
  })

  test("the marker with a Sec-Fetch header is refused", () => {
    expect(nativeModeFor({ ...native, secFetchSite: "same-origin" })).toBe("refused")
    expect(nativeModeFor({ ...native, secFetchSite: "none" })).toBe("refused")
    expect(nativeModeFor({ ...native, secFetchMode: "cors" })).toBe("refused")
  })

  test("the marker with a refresh cookie (either name) is refused", () => {
    expect(nativeModeFor({ ...native, cookie: "liaison_rt=abc" })).toBe("refused")
    expect(nativeModeFor({ ...native, cookie: "a=1; __Host-liaison_rt=abc" })).toBe("refused")
  })

  test("a marker that is not exactly 1 is refused, never native", () => {
    expect(nativeModeFor({ ...native, marker: "true" })).toBe("refused")
    expect(nativeModeFor({ ...native, marker: "0" })).toBe("refused")
  })
})

// The decision on a live request, through a bare Hono app: the headers a test
// sends are the headers the function reads.
describe("requestRefreshTokenDelivery with native mode", () => {
  const probe = new Hono().post("/probe", (c) =>
    c.json({ delivery: requestRefreshTokenDelivery(c), native: isNativeMode(c) }),
  )
  async function decide(headers: Record<string, string>) {
    const res = await probe.request("/probe", { method: "POST", headers })
    return (await res.json()) as { delivery: { cookie: boolean; body: boolean }; native: boolean }
  }
  const flag = env as { EXPOSE_REFRESH_TOKEN_IN_BODY: boolean }
  let saved = false
  beforeEach(() => {
    saved = flag.EXPOSE_REFRESH_TOKEN_IN_BODY
  })
  afterEach(() => {
    flag.EXPOSE_REFRESH_TOKEN_IN_BODY = saved
  })

  test("native mode: the body, never a cookie", async () => {
    flag.EXPOSE_REFRESH_TOKEN_IN_BODY = false
    expect(await decide({ [NATIVE_MODE_HEADER]: "1" })).toEqual({
      delivery: { cookie: false, body: true },
      native: true,
    })
  })

  test("marker + Origin (same origin): no body token, even under the escape hatch", async () => {
    flag.EXPOSE_REFRESH_TOKEN_IN_BODY = true
    const out = await decide({ [NATIVE_MODE_HEADER]: "1", Origin: "http://localhost" })
    expect(out.native).toBe(false)
    expect(out.delivery.body).toBe(false)
  })

  test("marker + Sec-Fetch-Site, or + refresh cookie: no body token", async () => {
    flag.EXPOSE_REFRESH_TOKEN_IN_BODY = true
    const extras: Record<string, string>[] = [
      { "Sec-Fetch-Site": "same-origin" },
      { Cookie: "liaison_rt=x" },
    ]
    for (const extra of extras) {
      const out = await decide({ [NATIVE_MODE_HEADER]: "1", ...extra })
      expect(out.native).toBe(false)
      expect(out.delivery.body).toBe(false)
    }
  })

  test("marker + an app origin: refused too, so never the shells' body path", async () => {
    flag.EXPOSE_REFRESH_TOKEN_IN_BODY = false
    const out = await decide({ [NATIVE_MODE_HEADER]: "1", Origin: "capacitor://localhost" })
    expect(out.delivery.body).toBe(false)
  })

  test("no marker: the web and the shells are answered exactly as before", async () => {
    flag.EXPOSE_REFRESH_TOKEN_IN_BODY = false
    expect((await decide({ Origin: "capacitor://localhost" })).delivery).toEqual(
      refreshTokenDelivery("capacitor://localhost", appOriginsFromEnv(), false),
    )
    expect((await decide({ Origin: "http://localhost:5173" })).delivery).toEqual({
      cookie: true,
      body: false,
    })
    expect((await decide({})).delivery).toEqual({ cookie: true, body: false })
  })

  test("deliveryWithNativeMode keeps a route's own rule when there is no marker", async () => {
    const route = new Hono().post("/r", (c) =>
      c.json(deliveryWithNativeMode(c, () => ({ cookie: true, body: false }))),
    )
    const plain = await route.request("/r", { method: "POST" })
    expect(await plain.json()).toEqual({ cookie: true, body: false })
    const nat = await route.request("/r", {
      method: "POST",
      headers: { [NATIVE_MODE_HEADER]: "1" },
    })
    expect(await nat.json()).toEqual({ cookie: false, body: true })
  })
})
