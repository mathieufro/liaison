// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for approvals (routes.ts). The decide and payload
// bodies routes.ts validates with live here, so the contract and the
// validation are one definition. Answers are read off event-data.ts
// (buildApprovalSummary, @liaison/shared ApprovalRequestSummary), decide.ts
// (DecideResult) and edit.ts (UpdatePayloadResult).
import { approvalSummaryLinkSchema } from "@liaison/shared"
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

export const decideBodySchema = z.discriminatedUnion("decision", [
  // `mailboxFulfilment` (blueprint Task 9.8 and 9.9): the mailbox owner's
  // browser sends the plaintext a gated send from an encrypted personal mailbox
  // needs in order to execute. Typed as `unknown` here on purpose: the shape is
  // validated by `parseMailboxFulfilment`, which REFUSES an unknown field rather
  // than stripping it, so a client whose fulfilment would not take effect learns
  // that instead of the send going out with a blank body.
  z.object({
    decision: z.literal("approve"),
    mailboxFulfilment: z.unknown().optional(),
    // Fingerprint of the payload the decider reviewed (`payloadHash` on the approval): required, so
    // an edit made after the card was shown cannot be approved unseen (decide.ts).
    payloadHash: z.string().min(1).max(128).optional(),
    // For a bundle: the fingerprint of every later step the decider was shown, by step id.
    stepPayloadHashes: z.record(z.string().uuid(), z.string().min(1).max(128)).optional(),
    // "Send now" on a mail draft held by an automatic reply (decide.ts, 422 when not held).
    sendGuardOverride: z.literal("auto_reply").optional(),
  }),
  z.object({ decision: z.literal("deny"), reason: z.string().optional() }),
])

export const payloadBodySchema = z.object({
  fields: z.record(z.string(), z.unknown()),
  // The `payloadHash` of the version the editor started from, as decide's body carries the one
  // the decider was shown: when given, the edit is refused with 409 `payload_changed` if the
  // stored payload moved on since (edit.ts). Optional, so a client that does not send it edits
  // whatever is stored, as before. (Named so it sorts after `fields`: the generated native
  // request classes keep their constructor order.)
  payloadHash: z.string().min(1).max(128).optional(),
})

const statusSchema = z.enum([
  "pending",
  "deferred",
  "approving",
  "approved",
  "denied",
  "expired",
  "cancelled",
  "withdrawn",
])

/**
 * The card's summary as the wire carries it. The shared `approvalSummarySchema`
 * also checks the per-kind line budget (refinements); the contract states the
 * shape only, so an old app never refuses a longer card a newer server sends.
 */
const summarySchema = z.object({
  kind: z.string(),
  title: z.string(),
  subtitle: z.string().optional(),
  lines: z.array(z.string()),
  links: z.array(approvalSummaryLinkSchema).optional(),
  impact: z.enum(["external", "internal"]).optional(),
  ref: z.string().optional(),
  latestOn: z.string().optional(),
  consent: z.string().optional(),
  names: z.array(z.object({ shown: z.string(), named: z.string() })).optional(),
  namesHeld: z.literal(true).optional(),
})

const editableFieldSchema = z.object({
  field: z.string(),
  label: z.string(),
  widget: z.enum([
    "text",
    "richtext",
    "number",
    "checkbox",
    "checkbox-per-line",
    "key-value-list",
    "email-list",
  ]),
  listSource: z.string().optional(),
  invalidates: z.array(z.string()).optional(),
  unit: z.enum(["hours", "money"]).optional(),
})

const lastEditSchema = z.object({
  editorUserId: z.string(),
  at: z.string(),
  diff: z.array(z.object({ field: z.string(), from: z.unknown(), to: z.unknown() })),
})

const sendGuardSchema = z.object({
  state: z.enum(["clear", "replied", "bounced", "held", "opted_out", "ref_stop", "unavailable"]),
  who: z.string().nullable().optional(),
  at: z.string().optional(),
  holdUntil: z.string().optional(),
  quote: z.string().optional(),
  code: z.string().optional(),
  label: z.string().optional(),
  optedOut: z.array(z.string()).optional(),
  record: z.object({ kind: z.enum(["conversation", "ticket"]), id: z.string() }).optional(),
  source: z.enum(["conversation", "ticket"]).optional(),
  recipients: z
    .array(
      z.object({
        email: z.string(),
        name: z.string().nullable(),
        basis: z
          .enum(["consent", "customer", "professional_interest", "generic_address"])
          .nullable(),
        isConsumer: z.boolean().nullable(),
        optedOutAt: z.string().nullable(),
      }),
    )
    .optional(),
})

