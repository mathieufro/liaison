// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A private mailbox's keys and encryption mode are in the native contract, so
// the phone apps can unlock, enroll, reset and switch a mailbox like the web.
// The client job queue is in (the phones run jobs while unlocked and in front:
// list, claim, complete) and the conversion work of a move to transparent.
import { describe, expect, test } from "bun:test"
import {
  assertNativeResponse,
  declaredStatuses,
  nativeRouteContract,
  nativeRouteContracts,
} from "~/lib/native-contract"
import {
  mailboxPlaintextAnswerSchema,
  mailboxSearchAnswerSchema,
} from "~/modules/agent/native-contract"
// Registers the client job routes: the assertion below never depends on what another file loaded.
import "~/modules/mailbox-jobs/native-contract"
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
      ["GET", "/api/mailbox/sync-cursor", "listSealedMailboxMessages"],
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

  test("the phones get the client job queue they drain and the conversion work of a move to transparent", () => {
    const paths = nativeRouteContracts().map((r) => `${r.method} ${r.path}`)
    // The phones run client jobs while unlocked: list, claim, complete. Nothing else of the queue.
    expect(paths.filter((p) => p.includes(" /api/mailbox/client-jobs")).sort()).toEqual([
      "GET /api/mailbox/client-jobs",
      "POST /api/mailbox/client-jobs/:id",
      "POST /api/mailbox/client-jobs/:id/claim",
    ])
    // An unlocked phone converts a private mailbox as the browser does (pending, batch, files, finish).
    expect(
      paths.filter((p) => /make-transparent\/(pending|batch|files|finish)/.test(p)).sort(),
    ).toEqual([
      "GET /api/mailbox/encryption/accounts/:accountId/make-transparent/pending",
      "POST /api/mailbox/encryption/accounts/:accountId/make-transparent/batch",
      "POST /api/mailbox/encryption/accounts/:accountId/make-transparent/files/:fileId",
      "POST /api/mailbox/encryption/accounts/:accountId/make-transparent/finish",
    ])
    for (const p of paths.filter((x) => x.includes("make-transparent"))) {
      const [method, path] = p.split(" ") as [string, string]
      expect(nativeRouteContract(method, path)?.auth).toBe("bearer")
    }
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

  test("the sealed listing is in the contract; its plaintext verify mode is not", () => {
    const route = nativeRouteContract("GET", "/api/mailbox/sync-cursor")
    const mode = route?.query?.shape.mode
    expect(mode?.safeParse("sealed").success).toBe(true)
    expect(mode?.safeParse("verify").success).toBe(false)
    const item = {
      sealed: {
        id: ID,
        encVersion: 1,
        encKeyId: 1,
        contentKeyWrapped: "AAAA",
        contentKeyEpk: "AAAA",
        subjectCiphertext: "AAAA",
        textBodyCiphertext: null,
        htmlBodyCiphertext: null,
        snippetCiphertext: null,
      },
      envelope: { accountId: ID, conversationId: ID, sentAt: AT, metadata: "ada@example.com" },
    }
    const page = { cursor: `${AT}|${ID}`, done: true, total: 1, items: [item] }
    expect(() =>
      assertNativeResponse("GET", "/api/mailbox/sync-cursor", 200, { data: page }),
    ).not.toThrow()
    // The browser's verify sweep answers on the same route with the plaintext half:
    // still a valid answer (the item is open), though the phones' types never name it.
    const plaintext = { subject: "s", textBody: null, htmlBody: null, snippet: null }
    const verifyPage = { ...page, items: [{ ...item, hasPlaintext: true, plaintext }] }
    expect(() =>
      assertNativeResponse("GET", "/api/mailbox/sync-cursor", 200, { data: verifyPage }),
    ).not.toThrow()
    const { envelope: _drop, ...noEnvelope } = item
    expect(() =>
      assertNativeResponse("GET", "/api/mailbox/sync-cursor", 200, {
        data: { ...page, items: [noEnvelope] },
      }),
    ).toThrow()
  })
})
