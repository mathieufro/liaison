// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The kernel client-action target `kernel/call` (D22): declared by the kernel
// (no app manifest) with the one kind `join`, which no app may declare; where
// a call stands for its guest links; how long a link lives.
import { describe, expect, it } from "bun:test"
import { linkDaysFor } from "~/modules/calls/guest"
import {
  callStateForGuests,
  callTargetSha256,
  GUEST_SESSION_GRACE_MS,
  guestSessionOpen,
} from "~/modules/calls/guest-target"
import * as schedule from "~/modules/calls/schedule"
import { declaredTarget } from "~/modules/client-actions/targets"

describe("kernel/call target", () => {
  it("is declared by the kernel with kind join only, minted by any send", () => {
    const t = declaredTarget("00000000-0000-4000-8000-000000000001", "kernel", "call")
    expect(t).toMatchObject({ app: "kernel", type: "call", kinds: ["join"], mintedBy: "any" })
    expect(declaredTarget("00000000-0000-4000-8000-000000000001", "kernel", "thread")).toBeNull()
  })

  it("admits while scheduled or live; ended stops it, the session after 5 min", () => {
    const end = new Date(1_000_000)
    expect(callStateForGuests({ status: "scheduled", endedAt: null })).toBe("scheduled")
    expect(callStateForGuests({ status: "ringing", endedAt: null })).toBe("live")
    expect(callStateForGuests({ status: "active", endedAt: null })).toBe("live")
    for (const status of ["ended", "missed", "declined", "failed"] as const) {
      expect(callStateForGuests({ status, endedAt: end })).toBe("ended")
    }
    expect(guestSessionOpen({ status: "active", endedAt: null }, 5e12)).toBe(true)
    expect(guestSessionOpen({ status: "ended", endedAt: end }, end.getTime() + 1)).toBe(true)
    expect(
      guestSessionOpen({ status: "ended", endedAt: end }, end.getTime() + GUEST_SESSION_GRACE_MS),
    ).toBe(false)
    expect(guestSessionOpen({ status: "failed", endedAt: null }, 0)).toBe(false)
  })

  it("fingerprints the call alone", () => {
    expect(callTargetSha256("a")).toMatch(/^[0-9a-f]{64}$/)
    expect(callTargetSha256("a")).not.toBe(callTargetSha256("b"))
  })

  it("a link lives 7 days, longer only for a meeting further out", () => {
    const now = 0
    expect(linkDaysFor({ scheduledAt: null }, now)).toBe(7)
    expect(linkDaysFor({ scheduledAt: new Date(3 * 86_400_000) }, now)).toBe(7)
    expect(linkDaysFor({ scheduledAt: new Date(10 * 86_400_000) }, now)).toBe(14)
    expect(linkDaysFor({ scheduledAt: new Date(20 * 86_400_000) }, now)).toBe(30)
    expect(linkDaysFor({ scheduledAt: new Date(29 * 86_400_000) }, now)).toBe(30)
  })

  it("m3: no link for a meeting a link cannot reach; never one that dies before the day", () => {
    expect(() => linkDaysFor({ scheduledAt: new Date(29.5 * 86_400_000) }, 0)).toThrow(
      /more than 29 days/,
    )
    expect(() => linkDaysFor({ scheduledAt: new Date(40 * 86_400_000) }, 0)).toThrow()
  })

  it("m1: a meeting's start is read in the calendar's zone, not the server's", () => {
    // 10:00 in Paris in December is 09:00 UTC; in New York, 15:00 UTC.
    expect(schedule.meetingInstant("2026-12-03T10:00:00", "Europe/Paris")?.toISOString()).toBe(
      "2026-12-03T09:00:00.000Z",
    )
    expect(schedule.meetingInstant("2026-12-03T10:00", "America/New_York")?.toISOString()).toBe(
      "2026-12-03T15:00:00.000Z",
    )
    // An instant with its own offset stays that instant.
    expect(
      schedule.meetingInstant("2026-12-03T10:00:00+02:00", "Europe/Paris")?.toISOString(),
    ).toBe("2026-12-03T08:00:00.000Z")
    expect(schedule.meetingInstant("2026-12-03T10:00:00Z", "Europe/Paris")?.toISOString()).toBe(
      "2026-12-03T10:00:00.000Z",
    )
    expect(schedule.meetingInstant("tomorrow", "Europe/Paris")).toBeNull()
  })
})
