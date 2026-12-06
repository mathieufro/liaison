// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for a private mailbox's keys and encryption mode
// (routes.ts, encryption-mode-routes.ts): the keyring, its unlock methods, the
// mailbox reset, the encryption settings and the owner's mode switch. The
// request schemas live here and the route files validate with them, so the
// contract and the validation are one definition (lib/native-contract.ts).
// Under NODE_ENV=test every answer of these routes is checked against the
// response declared here.
//
// The conversion work of a move to transparent (pending, batch, files, finish)
// runs in whichever app of the owner is unlocked: web, desktop or a phone.
// Left out on purpose: the cutover proof (`verify-decrypt`) and the `verify` mode of the sealed listing,
// which feed the browser's verification sweep (the phones never read the
// plaintext half); and key rotation, which no client offers yet.
//
// PURE: zod and type-only imports, so the contract generator loads it without
// the database.
import { totpStepUpSchema } from "@liaison/shared"
import { z } from "zod"
import { nativeTimestamp, registerNativeRoute } from "~/lib/native-contract"
import type { MailboxEncryptionMode } from "~/modules/mailbox-crypto/encryption-mode"
import type {
  ConversionCounts,
  MailboxConversion,
  MakePrivateResult,
} from "~/modules/mailbox-crypto/mode-switch"
import type { MailboxResetCounts } from "~/modules/mailbox-keys/reset"
import type { WrapType } from "~/modules/mailbox-keys/service"

/** Every wrap type a stored row may carry (the `user_key_wraps_type` check). */
const WRAP_TYPES = [
  "passkey_prf",
  "recovery_phrase",
  "passphrase",
] as const satisfies readonly WrapType[]
/**
 * The wrap types a client may still CREATE. `recovery_phrase` is readable (rows
 * enrolled before the phrase was retired keep working server side) but no new
 * one is accepted: nothing in the product generates or offers it any more.
 */
export const NEW_WRAP_TYPES = ["passkey_prf", "passphrase"] as const satisfies readonly WrapType[]

const ENCRYPTION_MODES = ["managed", "private"] as const satisfies readonly MailboxEncryptionMode[]
const CONVERSIONS = ["to_private", "to_managed"] as const satisfies readonly MailboxConversion[]

// ---------------------------------------------------------------------------
// Requests.
// ---------------------------------------------------------------------------

/** Base64, and short enough that a body cannot become a memory event. */
export const b64 = z
  .string()
  .min(1)
  .max(64 * 1024)
  .regex(/^[A-Za-z0-9+/]*={0,2}$/, "must be base64")

export const keyIdSchema = z.number().int().min(0).max(255)

export const wrapSchema = z.object({
  wrapType: z.enum(NEW_WRAP_TYPES),
  label: z.string().max(200).nullish(),
  credentialId: b64.nullish(),
  wrappedAccountKey: b64,
  kdfParams: z.record(z.string(), z.unknown()).nullish(),
  verifier: b64.nullish(),
})

// The four wrapped-private fields are OPTIONAL on the wire and required in
// practice. They are optional because a client older than migration 0041 does
// not send them and must still be able to enrol; they are what a fresh browser
// profile rebuilds the keyring from, so a client that omits them is choosing a
// keyring that dies with its browser. Zod strips unknown keys, so leaving them
// out of this schema silently discarded them, which is exactly how the loss
// happened in the first place.
export const keyringSchema = z.object({
  ecdhPublicKey: b64,
  signPublicKey: b64,
  keyId: keyIdSchema,
  attestation: b64,
  wrappedEcdhPrivate: b64.nullish(),
  wrappedSignPrivate: b64.nullish(),
  ecdhWrapIv: b64.nullish(),
  signWrapIv: b64.nullish(),
})

export const enrollSchema = keyringSchema.extend({ wraps: z.array(wrapSchema).min(1).max(10) })

export const alarmClearedSchema = z.object({
  findings: z
    .array(
      z.object({
        kind: z
          .string()
          .min(1)
          .max(64)
          .regex(/^[a-z][a-z-]*$/, "must be a finding kind"),
        subject: z.string().min(1).max(200),
        detectedAt: z.string().max(64).nullish(),
      }),
    )
    .min(1)
    .max(1000),
})

