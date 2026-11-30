// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The call guest's room-bound session (D22, S15, S30): signed, bound to one
// call and one join link, refused for any other call, when tampered with or
// past its ceiling.
import { describe, expect, it } from "bun:test"
import {
  GUEST_SESSION_TTL_MS,
  guestCookiePath,
  mintGuestSession,
  readGuestSession,
  verifyGuestSession,
} from "~/modules/calls/guest-session"

const SECRET = "test-secret-for-guest-sessions-0123456789"
const CALL = "11111111-1111-4111-8111-111111111111"
const OTHER = "22222222-2222-4222-8222-222222222222"
const claims = { orgId: "o-1", callId: CALL, actionId: "a-1" }

describe("guest session", () => {
  it("round-trips for its own call", () => {
    const t = mintGuestSession(SECRET, claims, 1_000)
    expect(verifyGuestSession(SECRET, t, CALL, 2_000)).toEqual({
      ...claims,
      exp: 1_000 + GUEST_SESSION_TTL_MS,
    })
  })

  it("opens no other call (S30: a guest session for another room)", () => {
    const t = mintGuestSession(SECRET, claims, 1_000)
    expect(verifyGuestSession(SECRET, t, OTHER, 2_000)).toBeNull()
  })

  it("refuses a tampered body, another key, no cookie and an expired session", () => {
    const t = mintGuestSession(SECRET, claims, 1_000)
    const [body, sig] = t.split(".")
    const forged = Buffer.from(JSON.stringify({ ...claims, callId: OTHER, exp: 9e15 })).toString(
      "base64url",
    )
    expect(verifyGuestSession(SECRET, `${forged}.${sig}`, OTHER, 2_000)).toBeNull()
    expect(verifyGuestSession(`${SECRET}x`, t, CALL, 2_000)).toBeNull()
    expect(verifyGuestSession(SECRET, undefined, CALL, 2_000)).toBeNull()
    expect(verifyGuestSession(SECRET, `${body}`, CALL, 2_000)).toBeNull()
    expect(verifyGuestSession(SECRET, t, CALL, 1_000 + GUEST_SESSION_TTL_MS)).toBeNull()
  })

  it("m4/m5: a good session names its own call (so another call's route can say 403), on its own path", () => {
    const t = mintGuestSession(SECRET, claims, 1_000)
    expect(readGuestSession(SECRET, t, 2_000)?.callId).toBe(CALL)
    expect(readGuestSession(`${SECRET}x`, t, 2_000)).toBeNull()
    expect(guestCookiePath(CALL)).toBe(`/api/public/calls/${CALL}`)
  })

  it("is not a leave token (another derived key)", async () => {
    const { mintLeaveToken, verifyLeaveToken } = await import("~/modules/calls/tokens")
    const leave = mintLeaveToken(SECRET, { orgId: "o-1", userId: "u", callId: CALL, identity: "x" })
    expect(verifyGuestSession(SECRET, leave, CALL)).toBeNull()
    expect(verifyLeaveToken(SECRET, mintGuestSession(SECRET, claims))).toBeNull()
  })
})
