// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Call tokens (spec C3 "Tokens", D19): identity <userId>:<deviceId>, 60 s,
// microphone + camera + screen share for members (no screen share for
// guests), no data channel, no self-edited metadata. And the sendBeacon leave
// token: signed, bound to one identity, expiring.
import { describe, expect, it } from "bun:test"
import { TokenVerifier } from "livekit-server-sdk"
import {
  CALL_TOKEN_TTL_SECONDS,
  guestIdentity,
  LEAVE_TOKEN_TTL_MS,
  memberIdentity,
  mintCallToken,
  mintLeaveToken,
  verifyLeaveToken,
} from "~/modules/calls/tokens"

const config = {
  apiUrl: "http://127.0.0.1:7880",
  publicUrl: "wss://rtc.example.test",
  apiKey: "APIkey123",
  apiSecret: "a-secret-that-is-long-enough-for-hs256-0123456789",
}

describe("call tokens", () => {
  it("a member's token: identity user:device, 60 s, the room, mic/camera/screen, no data, metadata carries the user", async () => {
    const jwt = await mintCallToken(config, {
      callId: "call-1",
      identity: memberIdentity("u1", "dev-a"),
      userId: "u1",
      name: "Ana",
    })
    const claims = await new TokenVerifier(config.apiKey, config.apiSecret).verify(jwt)
    expect(claims.sub).toBe("u1:dev-a")
    expect(JSON.parse(claims.metadata ?? "{}")).toEqual({ userId: "u1" })
    expect((claims.exp ?? 0) - (claims.nbf ?? 0)).toBe(CALL_TOKEN_TTL_SECONDS)
    expect(CALL_TOKEN_TTL_SECONDS).toBe(60)
    expect(claims.video).toMatchObject({
      roomJoin: true,
      room: "call-1",
      canSubscribe: true,
      canPublish: true,
      canPublishData: false,
      canUpdateOwnMetadata: false,
    })
    expect(claims.video?.canPublishSources?.map(String)).toEqual([
      "microphone",
      "camera",
      "screen_share",
    ])
  })

  it("a guest's token publishes no screen share", async () => {
    const jwt = await mintCallToken(config, {
      callId: "call-1",
      identity: guestIdentity("ca-1"),
      userId: null,
      guest: true,
    })
    const claims = await new TokenVerifier(config.apiKey, config.apiSecret).verify(jwt)
    expect(claims.sub).toBe("guest:ca-1")
    expect(claims.video?.canPublishSources?.map(String)).toEqual(["microphone", "camera"])
  })

  it("two devices of one person are two identities", () => {
    expect(memberIdentity("u1", "a")).not.toBe(memberIdentity("u1", "b"))
  })
})

describe("leave token", () => {
  const secret = "x".repeat(40)
  const claims = { orgId: "o", userId: "u", callId: "c", identity: "u:d" }

  it("round-trips its claims", () => {
    const token = mintLeaveToken(secret, claims, 1_000)
    expect(verifyLeaveToken(secret, token, 2_000)).toEqual({
      ...claims,
      exp: 1_000 + LEAVE_TOKEN_TTL_MS,
    })
  })

  it("is refused tampered, under another secret, or expired", () => {
    const token = mintLeaveToken(secret, claims, 1_000)
    const [body, sig] = token.split(".")
    const forged = Buffer.from(
      JSON.stringify({ ...claims, identity: "someone:else", exp: 1_000 + LEAVE_TOKEN_TTL_MS }),
    ).toString("base64url")
    expect(verifyLeaveToken(secret, `${forged}.${sig}`, 2_000)).toBeNull()
    expect(verifyLeaveToken(secret, `${body}.${sig}x`, 2_000)).toBeNull()
    expect(verifyLeaveToken("y".repeat(40), token, 2_000)).toBeNull()
    expect(verifyLeaveToken(secret, token, 1_000 + LEAVE_TOKEN_TTL_MS + 1)).toBeNull()
    expect(verifyLeaveToken(secret, "garbage", 2_000)).toBeNull()
  })
})
