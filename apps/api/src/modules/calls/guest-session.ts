// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A call guest's session (D22): after the emailed code, the guest's browser
// holds a cookie naming one org, one call and one join link, HMAC-signed with
// a key derived from JWT_SECRET (as the leave token, tokens.ts). It opens
// exactly three routes of exactly that call: /join, /leave and /chunks under
// /api/public/calls/:id (guest-routes.ts). It is no member session: no other
// route reads it, and the cookie's path keeps the browser from sending it
// anywhere else.
//
// The signed expiry is a ceiling only: every use also re-reads the link (not
// withdrawn) and the call (live, scheduled, or ended less than 5 minutes ago,
// guest-target.ts), so the session dies with the call (+5 min) or the link.
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto"

export const GUEST_COOKIE = "liaison_call_guest"
/** Every guest route lives under this prefix (guest-routes.ts). */
export const GUEST_COOKIE_PATH = "/api/public/calls"
/**
 * The only path the browser sends one call's cookie on: its own call's routes. Two invitations
 * verified in one browser keep two cookies side by side (one per call path), so a second one
 * never overwrites the first tab's session (m5).
 */
export function guestCookiePath(callId: string): string {
  return `${GUEST_COOKIE_PATH}/${callId}`
}
/** The ceiling of a session; the call's end (+5 min) and a withdrawal end it sooner. */
export const GUEST_SESSION_TTL_MS = 12 * 60 * 60 * 1000

export interface GuestSessionClaims {
  orgId: string
  callId: string
  /** The join link (kernel.client_actions id): the guest's identity is `guest:<id>`. */
  actionId: string
  /** Expiry, epoch ms. */
  exp: number
}

function sessionKey(secret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "liaison-calls", "call-guest-session", 32))
}

export function mintGuestSession(
  secret: string,
  claims: Omit<GuestSessionClaims, "exp">,
  now: number = Date.now(),
): string {
  const body = Buffer.from(
    JSON.stringify({
      orgId: claims.orgId,
      callId: claims.callId,
      actionId: claims.actionId,
      exp: now + GUEST_SESSION_TTL_MS,
    }),
  ).toString("base64url")
  const sig = createHmac("sha256", sessionKey(secret)).update(body).digest("base64url")
  return `${body}.${sig}`
}

/** The claims of a valid, unexpired session for `callId`, else null. */
export function verifyGuestSession(
  secret: string,
  token: string | undefined | null,
  callId: string,
  now: number = Date.now(),
): GuestSessionClaims | null {
  const claims = readGuestSession(secret, token, now)
  // A session of another call opens nothing here (S30).
  return claims && claims.callId === callId ? claims : null
}

/** The claims of a validly signed, unexpired session, for whichever call it names; else null. */
export function readGuestSession(
  secret: string,
  token: string | undefined | null,
  now: number = Date.now(),
): GuestSessionClaims | null {
  if (!token) return null
  const dot = token.indexOf(".")
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return null
  const body = token.slice(0, dot)
  const sig = Buffer.from(token.slice(dot + 1), "base64url")
  const want = createHmac("sha256", sessionKey(secret)).update(body).digest()
  if (sig.length !== want.length || !timingSafeEqual(sig, want)) return null
  try {
    const c = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as Partial<GuestSessionClaims>
    if (
      typeof c.orgId !== "string" ||
      typeof c.callId !== "string" ||
      typeof c.actionId !== "string" ||
      typeof c.exp !== "number" ||
      c.exp <= now
    )
      return null
    return c as GuestSessionClaims
  } catch {
    return null
  }
}
