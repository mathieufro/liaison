// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The frame's fetch / fetchBlob paths: the web's `appOwnRoute` answers every shared
// vector (apps/native/parity/frame-path-vectors.json) exactly as recorded, the same
// vectors the native apps' path normaliser is held to.
import { describe, expect, it } from "vitest"
import vectors from "../../../native/parity/frame-path-vectors.json"
import { appOwnRoute } from "./isolated-app"

describe("frame path vectors", () => {
  it("covers the cases the native normaliser must refuse", () => {
    const paths = vectors.cases.map((c) => c.path)
    expect(paths).toContain("/api/apps/x/../../auth/refresh")
    expect(paths.some((p) => /%2e/i.test(p))).toBe(true)
    expect(paths.some((p) => /%2f/i.test(p))).toBe(true)
    expect(paths.some((p) => p.includes("\\"))).toBe(true)
    expect(paths.some((p) => p.startsWith("https://"))).toBe(true)
  })

  for (const c of vectors.cases) {
    it(`${c.name}: ${JSON.stringify(c.path)}`, () => {
      expect(appOwnRoute(vectors.app, c.path)).toBe(c.own)
    })
  }
})
