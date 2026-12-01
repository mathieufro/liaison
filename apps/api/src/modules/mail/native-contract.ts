// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the mail module (routes.ts, mounted at
// /api/mail): the inbox list and search, a conversation and its messages, the
// mailboxes, their assignees and sync, drafts and their send, and the
// composer's recipient check. The request schemas live here and routes.ts
// validates with them, so the contract and the validation are one definition
// (lib/native-contract.ts). Under NODE_ENV=test every answer of these routes is
// checked against the response declared here.
//
// Left out: GET /api/mail/image-proxy, which answers image bytes (its own
// registration lives with the files contract).
//
// The answers are the handlers' real projections (service.ts). Two of them are
// raw database rows (PATCH conversations/:id, PATCH accounts/:id), so they are
// snake_case. Timestamps read with raw SQL are Postgres' own text form
// (`2026-11-30 19:22:05.123+00`), not ISO; the contact row (a drizzle select)
// carries ISO strings. A sealed (end to end encrypted) field is base64 in the
// projections; the raw conversation row carries its bytea columns as Node's
// Buffer JSON (`{type: "Buffer", data: [...]}`).
//
// PURE: zod and type-only imports, so the contract generator loads it without
// the database.
import { z } from "zod"
import type { contacts } from "~/db/schema/kernel"
import { registerNativeRoute } from "~/lib/native-contract"
import type { MailCategory } from "~/modules/mail/category"
import type { MailProviderId } from "~/modules/mail/provider-ids"
import type { MailboxConversion } from "~/modules/mailbox-crypto/mode-switch"

/** Recipients per field (to, cc, bcc) of one draft: far above any real send. */
export const MAX_RECIPIENTS = 500

export const CONVERSATION_STATUSES = ["open", "archived", "trashed", "escalated"] as const
const MAIL_CATEGORIES = ["primary", "other", "all"] as const satisfies readonly MailCategory[]
const PROVIDER_IDS = ["gmail"] as const satisfies readonly MailProviderId[]
const CONVERSIONS = ["to_private", "to_managed"] as const satisfies readonly MailboxConversion[]
const ENCRYPTION_STATES = [
  "none",
  "pending_enrollment",
  "ready",
  "blocked",
  "paused",
  "managed",
] as const
const LAWFUL_BASES = ["consent", "customer", "professional_interest", "generic_address"] as const

// ---------------------------------------------------------------------------
// Requests.
// ---------------------------------------------------------------------------

const draftAddress = z.object({ name: z.string().optional(), email: z.string().email() })
const draftAddresses = z.array(draftAddress).max(MAX_RECIPIENTS)

// A reply draft is created with the recipients and subject its send will use,
// so a draft that got an attachment before any text still reads as that reply
// in Drafts instead of "(No recipients) / (No subject)".
export const createDraftBody = z.object({
  accountId: z.string().uuid(),
  conversationId: z.string().uuid().optional(),
  replyToMessageId: z.string().uuid().optional(),
  to: draftAddresses.optional(),
  cc: draftAddresses.optional(),
  subject: z.string().optional(),
})

// A draft on an end-to-end encrypted mailbox arrives ALREADY SEALED: the
// client seals before the request leaves it, so an unsent draft is never
// plaintext at rest. The plaintext fields stay on the schema because non-ready
// mailboxes still use them; `updateDraft` refuses a non-empty plaintext field
// for a `ready` account (400, message starting MAILBOX_PLAINTEXT_DRAFT_REFUSED).
export const updateDraftBody = z.object({
  to: draftAddresses.optional(),
  cc: draftAddresses.optional(),
  bcc: draftAddresses.optional(),
  subject: z.string().optional(),
  htmlBody: z.string().optional(),
  textBody: z.string().optional(),
  bodyCiphertext: z.string().base64().optional(),
  subjectCiphertext: z.string().base64().optional(),
  contentKeyWrapped: z.string().base64().optional(),
  contentKeyEpk: z.string().base64().optional(),
  encKeyId: z.number().int().min(0).max(255).optional(),
})

export const sendDraftBody = z.object({
  to: draftAddresses.optional(),
  cc: draftAddresses.optional(),
  bcc: draftAddresses.optional(),
  subject: z.string().optional(),
  htmlBody: z.string(),
  textBody: z.string(),
  // Send again a draft whose earlier send may already have been delivered
  // (it answered 409 mail_send_outcome_unknown): the person said so.
  confirmResend: z.boolean().optional(),
})

