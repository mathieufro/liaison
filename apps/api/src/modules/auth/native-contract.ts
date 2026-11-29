// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the sign-in routes (routes.ts) and the
// WebSocket ticket (ws-ticket-routes.ts). The schemas describe what those
// handlers answer today; lib/native-contract.ts says how they are used. Both
// route files import this module, so the registrations exist wherever the
// routes do, and under NODE_ENV=test every answer is checked against them.
import {
  loginSchema,
  magicLinkRequestSchema,
  magicLinkVerifySchema,
  totpVerifySchema,
} from "@liaison/shared"
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

/** A signed-in session (respondWithTokens in routes.ts). */
export const sessionTokensResponse = z.object({
  /** The access token (JWT, 15 minutes), sent as `Authorization: Bearer`. */
  accessToken: z.string().min(1),
  /**
   * The rotating refresh token (30 days). In the body for a request in native
   * mode (`X-Liaison-Native: 1`, no Origin, no Sec-Fetch-* header, no refresh
   * cookie; lib/response.ts), for one from an app origin (LIAISON_APP_ORIGINS)
   * or under EXPOSE_REFRESH_TOKEN_IN_BODY; otherwise it travels in the HttpOnly
   * refresh cookie and is absent here. Native mode never sets the cookie.
   */
  refreshToken: z.string().min(1).optional(),
})

/** The account has TOTP: the second step is POST /api/auth/totp/verify with this token. */
export const totpChallengeResponse = z.object({
  totpRequired: z.literal(true),
  challengeToken: z.string().min(1),
})

/** A handoff link before "Continue": who and where, no session yet (magic-link.ts). */
export const handoffConfirmResponse = z.object({
  confirmRequired: z.literal(true),
  workspace: z.object({ name: z.string(), slug: z.string() }),
  account: z.object({ email: z.string(), name: z.string() }),
})

/**
 * POST /api/auth/refresh reads the token from the cookie, `X-Liaison-Refresh`
 * (native mode and app origins) or here. A race (the same token presented
 * again under 30 s after its successor was issued) is a 409 REFRESH_RACE in
 * native mode and for the cookie: the client waits and presents the SAME token
 * again, which a lost response then answers with a reissued pair. A token that
 * is spent outside those windows is a 401, and its whole sign-in is ended.
 */
export const refreshRequest = z.object({ refreshToken: z.string().max(512).optional() })

/** POST /api/auth/logout: the session to end, and the device signing out (its push row goes). */
export const logoutRequest = z.object({
  refreshToken: z.string().max(512).optional(),
  deviceId: z.string().optional(),
})

registerNativeRoute({
  method: "POST",
  path: "/api/auth/magic-link/request",
  operationId: "requestMagicLink",
  summary:
    "Email a sign-in code and link. The answer is the same whether or not the address exists.",
  auth: "none",
  requestBody: magicLinkRequestSchema,
  response: z.object({ challengeId: z.string().min(1), message: z.string() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/auth/magic-link/verify",
  operationId: "verifyMagicLink",
  summary: "Redeem the emailed code or link: a session, a TOTP challenge, or a handoff to confirm.",
  auth: "none",
  requestBody: magicLinkVerifySchema,
  response: z.union([sessionTokensResponse, totpChallengeResponse, handoffConfirmResponse]),
})

registerNativeRoute({
  method: "POST",
  path: "/api/auth/login",
  operationId: "login",
  summary: "Password sign-in (the retained alternate): a session or a TOTP challenge.",
  auth: "none",
  requestBody: loginSchema,
  response: z.union([sessionTokensResponse, totpChallengeResponse]),
})

registerNativeRoute({
  method: "POST",
  path: "/api/auth/totp/verify",
  operationId: "verifyTotp",
  summary: "Second factor after a TOTP challenge: an authenticator code or a recovery code.",
  auth: "none",
  requestBody: totpVerifySchema,
  response: sessionTokensResponse,
})

registerNativeRoute({
  method: "POST",
  path: "/api/auth/refresh",
  operationId: "refreshSession",
  summary: "Rotate the refresh token for a new access token. The presented token is spent.",
  auth: "none",
  requestBody: refreshRequest,
  response: sessionTokensResponse,
  errors: { 409: ["REFRESH_RACE"] },
})

registerNativeRoute({
  method: "POST",
  path: "/api/auth/logout",
  operationId: "logout",
  summary: "End the session; with deviceId, the device's push row and receipt credential go too.",
  auth: "none",
  requestBody: logoutRequest,
  response: z.object({ message: z.string() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/auth/ws-ticket",
  operationId: "createWsTicket",
  summary: "A single-use ticket (30 s) for GET /ws?ticket=. Refused for a restricted session.",
  auth: "bearer",
  response: z.object({ ticket: z.string().regex(/^[0-9a-f]{64}$/) }),
})
