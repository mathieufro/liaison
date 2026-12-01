// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A private mailbox's keys and encryption mode are in the native contract, so
// the phone apps can unlock, enroll, reset and switch a mailbox like the web.
// The client re-encryption jobs and the browser's conversion work stay out:
// the phones do not run them.
import { describe, expect, test } from "bun:test"
import { declaredStatuses, nativeRouteContract, nativeRouteContracts } from "~/lib/native-contract"
import {
  mailboxPlaintextAnswerSchema,
  mailboxSearchAnswerSchema,
} from "~/modules/agent/native-contract"
import {
  enrollSchema,
  makeTransparentBeginSchema,
  wrapSchema,
} from "~/modules/mailbox-keys/native-contract"

const ID = "6f1d2c1e-6f3a-4c5e-9b0a-1a2b3c4d5e6f"
const AT = "2026-11-30T10:00:00.000Z"

describe("mailbox native contract", () => {
  test("registers the keyring, encryption and agent answer routes, bearer only", () => {
    const expected: Array<[string, string, string]> = [
      ["GET", "/api/mailbox-keys/me", "getMailboxKeyring"],
      ["POST", "/api/mailbox-keys/enroll", "enrollMailboxKeyring"],
      ["POST", "/api/mailbox-keys/arm", "armMailboxes"],
      ["POST", "/api/mailbox-keys/reset", "resetMailbox"],
      ["GET", "/api/mailbox-keys/wraps/:id/blob", "getMailboxWrapBlob"],
      ["POST", "/api/mailbox-keys/wraps", "addMailboxWrap"],
      ["DELETE", "/api/mailbox-keys/wraps/:id", "deleteMailboxWrap"],
      ["POST", "/api/mailbox-keys/integrity-alarm-cleared", "recordMailboxIntegrityAlarmCleared"],
      ["GET", "/api/mailbox/migration-state", "getMailboxMigrationState"],
      ["POST", "/api/mailbox/verify-nonce", "issueMailboxVerifyNonce"],
      ["GET", "/api/mailbox/encryption", "getMailboxEncryptionSettings"],
      ["PUT", "/api/mailbox/encryption/preference", "setMailboxEncryptionPreference"],
      ["PUT", "/api/mailbox/encryption/policy", "setMailboxEncryptionPolicy"],
      ["POST", "/api/mailbox/encryption/accounts/:accountId/make-private", "makeMailboxPrivate"],
      [
        "POST",
        "/api/mailbox/encryption/accounts/:accountId/make-transparent",
        "startMailboxTransparent",
      ],
      [
        "GET",
        "/api/mailbox/encryption/accounts/:accountId/make-transparent",
        "getMailboxTransparentProgress",
      ],
      ["POST", "/api/agent/mailbox-plaintext/:requestId", "answerMailboxPlaintextRequest"],
      ["POST", "/api/agent/mailbox-search/:requestId", "answerMailboxSearchRequest"],
    ]
    for (const [method, path, operationId] of expected) {
      const contract = nativeRouteContract(method, path)
      expect(contract?.operationId).toBe(operationId)
      expect(contract?.auth).toBe("bearer")
    }
    const enroll = nativeRouteContract("POST", "/api/mailbox-keys/enroll")
    expect(enroll && declaredStatuses(enroll)).toEqual([201, 200])
    expect(enroll?.requestBody).toBe(enrollSchema)
    const addWrap = nativeRouteContract("POST", "/api/mailbox-keys/wraps")
    expect(addWrap && declaredStatuses(addWrap)).toEqual([201])
    expect(addWrap?.requestBody).toBe(wrapSchema)
    expect(
      nativeRouteContract("POST", "/api/mailbox/encryption/accounts/:accountId/make-transparent")
        ?.requestBody,
    ).toBe(makeTransparentBeginSchema)
  })

  test("the client job queue and the browser's conversion work stay out", () => {
    const paths = nativeRouteContracts().map((r) => r.path)
    expect(paths.filter((p) => p.startsWith("/api/mailbox/client-jobs"))).toEqual([])
    expect(paths.filter((p) => /make-transparent\/(pending|batch|files|finish)/.test(p))).toEqual(
      [],
    )
  })

  test("a keyring listing parses, and a wrapped Account Key on it does not", () => {
    const me = nativeRouteContract("GET", "/api/mailbox-keys/me")?.response
    const identity = {
      id: ID,
      keyId: 1,
      status: "active",
      ecdhPublicKey: "AAAA",
      signPublicKey: "AAAA",
      attestation: "AAAA",
      createdAt: AT,
      retiredAt: null,
      wrappedEcdhPrivate: null,
      wrappedSignPrivate: null,
      ecdhWrapIv: null,
      signWrapIv: null,
    }
    const wrap = { id: ID, type: "passphrase", label: null, createdAt: AT, lastUsedAt: null }
    expect(me?.safeParse({ identities: [identity], wraps: [wrap] }).success).toBe(true)
    // A legacy recovery phrase row is still listed, though no new one is accepted.
    expect(
      me?.safeParse({ identities: [], wraps: [{ ...wrap, type: "recovery_phrase" }] }).success,
    ).toBe(true)
    expect(
      wrapSchema.safeParse({ wrapType: "recovery_phrase", wrappedAccountKey: "AAAA" }).success,
    ).toBe(false)
  })

  test("the encryption settings and a move's progress parse", () => {
    const settings = nativeRouteContract("GET", "/api/mailbox/encryption")?.response
    expect(
      settings?.safeParse({
        deploymentDefault: "managed",
        allowManaged: true,
        allowPrivate: true,
        preference: null,
        effective: "managed",
        canMakeTransparent: true,
        canSetPolicy: false,
      }).success,
    ).toBe(true)
    const progress = nativeRouteContract(
      "GET",
      "/api/mailbox/encryption/accounts/:accountId/make-transparent",
    )?.response
    expect(
      progress?.safeParse({
        remaining: 3,
        counts: { messages: 2, drafts: 0, conversations: 1, files: 0 },
        conversion: "to_managed",
      }).success,
    ).toBe(true)
  })

  test("an agent answer is accepted, or a late duplicate", () => {
    const answer = nativeRouteContract("POST", "/api/agent/mailbox-plaintext/:requestId")?.response
    expect(answer?.safeParse({ accepted: true }).success).toBe(true)
    expect(answer?.safeParse({ accepted: false, alreadyAnswered: true }).success).toBe(true)
    expect(answer?.safeParse({ accepted: false }).success).toBe(false)
    expect(
      mailboxPlaintextAnswerSchema.safeParse({ answerToken: "t", items: [{ messageId: ID }] })
        .success,
    ).toBe(true)
    expect(mailboxSearchAnswerSchema.safeParse({ messageIds: [ID] }).success).toBe(false)
  })
})
