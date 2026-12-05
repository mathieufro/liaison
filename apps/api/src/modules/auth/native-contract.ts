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
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  registerSchema,
  totpConfirmSchema,
  totpStepUpSchema,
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
  summary:
    "Redeem the emailed code or link (a session, a TOTP challenge, or a handoff to confirm), or a " +
    "native app's one-time Cloud token with `{challengeId, token, codeVerifier}`: the verifier " +
    "must hash (S256) to the code challenge the token was minted for, and is refused for any " +
    "other challenge. Every refusal is the same 401.",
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
  summary:
    "Second factor after a TOTP challenge: an authenticator code or a recovery code. A wrong " +
    "code is a 401; 401 `TOTP_CHALLENGE_EXPIRED`: the challenge is spent or expired, start the " +
    "sign-in again; 429 `TOTP_LOCKED` (Retry-After): too many wrong codes, the challenge is " +
    "spent, start again after the wait; 429 `TOTP_CODES_EXHAUSTED`: the day's wrong-code " +
    "ceiling, the challenge stays valid and a recovery code still signs in.",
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

registerNativeRoute({
  method: "POST",
  path: "/api/auth/totp/step-up",
  operationId: "requestStepUpCode",
  summary:
    "Email a 6-digit confirmation code for a sensitive action: no purpose for a two-step " +
    "verification change (POST /api/auth/totp/setup), `account_delete` " +
    "for account and workspace deletion, `mailbox_reset` for POST /api/mailbox-keys/reset, `mailbox_transparent` for " +
    "starting a move to transparent (POST /api/mailbox/encryption/accounts/:accountId/make-transparent). A " +
    "code confirms only its own purpose. Within the purpose's cooldown no new code is sent.",
  auth: "bearer",
  requestBody: z.object({
    purpose: z.enum(["account_delete", "mailbox_reset", "mailbox_transparent"]).optional(),
  }),
  response: z.object({
    sent: z.boolean(),
    /** Seconds before another code can be sent. */
    retryAfterSeconds: z.number().int().positive().optional(),
    /** The code itself, only for the reserved review org on a demo server. */
    demoCode: z.string().optional(),
  }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/auth/account/delete",
  operationId: "deleteAccount",
  summary:
    "Delete my account in this organisation, confirmed by the emailed code (`stepUpCode`) or, " +
    "when the profile's `passwordConfirmsDeletion` is true, by the account's password " +
    "(`currentPassword`; a wrong one is a 422, sign-in limits apply: 429). " +
    "409 LAST_ADMIN: the only admin while other members remain (make one an admin, or remove " +
    "them and delete the workspace); 409 SOLE_MEMBER: delete the workspace instead, and " +
    "`error.workspaceDeletion` says when that takes effect on this server (`deferred` with " +
    "`afterDays`, or `immediate`): show it before the confirm. A wrong code is a 422 " +
    "(`STEP_UP_CODE_VOIDED` once too many wrong tries voided it: ask for a new one); 429 " +
    "`STEP_UP_CODES_EXHAUSTED` is the day's wrong-code ceiling (try again tomorrow).",
  auth: "bearer",
  requestBody: totpStepUpSchema,
  response: z.object({
    deleted: z.literal(true),
    /** Approvals the account had asked for, cancelled with it. */
    approvalsCancelled: z.number().int().nonnegative(),
  }),
  errors: { 409: ["LAST_ADMIN", "SOLE_MEMBER"] },
})

registerNativeRoute({
  method: "POST",
  path: "/api/auth/account/delete-workspace",
  operationId: "deleteWorkspaceAndAccount",
  summary:
    "Delete this workspace and my account, for the admin who is its only member, confirmed by " +
    "the emailed code or the password (as for POST /api/auth/account/delete). Liaison Cloud: closed now, deleted at `deleteAfter` (show that date). " +
    "Self-hosted: the deletion starts now (`deleting`) and the session ends with it. Code " +
    "refusals as for POST /api/auth/account/delete.",
  auth: "bearer",
  requestBody: totpStepUpSchema,
  response: z.union([
    z.object({
      deleted: z.literal(true),
      workspace: z.literal("closed"),
      deleteAfter: z.iso.datetime(),
    }),
    z.object({ deleted: z.literal(true), workspace: z.literal("deleting") }),
  ]),
  errors: {
    409: ["NOT_SOLE_MEMBER", "OPERATOR_ORG", "WORKSPACE_BUSY"],
    503: ["WORKSPACE_CLOSE_UNAVAILABLE"],
  },
})

registerNativeRoute({
  method: "GET",
  path: "/api/auth/invites/:token/validate",
  operationId: "validateInvite",
  summary:
    "Whether an invitation link is still good (not accepted, not expired, and for this server's " +
    "host), before the join form. Any other answer is a 404.",
  auth: "none",
  pathParams: z.object({ token: z.string().min(1).max(256) }),
  response: z.object({ valid: z.literal(true) }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/auth/register",
  operationId: "joinWithInvite",
  summary:
    "Accept an invitation: `{inviteToken, name}` creates the account (passwordless: the " +
    "invitation proved the address) and signs it in. 400: the invitation is invalid, expired " +
    "or spent, or its address already has an account; 429: too many attempts.",
  auth: "none",
  requestBody: registerSchema,
  response: sessionTokensResponse,
})

registerNativeRoute({
  method: "POST",
  path: "/api/auth/password-reset/request",
  operationId: "requestPasswordReset",
  summary:
    "Email a password reset link. The answer is the same whether or not the address exists; " +
    "403 `EMAIL_PROVIDER_UNAVAILABLE`: this server cannot send mail now (the same for every " +
    "address); 429: too many requests.",
  auth: "none",
  requestBody: passwordResetRequestSchema,
  response: z.object({ message: z.string() }),
  errors: { 403: ["EMAIL_PROVIDER_UNAVAILABLE"] },
})

registerNativeRoute({
  method: "POST",
  path: "/api/auth/password-reset/confirm",
  operationId: "confirmPasswordReset",
  summary:
    "Set a new password with the emailed link's token (8 to 128 characters). 400: the link is " +
    "invalid or expired; 429: too many attempts. Every session of the account ends.",
  auth: "none",
  requestBody: passwordResetConfirmSchema,
  response: z.object({ message: z.string() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/auth/totp/setup",
  operationId: "setupTotp",
  summary:
    "Start two-step verification, confirmed by the emailed code (POST /api/auth/totp/step-up, " +
    "no purpose) or the password: the authenticator secret, its otpauth URI and, on a fresh " +
    "start, the recovery codes (shown once). A setup still pending answers its secret again " +
    "without codes; `?reset=true` starts over. Allowed for a session that must enroll first. " +
    "A wrong code is a 422.",
  auth: "bearer",
  query: z.object({ reset: z.enum(["true"]).optional() }),
  requestBody: totpStepUpSchema,
  response: z.object({
    secret: z.string().min(1),
    otpauthUri: z.string().min(1),
    recoveryCodes: z.array(z.string()).optional(),
  }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/auth/totp/confirm",
  operationId: "confirmTotp",
  summary:
    "Finish two-step verification with a code from the authenticator. 400: wrong code or no " +
    "setup in progress; 429: too many attempts. A session that had to enroll refreshes for " +
    "its full access.",
  auth: "bearer",
  requestBody: totpConfirmSchema,
  response: z.object({ message: z.string() }),
})