export const encryptionPreferenceSchema = z.object({ mode: z.enum(ENCRYPTION_MODES) })
export const encryptionPolicySchema = z.object({ allowPrivate: z.boolean() })
/** Starting a move to transparent: the step-up proof. Resuming one under way needs none. */
const MAX_TRANSPARENT_FIELD = 2_000_000
/** A D5 field subkey, base64: 32 bytes. */
const transparentFieldKey = z.string().max(64)
const transparentBatchItem = z.object({
  id: z.string().uuid(),
  contentKeyWrapped: z.string().min(1).max(4096),
  subject: z.string().max(MAX_TRANSPARENT_FIELD).nullable().optional(),
  textBody: z.string().max(MAX_TRANSPARENT_FIELD).nullable().optional(),
  htmlBody: z.string().max(MAX_TRANSPARENT_FIELD).nullable().optional(),
  snippet: z.string().max(MAX_TRANSPARENT_FIELD).nullable().optional(),
  rawHeaders: z.string().max(MAX_TRANSPARENT_FIELD).nullable().optional(),
  fieldKeys: z
    .object({
      subject: transparentFieldKey.optional(),
      textBody: transparentFieldKey.optional(),
      htmlBody: transparentFieldKey.optional(),
      snippet: transparentFieldKey.optional(),
      rawHeaders: transparentFieldKey.optional(),
    })
    .optional(),
})

/** POST .../make-transparent/batch: rows the owner's unlocked app opened, with the field keys they opened under. */
export const transparentBatchSchema = z.object({
  messages: z.array(transparentBatchItem).max(50).optional(),
  drafts: z.array(transparentBatchItem).max(50).optional(),
  conversations: z.array(transparentBatchItem).max(50).optional(),
})

/** GET .../make-transparent/pending. */
export const transparentPendingQuery = z.object({
  entity: z.enum(["messages", "drafts", "conversations", "files"]),
  after: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
})

/**
 * POST .../make-transparent/files/:fileId: the text fields of its multipart body,
 * the opened file's content key (`ck`) and field key (`fk`); the bytes are the
 * `file` part. Never query parameters: request lines end up in access logs.
 */
export const transparentFileFields = z.object({
  ck: z.string().min(1).max(4096),
  fk: z.string().min(1).max(128),
})

export const makeTransparentBeginSchema = z.object({
  currentPassword: z.string().min(1).max(1024).optional(),
  stepUpCode: z
    .string()
    .length(6, "Step-up code must be exactly 6 digits")
    .regex(/^\d+$/, "Step-up code must contain only digits")
    .optional(),
})

// ---------------------------------------------------------------------------
// Answers.
// ---------------------------------------------------------------------------

const isoTime = nativeTimestamp

/** service.ts IdentityView. The wrapped private halves are null on a pre-0041 row. */
const identityView = z.object({
  id: z.guid(),
  keyId: keyIdSchema,
  status: z.enum(["active", "retired"]),
  ecdhPublicKey: z.string(),
  signPublicKey: z.string(),
  attestation: z.string(),
  createdAt: isoTime,
  retiredAt: isoTime.nullable(),
  wrappedEcdhPrivate: z.string().nullable(),
  wrappedSignPrivate: z.string().nullable(),
  ecdhWrapIv: z.string().nullable(),
  signWrapIv: z.string().nullable(),
})

/** service.ts WrapMetadataView: metadata only, never the wrapped Account Key. */
const wrapMetadataView = z.object({
  id: z.guid(),
  type: z.enum(WRAP_TYPES),
  label: z.string().nullable(),
  createdAt: isoTime,
  lastUsedAt: isoTime.nullable(),
})

const keyringListing = z.object({
  identities: z.array(identityView),
  wraps: z.array(wrapMetadataView),
})

/** Mailboxes whose import could not be queued now (the server's sweep retries them). */
const importDeferredMeta = z.object({ importDeferredAccountIds: z.array(z.guid()) })

const resetCounts = z.object({
  accounts: z.number().int(),
  messages: z.number().int(),
  conversations: z.number().int(),
  drafts: z.number().int(),
  files: z.number().int(),
  approvalsCancelled: z.number().int(),
  approvalPayloadsCleared: z.number().int(),
  approvalEventsDeleted: z.number().int(),
  approvalEventsCleared: z.number().int(),
  threadsDeleted: z.number().int(),
  threadsNeutralised: z.number().int(),
  ticketLinksCleared: z.number().int(),
  clientJobs: z.number().int(),
  wraps: z.number().int(),
  identities: z.number().int(),
}) satisfies z.ZodType<MailboxResetCounts>

/** encryption-mode.ts MailboxEncryptionSettings. */
const encryptionSettings = z.object({
  deploymentDefault: z.enum(ENCRYPTION_MODES),
  allowManaged: z.boolean(),
  allowPrivate: z.boolean(),
  preference: z.enum(ENCRYPTION_MODES).nullable(),
  effective: z.enum(ENCRYPTION_MODES),
  canMakeTransparent: z.boolean(),
})