/** One approval request as every surface shows it (@liaison/shared ApprovalRequestSummary). */
export const approvalSummaryResponseSchema = z.object({
  id: z.string(),
  handle: z.string(),
  status: statusSchema,
  createdAt: z.string(),
  expiresAt: z.string(),
  toolName: z.string(),
  /** The deciding scope; null means the derived `<app>:approve`. */
  approveScope: z.string().nullable().optional(),
  /**
   * Null when the row stores none and its tool has no summarizer (a seed, an import, an app
   * without one: served-summary.ts leaves it as it is); the client derives the title from
   * `toolName` and the payload then, as the web card does.
   */
  summary: summarySchema.nullable(),
  editableFields: z.array(editableFieldSchema),
  currentPayload: z.record(z.string(), z.unknown()),
  /** Send it back as `payloadHash` on approve: the version the decider was shown. */
  payloadHash: z.string(),
  threadId: z.string(),
  originatingThreadId: z.string(),
  requestedBy: z.object({ id: z.string() }),
  requester: z.object({ kind: z.enum(["agent", "user"]), id: z.string(), name: z.string() }),
  notifyUserIds: z.array(z.string()),
  decidedBy: z.string().optional(),
  decidedByName: z.string().optional(),
  decidedAt: z.string().optional(),
  reason: z.string().optional(),
  heldForOutsideText: z.literal(true).optional(),
  bundleId: z.string().nullable(),
  bundlePosition: z.number().int().nullable(),
  dependsOnId: z.string().nullable(),
  resourceOwnerId: z.string().nullable(),
  lastEdit: lastEditSchema.nullable(),
  sendGuard: sendGuardSchema.optional(),
  lastFailure: z.object({ code: z.string(), message: z.string(), at: z.string() }).nullable(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

const decideResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("approved"),
    id: z.string(),
    decidedBy: z.string(),
    decidedAt: z.string(),
  }),
  z.object({
    status: z.literal("denied"),
    id: z.string(),
    decidedBy: z.string(),
    decidedAt: z.string(),
    reason: z.string().nullable(),
  }),
  /** N-eyes: a partial approval, waiting for `approvalsRequired` distinct approvers. */
  z.object({
    status: z.literal("pending"),
    id: z.string(),
    decidedBy: z.string(),
    decidedAt: z.string(),
    approvalsRecorded: z.number().int(),
    approvalsRequired: z.number().int(),
  }),
])

registerNativeRoute({
  method: "GET",
  path: "/api/approvals",
  operationId: "listApprovals",
  summary:
    "Approvals by one mode: `status=pending&decidableByMe=true[&app]`, `status=pending&requestedByMe=true`, `bundleId`, `threadId`, `ticketId` or `conversationId`.",
  auth: "bearer",
  response: z.array(approvalSummaryResponseSchema),
})

registerNativeRoute({
  method: "GET",
  path: "/api/approvals/:id",
  operationId: "getApproval",
  summary: "One approval request the caller can see (404 otherwise).",
  auth: "bearer",
  response: approvalSummaryResponseSchema,
})

registerNativeRoute({
  method: "GET",
  path: "/api/approvals/:id/result",
  operationId: "getApprovalResult",
  summary:
    "What the approved tool produced: `result` is null unless the request is approved and its execution succeeded.",
  auth: "bearer",
  response: z.object({ status: statusSchema, result: z.unknown() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/approvals/:id/decide",
  operationId: "decideApproval",
  summary:
    "Approve (with the payloadHash the decider was shown; 409 payload_changed when it moved) or deny. Refused for restricted sessions.",
  auth: "bearer",
  requestBody: decideBodySchema,
  response: decideResultSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/approvals/:id/payload",
  operationId: "editApprovalPayload",
  summary:
    "Edit a pending request's editable fields; answers the new payload and its hash. With `payloadHash` (the version the editor started from), 409 payload_changed when the stored payload moved on since that version.",
  auth: "bearer",
  requestBody: payloadBodySchema,
  errors: { 409: ["payload_changed", "stale_status", "sealed_draft_not_editable"] },
  response: z.object({
    id: z.string(),
    currentPayload: z.record(z.string(), z.unknown()),
    payloadHash: z.string(),
    lastEdit: lastEditSchema.nullable(),
    /** The draft is end-to-end encrypted: the edited content was sealed again. */
    sealedEdit: z.object({ resealedFields: z.array(z.string()), note: z.string() }).optional(),
  }),
})
