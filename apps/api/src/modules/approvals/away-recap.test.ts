// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { awayRecapOccurredAt } from "./away-recap"

describe("away recap: when it happens", () => {
  it("is the start of the first day back in the person's zone, never inside the absence", () => {
    // An absence ending on 20 December, read by a Paris person: the recap is of the 21st, 00:00 Paris.
    expect(awayRecapOccurredAt("2026-12-20", "Europe/Paris")).toBe("2026-12-20T23:00:00.000Z")
    // Summer time, and the end of a month.
    expect(awayRecapOccurredAt("2027-06-30", "Europe/Paris")).toBe("2027-06-30T22:00:00.000Z")
    expect(awayRecapOccurredAt("2026-12-31", "America/New_York")).toBe("2027-01-01T05:00:00.000Z")
  })
  it("is UTC midnight of the day back for a person with no zone", () => {
    expect(awayRecapOccurredAt("2026-12-20", null)).toBe("2026-12-21T00:00:00.000Z")
  })
})
