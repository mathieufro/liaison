// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for bug reports (routes.ts): the report form, the
// "also send to the Liaison team" preview, and the reports an agent prepared
// (agent-drafts.ts). The request schemas the routes validate with live here,
// so the contract and the validation are one definition. Response shapes are
// read off service.ts (fileBugReport, forwardingState, previewBugReportForward)
// and agent-drafts.ts; a forwarded payload is the control plane's own
// `bug-report` message schema.
import { bugReportForwardSchema } from "@liaison/control-plane-contract"
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

// Per-entry and total caps keep a single report bounded: the client ring buffer
// already trims to its own cap, but the payload limits are enforced server-side
// so a hand-crafted request can't inflate a ticket body.
const MAX_LOG_ENTRIES = 400
const MAX_LOG_ENTRY_CHARS = 2_000

// Screenshots / short recordings attached by the reporter. Sent inline as
// base64 in the JSON body (the reporter may hold no tickets scopes, so the
// staged-upload-session path — which enforces the target's writeScope at every
// step — is not usable here; the persist runs privileged like the ticket
// create itself). The /api/bug-reports body-limit exemption in app.ts is sized
// to these caps.
export const MAX_ATTACHMENTS = 5
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
// base64 inflates 3 bytes -> 4 chars (plus padding)
const MAX_ATTACHMENT_B64_CHARS = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 4

const attachmentIndexesSchema = z
  .array(
    z
      .number()
      .int()
      .min(0)
      .max(MAX_ATTACHMENTS - 1),
  )
  .max(MAX_ATTACHMENTS)

