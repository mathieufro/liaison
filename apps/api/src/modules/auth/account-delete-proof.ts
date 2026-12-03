// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The proof a signed-in person gives to delete their account (or the workspace
// with it, spec S15/S19): the emailed step-up code (purpose `account_delete`),
// or, as an alternative to it, the account's own password.
//
// The password is accepted only from an account that signs in with a password
// alone: an account without a password has nothing to type, and an account
// with two-factor sign-in would get through here with less than it takes to
// sign in, so both confirm with the emailed code. A password typed here is held
// to the sign-in's own limits, on the same counters: the per-address and
// per-IP brute-force keys and the account's daily wrong-password budget. A
// wrong one here counts against the next sign-in and the other way round, a
// locked-out sign-in locks this path too, each wrong answer is audited
// (`auth:step_up_fail`) and the one that uses up the day's budget raises the
// same security signal as the sign-in's.

import { HTTPException } from "hono/http-exception"
import { withSystemDb } from "~/db/privileged"
import { verifyPassword } from "~/lib/crypto"
import { authLogger as log } from "~/lib/logger"
import { redis } from "~/lib/redis"
import {
  accountFailureBudgetExhausted,
  checkBruteForce,
  recordAccountFailure,
  recordFailedAttempt,
  resetAttempts,
} from "~/middleware/brute-force"
import { assertStepUp, StepUpRequiredError } from "~/modules/auth/step-up"
import { emitSecurityEvent } from "~/modules/security/security-events"

/** Wrong passwords one account may give in a day, sign-in and this path together. */
export const MAX_WRONG_PASSWORDS_PER_DAY = 30

export interface AccountDeleteProofUser {
  userId: string
  orgId: string
  /** As stored (lower case); the sign-in's counters are keyed on it. */
  email: string
  passwordHash: string | null
  totpEnabled: boolean
}

/** Whether this account may confirm its deletion with its password (see the header). */
export function passwordConfirmsDeletion(user: {
  passwordHash: string | null
  totpEnabled: boolean
}): boolean {
  return user.passwordHash !== null && user.passwordHash.length > 0 && !user.totpEnabled
}

/**
 * Throws an HTTPException unless `body` proves the account holder: the emailed
 * code (assertStepUp, unchanged) or the password under the sign-in's limits.
 * A wrong password is a 422 (a 401 would read as a dead session).
 */
export async function assertAccountDeleteProof(
  user: AccountDeleteProofUser,
  body: { currentPassword?: string; stepUpCode?: string },
  ip: string,
): Promise<void> {
  if (body.stepUpCode !== undefined) {
    await assertStepUp(user.userId, null, { stepUpCode: body.stepUpCode }, "account_delete")
    return
  }
  if (body.currentPassword === undefined) throw new StepUpRequiredError()
  if (!user.passwordHash || !passwordConfirmsDeletion(user)) {
    throw new HTTPException(400, {
      message:
        "This account confirms its deletion with the emailed code. Ask for a code and enter it.",
    })
  }

  const email = user.email.toLowerCase()
  // The sign-in's checks, read-only and fail-closed: an unreadable counter
  // never lets a password through unthrottled.
  let allowed: { allowed: boolean; retryAfter?: number }
  let exhausted: boolean
  try {
    allowed = await checkBruteForce(redis, email, ip)
    exhausted = await accountFailureBudgetExhausted(
      redis,
      "password",
      email,
      MAX_WRONG_PASSWORDS_PER_DAY,
    )
  } catch (err) {
    log.error({ err }, "brute-force check failed: account deletion by password refused")
    throw new HTTPException(503, { message: "Service temporarily unavailable" })
  }
  if (!allowed.allowed) {
    throw new HTTPException(429, {
      message: "Too many attempts. Try again later, or confirm with an emailed code.",
    })
  }
  if (exhausted) {
    throw new HTTPException(429, {
      message: "Too many wrong passwords today. Confirm with an emailed code instead.",
    })
  }

  if (await verifyPassword(body.currentPassword, user.passwordHash)) {
    try {
      await resetAttempts(redis, email, ip)
    } catch (err) {
      log.warn({ err }, "brute-force reset failed")
    }
    // The audit trail says which proof confirmed the (irreversible) deletion.
    await withSystemDb("account-delete-password-ok", (db) =>
      db.queueEvent({
        app: "kernel",
        entity: "auth",
        action: "step_up",
        entityId: user.userId,
        orgId: user.orgId,
        actorId: user.userId,
        actorType: "user",
        data: { purpose: "account_delete", factor: "password" },
      }),
    )
    return
  }

  let wrongToday = 0
  try {
    await recordFailedAttempt(redis, email, ip)
    wrongToday = await recordAccountFailure(redis, "password", email)
  } catch (err) {
    log.warn({ err }, "brute-force record failed")
  }
  try {
    await withSystemDb("account-delete-password-fail", (db) =>
      db.queueEvent({
        app: "kernel",
        entity: "auth",
        action: "step_up_fail",
        entityId: user.userId,
        orgId: user.orgId,
        actorId: user.userId,
        actorType: "user",
        data: { purpose: "account_delete", factor: "password" },
      }),
    )
    if (wrongToday === MAX_WRONG_PASSWORDS_PER_DAY) {
      await emitSecurityEvent({
        kind: "guess_ceiling",
        factor: "password",
        userId: user.userId,
        orgId: user.orgId,
      })
    }
  } catch (err) {
    log.warn({ err }, "Failed to record a wrong deletion password")
  }
  throw new HTTPException(422, { message: "Invalid password" })
}
