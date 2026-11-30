// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Tokens of a call (spec C3 "Tokens", R1-S2, R1-S5, D19).
//
// A LiveKit join token gates only the first connect (LiveKit refreshes a
// connected participant's token itself), so it lives 60 s. Its identity is
// `<userId>:<deviceId>`: one person on two devices is two participants that
// never kick each other. Metadata carries the user id. Members may publish
// microphone, camera and screen share; guests microphone and camera. Nobody
// publishes data or rewrites their own metadata.
//
// The leave token is this server's own: `/leave` is also sent as a
// `navigator.sendBeacon` when the page closes, which carries no Authorization
// header, so the beacon body carries a short-lived token instead. It names the
// org, the user, the call and the identity, is HMAC-signed with a key derived
// from JWT_SECRET, and expires with the call's room token window plus margin.
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto"
import { AccessToken, TrackSource } from "livekit-server-sdk"
import type { LiveKitConfig } from "~/modules/calls/config"

/** A join token admits a first connect for this long. */
export const CALL_TOKEN_TTL_SECONDS = 60

/** A device id as the client sends it: short and plain (it lands in an identity). */
export const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

export function memberIdentity(userId: string, deviceId: string): string {
  return `${userId}:${deviceId}`
}

export function guestIdentity(clientActionId: string): string {
  return `guest:${clientActionId}`
}

export interface CallTokenInput {
  callId: string
  identity: string
  /** The member's user id, null for a guest. */
  userId: string | null
  name?: string
  guest?: boolean
}

/** Mint the 60 s LiveKit join token for one identity in one call's room. */
export async function mintCallToken(config: LiveKitConfig, input: CallTokenInput): Promise<string> {
  const token = new AccessToken(config.apiKey, config.apiSecret, {
    identity: input.identity,
    ttl: CALL_TOKEN_TTL_SECONDS,
    metadata: JSON.stringify({ userId: input.userId }),
    ...(input.name ? { name: input.name } : {}),
  })
  token.addGrant({
    roomJoin: true,
    room: input.callId,
    canSubscribe: true,
    canPublish: true,
    canPublishSources: input.guest
      ? [TrackSource.MICROPHONE, TrackSource.CAMERA]
      : [TrackSource.MICROPHONE, TrackSource.CAMERA, TrackSource.SCREEN_SHARE],
    canPublishData: false,
    canUpdateOwnMetadata: false,
  })
  return token.toJwt()
}

// ---------------------------------------------------------------------------
// The leave token (sendBeacon).
// ---------------------------------------------------------------------------

/** A leave token is good this long after its join: a beacon fires at page close. */
export const LEAVE_TOKEN_TTL_MS = 12 * 60 * 60 * 1000

export interface LeaveClaims {
  orgId: string
  userId: string
  callId: string
  identity: string
  /** Expiry, epoch ms. */
  exp: number
}

function leaveKey(secret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "liaison-calls", "call-leave-token", 32))
}

export function mintLeaveToken(
  secret: string,
  claims: Omit<LeaveClaims, "exp">,
  now: number = Date.now(),
): string {
  const body = Buffer.from(JSON.stringify({ ...claims, exp: now + LEAVE_TOKEN_TTL_MS })).toString(
    "base64url",
  )
  const sig = createHmac("sha256", leaveKey(secret)).update(body).digest("base64url")
  return `${body}.${sig}`
}

/** The claims of a valid, unexpired leave token, else null. */
export function verifyLeaveToken(
  secret: string,
  token: string,
  now: number = Date.now(),
): LeaveClaims | null {
  const dot = token.indexOf(".")
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return null
  const body = token.slice(0, dot)
  const sig = Buffer.from(token.slice(dot + 1), "base64url")
  const want = createHmac("sha256", leaveKey(secret)).update(body).digest()
  if (sig.length !== want.length || !timingSafeEqual(sig, want)) return null
  try {
    const claims = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as Partial<LeaveClaims>
    if (
      typeof claims.orgId !== "string" ||
      typeof claims.userId !== "string" ||
      typeof claims.callId !== "string" ||
      typeof claims.identity !== "string" ||
      typeof claims.exp !== "number" ||
      claims.exp <= now
    )
      return null
    return claims as LeaveClaims
  } catch {
    return null
  }
}
