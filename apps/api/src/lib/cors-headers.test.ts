// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native marker must never be a header a cross-origin page may send: that
// is half of why a browser cannot reach native mode (lib/response.ts).
import { describe, expect, it } from "bun:test"
import { CORS_ALLOW_HEADERS } from "~/lib/cors-headers"
import { NATIVE_MODE_HEADER } from "~/lib/response"

describe("CORS allowHeaders", () => {
  it("never lists the native marker", () => {
    expect(NATIVE_MODE_HEADER).toBe("X-Liaison-Native")
    const lower = CORS_ALLOW_HEADERS.map((h) => h.toLowerCase())
    expect(lower).not.toContain(NATIVE_MODE_HEADER.toLowerCase())
    expect(lower.some((h) => h.includes("native"))).toBe(false)
  })

  it("is the list the web and the wrapped shells have always been allowed", () => {
    expect([...CORS_ALLOW_HEADERS]).toEqual([
      "Content-Type",
      "Authorization",
      "X-Liaison-Refresh",
      "X-Node-Credential",
      "X-Liaison-Node-Protocol",
      "X-Liaison-Client",
    ])
  })
})
