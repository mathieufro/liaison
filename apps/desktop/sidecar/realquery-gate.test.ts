// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { realQueryOff, signedIn } from "./realquery-gate"

const signed = () => JSON.stringify({ loggedIn: true })

describe("realquery gate", () => {
  it("LIAISON_REALQUERY=off forces a skip even when signed in", () => {
    expect(realQueryOff({ LIAISON_REALQUERY: "off" })).toBe(true)
    expect(
      signedIn({ env: { LIAISON_REALQUERY: "off" }, platform: "darwin", authStatus: signed }),
    ).toBe(false)
  })
  it("is ready on macOS when signed in", () => {
    expect(signedIn({ env: {}, platform: "darwin", authStatus: signed })).toBe(true)
  })
  it("skips off macOS, when signed out, or when the CLI is missing or unparseable", () => {
    expect(signedIn({ env: {}, platform: "linux", authStatus: signed })).toBe(false)
    expect(
      signedIn({
        env: {},
        platform: "darwin",
        authStatus: () => JSON.stringify({ loggedIn: false }),
      }),
    ).toBe(false)
    expect(
      signedIn({
        env: {},
        platform: "darwin",
        authStatus: () => {
          throw new Error("no claude")
        },
      }),
    ).toBe(false)
    expect(signedIn({ env: {}, platform: "darwin", authStatus: () => "garbage" })).toBe(false)
  })
})