const conversionCounts = z.object({
  messages: z.number().int(),
  drafts: z.number().int(),
  conversations: z.number().int(),
  files: z.number().int(),
}) satisfies z.ZodType<ConversionCounts>

/** mode-switch.ts transparentProgress: what is still sealed to the owner alone. */
const transparentProgressBody = z.object({
  remaining: z.number().int(),
  counts: conversionCounts,
  conversion: z.enum(CONVERSIONS).nullable(),
})

/** service.ts getMigrationState; null before the owner ever enrolled. */
const migrationState = z
  .object({
    userId: z.guid(),
    orgId: z.guid(),
    enrolledAt: isoTime.nullable(),
    backfillStartedAt: isoTime.nullable(),
    backfillCompletedAt: isoTime.nullable(),
    messagesTotal: z.number().int().nullable(),
    messagesSealed: z.number().int().nullable(),
    clientVerifiedAt: isoTime.nullable(),
    clientAckCount: z.number().int().nullable(),
    clientAckKeyId: z.number().int().nullable(),
    plaintextPurgedAt: isoTime.nullable(),
    derivativesPurgedAt: isoTime.nullable(),
    meiliPurgedAt: isoTime.nullable(),
    backupsClearAfter: isoTime.nullable(),
  })
  .nullable()

const accountParam = z.object({ accountId: z.guid() })
const fileParam = z.object({ accountId: z.guid(), fileId: z.guid() })
const wrapParam = z.object({ id: z.guid() })

// ---------------------------------------------------------------------------
// Routes: /api/mailbox-keys.
// ---------------------------------------------------------------------------

registerNativeRoute({
  method: "GET",
  path: "/api/mailbox-keys/me",
  operationId: "getMailboxKeyring",
  summary:
    "The caller's mailbox keyring: every identity (public keys and the wrapped private halves) and the metadata of each unlock method. Never a wrapped Account Key.",
  auth: "bearer",
  response: keyringListing,
})

registerNativeRoute({
  method: "POST",
  path: "/api/mailbox-keys/enroll",
  operationId: "enrollMailboxKeyring",
  summary:
    "Enroll the caller's first mailbox keyring with at least a mailbox password wrap (201), or answer the keyring already on file and re-arm suspended mailboxes (200).",
  auth: "bearer",
  requestBody: enrollSchema,
  status: [201, 200],
  response: keyringListing.extend({ identityId: z.guid(), keyId: keyIdSchema }),
  meta: importDeferredMeta,
})

registerNativeRoute({
  method: "POST",
  path: "/api/mailbox-keys/arm",
  operationId: "armMailboxes",
  summary:
    "Lift the caller's suspended personal mailboxes back to syncing, for an owner who already holds an active keyring. Answers the mailboxes it moved.",
  auth: "bearer",
  response: z.object({ moved: z.array(z.guid()) }),
  meta: importDeferredMeta,
})

