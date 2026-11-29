// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, test } from "bun:test"
import { Hono } from "hono"
import { nativeHeaders, nativeRequest } from "~/tests/helpers/native-request"

describe("nativeRequest", () => {
  test("sends the native marker, the client and a bearer, and no browser signal", async () => {
    const app = new Hono().get("/echo", (c) => c.json(Object.fromEntries(c.req.raw.headers)))
    const res = await nativeRequest(app, "/echo", { token: "at", client: "android/2.1.0" })
    const seen = (await res.json()) as Record<string, string>
    expect(seen["x-liaison-native"]).toBe("1")
    expect(seen["x-liaison-client"]).toBe("android/2.1.0")
    expect(seen.authorization).toBe("Bearer at")
    expect(seen["x-request-id"]).toMatch(/^[A-Za-z0-9-]{8,64}$/)
    for (const h of ["origin", "cookie", "sec-fetch-site", "sec-fetch-mode"]) {
      expect(seen[h]).toBeUndefined()
    }
  })

  test("sends a JSON body with its content type", async () => {
    const app = new Hono().post("/echo", async (c) =>
      c.json({ type: c.req.header("content-type"), body: await c.req.json() }),
    )
    const res = await nativeRequest(app, "/echo", { method: "POST", json: { a: 1 } })
    expect(await res.json()).toEqual({ type: "application/json", body: { a: 1 } })
  })

  test("refuses to add a browser signal", () => {
    expect(() => nativeHeaders({ headers: { Origin: "https://x.example" } })).toThrow(/Origin/)
  })
})
