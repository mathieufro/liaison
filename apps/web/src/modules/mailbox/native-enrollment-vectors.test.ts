// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps WRITE mailbox keys too (setup, a new mailbox password, a
// passkey): this opens a setup the native code made (MailboxKeyMintTest, fresh
// platform keys, apps/native/core/src/commonTest/resources/
// mailbox-native-enrollment.json) with the WEB code, the way a browser meets a
// keyring a phone set up. The other direction (the phone re-producing the web's
// bytes) is in the native vector tests.

import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  mailboxAad,
  sealContentKey,
  sealField,
  verifyKeyringAttestation,
} from "@liaison/mailbox-crypto"
import {
  type AccountKeyWrap,
  openField,
  unsealContentKey,
  unwrapIdentityKey,
  unwrapWithPassphrase,
  unwrapWithPrfSecret,
} from "@liaison/mailbox-crypto/src/client"
import { describe, expect, it } from "vitest"
import { type Bytes, base64ToBytes } from "~/modules/mailbox/mailbox-bytes"

interface NativeWrap {
  wrapType: "passphrase" | "passkey_prf"
  wrappedAccountKey: string
  kdfParams: { salt: string; credentialId?: string; kdf?: string; iterations?: number }
}

interface NativeEnrollment {
  userId: string
  passphrase: string
  prfSecret: string
  credentialId: string
  keyring: Array<{
    keyId: number
    status: "active" | "retired"
    ecdhSpki: string
    signSpki: string
    wrappedEcdhPrivate: string
    wrappedSignPrivate: string
    ecdhWrapIv: string
    signWrapIv: string
  }>
  attestation: string
  wraps: { passphrase: NativeWrap; passkey: NativeWrap }
}

const file = join(
  __dirname,
  "../../../../native/core/src/commonTest/resources/mailbox-native-enrollment.json",
)
const native = JSON.parse(readFileSync(file, "utf8")) as NativeEnrollment

function wrap(w: NativeWrap): AccountKeyWrap {
  return {
    wrapType: w.wrapType,
    wrappedAccountKey: base64ToBytes(w.wrappedAccountKey),
    kdfParams: {
      salt: base64ToBytes(w.kdfParams.salt),
      ...(w.kdfParams.credentialId
        ? { credentialId: base64ToBytes(w.kdfParams.credentialId) }
        : {}),
      ...(w.kdfParams.kdf ? { kdf: w.kdfParams.kdf as "pbkdf2-sha256" } : {}),
      ...(w.kdfParams.iterations !== undefined ? { iterations: w.kdfParams.iterations } : {}),
    },
  }
}

describe("a mailbox set up by the native apps, opened by the web code", () => {
  it("records the web's KDF: PBKDF2-HMAC-SHA256, 600 000 iterations, 16 byte salt", () => {
    const params = native.wraps.passphrase.kdfParams
    expect(params.kdf).toBe("pbkdf2-sha256")
    expect(params.iterations).toBe(600_000)
    expect(base64ToBytes(params.salt)).toHaveLength(16)
    expect(base64ToBytes(native.wraps.passkey.kdfParams.salt)).toHaveLength(32)
  })

  it("unlocks with the password and the passkey, opens the keyring, and uses both key pairs", async () => {
    const byPassword = await unwrapWithPassphrase({
      wrap: wrap(native.wraps.passphrase),
      passphrase: native.passphrase,
      userId: native.userId,
    })
    const byPasskey = await unwrapWithPrfSecret({
      wrap: wrap(native.wraps.passkey),
      prfSecret: base64ToBytes(native.prfSecret),
      userId: native.userId,
    })
    expect(byPassword).toHaveLength(32)
    expect(Array.from(byPasskey)).toEqual(Array.from(byPassword))

    const entry = native.keyring[0]
    const keys = await unwrapIdentityKey({
      accountKey: byPassword,
      userId: native.userId,
      entry: {
        keyId: entry.keyId,
        status: entry.status,
        ecdhSpki: base64ToBytes(entry.ecdhSpki),
        signSpki: base64ToBytes(entry.signSpki),
        wrappedEcdhPrivate: base64ToBytes(entry.wrappedEcdhPrivate),
        wrappedSignPrivate: base64ToBytes(entry.wrappedSignPrivate),
        ecdhWrapIv: base64ToBytes(entry.ecdhWrapIv),
        signWrapIv: base64ToBytes(entry.signWrapIv),
      },
    })

    // The attestation the phone signed verifies under its signing key.
    expect(
      await verifyKeyringAttestation({
        signPublicKey: base64ToBytes(entry.signSpki),
        userId: native.userId,
        identities: [
          {
            keyId: entry.keyId,
            status: entry.status,
            ecdhSpki: base64ToBytes(entry.ecdhSpki),
            signSpki: base64ToBytes(entry.signSpki),
          },
        ],
        attestation: base64ToBytes(native.attestation),
      }),
    ).toBe(true)

    // Mail sealed by the web (and the server) to the phone's public key opens
    // with the private half the phone wrapped.
    const contentKey = crypto.getRandomValues(new Uint8Array(32)) as Bytes
    const sealed = await sealContentKey({
      recipientEcdhSpki: base64ToBytes(entry.ecdhSpki),
      userId: native.userId,
      keyId: entry.keyId,
      contentKey,
    })
    const context = mailboxAad.messageSubject("11111111-1111-4111-8111-111111111111")
    const blob = await sealField({
      contentKey,
      context,
      keyId: entry.keyId,
      plaintext: new TextEncoder().encode("Sealed to a phone's key") as Bytes,
    })
    const opened = await unsealContentKey({
      privateKey: keys.ecdhPrivate,
      recipientEcdhSpki: base64ToBytes(entry.ecdhSpki),
      userId: native.userId,
      keyId: entry.keyId,
      wrapped: sealed.wrapped,
      epkSpki: sealed.epkSpki,
    })
    const plaintext = await openField({ contentKey: opened, context, blob })
    expect(new TextDecoder().decode(plaintext)).toBe("Sealed to a phone's key")

    // The signing half signs what its public half verifies.
    const message = new TextEncoder().encode("liaison.mailbox.ack.v1")
    const signature = await crypto.subtle.sign("Ed25519", keys.signPrivate, message)
    const publicKey = await crypto.subtle.importKey(
      "spki",
      base64ToBytes(entry.signSpki),
      "Ed25519",
      false,
      ["verify"],
    )
    expect(await crypto.subtle.verify("Ed25519", publicKey, signature, message)).toBe(true)
  })

  it("refuses a wrong password and another user id", async () => {
    await expect(
      unwrapWithPassphrase({
        wrap: wrap(native.wraps.passphrase),
        passphrase: "not the password at all",
        userId: native.userId,
      }),
    ).rejects.toThrow()
    await expect(
      unwrapWithPrfSecret({
        wrap: wrap(native.wraps.passkey),
        prfSecret: base64ToBytes(native.prfSecret),
        userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      }),
    ).rejects.toThrow()
  })
})
