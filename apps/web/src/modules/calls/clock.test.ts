// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "vitest"
import { clockOffset } from "./clock"

describe("clockOffset", () => {
  it("is serverNowMs plus half the round trip, less the local time at receipt", () => {
    // Server 7 s ahead; 200 ms round trip; the server read its clock mid-way.
    expect(clockOffset({ sentAt: 1_000, receivedAt: 1_200, serverNowMs: 8_100 })).toBe(7_000)
  })
  it("a server behind this clock gives a negative offset", () => {
    expect(clockOffset({ sentAt: 10_000, receivedAt: 10_040, serverNowMs: 7_020 })).toBe(-3_000)
  })
})