registerNativeRoute({
  method: "POST",
  path: "/api/mailbox-keys/reset",
  operationId: "resetMailbox",
  summary:
    "Forgot the mailbox password: delete the caller's keyring and every encrypted copy of their personal mail, keep the connections, and re-download after the next enrollment. Needs a step-up proof.",
  auth: "bearer",
  requestBody: totpStepUpSchema,
  response: z.object({
    accountIds: z.array(z.guid()),
    counts: resetCounts,
    searchDocumentsDeleted: z.boolean(),
  }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/mailbox-keys/wraps/:id/blob",
  operationId: "getMailboxWrapBlob",
  summary:
    "One unlock method's wrapped Account Key and its KDF parameters, to unlock the mailbox on this device. Rate limited per user; 404 for a wrap that is not the caller's.",
  auth: "bearer",
  pathParams: wrapParam,
  response: z.object({
    wrappedAccountKey: z.string(),
    kdfParams: z.record(z.string(), z.unknown()).nullable(),
  }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/mailbox-keys/wraps",
  operationId: "addMailboxWrap",
  summary: "Add an unlock method (a passkey or a mailbox password) to the caller's keyring.",
  auth: "bearer",
  requestBody: wrapSchema,
  status: 201,
  response: wrapMetadataView,
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/mailbox-keys/wraps/:id",
  operationId: "deleteMailboxWrap",
  summary:
    "Remove one of the caller's unlock methods. Refused (409) for the only one left and for the last mailbox password.",
  auth: "bearer",
  pathParams: wrapParam,
  response: z.object({ deleted: z.literal(true) }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/mailbox-keys/integrity-alarm-cleared",
  operationId: "recordMailboxIntegrityAlarmCleared",
  summary:
    "Record in the audit trail that the owner cleared this device's mailbox integrity warning, and which findings it covered. Clears nothing on the server.",
  auth: "bearer",
  requestBody: alarmClearedSchema,
  response: z.object({ recorded: z.literal(true), clearedAt: isoTime }),
})

// ---------------------------------------------------------------------------
// Routes: /api/mailbox.
// ---------------------------------------------------------------------------

registerNativeRoute({
  method: "GET",
  path: "/api/mailbox/migration-state",
  operationId: "getMailboxMigrationState",
  summary:
    "The caller's mailbox encryption ledger (enrollment, backfill, verification and purge milestones), or null before they ever enrolled.",
  auth: "bearer",
  response: migrationState,
})

/**
 * sync-cursor.ts `SealedListingItem`, `sealed` mode. Open (loose) on purpose:
 * the same route's `verify` mode, which only the browser's verification sweep
 * reads, adds the plaintext half to each item, and that half is not part of
 * the phones' contract.
 */
const sealedListingItem = z.looseObject({
  sealed: z.object({
    id: z.guid(),
    encVersion: z.number().int(),
    encKeyId: z.number().int().nullable(),
    contentKeyWrapped: z.string().nullable(),
    contentKeyEpk: z.string().nullable(),
    subjectCiphertext: z.string().nullable(),
    textBodyCiphertext: z.string().nullable(),
    htmlBodyCiphertext: z.string().nullable(),
    snippetCiphertext: z.string().nullable(),
  }),
  envelope: z.object({
    accountId: z.guid(),
    conversationId: z.guid(),
    sentAt: isoTime.nullable(),
    /** Correspondents and labels, flattened: cleartext on the server anyway. */
    metadata: z.string(),
  }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/mailbox/sync-cursor",
  operationId: "listSealedMailboxMessages",
  summary:
    "The caller's own sealed messages (ciphertext and the cleartext envelope, rows with enc_version > 0 only), for a client that opens them itself: by id (`ids`, at most 200 uuids; an id that is not the caller's simply does not come back) or as a walk over the change cursor (`cursor`, `limit` up to 200). `done` is true on a short page.",
  auth: "bearer",
  query: z.object({
    /** Comma-separated message uuids: the named rows only, at most 200. */
    ids: z.string().optional(),
    /** The `cursor` of the previous page; absent starts the walk. */
    cursor: z.string().optional(),
    /** Page size, 1 to 200 (default 50). Ignored with `ids`. */
    limit: z.string().optional(),
    /** Only the sealed listing: the plaintext `verify` mode is not part of this contract. */
    mode: z.literal("sealed").optional(),
  }),
  response: z.object({
    cursor: z.string(),
    done: z.boolean(),
    total: z.number().int().min(0),
    items: z.array(sealedListingItem),
  }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/mailbox/verify-nonce",
  operationId: "issueMailboxVerifyNonce",
  summary:
    "Issue a fresh nonce for the mailbox cutover proof, with the backfill cursor and the number of messages the proof must cover.",
  auth: "bearer",
  response: z.object({
    nonce: z.string().min(1),
    expiresAt: isoTime,
    /** Empty when the backfill never recorded a cursor. */
    backfillCursor: z.string(),
    messageCount: z.number().int().min(0),
  }),
})

// ---------------------------------------------------------------------------
// Routes: /api/mailbox/encryption.
// ---------------------------------------------------------------------------

registerNativeRoute({
  method: "GET",
  path: "/api/mailbox/encryption",
  operationId: "getMailboxEncryptionSettings",
  summary:
    "How the caller's mailboxes are encrypted at rest: the deployment default, the org switch, their own pick, what a new mailbox gets, and whether they may change the org switch.",
  auth: "bearer",
  response: encryptionSettings.extend({ canSetPolicy: z.boolean() }),
})

registerNativeRoute({
  method: "PUT",
  path: "/api/mailbox/encryption/preference",
  operationId: "setMailboxEncryptionPreference",
  summary:
    "Set the caller's pick (transparent or private) for the mailboxes they connect from now on. Refused (409) when the org or the deployment does not offer it.",
  auth: "bearer",
  requestBody: encryptionPreferenceSchema,
  response: encryptionSettings,
})

registerNativeRoute({
  method: "PUT",
  path: "/api/mailbox/encryption/policy",
  operationId: "setMailboxEncryptionPolicy",
  summary:
    "Mail administrators: allow or stop private mailboxes in the organization. Turning it off changes new mailboxes only.",
  auth: "bearer",
  requestBody: encryptionPolicySchema,
  response: encryptionSettings,
})

registerNativeRoute({
  method: "POST",
  path: "/api/mailbox/encryption/accounts/:accountId/make-private",
  operationId: "makeMailboxPrivate",
  summary:
    "Make one of the caller's transparent mailboxes private, or finish an interrupted move; runs to the end and answers what it re-sealed. A mailbox already private answers done with nothing moved.",
  auth: "bearer",
  pathParams: accountParam,
  response: conversionCounts.extend({ done: z.boolean() }) satisfies z.ZodType<MakePrivateResult>,
})

registerNativeRoute({
  method: "POST",
  path: "/api/mailbox/encryption/accounts/:accountId/make-transparent",
  operationId: "startMailboxTransparent",
  summary:
    "Start making one of the caller's private mailboxes transparent (needs a step-up proof), or resume a move under way (none needed). The conversion itself runs in an unlocked desktop or web app; answers what is still private.",
  auth: "bearer",
  pathParams: accountParam,
  requestBody: makeTransparentBeginSchema,
  response: transparentProgressBody,
})

registerNativeRoute({
  method: "GET",
  path: "/api/mailbox/encryption/accounts/:accountId/make-transparent",
  operationId: "getMailboxTransparentProgress",
  summary:
    "What is still sealed to the owner alone in one of the caller's mailboxes, and which move (if any) is under way.",
  auth: "bearer",
  pathParams: accountParam,
  response: transparentProgressBody,
})

/** One private-sealed row of a mailbox on its way to transparent: its sealed fields, base64. */
const transparentPendingItem = z.looseObject({
  id: z.string(),
  encVersion: z.number().int().optional(),
  encKeyId: z.number().int().optional(),
  contentKeyWrapped: z.string().nullable().optional(),
  contentKeyEpk: z.string().nullable().optional(),
  subjectCiphertext: z.string().nullable().optional(),
  textBodyCiphertext: z.string().nullable().optional(),
  htmlBodyCiphertext: z.string().nullable().optional(),
  snippetCiphertext: z.string().nullable().optional(),
  rawHeadersCiphertext: z.string().nullable().optional(),
  bodyCiphertext: z.string().nullable().optional(),
  sourceMessageId: z.string().nullable().optional(),
})

registerNativeRoute({
  method: "GET",
  path: "/api/mailbox/encryption/accounts/:accountId/make-transparent/pending",
  operationId: "listMailboxTransparentPending",
  summary:
    "During a move to transparent: one page of what is still sealed to the owner alone (messages, drafts, conversations: their sealed fields; files: their ids), for the owner's unlocked app to open.",
  auth: "bearer",
  pathParams: accountParam,
  query: transparentPendingQuery,
  response: z.object({ items: z.array(transparentPendingItem), next: z.string().nullable() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/mailbox/encryption/accounts/:accountId/make-transparent/batch",
  operationId: "applyMailboxTransparentBatch",
  summary:
    "During a move to transparent: rows the owner's unlocked app opened, each with the field keys it opened under; the server keeps only what re-seals to the stored row and seals it under the mailbox key.",
  auth: "bearer",
  pathParams: accountParam,
  requestBody: transparentBatchSchema,
  response: z.object({ resealed: z.number().int(), skipped: z.array(z.string()) }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/mailbox/encryption/accounts/:accountId/make-transparent/files/:fileId",
  operationId: "applyMailboxTransparentFile",
  summary:
    "During a move to transparent: one attachment the owner's unlocked app opened, as a multipart/form-data body with text fields `ck` (its content key) and `fk` (the field key it opened under) and a `file` part (the opened bytes, up to 25 MiB); written only when the bytes re-seal to the stored object. The keys are never sent in the URL.",
  auth: "bearer",
  pathParams: fileParam,
  requestBody: { contentType: ["multipart/form-data"], maxBytes: 25 * 1024 * 1024 },
  response: z.object({ resealed: z.boolean() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/mailbox/encryption/accounts/:accountId/make-transparent/finish",
  operationId: "finishMailboxTransparent",
  summary:
    "During a move to transparent: flip the mailbox once nothing is sealed to the owner alone any more; otherwise answers what remains.",
  auth: "bearer",
  pathParams: accountParam,
  response: z.object({ done: z.boolean(), remaining: z.number().int(), counts: conversionCounts }),
})
