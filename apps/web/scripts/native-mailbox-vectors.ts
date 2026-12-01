// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The mailbox crypto test vectors the native apps' ports are held to.
//
// The phones port the mailbox protocol (packages/mailbox-crypto + the web
// session in src/modules/mailbox/crypto-session.ts) to Kotlin and Swift. This
// script seals fixtures with the SAME code the server and the web use
// (mailbox-fixtures.ts), opens them again with the web session, and writes what
// each open must give, byte for byte, plus the refusals each port must make:
//
//     bun scripts/native-mailbox-vectors.ts           # write the file (new keys, new IVs)
//     bun scripts/native-mailbox-vectors.ts --verify  # re-open the committed file with the web code
//
// `--verify` is what keeps the file honest after a web change: every positive
// vector must still open to the recorded plaintext, every negative one must
// still be refused, through today's web modules.
//
// Regenerating draws new random test keys: the file's base64 values are then
// listed again in .gitleaks.toml (the "Mailbox crypto test vectors" allowlist,
// pinned to the file), since the generic rule reads them as keys.

import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  computeIdSetDigest,
  deriveFieldSubkey,
  derivePasskeyWrapKek,
  derivePassphrasePbkdf2WrapKek,
  deriveSealKek,
  encodeAckStatement,
  encodeKeyringStatement,
  mailboxAad,
  mailboxKdfInfo,
  sealedFieldMatches,
  signKeyringAttestation,
  verifyAck,
} from "@liaison/mailbox-crypto"
import {
  type AccountKeyWrap,
  generateAccountKey,
  generateIdentityKey,
  type IdentityPrivateKeys,
  type KeyringEntry,
  wrapWithLegacyPassphrase,
  wrapWithPassphrase,
  wrapWithPrfSecret,
} from "@liaison/mailbox-crypto/src/client"
import { agentMailAccessStatement } from "~/modules/mailbox/agent-mail-access"
import {
  type AgentDecryptRequest,
  createAgentPlaintextResponder,
} from "~/modules/mailbox/agent-plaintext-responder"
import { createAttachmentOpener } from "~/modules/mailbox/attachment-opener"
import { buildJobPrompt, type ClientJobView } from "~/modules/mailbox/client-job-drainer"
import {
  MailboxCryptoError,
  type OpenedMessage,
  type SealedAttachmentPayload,
  type SealedMessagePayload,
  type WrapBlobPayload,
} from "~/modules/mailbox/crypto-protocol"
import { createMailboxSession, type MailboxSession } from "~/modules/mailbox/crypto-session"
import {
  ciphertextDigest,
  encodeCiphertextForDigest,
  encodeLedgerStatement,
  type LedgerEntry,
  ledgerRowFromSealed,
  openMailboxLedger,
  verifySyncBatch,
} from "~/modules/mailbox/downgrade-detector"
import type { IdentityView } from "~/modules/mailbox/mailbox-api"
import {
  type Bytes,
  base64ToBytes,
  bytesToBase64,
  encodeUtf8,
} from "~/modules/mailbox/mailbox-bytes"
import {
  fakeArgon2id,
  keyringPayload,
  memoryKeyStore,
  sealApprovalDraftFixture,
  sealAttachmentFixture,
  sealConversationFixture,
  sealMessageFixture,
  type TestEnrollment,
} from "~/modules/mailbox/mailbox-fixtures"
import type { MailIndexDocument } from "~/modules/mailbox/search-index/adapter"
import { answerClientSearch } from "~/modules/mailbox/search-index/client-search-responder"
import type { IndexBlobStore } from "~/modules/mailbox/search-index/index-blob-store"
import { createMemorySearchIndexAdapter } from "~/modules/mailbox/search-index/memory-adapter"

const OUT = join(
  import.meta.dir,
  "../../native/core/src/commonTest/resources/mailbox-crypto-vectors.json",
)

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const OTHER_USER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
// Mixed scripts and a compatibility character (U+FB01, the "fi" ligature), so
// NFKC is exercised: the port must normalise exactly as String.normalize does.
const PASSPHRASE = "correct horse ﬁeld bätterie 7"
const WRONG_PASSPHRASE = "correct horse field batterie 8"

function b64(bytes: Uint8Array): string {
  return bytesToBase64(bytes as Bytes)
}

function random(n: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(n)) as Bytes
}

function wrapPayload(id: string, wrap: AccountKeyWrap): WrapBlobPayload {
  return {
    id,
    wrapType: wrap.wrapType,
    wrappedAccountKey: b64(wrap.wrappedAccountKey),
    kdfParams: {
      salt: b64(wrap.kdfParams.salt),
      ...(wrap.kdfParams.credentialId ? { credentialId: b64(wrap.kdfParams.credentialId) } : {}),
      ...(wrap.kdfParams.kdf ? { kdf: wrap.kdfParams.kdf } : {}),
      ...(wrap.kdfParams.iterations !== undefined ? { iterations: wrap.kdfParams.iterations } : {}),
    },
    verifier: null,
  }
}

interface Built {
  enrollment: TestEnrollment
  privateKeys: IdentityPrivateKeys
  prfSecret: Bytes
  credentialId: Bytes
  wraps: { passphrase: WrapBlobPayload; passkey: WrapBlobPayload; legacy: WrapBlobPayload }
}

async function enroll(userId: string, keyId: number): Promise<Built> {
  const accountKey = generateAccountKey()
  const { entry, privateKeys } = await generateIdentityKey({ accountKey, userId, keyId })
  const prfSecret = random(32)
  const credentialId = random(20)
  const passphrase = await wrapWithPassphrase({
    accountKey,
    passphrase: PASSPHRASE,
    salt: random(16),
    userId,
  })
  const passkey = await wrapWithPrfSecret({
    accountKey,
    prfSecret,
    salt: random(32),
    userId,
    credentialId,
  })
  const legacy = await wrapWithLegacyPassphrase({
    accountKey,
    passphrase: PASSPHRASE,
    salt: random(16),
    userId,
    legacyKdf: fakeArgon2id,
  })
  return {
    enrollment: {
      userId,
      accountKey,
      entry,
      keyring: [keyringPayload(entry)],
      passphraseWrap: wrapPayload("wrap-passphrase", passphrase),
    },
    privateKeys,
    prfSecret,
    credentialId,
    wraps: {
      passphrase: wrapPayload("wrap-passphrase", passphrase),
      passkey: wrapPayload("wrap-passkey", passkey),
      legacy: wrapPayload("wrap-legacy", legacy),
    },
  }
}

function newSession(): MailboxSession {
  return createMailboxSession({ keyStore: memoryKeyStore() })
}

async function unlocked(userId: string, keyring: TestEnrollment["keyring"], wrap: WrapBlobPayload) {
  const session = newSession()
  await session.unlock({ userId, method: "passphrase", secret: PASSPHRASE, wrap, keyring })
  return session
}

async function errorCode(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
  } catch (error) {
    if (error instanceof MailboxCryptoError) return error.code
    return "OPEN_FAILED"
  }
  return "NONE"
}

/** Flip one bit of the byte at `index` (negative counts from the end) of a base64 blob. */
function flip(blob: string, index: number): string {
  const bytes = base64ToBytes(blob)
  const at = index < 0 ? bytes.length + index : index
  bytes[at] = (bytes[at] as number) ^ 0x01
  return b64(bytes)
}

/** Overwrite the byte at `index` of a base64 blob. */
function setByte(blob: string, index: number, value: number): string {
  const bytes = base64ToBytes(blob)
  bytes[index] = value
  return b64(bytes)
}

/** A P-256 SPKI whose point is NOT on the curve (y + 1). */
function offCurveSpki(spki: string): string {
  const bytes = base64ToBytes(spki)
  bytes[bytes.length - 1] = ((bytes[bytes.length - 1] as number) + 1) & 0xff
  return b64(bytes)
}

