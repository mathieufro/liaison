// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A call guest's own routes (D22, S15), mounted on /api/public/calls OUTSIDE
// session auth. The only credential is the room-bound guest session cookie
// (guest-session.ts), set by the link page after the emailed code; it opens
// these three routes of its own call and nothing else:
//
//   POST /api/public/calls/:id/join     -> {token, url, identity, name, serverNowMs}
//   POST /api/public/calls/:id/leave    {finalSeq?}   (also as a sendBeacon: same cookie)
//   POST /api/public/calls/:id/chunks   raw audio, headers as the members' chunk route
//
// A session of another call, a withdrawn link, a denied identity or an ended
// call (+5 min) is refused here or in the service (guest.ts, chunks.ts).
import type { Context } from "hono"
import { Hono } from "hono"
import { getCookie } from "hono/cookie"
import { z } from "zod"
import type { AppEnv } from "~/app-env"
import { env } from "~/lib/env"
import { redis } from "~/lib/redis"
import { getClientIp } from "~/lib/request-context"
import { success } from "~/lib/response"
import { checkRateLimit } from "~/middleware/rate-limiter"
import {
  CALL_CHUNK_MAX_BYTES,
  chunkContentType,
  ingestChunk,
  parseChunkHeaders,
} from "~/modules/calls/chunks"
import { assertGuestSessionHeld, guestJoin, guestLeave } from "~/modules/calls/guest"
import {
  GUEST_COOKIE,
  type GuestSessionClaims,
  readGuestSession,
} from "~/modules/calls/guest-session"
import { CallError } from "~/modules/calls/service"

export const CALLS_GUEST_PREFIX = "/api/public/calls"

const uuid = z.string().uuid()
const leaveBody = z.object({ finalSeq: z.number().int().min(0).max(2_147_483_647).optional() })

function requireCallGuestSession(c: Context<AppEnv>): GuestSessionClaims {
  const callId = uuid.safeParse(c.req.param("id"))
  if (!callId.success) throw new CallError(404, "call_not_found", "Call not found")
  c.header("Cache-Control", "no-store")
  const claims = readGuestSession(env.JWT_SECRET, getCookie(c, GUEST_COOKIE))
  if (!claims) {
    throw new CallError(401, "guest_session_required", "Open your invitation link to join")
  }
  // A good session of ANOTHER call is refused, not unknown (S30: 403).
  if (claims.callId !== callId.data) {
    throw new CallError(403, "guest_session_other_call", "This invitation is for another call")
  }
  return claims
}

/** A guest's join and leave, per link and per address (m6): each one locks the call and tells
 * every member, so a loop on a valid cookie must not flood them. */
export const GUEST_JOIN_LEAVE_LIMIT = { perLink: 10, perIp: 30, windowSeconds: 60 } as const

async function throttle(c: Context<AppEnv>, claims: GuestSessionClaims, route: string) {
  const limited = await checkRateLimit(redis, [
    {
      identifier: `call-guest-${route}:${claims.actionId}`,
      limit: GUEST_JOIN_LEAVE_LIMIT.perLink,
      windowSeconds: GUEST_JOIN_LEAVE_LIMIT.windowSeconds,
    },
    {
      identifier: `call-guest-${route}-ip:${getClientIp(c)}`,
      limit: GUEST_JOIN_LEAVE_LIMIT.perIp,
      windowSeconds: GUEST_JOIN_LEAVE_LIMIT.windowSeconds,
    },
  ])
  if (!limited.allowed) {
    c.header("Retry-After", String(limited.failed.retryAfterSeconds))
    throw new CallError(429, "rate_limited", "Too many requests: wait a moment")
  }
}

export const callGuestRoutes = new Hono<AppEnv>()
  .post("/:id/join", async (c) => {
    const claims = requireCallGuestSession(c)
    await throttle(c, claims, "join")
    return success(c, await guestJoin(claims))
  })
  .post("/:id/leave", async (c) => {
    const claims = requireCallGuestSession(c)
    await throttle(c, claims, "leave")
    let finalSeq: number | null = null
    try {
      const text = await c.req.text()
      if (text) finalSeq = leaveBody.parse(JSON.parse(text)).finalSeq ?? null
    } catch {
      throw new CallError(400, "bad_leave", "Malformed leave body")
    }
    return success(c, await guestLeave(claims, finalSeq))
  })
  .post("/:id/chunks", async (c) => {
    const claims = requireCallGuestSession(c)
    // A withdrawn link posts nothing more, whatever capture time it claims (m7).
    await assertGuestSessionHeld(claims)
    const headers = parseChunkHeaders((name) => c.req.header(name))
    const contentType = chunkContentType(c.req.header("content-type"))
    const audio = new Uint8Array(await c.req.arrayBuffer())
    if (audio.byteLength > CALL_CHUNK_MAX_BYTES) {
      throw new CallError(413, "too_large", "A call chunk is at most 2 MB")
    }
    const result = await ingestChunk({
      orgId: claims.orgId,
      callId: claims.callId,
      caller: { kind: "guest", clientActionId: claims.actionId, callId: claims.callId },
      headers,
      contentType,
      audio,
    })
    return success(c, result, undefined, result.stored ? 201 : 200)
  })