export const updateConversationBody = z.object({
  status: z.enum(CONVERSATION_STATUSES).optional(),
  isRead: z.boolean().optional(),
  isStarred: z.boolean().optional(),
  assignedTo: z.string().uuid().nullable().optional(),
})

export const imagePreferenceBody = z.object({
  senderDomain: z.string().trim().min(1),
})

export const updateProviderBody = z.object({
  enabled: z.boolean(),
})

// The inbox search box over the WHOLE view, not only the pages the list has
// loaded. POST so the text stays out of URLs and access logs. A request carries
// `query` (accounts the server can read) or `messageIds` (what the client's own
// index matched over a private mailbox, whose text never leaves it), never both.
export const searchConversationsBody = z
  .object({
    query: z.string().trim().min(1).max(200).optional(),
    messageIds: z.array(z.string().uuid()).min(1).max(200).optional(),
    accountIds: z.array(z.string().uuid()).min(1).max(100),
    status: z.string().max(32).optional(),
    ownership: z.literal("personal").optional(),
    isRead: z.boolean().optional(),
    isStarred: z.boolean().optional(),
    assignedTo: z.string().uuid().optional(),
    category: z.enum(MAIL_CATEGORIES).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .refine((body) => (body.query === undefined) !== (body.messageIds === undefined), {
    message: "send either query or messageIds",
  })

export const accountVisibilityBody = z.object({
  visibility: z.enum(["personal", "shared"]),
})

export const composeCheckBody = z.object({
  to: z.array(z.string().max(320)).max(MAX_RECIPIENTS).default([]),
  cc: z.array(z.string().max(320)).max(MAX_RECIPIENTS).default([]),
  bcc: z.array(z.string().max(320)).max(MAX_RECIPIENTS).default([]),
})

const idParam = z.object({ id: z.guid() })

// ---------------------------------------------------------------------------
// Answers.
// ---------------------------------------------------------------------------

/** A timestamp as the wire carries it (Postgres text form from raw SQL, or ISO). */
const timestamp = z.string().min(1)
/** A sealed column, base64; null when the row is not sealed. */
const sealed = z.string().nullable()
/** A bytea column of a raw row, as Node's Buffer serialises to JSON. */
const byteaJson = z.object({ type: z.literal("Buffer"), data: z.array(z.number().int()) })
/** A mail address as the sync and the composer store it. */
const mailAddress = z.object({ email: z.string(), name: z.string().nullish() })
const labels = z.array(z.string())

const providerSummary = z.object({
  id: z.enum(PROVIDER_IDS),
  label: z.string(),
  kind: z.literal("oauth2"),
  enabled: z.boolean(),
  /** The deployment or the org holds OAuth client credentials for it. */
  integrationConfigured: z.boolean(),
  configurationSource: z.enum(["org", "deployment"]).nullable(),
  supportedOwnerTypes: z.array(z.enum(["user", "org"])),
})

/** The envelope and sealed half shared by the list row and the conversation header. */
const conversationEnvelope = {
  id: z.guid(),
  accountId: z.guid(),
  subject: z.string().nullable(),
  snippet: z.string().nullable(),
  subjectCiphertext: sealed,
  snippetCiphertext: sealed,
  contentKeyWrapped: sealed,
  contentKeyEpk: sealed,
  encKeyId: z.number().int().nullable(),
  /** 0 plaintext, 1 sealed by the client (open with the mailbox keys). */
  encVersion: z.number().int(),
  /** Set when the sealed fields are a copy of that message's ciphertext (open under its AAD). */
  snippetSourceMessageId: z.guid().nullable(),
  contactId: z.guid().nullable(),
  assignedTo: z.guid().nullable(),
  status: z.enum(CONVERSATION_STATUSES),
  labels,
  isRead: z.boolean(),
  isStarred: z.boolean(),
  /** The team discussion thread about this conversation, once one exists. */
  internalThreadId: z.guid().nullable(),
  lastMessageAt: timestamp.nullable(),
  messageCount: z.number().int(),
  escalatedTicketId: z.guid().nullable(),
  /** The escalated ticket's display handle (`ticket-B2B-12`). */
  escalatedTicketHandle: z.string().nullable(),
  escalatedTicketStatus: z.string().nullable(),
}

const conversationListRow = z.object({
  ...conversationEnvelope,
  /** The latest inbound message's sender (else the latest message's). */
  senderName: z.string().nullable(),
  senderEmail: z.string().nullable(),
})

const conversationListMeta = z.object({
  limit: z.number().int(),
  /** Every conversation matching the filters, on every page. */
  total: z.number().int(),
  /** Pass as `cursor` for the next page; null on the last one. */
  nextCursor: timestamp.nullable(),
})

const attachment = z.object({
  id: z.guid(),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number(),
  disposition: z.enum(["inline", "attachment"]),
  contentId: z.string().nullable(),
  ordinal: z.number().int(),
})

const message = z.object({
  id: z.guid(),
  conversationId: z.guid(),
  accountId: z.guid(),
  externalMessageId: z.string().nullable(),
  externalProviderId: z.string().nullable(),
  inReplyTo: z.string().nullable(),
  messageReferences: z.array(z.string()),
  fromAddress: mailAddress.nullable(),
  toAddresses: z.array(mailAddress),
  ccAddresses: z.array(mailAddress),
  bccAddresses: z.array(mailAddress),
  subject: z.string().nullable(),
  textBody: z.string().nullable(),
  /** Inline images' `cid:` URLs are rewritten to `/api/files/:id/inline`. */
  htmlBody: z.string().nullable(),
  snippet: z.string().nullable(),
  subjectCiphertext: sealed,
  textBodyCiphertext: sealed,
  htmlBodyCiphertext: sealed,
  snippetCiphertext: sealed,
  rawHeadersCiphertext: sealed,
  contentKeyWrapped: sealed,
  contentKeyEpk: sealed,
  encKeyId: z.number().int().nullable(),
  encVersion: z.number().int(),
  direction: z.enum(["inbound", "outbound"]),
  sentAt: timestamp.nullable(),
  isRead: z.boolean(),
  isStarred: z.boolean(),
  labels,
  /** The member who sent an outbound message from Liaison. */
  sentByUser: z
    .object({ id: z.guid(), name: z.string(), avatarUrl: z.string().nullable() })
    .nullable(),
  attachments: z.array(attachment),
})

type ContactRow = typeof contacts.$inferSelect
/** The conversation's contact: the kernel contact row, every column (ISO timestamps). */
const contactRow = z.object({
  id: z.guid(),
  orgId: z.guid(),
  handle: z.string(),
  name: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  company: z.string().nullable(),
  externalIds: z.record(z.string(), z.string()).nullable(),
  metadata: z.unknown(),
  tags: z.array(z.string()),
  createdBy: z.guid().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  ownerUserId: z.guid().nullable(),
  orgAccess: z.enum(["none", "viewer", "editor"]),
  aclUserIds: z.array(z.string()),
  aclRoleIds: z.array(z.string()),
  audienceKey: z.string().nullable(),
  orgWide: z.boolean().nullable(),
  companyId: z.guid().nullable(),
  lawfulBasis: z.enum(LAWFUL_BASES).nullable(),
  lawfulBasisSource: z.string().nullable(),
  lawfulBasisAt: timestamp.nullable(),
  isConsumer: z.boolean().nullable(),
  recipientCountry: z.string().nullable(),
  dataSource: z.enum(["direct", "third_party", "enrichment"]).nullable(),
  art14NoticeAt: timestamp.nullable(),
} satisfies Record<keyof ContactRow, z.ZodType>)

const discussionMarker = z.object({
  id: z.string(),
  threadMessageId: z.guid(),
  /** The mail message the note is about, when it names one. */
  anchorMessageId: z.string().nullable(),
  author: z.object({ id: z.guid(), name: z.string() }),
  excerpt: z.string(),
  createdAt: timestamp,
  markerKind: z.string(),
})

const conversationDetail = z.object({
  conversation: z.object(conversationEnvelope),
  /** Oldest first; a page of at most `messageLimit` (default 20, at most 50). */
  messages: z.array(message),
  contact: contactRow.nullable(),
  discussionMarkers: z.array(discussionMarker),
  /** Pass as `messageCursor` for the older messages; null when there are none. */
  nextMessageCursor: timestamp.nullable(),
})

/** The conversation row as the update wrote it (`RETURNING *`): snake_case, raw. */
const conversationRow = z.object({
  id: z.guid(),
  org_id: z.guid(),
  created_at: timestamp,
  updated_at: timestamp,
  account_id: z.guid(),
  owner_type: z.enum(["user", "org"]),
  owner_id: z.guid().nullable(),
  external_thread_id: z.string(),
  subject: z.string().nullable(),
  snippet: z.string().nullable(),
  from_email: z.string().nullable(),
  contact_id: z.guid().nullable(),
  assigned_to: z.guid().nullable(),
  status: z.enum(CONVERSATION_STATUSES),
  escalated_ticket_id: z.guid().nullable(),
  labels,
  is_read: z.boolean(),
  is_starred: z.boolean(),
  internal_thread_id: z.guid().nullable(),
  last_message_at: timestamp.nullable(),
  message_count: z.number().int(),
  snippet_source_message_id: z.guid().nullable(),
  subject_ciphertext: byteaJson.nullable(),
  snippet_ciphertext: byteaJson.nullable(),
  content_key_wrapped: byteaJson.nullable(),
  content_key_epk: byteaJson.nullable(),
  enc_key_id: z.number().int().nullable(),
  enc_version: z.number().int(),
})

const syncStatus = z.object({
  status: z.string(),
  lastSyncAt: timestamp.nullable(),
  lastSyncError: z.string().nullable(),
  messagesSynced: z.number(),
})

const imapSyncSummary = z.object({
  readAndStar: z.boolean(),
  archive: z.boolean(),
  trash: z.boolean(),
  sent: z.boolean(),
  archiveReadBack: z.boolean(),
  pollMinutes: z.number(),
})

const account = z.object({
  id: z.guid(),
  connectedAccountId: z.guid().nullable(),
  /** Null for a mailbox no kernel connection backs (legacy rows). */
  connectionHealth: z
    .object({
      status: z.enum(["ok", "needs_reconnect"]),
      reason: z.string().optional(),
      missingScopes: z.array(z.string()).optional(),
      statusMessage: z.string().optional(),
    })
    .nullable(),
  provider: z.string(),
  emailAddress: z.string(),
  displayName: z.string().nullable(),
  ownerType: z.enum(["user", "org"]),
  ownerId: z.guid().nullable(),
  syncStatus: z.string(),
  lastSyncAt: timestamp.nullable(),
  lastSyncError: z.string().nullable(),
  /** Open unread conversations. */
  unreadCount: z.number().int(),
  /** The sender domains whose remote images this person allowed. */
  allowedImageSenderDomains: z.array(z.string()),
  encryptionState: z.enum(ENCRYPTION_STATES).nullable(),
  /** Set while the mailbox moves between encryption modes. */
  encryptionConversion: z.enum(CONVERSIONS).nullable(),
  messagesSynced: z.number(),
  /** When a mailbox whose sync keeps failing tries again. */
  nextRetryAt: z.string().nullable(),
  /** What an IMAP mailbox keeps in step with its server; null for Gmail or before the first sync. */
  serverSync: imapSyncSummary.nullable(),
})

const assignee = z.object({
  id: z.guid(),
  name: z.string(),
  email: z.string(),
  avatarUrl: z.string().nullable(),
  /** Away today, until when (null: no end given); null when not away. */
  away: z.object({ until: z.string().nullable() }).nullable(),
})

const draft = z.object({
  id: z.guid(),
  orgId: z.guid(),
  accountId: z.guid(),
  conversationId: z.guid().nullable(),
  replyToMessageId: z.guid().nullable(),
  to: z.array(mailAddress),
  cc: z.array(mailAddress),
  bcc: z.array(mailAddress),
  /** Empty, never null, when unset (and always empty on a sealed draft). */
  subject: z.string(),
  htmlBody: z.string(),
  textBody: z.string(),
  bodyCiphertext: sealed,
  htmlBodyCiphertext: sealed,
  subjectCiphertext: sealed,
  contentKeyWrapped: sealed,
  contentKeyEpk: sealed,
  encKeyId: z.number().int().nullable(),
  encVersion: z.number().int(),
  updatedAt: timestamp,
})

const recipientFact = z.object({
  email: z.string(),
  name: z.string().nullable(),
  basis: z.enum(LAWFUL_BASES).nullable(),
  isConsumer: z.boolean().nullable(),
  /** ISO; null when they have not opted out. */
  optedOutAt: z.string().nullable(),
})

const composeCheck = z.object({
  /** What is recorded about each recipient who is a contact. */
  recipients: z.array(recipientFact),
  /** The data marks a recipient as a prospect: the mail is commercial. */
  commercial: z.boolean(),
  /** The footer a commercial mail will carry (added at send). */
  footerLines: z.array(z.string()).nullable(),
  /** Why a commercial mail cannot go. */
  refusal: z.string().nullable(),
  /** A person's own mail: the opted-out line, when it applies. */
  line: z.string().nullable(),
  /** The prospect with no recorded lawful basis: the person is told and may still send. */
  missingBasis: z.object({ contactId: z.guid().nullable(), name: z.string() }).nullable(),
})

// ---------------------------------------------------------------------------
// Routes.
// ---------------------------------------------------------------------------

registerNativeRoute({
  method: "GET",
  path: "/api/mail/providers",
  operationId: "listMailProviders",
  summary:
    "The mail providers this organization can connect mailboxes from, and whether each is on.",
  auth: "bearer",
  response: z.array(providerSummary),
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/mail/providers/:providerId",
  operationId: "setMailProviderEnabled",
  summary: "Switch a mail provider on or off for the organization (mail admins).",
  auth: "bearer",
  pathParams: z.object({ providerId: z.string() }),
  requestBody: updateProviderBody,
  response: providerSummary,
})

registerNativeRoute({
  method: "GET",
  path: "/api/mail/conversations",
  operationId: "listMailConversations",
  summary: "One page of the inbox, newest first.",
  auth: "bearer",
  query: z.object({
    /** 1-100, default 25. */
    limit: z.string().optional(),
    /** The previous page's meta.nextCursor. */
    cursor: z.string().optional(),
    accountId: z.guid().optional(),
    ownership: z.literal("personal").optional(),
    /** Default open. */
    status: z.string().optional(),
    isRead: z.enum(["true", "false"]).optional(),
    isStarred: z.enum(["true", "false"]).optional(),
    /** A user id, or `me`. */
    assignedTo: z.string().optional(),
    contactId: z.guid().optional(),
    /** Conversation ids, comma separated, at most 100: the rows a realtime event named. */
    ids: z.string().optional(),
    category: z.enum(["primary", "other", "all"]).optional(),
  }),
  response: z.array(conversationListRow),
  meta: conversationListMeta,
})

registerNativeRoute({
  method: "POST",
  path: "/api/mail/conversations/search",
  operationId: "searchMailConversations",
  summary:
    "Search the whole inbox view by text, or find the conversations holding message ids the client matched in its own index of a private mailbox. Answers list rows.",
  auth: "bearer",
  requestBody: searchConversationsBody,
  response: z.array(conversationListRow),
})

registerNativeRoute({
  method: "GET",
  path: "/api/mail/conversations/:id",
  operationId: "getMailConversation",
  summary:
    "A conversation with a page of its messages (oldest first), its contact and its team discussion notes. Opening it marks it read.",
  auth: "bearer",
  query: z.object({
    /** The previous answer's nextMessageCursor. */
    messageCursor: z.string().optional(),
    /** Default 20, at most 50. */
    messageLimit: z.string().optional(),
  }),
  pathParams: idParam,
  response: conversationDetail,
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/mail/conversations/:id",
  operationId: "updateMailConversation",
  summary:
    "Change a conversation's status, read or starred state, or assignee. Answers the stored row (snake_case).",
  auth: "bearer",
  pathParams: idParam,
  requestBody: updateConversationBody,
  response: conversationRow,
})

registerNativeRoute({
  method: "POST",
  path: "/api/mail/accounts/:id/sync",
  operationId: "syncMailAccount",
  summary: "Queue a sync of a mailbox now (an organization mailbox needs mail admin).",
  auth: "bearer",
  pathParams: idParam,
  response: z.object({ enqueued: z.literal(true) }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/mail/accounts/:id/sync-status",
  operationId: "getMailAccountSyncStatus",
  summary: "A mailbox's sync state: status, last sync, last error and messages imported.",
  auth: "bearer",
  pathParams: idParam,
  response: syncStatus,
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/mail/accounts/:id",
  operationId: "setMailAccountVisibility",
  summary:
    "Make a mailbox personal (its owner only) or shared (the team). Only its owner can share a personal mailbox.",
  auth: "bearer",
  pathParams: idParam,
  requestBody: accountVisibilityBody,
  response: z.object({
    id: z.guid(),
    visibility: z.enum(["personal", "shared"]),
    owner_type: z.enum(["user", "org"]),
  }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/mail/accounts",
  operationId: "listMailAccounts",
  summary:
    "The mailboxes this person can read (their own and the organization's), with health, unread count and sync progress.",
  auth: "bearer",
  response: z.array(account),
})

registerNativeRoute({
  method: "GET",
  path: "/api/mail/accounts/:id/assignees",
  operationId: "listMailAccountAssignees",
  summary: "The members a conversation of this mailbox can be assigned to, and who is away today.",
  auth: "bearer",
  pathParams: idParam,
  response: z.array(assignee),
})

registerNativeRoute({
  method: "POST",
  path: "/api/mail/accounts/:id/image-preferences",
  operationId: "allowMailSenderImages",
  summary: "Always show remote images from this sender domain, for this person in this mailbox.",
  auth: "bearer",
  pathParams: idParam,
  requestBody: imagePreferenceBody,
  response: z.object({ allowedImageSenderDomains: z.array(z.string()) }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/mail/drafts",
  operationId: "listMailDrafts",
  summary: "This person's drafts, most recently changed first.",
  auth: "bearer",
  response: z.array(draft),
})

registerNativeRoute({
  method: "GET",
  path: "/api/mail/drafts/:id",
  operationId: "getMailDraft",
  summary: "One of this person's drafts.",
  auth: "bearer",
  pathParams: idParam,
  response: draft,
})

registerNativeRoute({
  method: "POST",
  path: "/api/mail/drafts",
  operationId: "createMailDraft",
  summary:
    "Start a draft: a new message, or a reply in a conversation (one reply draft per person and conversation: the existing one is answered). Takes an Idempotency-Key: the same key again after a lost answer replays the first draft's id.",
  auth: "bearer",
  requestBody: createDraftBody,
  response: draft,
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/mail/drafts/:id",
  operationId: "updateMailDraft",
  summary:
    "Save a draft. On an end to end encrypted mailbox the content arrives sealed by the client; plaintext content is refused there (400).",
  auth: "bearer",
  pathParams: idParam,
  requestBody: updateDraftBody,
  response: draft,
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/mail/drafts/:id",
  operationId: "deleteMailDraft",
  summary: "Discard a draft.",
  auth: "bearer",
  pathParams: idParam,
  response: z.object({ deleted: z.literal(true) }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/mail/drafts/:id/send",
  operationId: "sendMailDraft",
  summary:
    "Send a draft, at most once. 409 mail_send_in_progress: another request is sending it. 409 mail_send_outcome_unknown: it may already have been delivered; send again only with confirmResend once the person said so. Takes an Idempotency-Key: the same key again after a lost answer replays the first 2xx (Idempotent-Replay: true, ids only) and sends nothing.",
  auth: "bearer",
  pathParams: idParam,
  requestBody: sendDraftBody,
  response: z.object({
    conversationId: z.guid(),
    /** The provider's id of the sent message. */
    messageId: z.string(),
  }),
  errors: { 409: ["mail_send_in_progress", "mail_send_outcome_unknown", "CONFLICT"] },
})

registerNativeRoute({
  method: "POST",
  path: "/api/mail/compose-check",
  operationId: "checkMailCompose",
  summary:
    "What a new message to these recipients will carry: the commercial footer when a recipient is a prospect, why it cannot go, or the opted-out line, and what is recorded about each recipient who is a contact.",
  auth: "bearer",
  requestBody: composeCheckBody,
  response: composeCheck,
})

registerNativeRoute({
  method: "GET",
  path: "/api/mail/image-proxy",
  operationId: "getMailProxiedImage",
  summary:
    "A remote image of a mail body, fetched by the server (HTTPS only, public addresses only, at most 5 MB, cached an hour), so the reader's address never reaches the sender. The apps load remote mail images only through it.",
  auth: "bearer",
  query: z.object({ url: z.string().url() }),
  response: null,
  binaryResponse: { contentType: ["image/*"] },
})