function identityView(
  entry: KeyringEntry,
  attestation: Bytes,
  status = entry.status,
): IdentityView {
  return {
    id: `identity-${entry.keyId}`,
    keyId: entry.keyId,
    status,
    ecdhPublicKey: b64(entry.ecdhSpki),
    signPublicKey: b64(entry.signSpki),
    attestation: b64(attestation),
    createdAt: "2026-12-01T00:00:00.000Z",
    retiredAt: null,
  }
}

function memoryBlobStore(initial: Record<string, string> = {}): IndexBlobStore & {
  values: Map<string, string>
} {
  const values = new Map(Object.entries(initial))
  return {
    durable: true,
    values,
    async put(key, blob) {
      values.set(key, blob)
    },
    async get(key) {
      return values.get(key) ?? null
    },
    async delete(key) {
      values.delete(key)
    },
    async keys() {
      return [...values.keys()]
    },
    async clear() {
      values.clear()
    },
  }
}

/** Open the web ledger over one stored blob and run one check (downgrade-detector.ts). */
async function runLedgerCase(
  session: MailboxSession,
  c: {
    stored: string | null
    op: string
    serverRows: SealedMessagePayload[]
    authoritative: boolean
  },
) {
  const store = memoryBlobStore(
    c.stored === null ? {} : { [`mailbox-ledger:${USER_ID}`]: c.stored },
  )
  const found: { kind: string; subject: string }[] = []
  const opened = await openMailboxLedger({ store, userId: USER_ID, crypto: session })
  // Opening raises the damaged-blob finding itself; it is read back from the persisted alarm.
  const alarm = store.values.get(`mailbox-alarm:${USER_ID}`)
  if (alarm) {
    for (const f of (JSON.parse(alarm) as { findings: { kind: string; subject: string }[] })
      .findings) {
      if (f.kind === "ledger-chain-broken" && f.subject === "ledger") {
        found.push({ kind: f.kind, subject: f.subject })
      }
    }
  }
  const report =
    c.op === "verifyChain"
      ? await opened.verifyChain()
      : c.op === "verifyAgainstServer"
        ? await opened.verifyAgainstServer(c.serverRows, { authoritative: c.authoritative })
        : []
  for (const f of report) found.push({ kind: f.kind, subject: f.subject })
  return { kinds: found, entries: opened.entries().length }
}

/** The plaintext responder's setup for one job-turn case (agent-plaintext-responder.ts deps). */
interface ResponderCaseConfig {
  answerWithToken?: boolean
  unlocked: boolean
  accessEnabled: boolean
  openTurns: string[]
  scopeIds: string[]
  /** null: no `confirmDisclosure` at all (a client that cannot ask). */
  confirm: boolean | null
  releasedThisSession?: number
}

/**
 * Run the web's responder over a list of requests and record, per request, the
 * outcome and every body it posted. The native responder must post the same.
 */
async function runResponderCase(
  config: ResponderCaseConfig,
  requests: AgentDecryptRequest[],
  opened: OpenedMessage[],
  openAttachments?: (fileIds: string[]) => Promise<Array<{ fileId: string; bytesBase64: string }>>,
) {
  const posts: { requestId: string; body: Record<string, unknown> }[] = []
  const byId = new Map(opened.map((m) => [m.id, m]))
  const responder = createAgentPlaintextResponder({
    ...(config.answerWithToken ? { answerWithToken: true } : {}),
    isOpenTurn: (nonce) => config.openTurns.includes(nonce),
    isUnlocked: () => config.unlocked,
    isIdInTurnScope: (id) => config.scopeIds.includes(id),
    agentMailAccessEnabled: () => config.accessEnabled,
    openMessages: async (ids) =>
      ids.flatMap((id) => {
        const m = byId.get(id)
        return m ? [m] : []
      }),
    post: async (requestId, body) => {
      posts.push({ requestId, body: JSON.parse(JSON.stringify(body)) })
    },
    recordDisclosure: () => {},
    ...(openAttachments ? { openAttachments } : {}),
    ...(config.confirm === null
      ? {}
      : { confirmDisclosure: async () => config.confirm as boolean }),
    now: () => 0,
  })
  if (config.releasedThisSession) responder.__setReleasedForTest(config.releasedThisSession)
  const steps = []
  for (const request of requests) {
    const before = posts.length
    const outcome = await responder.handle(request)
    steps.push({ outcome, posts: posts.slice(before) })
  }
  return steps
}

/**
 * One file an attachment case serves: an attachment fixture by index (its
 * declared length or one ciphertext byte changed), an unsealed file, or none.
 */
interface AttachmentFileSpec {
  fileId: string
  attachment?: number
  declaredLength?: number
  flipAt?: number
  plainBase64?: string
  missing?: true
}

/** The web's attachment opener over the fixtures, as the native port must answer. */
function attachmentOpenerFor(
  session: MailboxSession,
  attachments: { sealed: SealedAttachmentPayload }[],
  files: AttachmentFileSpec[],
  openerUnlocked: boolean,
) {
  const byId = new Map(files.map((f) => [f.fileId, f]))
  const sealedOf = (spec: AttachmentFileSpec) =>
    (attachments[spec.attachment as number] as { sealed: SealedAttachmentPayload }).sealed
  return createAttachmentOpener({
    client: {
      isUnlocked: () => openerUnlocked,
      openAttachment: (sealed, options) => session.openAttachment(sealed, options),
    },
    fetchMetadata: async (fileId) => {
      const spec = byId.get(fileId)
      if (!spec || spec.missing) throw new Error("not found")
      if (spec.plainBase64 !== undefined) return { id: fileId, encryption: null }
      const sealed = sealedOf(spec)
      return {
        id: fileId,
        encryption: {
          encVersion: sealed.encVersion,
          keyId: sealed.encKeyId,
          chunkSize: sealed.chunkSize,
          chunkCount: sealed.chunkCount,
          plaintextLength: spec.declaredLength ?? sealed.plaintextLength,
          noncePrefixBase64: sealed.noncePrefix,
          contentKeyWrappedBase64: sealed.contentKeyWrapped,
          contentKeyEpkBase64: sealed.contentKeyEpk,
        },
      }
    },
    fetchCiphertext: async (fileId) => {
      const spec = byId.get(fileId) as AttachmentFileSpec
      if (spec.plainBase64 !== undefined) return base64ToBytes(spec.plainBase64)
      const blob = sealedOf(spec).ciphertext
      return base64ToBytes(spec.flipAt === undefined ? blob : flip(blob, spec.flipAt))
    },
  })
}

interface ClientSearchCase {
  name: string
  currentNonce: string
  unlocked: boolean
  allowedAccountIds?: string[]
  request: {
    requestId: string
    turnNonce: string
    query: string
    limit?: number
    filters?: { accountIds?: string[] }
  }
}

/** The web's client search over the memory adapter: the posted body, or the refusal. */
async function runClientSearchCase(docs: MailIndexDocument[], c: ClientSearchCase) {
  const adapter = createMemorySearchIndexAdapter()
  await adapter.addMany(docs)
  const posts: unknown[] = []
  try {
    await answerClientSearch(
      {
        adapter,
        isUnlocked: () => c.unlocked,
        turnNonce: () => c.currentNonce,
        ...(c.allowedAccountIds ? { allowedAccountIds: c.allowedAccountIds } : {}),
        indexComplete: () => true,
        post: async (_id, body) => {
          posts.push(JSON.parse(JSON.stringify(body)))
        },
      },
      c.request,
    )
    return { posted: posts, refused: null }
  } catch (error) {
    return { posted: posts, refused: (error as Error).message }
  }
}

