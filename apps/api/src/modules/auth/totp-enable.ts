// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Two-step sign-in turned on for one person: the secret stored encrypted, the
// recovery codes as hashes, and the `totp_enable` audit event. The one writer
// for it: the confirm route (routes.ts, after the person proved a code) and the
// lively seed's walk states (a private box's test person) both call it.
import { eq } from "drizzle-orm"
import { withPrivilegedDb } from "~/db/privileged"
import { users } from "~/db/schema/kernel"
import { CryptoContext, encryptSecret } from "~/lib/crypto"
import { encryptionKey } from "~/lib/env"

export async function enableUserTotp(input: {
  orgId: string
  userId: string
  /** The base32 secret the person's authenticator holds. */
  secret: string
  /** The recovery codes, already hashed (`hashToken`): never the codes themselves. */
  recoveryCodeHashes: readonly string[]
  /** Who turned it on: the person (the default) or the seed acting for them. */
  actorId?: string
}): Promise<void> {
  await withPrivilegedDb(input.orgId, "totp-confirm", async (db) => {
    await db
      .update(users)
      .set({
        totpSecret: encryptSecret(input.secret, encryptionKey, CryptoContext.totpSecret),
        totpEnabled: true,
        recoveryCodes: [...input.recoveryCodeHashes],
      })
      .where(eq(users.id, input.userId))

    await db.queueEvent({
      app: "kernel",
      entity: "auth",
      action: "totp_enable",
      orgId: input.orgId,
      actorId: input.actorId ?? input.userId,
      entityId: input.userId,
    })
  })
}