/** What the reporter approved in the preview (S5.4): the submit must match it exactly. */
const forwardSchema = z.object({
  includeEmail: z.boolean(),
  snapshotId: z.uuid(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  attachmentIndexes: attachmentIndexesSchema,
  /** The dialog showed "goes only to the Liaison team": refused (409) if that is no longer so. */
  teamOnly: z.boolean().optional(),
})

const reportFields = {
  description: z.string().trim().min(1).max(20_000),
  // Trimmed, never refused: a log line one character over the cap (the web
  // logger's own cut plus its ellipsis) once failed every preview with a 400,
  // which left the team-only Send button dead. Logs are evidence, not input to
  // validate: the newest MAX_LOG_ENTRIES lines are kept, each cut to its cap.
  clientLogs: z
    .array(z.string())
    .transform((lines) =>
      lines
        .slice(-MAX_LOG_ENTRIES)
        .map((line) =>
          line.length > MAX_LOG_ENTRY_CHARS ? `${line.slice(0, MAX_LOG_ENTRY_CHARS - 1)}…` : line,
        ),
    )
    .optional(),
  context: z
    .object({
      url: z.string().max(2_000).optional(),
      userAgent: z.string().max(500).optional(),
      appVersion: z.string().max(100).optional(),
    })
    .optional(),
  attachments: z
    .array(
      z.object({
        filename: z.string().trim().min(1).max(255),
        mimeType: z.string().trim().min(1).max(200),
        bytesBase64: z.string().min(1).max(MAX_ATTACHMENT_B64_CHARS),
      }),
    )
    .max(MAX_ATTACHMENTS)
    .optional(),
}

export const bugReportSchema = z.object({
  ...reportFields,
  /** Also send to the Liaison team (web form only, after the reporter's ticks). */
  forward: forwardSchema.optional(),
})

/** `POST /api/bug-reports/forward-preview`: the form plus the reporter's ticks. */
export const forwardPreviewSchema = z.object({
  ...reportFields,
  includeEmail: z.boolean().default(false),
  snapshotId: z.uuid().optional(),
  attachmentIndexes: attachmentIndexesSchema.default([]),
})
/** An attachment of the local report as the preview lists it. */
const previewAttachmentSchema = z.object({
  index: z.number().int(),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  /** Over the forward cap: stays on the local report only. */
  tooLarge: z.boolean(),
  /** A file type the local report refuses too. */
  blocked: z.boolean(),
})

/** A file an agent attached that does not go with the report, with why. */
const fileNotSentSchema = z.object({ filename: z.string(), reason: z.string() })

/** A report an agent prepared for the Liaison team, as its card shows it. */
const agentDraftSchema = z.object({
  draftId: z.string(),
  data: bugReportForwardSchema,
  digest: z.string(),
  createdAt: z.string(),
  /** Set once the reporter sent it: the message id the Liaison team receives. */
  sentMessageId: z.string().nullable(),
  attachmentsNotSent: z.array(fileNotSentSchema),
})

registerNativeRoute({
  method: "POST",
  path: "/api/bug-reports",
  operationId: "fileBugReport",
  summary:
    "File a bug report (a local ticket), with up to 5 attachments inline as base64; `forward` sends the previewed payload to the Liaison team too. Team-only servers file no ticket (`teamOnly`).",
  auth: "bearer",
  requestBody: bugReportSchema,
  response: z.object({
    /** The local ticket; absent when the report went only to the Liaison team. */
    ticketId: z.string().optional(),
    ticketHandle: z.string().optional(),
    attachmentsPersisted: z.number().int(),
    attachmentsSkipped: z.array(z.object({ filename: z.string(), reason: z.string() })),
    /** Only when forwarding was asked: queued, or not. */
    forwarded: z.enum(["queued", "unavailable", "failed"]).optional(),
    teamOnly: z.literal(true).optional(),
    /** Team-only: the message id the Liaison team receives. */
    messageId: z.string().optional(),
  }),
  errors: {
    409: ["FORWARDING_UNAVAILABLE", "FORWARD_PAYLOAD_CHANGED", "FORWARD_REQUIRED"],
  },
})

registerNativeRoute({
  method: "GET",
  path: "/api/bug-reports/forwarding",
  operationId: "getBugReportForwarding",
  summary:
    'Whether "Also send to the Liaison team" is offered, and whether reports go only to the Liaison team.',
  auth: "bearer",
  response: z.object({ available: z.boolean(), teamOnly: z.boolean() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/bug-reports/forward-preview",
  operationId: "previewBugReportForward",
  summary:
    "The exact payload a forward would send, from one frozen snapshot (pass `snapshotId` back); the submit must carry its `digest`.",
  auth: "bearer",
  requestBody: forwardPreviewSchema,
  response: z.object({
    snapshotId: z.string(),
    data: bugReportForwardSchema,
    attachments: z.array(previewAttachmentSchema),
    digest: z.string(),
  }),
  errors: { 409: ["FORWARDING_UNAVAILABLE"] },
})

registerNativeRoute({
  method: "GET",
  path: "/api/bug-reports/drafts",
  operationId: "listBugReportDrafts",
  summary: "The reports an agent prepared for the caller to send, newest first.",
  auth: "bearer",
  response: z.array(agentDraftSchema),
})

registerNativeRoute({
  method: "GET",
  path: "/api/bug-reports/drafts/:draftId",
  operationId: "getBugReportDraft",
  summary: "One prepared report (the agent's draft card); 404 once it expired.",
  auth: "bearer",
  response: agentDraftSchema,
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/bug-reports/drafts/:draftId",
  operationId: "discardBugReportDraft",
  summary: "Drop a prepared report instead of sending it; 404 when it is gone.",
  auth: "bearer",
  response: z.object({ discarded: z.boolean() }),
})

/** The reporter sends exactly what the card showed. */
export const draftSendSchema = z.object({ digest: z.string().regex(/^[0-9a-f]{64}$/) }).strict()

registerNativeRoute({
  method: "POST",
  path: "/api/bug-reports/drafts/:draftId/send",
  operationId: "sendBugReportDraft",
  summary:
    "Send a prepared report to the Liaison team; `digest` must be the card's (409 FORWARD_PAYLOAD_CHANGED otherwise).",
  auth: "bearer",
  requestBody: draftSendSchema,
  response: z.object({ forwarded: z.literal("queued"), messageId: z.string() }),
  errors: { 409: ["FORWARDING_UNAVAILABLE", "FORWARD_PAYLOAD_CHANGED", "DRAFT_ALREADY_SENT"] },
})
