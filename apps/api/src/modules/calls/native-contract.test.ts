// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The member routes of the calls module are all in the native contract: the
// phone apps share one call engine with the web, including the call panel's
// guest list (invite by name or address, list, withdraw). The guests' own
// routes (/api/public/calls) stay out: guests join from a browser only.
import { describe, expect, test } from "bun:test"
import { declaredStatuses, nativeRouteContract, nativeRouteContracts } from "~/lib/native-contract"
import { guestInviteSchema } from "~/modules/calls/native-contract"

describe("calls native contract", () => {
  test("registers the call panel's guest routes", () => {
    const invite = nativeRouteContract("POST", "/api/calls/:id/guests")
    expect(invite?.operationId).toBe("inviteCallGuest")
    expect(invite?.auth).toBe("bearer")
    expect(invite && declaredStatuses(invite)).toEqual([201, 200])
    expect(invite?.requestBody).toBe(guestInviteSchema)

    const list = nativeRouteContract("GET", "/api/calls/:id/guests")
    expect(list?.operationId).toBe("listCallGuests")
    expect(list?.auth).toBe("bearer")

    const withdraw = nativeRouteContract("DELETE", "/api/calls/:id/guests/:linkId")
    expect(withdraw?.operationId).toBe("withdrawCallGuest")
    expect(withdraw?.auth).toBe("bearer")
  })

  test("the guest list answer carries the panel's states", () => {
    const list = nativeRouteContract("GET", "/api/calls/:id/guests")
    const row = {
      id: "6f1d2c1e-6f3a-4c5e-9b0a-1a2b3c4d5e6f",
      name: "Ada",
      email: "a***@example.com",
      state: "in_call",
    }
    expect(list?.response?.safeParse([row]).success).toBe(true)
    expect(list?.response?.safeParse([{ ...row, state: "gone" }]).success).toBe(false)
  })

  test("an invite takes an address or a contact name, and an optional display name", () => {
    expect(guestInviteSchema.safeParse({ query: "ada@example.com" }).success).toBe(true)
    expect(guestInviteSchema.safeParse({ query: "Ada", name: "Ada L." }).success).toBe(true)
    expect(guestInviteSchema.safeParse({ query: "  " }).success).toBe(false)
  })

  test("no guest-only public route is in the contract", () => {
    const publicCalls = nativeRouteContracts().filter((r) => r.path.startsWith("/api/public/calls"))
    expect(publicCalls).toEqual([])
  })
})