async function primitives(built: Built) {
  // Deterministic KATs: fixed inputs, so the port's HKDF/PBKDF2/AES-KW/AES-GCM
  // match WebCrypto byte for byte before any protocol code runs.
  const ikm = random(32)
  const salt = random(16)
  const spkiA = base64ToBytes(built.enrollment.keyring[0]?.ecdhSpki as string)
  const spkiB = random(91)
  const hkdf = [
    {
      label: "D1",
      ikm: b64(ikm),
      salt: "",
      info: b64(
        mailboxKdfInfo.sealKek({ userId: USER_ID, keyId: 7, recipientSpki: spkiA, epkSpki: spkiB }),
      ),
      okm: b64(
        await deriveSealKek({
          sharedSecret: ikm,
          userId: USER_ID,
          keyId: 7,
          recipientSpki: spkiA,
          epkSpki: spkiB,
        }),
      ),
    },
    {
      label: "D2",
      ikm: b64(ikm),
      salt: b64(salt),
      info: b64(
        mailboxKdfInfo.passkeyWrapKek({ userId: USER_ID, credentialId: built.credentialId }),
      ),
      okm: b64(
        await derivePasskeyWrapKek({
          prfSecret: ikm,
          salt,
          userId: USER_ID,
          credentialId: built.credentialId,
        }),
      ),
    },
    {
      label: "D5",
      ikm: b64(ikm),
      salt: "",
      info: b64(mailboxKdfInfo.fieldSubkey({ fieldName: "message.subject", entityId: "m-1" })),
      okm: b64(
        await deriveFieldSubkey({ contentKey: ikm, fieldName: "message.subject", entityId: "m-1" }),
      ),
    },
    {
      label: "D9",
      ikm: b64(ikm),
      salt: b64(salt),
      info: b64(mailboxKdfInfo.passphrasePbkdf2WrapKek({ userId: USER_ID })),
      okm: b64(await derivePassphrasePbkdf2WrapKek({ pbkdf2Output: ikm, salt, userId: USER_ID })),
    },
  ]

  const pbkdf2Salt = random(16)
  const nfkc = encodeUtf8(PASSPHRASE.normalize("NFKC"))
  const pbkdf2Key = await crypto.subtle.importKey("raw", nfkc, "PBKDF2", false, ["deriveBits"])
  const pbkdf2Out = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: pbkdf2Salt, iterations: 600_000 },
      pbkdf2Key,
      256,
    ),
  )

  const kek = random(32)
  const keyToWrap = random(32)
  const kwKey = await crypto.subtle.importKey("raw", kek, "AES-KW", false, ["wrapKey"])
  const handle = await crypto.subtle.importKey("raw", keyToWrap, "AES-GCM", true, ["encrypt"])
  const wrapped = new Uint8Array(await crypto.subtle.wrapKey("raw", handle, kwKey, "AES-KW"))

  const gcmKey = random(32)
  const iv = random(12)
  const aad = encodeUtf8("aad\u0000context")
  const plaintext = encodeUtf8("héllo, mailbox 📨")
  const gcm = await crypto.subtle.importKey("raw", gcmKey, "AES-GCM", false, ["encrypt"])
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, gcm, plaintext),
  )

  const hmacKey = random(32)
  const hmacData = encodeUtf8("liaison.mailbox.recovery.check.v1")
  const hmacHandle = await crypto.subtle.importKey(
    "raw",
    hmacKey,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )
  const hmac = new Uint8Array(await crypto.subtle.sign("HMAC", hmacHandle, hmacData))

  return {
    hkdf,
    pbkdf2: {
      passphrase: PASSPHRASE,
      nfkcUtf8: b64(nfkc),
      salt: b64(pbkdf2Salt),
      iterations: 600_000,
      output: b64(pbkdf2Out),
    },
    aesKw: { kek: b64(kek), key: b64(keyToWrap), wrapped: b64(wrapped) },
    aesGcm: {
      key: b64(gcmKey),
      iv: b64(iv),
      aad: b64(aad),
      plaintext: b64(plaintext),
      ciphertext: b64(ciphertext),
    },
    hmacSha256: { key: b64(hmacKey), data: b64(hmacData), mac: b64(hmac) },
    sha256: {
      data: b64(plaintext),
      digest: b64(new Uint8Array(await crypto.subtle.digest("SHA-256", plaintext))),
    },
  }
}

