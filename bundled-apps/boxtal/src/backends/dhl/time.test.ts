// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL's planned shipping time: the sender's local time with its EU offset (winter and summer),
// now + 15 minutes, the next business day at the close time past the cutoff or on a weekend,
// never at or before now, and no value for a sender country without a time-zone rule.
import { describe, expect, it } from "bun:test"
import {
  hasTimeZoneRule,
  PLANNED_FORMAT_WITH_SPACE,
  plannedShippingDateAndTime,
  plannedToUtcMs,
} from "./time"

const sp = PLANNED_FORMAT_WITH_SPACE ? " " : ""

describe("plannedShippingDateAndTime", () => {
  it("FR in winter: GMT+01:00, now + 15 minutes", () => {
    const now = Date.UTC(2026, 11, 16, 9, 0, 0) // Wed 10:00 Paris
    expect(plannedShippingDateAndTime(now, "FR")).toBe(`2026-12-16T10:15:00${sp}GMT+01:00`)
  })

  it("FR in summer: GMT+02:00", () => {
    const now = Date.UTC(2026, 6, 15, 8, 0, 0) // Wed 10:00 Paris
    expect(plannedShippingDateAndTime(now, "FR")).toBe(`2026-07-15T10:15:00${sp}GMT+02:00`)
  })

  it("GB is GMT+00:00 in winter, FI GMT+02:00", () => {
    const now = Date.UTC(2026, 11, 16, 9, 0, 0)
    expect(plannedShippingDateAndTime(now, "GB")).toBe(`2026-12-16T09:15:00${sp}GMT+00:00`)
    expect(plannedShippingDateAndTime(now, "FI")).toBe(`2026-12-16T11:15:00${sp}GMT+02:00`)
  })

  it("after the cutoff on a Friday -> Monday at the close time", () => {
    const now = Date.UTC(2026, 11, 18, 16, 30, 0) // Fri 17:30 Paris
    const planned = plannedShippingDateAndTime(now, "FR", { cutoff: "2026-12-18T17:00:00" })
    expect(planned).toBe(`2026-12-21T18:00:00${sp}GMT+01:00`)
  })

  it("a weekend moves to Monday at the org's close time", () => {
    const now = Date.UTC(2026, 11, 19, 9, 0, 0) // Sat
    expect(plannedShippingDateAndTime(now, "FR", { closeTime: "16:30" })).toBe(
      `2026-12-21T16:30:00${sp}GMT+01:00`,
    )
  })

  it("is never at or before now, and at most 10 days ahead", () => {
    for (let h = 0; h < 24 * 7; h += 5) {
      const now = Date.UTC(2026, 2, 25, 0, 7, 0) + h * 3_600_000
      for (const c of ["FR", "GB", "GR"]) {
        const planned = plannedShippingDateAndTime(now, c, { cutoff: "17:00" })
        const at = plannedToUtcMs(planned ?? "")
        expect(at).not.toBeNull()
        expect(at ?? 0).toBeGreaterThan(now)
        expect((at ?? 0) - now).toBeLessThanOrEqual(10 * 86_400_000)
        expect((planned ?? "").length).toBeLessThanOrEqual(29)
      }
    }
  })

  it("a sender country without a rule gives null", () => {
    expect(plannedShippingDateAndTime(Date.UTC(2026, 11, 16), "US")).toBeNull()
    expect(hasTimeZoneRule("US")).toBe(false)
    expect(hasTimeZoneRule("fr")).toBe(true)
  })

  // P4 T12 (GAP-P3-TZ): a return's sender is the customer abroad. Without a rule for that country
  // the return plans the next business day at 12:00 GMT+00:00 (DHL reads it as the customer's
  // hand-over day; UNVERIFIED against the sandbox until T18). An outbound sender keeps null.
  it("a return from a country without a rule: next business day 12:00 GMT+00:00", () => {
    // Wednesday 16 Dec 2026, 22:00 UTC -> Thursday.
    expect(
      plannedShippingDateAndTime(Date.UTC(2026, 11, 16, 22, 0), "US", { isReturn: true }),
    ).toBe("2026-12-17T12:00:00 GMT+00:00")
    // Friday 18 Dec -> Monday 21 Dec.
    expect(plannedShippingDateAndTime(Date.UTC(2026, 11, 18, 9, 0), "BR", { isReturn: true })).toBe(
      "2026-12-21T12:00:00 GMT+00:00",
    )
    expect(plannedShippingDateAndTime(Date.UTC(2026, 11, 16, 22, 0), "US")).toBeNull()
  })

  it("a return from a country with a rule plans as before", () => {
    const now = Date.UTC(2026, 11, 16, 9, 0)
    expect(plannedShippingDateAndTime(now, "FR", { isReturn: true })).toBe(
      plannedShippingDateAndTime(now, "FR"),
    )
  })
})
