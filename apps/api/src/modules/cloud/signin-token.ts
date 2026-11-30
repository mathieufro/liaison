// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `POST /api/cloud/orgs/:id/signin-token`: a one-time sign-in token for ONE
// active member of the org, for the native apps' Cloud sign-in. The control
// plane asks for it after it verified the person's emailed code, with the PKCE
// S256 `codeChallenge` the app made; the app then redeems it on the org's own
// host at `POST /api/auth/magic-link/verify {challengeId, token, codeVerifier}`
// (modules/auth/magic-link.ts), where the verifier must hash to the challenge.
//
// The challenge is bound to the member, the org, the org's host and the code
// challenge; it has no code, lives 5 minutes, is spent on first use, and goes
// through the usual TOTP step and deactivated-account check at redeem. No mail
// is sent. A member who is not active (deactivated, invited, a client's portal
// row) is not found. Idempotent on the message id: Control's retry gets the same
// token back; the stored reply is sealed and purged with the challenge.

import {
  CLOUD_ERROR_CODES,
  type CloudErrorReply,
  type CloudSigninTokenReply,
  type CloudSigninTokenRequest,
} from "@liaison/control-plane-contract"
import { and, eq } from "drizzle-orm"
import { withSystemDb } from "~/db/privileged"
import { organizations, users } from "~/db/schema/kernel"
import { authLogger as log } from "~/lib/logger"
import { orgPublicBaseUrl } from "~/lib/org-public-url"
import { mintChallenge, PKCE_CHALLENGE_TTL_SECONDS } from "~/modules/auth/magic-link"
import { claimOutcome, completeOutcome, releaseClaim } from "./outcomes"

const ENDPOINT = "POST /orgs/:id/signin-token"

export type SigninTokenResult =
  | { status: 200; reply: CloudSigninTokenReply }
  | { status: 400 | 404 | 503; reply: CloudErrorReply }

/** The org's active member with this address (never a demo or operator org's). */
async function findActiveMember(orgId: string, email: string) {
  const [row] = await withSystemDb("cloud-signin-token-member", (db) =>
    db
      .select({ id: users.id, orgId: users.orgId, email: users.email })
      .from(users)
      .innerJoin(organizations, eq(organizations.id, users.orgId))
      .where(
        and(
          eq(users.orgId, orgId),
          eq(users.email, email.toLowerCase()),
          eq(users.status, "active"),
          eq(users.userType, "member"),
          eq(organizations.class, "standard"),
        ),
      )
      .limit(1),
  )
  return row ?? null
}

export async function cloudSigninToken(
  req: CloudSigninTokenRequest,
  messageId: string,
): Promise<SigninTokenResult> {
  const binding = JSON.stringify([
    req.orgId,
    req.email.toLowerCase(),
    req.codeChallenge,
    req.codeChallengeMethod,
    req.platform,
  ])
  const claim = await claimOutcome(ENDPOINT, messageId, binding)
  if (claim.kind === "done") return { status: 200, reply: claim.reply as CloudSigninTokenReply }
  if (claim.kind === "mismatch") {
    return { status: 400, reply: { ok: false, code: CLOUD_ERROR_CODES.invalidRequest } }
  }
  if (claim.kind === "busy") {
    return { status: 503, reply: { ok: false, code: CLOUD_ERROR_CODES.busy } }
  }

  try {
    const member = await findActiveMember(req.orgId, req.email)
    if (!member) {
      await releaseClaim(ENDPOINT, messageId)
      return { status: 404, reply: { ok: false, code: CLOUD_ERROR_CODES.notFound } }
    }
    const base = await orgPublicBaseUrl(req.orgId)
    const minted = await mintChallenge(member, member.email, {
      host: new URL(base).host,
      pkce: { codeChallenge: req.codeChallenge },
    })
    const reply: CloudSigninTokenReply = {
      ok: true,
      challengeId: minted.challengeId,
      token: minted.linkToken,
      expiresAt: minted.expiresAt.toISOString(),
    }
    await completeOutcome(ENDPOINT, messageId, 200, reply, PKCE_CHALLENGE_TTL_SECONDS)
    log.info(
      { userId: member.id, orgId: req.orgId, platform: req.platform },
      "Native sign-in token minted",
    )
    return { status: 200, reply }
  } catch (err) {
    await releaseClaim(ENDPOINT, messageId)
    throw err
  }
}