async function generate() {
  const built = await enroll(USER_ID, 1)
  const other = await enroll(USER_ID, 1)
  const { enrollment } = built
  const session = await unlocked(USER_ID, enrollment.keyring, built.wraps.passphrase)

  // --- positive: messages, conversations, drafts, attachments -------------
  const message = await sealMessageFixture(enrollment, {
    id: "11111111-1111-4111-8111-111111111111",
    subject: "Quarterly figures — Q4 ✓",
    textBody: "Hello,\n\nThe figures are attached.\n\nÀ bientôt",
    htmlBody:
      '<p>Hello,</p><p>The figures are <b>attached</b>.</p><img src="https://example.com/x.png">',
    snippet: "Hello, The figures are attached.",
  })
  const messageNoSnippet = await sealMessageFixture(enrollment, {
    id: "22222222-2222-4222-8222-222222222222",
    subject: "",
    textBody: "﻿starts with a byte order mark",
    htmlBody: "",
  })
  const messages = []
  for (const sealed of [message, messageNoSnippet]) {
    messages.push({
      sealed,
      expected: await session.openMessage(sealed, { withFieldKeys: true }),
      expectedDisplay: await session.openMessage(sealed),
    })
  }

  const conversationOwn = await sealConversationFixture(enrollment, {
    id: "33333333-3333-4333-8333-333333333333",
    subject: "Conversation subject",
    snippet: "conversation snippet",
  })
  const conversationPointed = await sealConversationFixture(enrollment, {
    id: "44444444-4444-4444-8444-444444444444",
    subject: "Pointed at a message",
    snippet: "the message's snippet",
    pointedAtMessageId: "55555555-5555-4555-8555-555555555555",
  })
  const conversations = []
  for (const fixture of [conversationOwn, conversationPointed]) {
    // The wire row names the source as `snippetSourceMessageId`; the web maps it
    // to `sourceMessageId` before opening (sealed-row.ts). Both are kept here.
    const sealed = { ...fixture, sourceMessageId: fixture.snippetSourceMessageId }
    conversations.push({
      sealed,
      expected: await session.openConversation(sealed, { withFieldKeys: true }),
    })
  }

  const draft = await sealApprovalDraftFixture(enrollment, {
    approvalRequestId: "66666666-6666-4666-8666-666666666666",
    subject: "Draft subject",
    textBody: "Draft body",
    htmlBody: "<p>Draft body</p>",
    note: "Agent note",
  })
  const approvalDrafts = [
    { sealed: draft, expected: await session.openApprovalDraft(draft, { withFieldKeys: true }) },
  ]

  const attachmentInputs: { fileId: string; size: number; chunkSize?: number }[] = [
    { fileId: "77777777-7777-4777-8777-777777777777", size: 70_000 },
    { fileId: "77777777-7777-4777-8777-777777777778", size: 0 },
    { fileId: "77777777-7777-4777-8777-777777777779", size: 96, chunkSize: 32 },
    { fileId: "77777777-7777-4777-8777-77777777777a", size: 100, chunkSize: 32 },
  ]
  const attachments = []
  for (const input of attachmentInputs) {
    const bytes = random(input.size)
    const sealed = await sealAttachmentFixture(enrollment, {
      fileId: input.fileId,
      bytes,
      chunkSize: input.chunkSize,
    })
    const opened = await session.openAttachment(sealed, { withFieldKeys: true })
    if (opened.bytesBase64 !== b64(bytes)) throw new Error("attachment fixture did not round trip")
    attachments.push({ sealed, expected: opened })
  }

  // --- attestation and acknowledgement ------------------------------------
  const attested = [
    {
      keyId: enrollment.entry.keyId,
      status: enrollment.entry.status,
      ecdhSpki: enrollment.entry.ecdhSpki,
      signSpki: enrollment.entry.signSpki,
    },
  ]
  const attestation = await signKeyringAttestation({
    signPrivateKey: built.privateKeys.signPrivate,
    userId: USER_ID,
    identities: attested,
  })
  const otherAttestation = await signKeyringAttestation({
    signPrivateKey: other.privateKeys.signPrivate,
    userId: USER_ID,
    identities: attested,
  })
  const ackRequest = {
    accountId: "88888888-8888-4888-8888-888888888888",
    nonce: "nonce-1",
    count: 2,
    idSetDigest: b64(await computeIdSetDigest(["m-2", "m-1"])),
    backfillCursor: "2026-12-01T00:00:00.000Z|m-2",
  }
  const ackSigned = await session.signAck(ackRequest)
  const ackStatement = encodeAckStatement({
    userId: USER_ID,
    accountId: ackRequest.accountId,
    keyId: ackSigned.keyId,
    nonce: ackRequest.nonce,
    count: ackRequest.count,
    idSetDigest: base64ToBytes(ackRequest.idSetDigest),
    backfillCursor: ackRequest.backfillCursor,
  })
  if (
    !(await verifyAck(
      enrollment.entry.signSpki,
      {
        userId: USER_ID,
        accountId: ackRequest.accountId,
        keyId: ackSigned.keyId,
        nonce: ackRequest.nonce,
        count: ackRequest.count,
        idSetDigest: base64ToBytes(ackRequest.idSetDigest),
        backfillCursor: ackRequest.backfillCursor,
      },
      base64ToBytes(ackSigned.signature),
    ))
  ) {
    throw new Error("the ack did not verify")
  }

  // --- negative vectors -----------------------------------------------------
  const otherSession = await unlocked(USER_ID, other.enrollment.keyring, other.wraps.passphrase)
  const forOther = await sealMessageFixture(other.enrollment, {
    id: message.id,
    subject: "sealed to another keyring",
    textBody: "x",
    htmlBody: "x",
  })
  const att = attachments[2]?.sealed as SealedAttachmentPayload
  const chunks = (() => {
    const body = base64ToBytes(att.ciphertext)
    const sealedChunk = att.chunkSize + 16
    const out: Uint8Array[] = []
    for (let i = 0; i < att.chunkCount; i++)
      out.push(body.subarray(i * sealedChunk, (i + 1) * sealedChunk))
    return out
  })()
  const join = (parts: Uint8Array[]) => {
    const total = parts.reduce((n, p) => n + p.length, 0)
    const out = new Uint8Array(total)
    let o = 0
    for (const p of parts) {
      out.set(p, o)
      o += p.length
    }
    return b64(out)
  }

  const negativeMessages: { name: string; sealed: SealedMessagePayload }[] = [
    {
      name: "tampered-subject-ciphertext",
      sealed: { ...message, subjectCiphertext: flip(message.subjectCiphertext as string, -1) },
    },
    {
      name: "tampered-body-iv",
      sealed: { ...message, textBodyCiphertext: flip(message.textBodyCiphertext as string, 2) },
    },
    {
      name: "downgrade-blob-version",
      sealed: { ...message, subjectCiphertext: setByte(message.subjectCiphertext as string, 0, 2) },
    },
    {
      name: "downgrade-blob-version-zero",
      sealed: { ...message, subjectCiphertext: setByte(message.subjectCiphertext as string, 0, 0) },
    },
    {
      name: "swapped-blob-key-id",
      sealed: {
        ...message,
        htmlBodyCiphertext: setByte(message.htmlBodyCiphertext as string, 1, 9),
      },
    },
    {
      name: "relocated-field",
      sealed: { ...message, subjectCiphertext: message.snippetCiphertext },
    },
    { name: "relocated-row", sealed: { ...message, id: messageNoSnippet.id } },
    { name: "wrong-keyring", sealed: forOther },
    {
      name: "tampered-wrapped-content-key",
      sealed: { ...message, contentKeyWrapped: flip(message.contentKeyWrapped, 5) },
    },
    { name: "swapped-epk", sealed: { ...message, contentKeyEpk: forOther.contentKeyEpk } },
    {
      name: "off-curve-epk",
      sealed: { ...message, contentKeyEpk: offCurveSpki(message.contentKeyEpk) },
    },
    { name: "unknown-key-id", sealed: { ...message, encKeyId: 2 } },
    {
      name: "truncated-blob",
      sealed: {
        ...message,
        subjectCiphertext: b64(base64ToBytes(message.subjectCiphertext as string).subarray(0, 29)),
      },
    },
  ]
  const negatives = []
  for (const n of negativeMessages) {
    negatives.push({
      name: n.name,
      op: "openMessage",
      sealed: n.sealed,
      expect: await errorCode(() => session.openMessage(n.sealed)),
    })
  }
  const negativeAttachments: { name: string; sealed: SealedAttachmentPayload }[] = [
    { name: "attachment-truncated", sealed: { ...att, ciphertext: join(chunks.slice(0, 2)) } },
    {
      name: "attachment-reordered",
      sealed: {
        ...att,
        ciphertext: join([
          chunks[1] as Uint8Array,
          chunks[0] as Uint8Array,
          chunks[2] as Uint8Array,
        ]),
      },
    },
    {
      name: "attachment-extra-chunk",
      sealed: { ...att, ciphertext: join([...chunks, chunks[2] as Uint8Array]) },
    },
    { name: "attachment-length-lie", sealed: { ...att, plaintextLength: att.plaintextLength - 1 } },
    { name: "attachment-count-lie", sealed: { ...att, chunkCount: att.chunkCount + 1 } },
    {
      name: "attachment-other-file",
      sealed: { ...att, fileId: attachments[3]?.sealed.fileId as string },
    },
    { name: "attachment-tampered-chunk", sealed: { ...att, ciphertext: flip(att.ciphertext, 40) } },
    { name: "attachment-downgrade-version", sealed: { ...att, encVersion: 2 } },
  ]
  for (const n of negativeAttachments) {
    negatives.push({
      name: n.name,
      op: "openAttachment",
      sealed: n.sealed,
      expect: await errorCode(() => session.openAttachment(n.sealed)),
    })
  }

  const unlocks = []
  const unlockCases: {
    name: string
    method: "passphrase" | "passkey_prf"
    secret: string
    wrap: WrapBlobPayload
    userId?: string
    keyring?: TestEnrollment["keyring"]
  }[] = [
    { name: "passphrase", method: "passphrase", secret: PASSPHRASE, wrap: built.wraps.passphrase },
    {
      name: "passkey",
      method: "passkey_prf",
      secret: b64(built.prfSecret),
      wrap: built.wraps.passkey,
    },
    {
      name: "wrong-passphrase",
      method: "passphrase",
      secret: WRONG_PASSPHRASE,
      wrap: built.wraps.passphrase,
    },
    {
      name: "passphrase-not-normalised-differently",
      method: "passphrase",
      secret: PASSPHRASE.normalize("NFKC"),
      wrap: built.wraps.passphrase,
    },
    {
      name: "wrong-prf",
      method: "passkey_prf",
      secret: b64(other.prfSecret),
      wrap: built.wraps.passkey,
    },
    {
      name: "legacy-passphrase",
      method: "passphrase",
      secret: PASSPHRASE,
      wrap: built.wraps.legacy,
    },
    {
      name: "wrong-user",
      method: "passphrase",
      secret: PASSPHRASE,
      wrap: built.wraps.passphrase,
      userId: OTHER_USER_ID,
    },
    {
      name: "keyring-of-another-account-key",
      method: "passphrase",
      secret: PASSPHRASE,
      wrap: built.wraps.passphrase,
      keyring: other.enrollment.keyring,
    },
    {
      name: "empty-keyring",
      method: "passphrase",
      secret: PASSPHRASE,
      wrap: built.wraps.passphrase,
      keyring: [],
    },
    {
      name: "tampered-wrap",
      method: "passphrase",
      secret: PASSPHRASE,
      wrap: {
        ...built.wraps.passphrase,
        wrappedAccountKey: flip(built.wraps.passphrase.wrappedAccountKey, 3),
      },
    },
    {
      name: "unknown-kdf",
      method: "passphrase",
      secret: PASSPHRASE,
      wrap: {
        ...built.wraps.passphrase,
        kdfParams: {
          ...(built.wraps.passphrase.kdfParams as object),
          kdf: "scrypt",
        } as WrapBlobPayload["kdfParams"],
      },
    },
    {
      name: "hostile-iterations",
      method: "passphrase",
      secret: PASSPHRASE,
      wrap: {
        ...built.wraps.passphrase,
        kdfParams: {
          ...(built.wraps.passphrase.kdfParams as object),
          iterations: 10_000_001,
        } as WrapBlobPayload["kdfParams"],
      },
    },
  ]
  for (const c of unlockCases) {
    const keyring = c.keyring ?? enrollment.keyring
    const userId = c.userId ?? USER_ID
    const code = await errorCode(() =>
      newSession().unlock({ userId, method: c.method, secret: c.secret, wrap: c.wrap, keyring }),
    )
    // The native build has no Argon2id (legacy-passphrase-kdf.native.ts): a
    // legacy row is refused BEFORE any derivation, as a format the app cannot
    // open, where the web (which has the KDF) runs it and reports a refusal.
    const expectNative =
      c.wrap.kdfParams?.kdf === undefined && c.method === "passphrase"
        ? "MAILBOX_PASSWORD_FORMAT_UNSUPPORTED"
        : code
    unlocks.push({
      name: c.name,
      userId,
      method: c.method,
      secret: c.secret,
      wrap: c.wrap,
      keyring,
      expect: code,
      expectNative,
    })
  }

  // --- the downgrade alarm (verifySyncBatch) -----------------------------
  const unsealed: SealedMessagePayload = {
    id: "99999999-9999-4999-8999-999999999991",
    encVersion: 0,
    encKeyId: 0,
    contentKeyWrapped: "",
    contentKeyEpk: "",
  }
  const notOpening: SealedMessagePayload = {
    ...forOther,
    id: "99999999-9999-4999-8999-999999999992",
  }
  const goodView = identityView(enrollment.entry, attestation)
  const injected = {
    ...identityView(other.enrollment.entry, otherAttestation),
    id: "identity-injected",
    keyId: 2,
  }
  const alarmCases = [
    { name: "clean", identities: [goodView], rows: [message, messageNoSnippet] },
    { name: "unsealed-row", identities: [goodView], rows: [message, unsealed] },
    { name: "unopenable-seal", identities: [goodView], rows: [notOpening, message] },
    {
      name: "unattested-identity",
      identities: [identityView(enrollment.entry, otherAttestation)],
      rows: [message],
    },
    { name: "injected-identity", identities: [goodView, injected], rows: [] },
    {
      name: "status-flipped",
      identities: [identityView(enrollment.entry, attestation, "retired")],
      rows: [],
    },
    { name: "empty-keyring", identities: [], rows: [] },
  ]
  const alarm = []
  for (const c of alarmCases) {
    const report = await verifySyncBatch({
      userId: USER_ID,
      identities: c.identities,
      trustedSignSpki: b64(enrollment.entry.signSpki),
      rows: c.rows,
      crypto: session,
      now: () => Date.parse("2026-12-01T00:00:00.000Z"),
    })
    alarm.push({
      name: c.name,
      userId: USER_ID,
      trustedSignSpki: b64(enrollment.entry.signSpki),
      identities: c.identities,
      rows: c.rows,
      expect: {
        kinds: report.findings.map((f) => ({ kind: f.kind, subject: f.subject })),
        verifiedIds: report.verifiedIds,
        identitiesAttested: report.identitiesAttested,
      },
    })
  }

  // --- MSEC-8: conversation rows and passkey wraps, refused ------------------
  const conversationNegatives: { name: string; sealed: Record<string, unknown> }[] = [
    {
      // A pointer row whose source names another message: the AAD names the
      // message the server CLAIMS, so the seal does not open.
      name: "conversation-pointer-to-other-message",
      sealed: {
        ...conversations[1]?.sealed,
        sourceMessageId: "55555555-5555-4555-8555-555555555556",
        snippetSourceMessageId: "55555555-5555-4555-8555-555555555556",
      },
    },
    {
      // A row sealed under its own conversation context, opened as a pointer.
      name: "conversation-own-context-opened-as-pointer",
      sealed: {
        ...conversations[0]?.sealed,
        sourceMessageId: message.id,
        snippetSourceMessageId: message.id,
      },
    },
    {
      // A pointer row stripped of its pointer: opened under the conversation context.
      name: "conversation-pointer-opened-as-own",
      sealed: { ...conversations[1]?.sealed, sourceMessageId: null, snippetSourceMessageId: null },
    },
    {
      name: "conversation-relocated-row",
      sealed: { ...conversations[0]?.sealed, id: conversationPointed.id },
    },
    {
      name: "conversation-tampered-subject",
      sealed: {
        ...conversations[0]?.sealed,
        subjectCiphertext: flip(conversations[0]?.sealed.subjectCiphertext as string, -1),
      },
    },
  ]
  for (const n of conversationNegatives) {
    negatives.push({
      name: n.name,
      op: "openConversation",
      sealed: n.sealed as unknown as SealedMessagePayload,
      expect: await errorCode(() =>
        session.openConversation(
          n.sealed as unknown as Parameters<MailboxSession["openConversation"]>[0],
        ),
      ),
    })
  }
  const passkeyParams = built.wraps.passkey.kdfParams as { salt: string; credentialId: string }
  const passkeyNegatives: { name: string; wrap: WrapBlobPayload }[] = [
    {
      name: "passkey-tampered-credential-id",
      wrap: {
        ...built.wraps.passkey,
        kdfParams: {
          ...passkeyParams,
          credentialId: flip(passkeyParams.credentialId, 0),
        } as WrapBlobPayload["kdfParams"],
      },
    },
    {
      name: "passkey-tampered-salt",
      wrap: {
        ...built.wraps.passkey,
        kdfParams: {
          ...passkeyParams,
          salt: flip(passkeyParams.salt, 0),
        } as WrapBlobPayload["kdfParams"],
      },
    },
  ]
  for (const c of passkeyNegatives) {
    const code = await errorCode(() =>
      newSession().unlock({
        userId: USER_ID,
        method: "passkey_prf",
        secret: b64(built.prfSecret),
        wrap: c.wrap,
        keyring: enrollment.keyring,
      }),
    )
    unlocks.push({
      name: c.name,
      userId: USER_ID,
      method: "passkey_prf" as const,
      secret: b64(built.prfSecret),
      wrap: c.wrap,
      keyring: enrollment.keyring,
      expect: code,
      expectNative: code,
    })
  }

  // --- client jobs: the sealed result (D7 under `client-job:<jobId>`) -------
  const jobId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
  const otherJobId = "cccccccc-cccc-4ccc-8ccc-cccccccccccd"
  const resultPlaintext = "Résumé: the figures arrived, two attachments ✓\nNext: reply by Friday."
  const sealedResults = []
  for (const [id, plaintext] of [
    [jobId, resultPlaintext],
    [otherJobId, ""],
  ] as const) {
    const shardId = `client-job:${id}`
    const blob = await session.sealIndexShard(shardId, plaintext)
    if ((await session.openIndexShard(shardId, blob)) !== plaintext) {
      throw new Error("sealed result did not round trip")
    }
    sealedResults.push({
      jobId: id,
      shardId,
      plaintext,
      blob,
      context: mailboxAad.index(USER_ID, shardId),
    })
  }
  const firstResult = sealedResults[0] as (typeof sealedResults)[number]
  const sealedResultNegatives = [
    { name: "result-of-another-job", shardId: `client-job:${otherJobId}`, blob: firstResult.blob },
    { name: "result-tampered", shardId: firstResult.shardId, blob: flip(firstResult.blob, -1) },
    { name: "result-tampered-iv", shardId: firstResult.shardId, blob: flip(firstResult.blob, 3) },
    {
      name: "result-downgrade-version",
      shardId: firstResult.shardId,
      blob: setByte(firstResult.blob, 0, 2),
    },
    {
      name: "result-truncated",
      shardId: firstResult.shardId,
      blob: b64(base64ToBytes(firstResult.blob).subarray(0, 29)),
    },
  ]
  const sealedResultRefusals = []
  for (const n of sealedResultNegatives) {
    sealedResultRefusals.push({
      ...n,
      expect: await errorCode(() => session.openIndexShard(n.shardId, n.blob)),
    })
  }
  sealedResultRefusals.push({
    name: "result-of-another-account",
    shardId: firstResult.shardId,
    blob: firstResult.blob,
    otherAccount: true,
    expect: await errorCode(() =>
      otherSession.openIndexShard(firstResult.shardId, firstResult.blob),
    ),
  })

  // --- client jobs: the turn (envelope prompt, the plaintext answers) ------
  const jobView = (payload: Record<string, unknown>, kind = "summarise"): ClientJobView => ({
    id: jobId,
    kind,
    status: "pending",
    accountId: "88888888-8888-4888-8888-888888888888",
    payload,
    attempts: 0,
    claimedBySession: null,
    claimedAt: null,
    leaseExpiresAt: null,
    expiresAt: null,
    completedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    hasResult: false,
  })
  const promptJobs = [
    jobView({
      conversationId: conversationOwn.id,
      messageIds: [message.id, messageNoSnippet.id],
      fromEmail: "ana@example.com",
      labels: ["Inbox", "Finance"],
      attachmentFilenames: ["q4.pdf", "notes ✓.txt"],
    }),
    jobView({ messageIds: [] }, "triage_label"),
    jobView(
      { messageIds: ["m-1", 7, null, "m-2"], fromEmail: "", labels: "Inbox" },
      "index_backfill",
    ),
    jobView({}, "migration_verify"),
  ]
  const jobPrompts = promptJobs.map((job) => ({ job, prompt: buildJobPrompt(job) }))

  const openedForJob = [messages[0]?.expectedDisplay as OpenedMessage]
  const ownNonce = "turn-nonce-own-0001"
  const req = (
    requestId: string,
    requestKind: AgentDecryptRequest["requestKind"],
    messageIds: string[],
    extra: Partial<AgentDecryptRequest> = {},
  ): AgentDecryptRequest => ({
    requestId,
    turnNonce: ownNonce,
    requestKind,
    messageIds,
    purpose: "summarise the queued mail",
    expiresAt: "2026-12-01T00:05:00.000Z",
    ...extra,
  })
  const base: ResponderCaseConfig = {
    unlocked: true,
    accessEnabled: true,
    openTurns: [ownNonce],
    scopeIds: [message.id],
    confirm: null,
  }
  const unknownId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
  const many = Array.from({ length: 26 }, (_, i) => `id-${i}`)
  const responderCases: {
    name: string
    config: ResponderCaseConfig
    requests: AgentDecryptRequest[]
  }[] = [
    {
      name: "read-own-turn",
      config: base,
      requests: [req("r-1", "mail.read", [message.id, unknownId])],
    },
    {
      name: "read-out-of-scope-is-served",
      config: { ...base, scopeIds: [] },
      requests: [req("r-1", "mail.read", [message.id])],
    },
    { name: "quote", config: base, requests: [req("r-1", "mail.quote", [message.id])] },
    {
      name: "turn-not-open",
      config: { ...base, openTurns: [] },
      requests: [req("r-1", "mail.read", [message.id])],
    },
    {
      name: "access-off",
      config: { ...base, accessEnabled: false },
      requests: [req("r-1", "mail.read", [message.id])],
    },
    {
      name: "locked",
      config: { ...base, unlocked: false },
      requests: [req("r-1", "mail.read", [message.id])],
    },
    { name: "no-ids", config: base, requests: [req("r-1", "mail.read", [])] },
    { name: "too-many-ids", config: base, requests: [req("r-1", "mail.read", many)] },
    {
      name: "requests-per-turn",
      config: base,
      requests: Array.from({ length: 9 }, (_, i) => req(`r-${i}`, "mail.read", [message.id])),
    },
    {
      name: "session-budget",
      config: { ...base, releasedThisSession: 2000 },
      requests: [req("r-1", "mail.read", [message.id])],
    },
    {
      name: "convert-cannot-ask",
      config: base,
      requests: [req("r-1", "mail.convert", [message.id])],
    },
    {
      name: "convert-out-of-scope",
      config: { ...base, confirm: true },
      requests: [req("r-1", "mail.convert", [message.id, unknownId])],
    },
    {
      name: "convert-declined",
      config: { ...base, confirm: false },
      requests: [req("r-1", "mail.convert", [message.id])],
    },
    {
      name: "convert-consented",
      config: { ...base, confirm: true },
      requests: [req("r-1", "mail.convert", [message.id], { disclosure: "Readable by the team." })],
    },
    {
      name: "attachment-without-opener",
      config: base,
      requests: [req("r-1", "mail.attachment", ["file-1"])],
    },
    {
      name: "other-app-read",
      config: { ...base, answerWithToken: true, openTurns: ["turn-of-another-app"] },
      requests: [
        req("r-1", "mail.read", [message.id], {
          turnNonce: "turn-of-another-app",
          answerToken: "tok-1",
        }),
      ],
    },
    {
      name: "other-app-without-token",
      config: { ...base, answerWithToken: true, openTurns: ["turn-of-another-app"] },
      requests: [req("r-1", "mail.read", [message.id], { turnNonce: "turn-of-another-app" })],
    },
    {
      name: "other-app-convert",
      config: { ...base, answerWithToken: true, openTurns: ["turn-of-another-app"], confirm: true },
      requests: [
        req("r-1", "mail.convert", [message.id], {
          turnNonce: "turn-of-another-app",
          answerToken: "tok-1",
        }),
      ],
    },
  ]
  const jobTurnResponder = []
  for (const c of responderCases) {
    jobTurnResponder.push({
      ...c,
      expect: await runResponderCase(c.config, c.requests, openedForJob),
    })
  }

  // --- gap (b): attachments answered by the responder, all or nothing --------
  const [att0, , att2, att3] = attachments.map((a) => a.sealed.fileId) as string[]
  const plainFile = "88888888-8888-4888-8888-888888888888"
  const missingFile = "99999999-9999-4999-8999-999999999999"
  const attachmentFiles: AttachmentFileSpec[] = [
    { fileId: att0 as string, attachment: 0 },
    { fileId: att2 as string, attachment: 2 },
    { fileId: plainFile, plainBase64: b64(encodeUtf8("not sealed, served as stored")) },
  ]
  const attachmentCases: {
    name: string
    config: ResponderCaseConfig
    openerUnlocked: boolean
    files: AttachmentFileSpec[]
    requests: AgentDecryptRequest[]
  }[] = [
    {
      name: "attachments-opened",
      config: base,
      openerUnlocked: true,
      files: attachmentFiles,
      requests: [req("r-1", "mail.attachment", [att0 as string, att2 as string, plainFile])],
    },
    {
      name: "attachment-too-large",
      config: base,
      openerUnlocked: true,
      files: [{ fileId: att3 as string, attachment: 3, declaredLength: 25 * 1024 * 1024 + 1 }],
      requests: [req("r-1", "mail.attachment", [att3 as string])],
    },
    {
      name: "attachments-too-large-together",
      config: base,
      openerUnlocked: true,
      files: [
        { fileId: att0 as string, attachment: 0 },
        { fileId: att3 as string, attachment: 3, declaredLength: 25 * 1024 * 1024 - 100 },
      ],
      requests: [req("r-1", "mail.attachment", [att0 as string, att3 as string])],
    },
    {
      name: "attachment-tampered-chunk",
      config: base,
      openerUnlocked: true,
      files: [
        { fileId: att0 as string, attachment: 0 },
        { fileId: att2 as string, attachment: 2, flipAt: 40 },
      ],
      requests: [req("r-1", "mail.attachment", [att0 as string, att2 as string])],
    },
    {
      name: "attachment-missing",
      config: base,
      openerUnlocked: true,
      files: [{ fileId: missingFile, missing: true }],
      requests: [req("r-1", "mail.attachment", [missingFile])],
    },
    {
      name: "attachment-locked-at-open",
      config: base,
      openerUnlocked: false,
      files: attachmentFiles,
      requests: [req("r-1", "mail.attachment", [att0 as string])],
    },
    {
      name: "attachment-other-app",
      config: { ...base, answerWithToken: true, openTurns: ["turn-of-another-app"] },
      openerUnlocked: true,
      files: attachmentFiles,
      requests: [
        req("r-1", "mail.attachment", [att2 as string], {
          turnNonce: "turn-of-another-app",
          answerToken: "tok-1",
        }),
      ],
    },
  ]
  const attachmentResponder = []
  for (const c of attachmentCases) {
    attachmentResponder.push({
      ...c,
      expect: await runResponderCase(
        c.config,
        c.requests,
        [],
        attachmentOpenerFor(session, attachments, c.files, c.openerUnlocked),
      ),
    })
  }

  // --- gap (b): the client search, memory adapter + answerClientSearch ------
  const searchDocs: MailIndexDocument[] = [
    {
      id: "s-1",
      accountId: "acc-1",
      conversationId: "c-1",
      sentAt: "2026-08-01T00:00:00.000Z",
      metadata: "ada@example.com grace@example.com inbox",
      content: "the pangolin invoice is overdue",
    },
    {
      id: "s-2",
      accountId: "acc-2",
      conversationId: "c-2",
      sentAt: "2026-09-01T00:00:00.000Z",
      metadata: "Lin.Wei@example.org starred",
      content: "Réunion: the pangolin budget, café ✓",
    },
    {
      id: "s-3",
      accountId: "acc-1",
      conversationId: "c-3",
      sentAt: "",
      metadata: "",
      content: "...pangolin... quarterly_numbers-2026",
    },
    ...Array.from({ length: 130 }, (_, i) => ({
      id: `bulk-${String(i).padStart(3, "0")}`,
      accountId: i % 2 === 0 ? "acc-1" : "acc-2",
      conversationId: "c-bulk",
      sentAt: `2026-07-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
      metadata: "newsletter@example.com",
      content: "weekly digest",
    })),
  ]
  const s = (
    name: string,
    query: string,
    extra: Partial<ClientSearchCase> & { limit?: number; accountIds?: string[] } = {},
  ): ClientSearchCase => ({
    name,
    currentNonce: "turn-search",
    unlocked: true,
    ...(extra.allowedAccountIds ? { allowedAccountIds: extra.allowedAccountIds } : {}),
    ...(extra.currentNonce ? { currentNonce: extra.currentNonce } : {}),
    ...(extra.unlocked === false ? { unlocked: false } : {}),
    request: {
      requestId: "q-1",
      turnNonce: "turn-search",
      query,
      ...(extra.limit !== undefined ? { limit: extra.limit } : {}),
      ...(extra.accountIds ? { filters: { accountIds: extra.accountIds } } : {}),
    },
  })
  const searchCases: ClientSearchCase[] = [
    s("one-word", "pangolin"),
    s("two-words-and", "pangolin invoice"),
    s("case-folded", "PANGOLIN Overdue"),
    s("address-part", "lin"),
    s("whole-address", "lin.wei@example.org"),
    s("accented-word-splits", "caf"),
    s("edge-punctuation", "quarterly_numbers-2026"),
    s("no-terms", "  ...  "),
    s("account-filter", "pangolin", { accountIds: ["acc-2"] }),
    s("default-limit", "digest"),
    s("limit-clamped-to-100", "digest", { limit: 500 }),
    s("small-limit", "digest", { limit: 3 }),
    s("zero-limit", "digest", { limit: 0 }),
    s("allowed-intersection", "pangolin", {
      accountIds: ["acc-1", "acc-9"],
      allowedAccountIds: ["acc-1"],
    }),
    s("allowed-default", "digest", { allowedAccountIds: ["acc-2"] }),
    s("allowed-refusal", "pangolin", { accountIds: ["acc-9"], allowedAccountIds: ["acc-1"] }),
    s("stale-nonce", "pangolin", { currentNonce: "turn-other", unlocked: false }),
    s("locked", "pangolin", { unlocked: false }),
  ]
  const clientSearch = { docs: searchDocs, cases: [] as unknown[] }
  for (const c of searchCases) {
    clientSearch.cases.push({ ...c, expect: await runClientSearchCase(searchDocs, c) })
  }

  // --- MSEC-1: the per-device MAC ledger (D8) --------------------------------
  const ledgerMeta = {
    [message.id]: { externalMessageId: "<q4@example.com>", receivedAt: "2026-11-30T10:00:00.000Z" },
    [messageNoSnippet.id]: { externalMessageId: "", receivedAt: "" },
  }
  const ledgerRows = []
  for (const row of [message, messageNoSnippet]) {
    const ledgerRow = await ledgerRowFromSealed(
      row,
      ledgerMeta[row.id] as { externalMessageId: string; receivedAt: string },
    )
    ledgerRows.push({ sealed: row, canonical: encodeCiphertextForDigest(row), ledgerRow })
  }
  const ledgerStore = memoryBlobStore()
  const ledger = await openMailboxLedger({ store: ledgerStore, userId: USER_ID, crypto: session })
  const entries = await ledger.append(ledgerRows.map((r) => r.ledgerRow))
  const statements = entries.map((entry, i) =>
    encodeLedgerStatement(entry, i, i === 0 ? "" : (entries[i - 1] as LedgerEntry).mac),
  )
  const storedBlob = ledgerStore.values.get(`mailbox-ledger:${USER_ID}`) as string
  const changed: SealedMessagePayload = {
    ...message,
    subjectCiphertext: forOther.subjectCiphertext,
    textBodyCiphertext: forOther.textBodyCiphertext,
  }
  if ((await ciphertextDigest(changed)) === (await ciphertextDigest(message))) {
    throw new Error("the changed row kept its digest")
  }
  const tamperedEntries = JSON.parse(storedBlob) as { entries: LedgerEntry[] }
  ;(tamperedEntries.entries[0] as LedgerEntry).ciphertextDigest = (
    ledgerRows[1] as (typeof ledgerRows)[number]
  ).ledgerRow.ciphertextDigest
  const ledgerCases: {
    name: string
    stored: string | null
    op: "verifyChain" | "verifyAgainstServer" | "open"
    serverRows?: SealedMessagePayload[]
    authoritative?: boolean
  }[] = [
    { name: "clean-chain", stored: storedBlob, op: "verifyChain" },
    {
      name: "clean-server",
      stored: storedBlob,
      op: "verifyAgainstServer",
      serverRows: [message, messageNoSnippet],
    },
    {
      name: "ciphertext-changed",
      stored: storedBlob,
      op: "verifyAgainstServer",
      serverRows: [changed, messageNoSnippet],
    },
    {
      name: "row-missing-page",
      stored: storedBlob,
      op: "verifyAgainstServer",
      serverRows: [message],
      authoritative: false,
    },
    {
      name: "row-missing-authoritative",
      stored: storedBlob,
      op: "verifyAgainstServer",
      serverRows: [message],
      authoritative: true,
    },
    { name: "chain-entry-edited", stored: JSON.stringify(tamperedEntries), op: "verifyChain" },
    { name: "chain-unreadable", stored: "{not json", op: "open" },
    {
      name: "chain-of-another-user",
      stored: JSON.stringify({ ...JSON.parse(storedBlob), userId: OTHER_USER_ID }),
      op: "verifyChain",
    },
  ]
  const ledgerVectors = []
  for (const c of ledgerCases) {
    ledgerVectors.push({
      name: c.name,
      stored: c.stored,
      op: c.op,
      serverRows: c.serverRows ?? [],
      authoritative: c.authoritative ?? false,
      expect: await runLedgerCase(session, {
        stored: c.stored,
        op: c.op,
        serverRows: c.serverRows ?? [],
        authoritative: c.authoritative ?? false,
      }),
    })
  }
  const accessStatement = agentMailAccessStatement(USER_ID, true, 1_764_547_200_000)
  const [accessMac] = await session.ledgerMac([accessStatement])
  await otherSession.lock()

  return {
    format: 1,
    note: "Generated by apps/web/scripts/native-mailbox-vectors.ts from the web mailbox code. Test keys only.",
    userId: USER_ID,
    passphrase: PASSPHRASE,
    prfSecret: b64(built.prfSecret),
    credentialId: b64(built.credentialId),
    accountKey: b64(enrollment.accountKey),
    keyring: enrollment.keyring,
    wraps: built.wraps,
    primitives: await primitives(built),
    unlocks,
    messages,
    conversations,
    approvalDrafts,
    attachments,
    attestation: {
      userId: USER_ID,
      signSpki: b64(enrollment.entry.signSpki),
      statement: b64(encodeKeyringStatement({ userId: USER_ID, identities: attested })),
      signature: b64(attestation),
      foreignSignature: b64(otherAttestation),
    },
    ack: {
      request: ackRequest,
      idsForDigest: ["m-2", "m-1"],
      statement: b64(ackStatement),
      signed: ackSigned,
    },
    negatives,
    alarm,
    sealedResults,
    sealedResultRefusals,
    jobPrompts,
    jobTurnResponder,
    attachmentResponder,
    clientSearch,
    ledger: {
      rows: ledgerRows,
      statements,
      entries,
      stored: storedBlob,
      cases: ledgerVectors,
    },
    agentMailAccess: {
      userId: USER_ID,
      enabled: true,
      at: 1_764_547_200_000,
      statement: accessStatement,
      mac: accessMac,
    },
    fieldSealCheck: {
      // sealedFieldMatches: AES-GCM ENCRYPT parity (the blob's own IV, header and AAD).
      fieldKey: messages[0]?.expected.fieldKeys?.subject,
      context: mailboxAad.messageSubject(message.id),
      blob: message.subjectCiphertext,
      plaintext: messages[0]?.expected.subject,
    },
  }
}

type Vectors = Awaited<ReturnType<typeof generate>>

async function verify(vectors: Vectors): Promise<string[]> {
  const problems: string[] = []
  const session = newSession()
  await session.unlock({
    userId: vectors.userId,
    method: "passphrase",
    secret: vectors.passphrase,
    wrap: vectors.wraps.passphrase,
    keyring: vectors.keyring,
  })
  const same = (a: unknown, b: unknown, what: string) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) problems.push(`${what} no longer matches`)
  }
  for (const m of vectors.messages) {
    same(
      await session.openMessage(m.sealed, { withFieldKeys: true }),
      m.expected,
      `message ${m.sealed.id}`,
    )
    same(await session.openMessage(m.sealed), m.expectedDisplay, `message display ${m.sealed.id}`)
  }
  for (const c of vectors.conversations) {
    same(
      await session.openConversation(c.sealed, { withFieldKeys: true }),
      c.expected,
      `conversation ${c.sealed.id}`,
    )
  }
  for (const d of vectors.approvalDrafts) {
    same(
      await session.openApprovalDraft(d.sealed, { withFieldKeys: true }),
      d.expected,
      "approval draft",
    )
  }
  for (const a of vectors.attachments) {
    same(
      await session.openAttachment(a.sealed, { withFieldKeys: true }),
      a.expected,
      `attachment ${a.sealed.fileId}`,
    )
  }
  for (const n of vectors.negatives) {
    const code =
      n.op === "openMessage"
        ? await errorCode(() => session.openMessage(n.sealed as SealedMessagePayload))
        : n.op === "openConversation"
          ? await errorCode(() =>
              session.openConversation(
                n.sealed as unknown as Parameters<MailboxSession["openConversation"]>[0],
              ),
            )
          : await errorCode(() => session.openAttachment(n.sealed as SealedAttachmentPayload))
    if (code !== n.expect) problems.push(`negative ${n.name}: ${code}, recorded ${n.expect}`)
    if (code === "NONE") problems.push(`negative ${n.name} opened`)
  }
  for (const u of vectors.unlocks) {
    const code = await errorCode(() =>
      newSession().unlock({
        userId: u.userId,
        method: u.method,
        secret: u.secret,
        wrap: u.wrap,
        keyring: u.keyring,
      }),
    )
    if (code !== u.expect) problems.push(`unlock ${u.name}: ${code}, recorded ${u.expect}`)
  }
  for (const a of vectors.alarm) {
    const report = await verifySyncBatch({
      userId: a.userId,
      identities: a.identities,
      trustedSignSpki: a.trustedSignSpki,
      rows: a.rows,
      crypto: session,
    })
    same(
      {
        kinds: report.findings.map((f) => ({ kind: f.kind, subject: f.subject })),
        verifiedIds: report.verifiedIds,
        identitiesAttested: report.identitiesAttested,
      },
      a.expect,
      `alarm ${a.name}`,
    )
  }
  for (const r of vectors.sealedResults) {
    const opened = await session.openIndexShard(r.shardId, r.blob)
    if (opened !== r.plaintext) problems.push(`sealed result ${r.jobId} no longer opens`)
  }
  for (const n of vectors.sealedResultRefusals) {
    if ("otherAccount" in n && n.otherAccount) continue
    const code = await errorCode(() => session.openIndexShard(n.shardId, n.blob))
    if (code !== n.expect) problems.push(`sealed result ${n.name}: ${code}, recorded ${n.expect}`)
    if (code === "NONE") problems.push(`sealed result ${n.name} opened`)
  }
  for (const p of vectors.jobPrompts)
    same(buildJobPrompt(p.job), p.prompt, `job prompt ${p.job.kind}`)
  const opened = [vectors.messages[0]?.expectedDisplay as OpenedMessage]
  for (const c of vectors.jobTurnResponder) {
    same(await runResponderCase(c.config, c.requests, opened), c.expect, `job turn ${c.name}`)
  }
  const fixtureAttachments = vectors.attachments as { sealed: SealedAttachmentPayload }[]
  for (const c of vectors.attachmentResponder) {
    same(
      await runResponderCase(
        c.config,
        c.requests,
        [],
        attachmentOpenerFor(session, fixtureAttachments, c.files, c.openerUnlocked),
      ),
      c.expect,
      `attachment ${c.name}`,
    )
  }
  for (const c of vectors.clientSearch.cases as (ClientSearchCase & { expect: unknown })[]) {
    same(
      await runClientSearchCase(vectors.clientSearch.docs, c),
      c.expect,
      `client search ${c.name}`,
    )
  }
  for (const c of vectors.ledger.cases) {
    same(await runLedgerCase(session, c), c.expect, `ledger ${c.name}`)
  }
  same(
    await session.ledgerMac(vectors.ledger.statements),
    vectors.ledger.entries.map((e) => e.mac),
    "ledger macs",
  )
  for (const r of vectors.ledger.rows) {
    same(
      await ciphertextDigest(r.sealed),
      r.ledgerRow.ciphertextDigest,
      `ledger digest ${r.sealed.id}`,
    )
  }
  same(
    await session.ledgerMac([vectors.agentMailAccess.statement]),
    [vectors.agentMailAccess.mac],
    "agent mail access mac",
  )
  const check = vectors.fieldSealCheck
  if (
    !(await sealedFieldMatches({
      fieldKey: base64ToBytes(check.fieldKey as string),
      context: check.context,
      blob: base64ToBytes(check.blob as string),
      plaintext: encodeUtf8(check.plaintext as string),
    }))
  ) {
    problems.push("field seal check no longer matches")
  }
  const signed = await session.signAck(vectors.ack.request)
  same(signed, vectors.ack.signed, "ack signature")
  await session.lock()
  return problems
}

if (process.argv.includes("--verify")) {
  const vectors = JSON.parse(readFileSync(OUT, "utf8")) as Vectors
  const problems = await verify(vectors)
  if (problems.length > 0) {
    console.error(problems.join("\n"))
    process.exit(1)
  }
  console.log(`mailbox vectors verified against the web code: ${OUT}`)
} else {
  const vectors = await generate()
  const problems = await verify(vectors)
  if (problems.length > 0) {
    console.error(problems.join("\n"))
    process.exit(1)
  }
  writeFileSync(OUT, `${JSON.stringify(vectors, null, 2)}\n`)
  console.log(`wrote ${OUT}`)
}
