// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the live agent turn (routes.ts): the snapshot
// a view seeds from when it opens mid-run, and the re-attach stream of a turn
// that moved process. The frames themselves ride the socket
// (@liaison/shared realtime/ws-frames.ts). Shapes are read off
// runtime/stream-fold.ts (LiveAgentStreamSnapshot) and the two handlers. Below
// them, the two routes a private mailbox answers the agent through.
import { cardLabelSchema } from "@liaison/shared"
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

/** One tool call of the live turn (stream-fold.ts LiveToolCall). */
const liveToolCallSchema = z.object({
  toolCallId: z.string(),
  toolName: z.string(),
  args: z.unknown(),
  result: z.unknown().optional(),
  status: z.enum(["running", "completed", "error"]),
  summary: z.string().optional(),
  readOnly: z.boolean().optional(),
  appLabel: z.string().optional(),
  runningLabel: z.string().optional(),
  runningLabelKey: z.string().optional(),
  /** The call's result card (shared tool-card.ts `ResolvedCard`). */
  card: z.record(z.string(), z.unknown()).optional(),
  cardError: z.object({ pill: cardLabelSchema }).optional(),
})

/** The ordered interleave of reasoning runs, text runs and tool calls, by live item id. */
const liveTimelineEntrySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("reasoning"), text: z.string(), itemId: z.string() }),
  z.object({ kind: z.literal("tool"), toolCallId: z.string(), itemId: z.string() }),
  z.object({ kind: z.literal("text"), text: z.string(), itemId: z.string() }),
])

/** One live run as the reader may seed it. */
const liveStreamSchema = z.object({
  agentId: z.string().nullable(),
  turnId: z.string().nullable(),
  askId: z.string().nullable(),
  state: z.literal("streaming"),
  content: z.string(),
  reasoning: z.string(),
  reasoningStreaming: z.boolean(),
  toolCalls: z.array(liveToolCallSchema),
  timeline: z.array(liveTimelineEntrySchema),
  /** Epoch milliseconds. */
  startedAt: z.number(),
  /** The last frame folded in: drop a live frame at or below it. */
  seq: z.number().int().nonnegative(),
})

export const streamStateSchema = z.discriminatedUnion("active", [
  z.object({ active: z.literal(false) }),
  liveStreamSchema.extend({
    active: z.literal(true),
    /** Every run the reader may seed, newest last (the flat fields are the newest). */
    streams: z.array(liveStreamSchema),
  }),
])

registerNativeRoute({
  method: "GET",
  path: "/api/agent/stream-state/:threadId",
  operationId: "getAgentStreamState",
  summary:
    "The in-flight agent runs of a thread the reader may seed (snapshot + seq), or `active: false`.",
  auth: "bearer",
  response: streamStateSchema,
})

const turnRef = z.object({ turnId: z.string(), threadId: z.string() })

registerNativeRoute({
  method: "GET",
  path: "/api/agent/turns/:turnId/events",
  operationId: "followAgentTurn",
  summary:
    "Re-attach to a turn that moved process (requester only): text-delta / rewind as it grows, then done, error or restart.",
  auth: "bearer",
  response: null,
  events: {
    attached: turnRef,
    "text-delta": z.object({ delta: z.string() }),
    /** The whole text so far, after a resume dropped a cut step's text. */
    rewind: z.object({ text: z.string() }),
    done: z.object({ messageId: z.string().nullable(), text: z.string() }),
    /** `reattach_timeout`, `turn_gone`, `reply_hidden`, or the turn's own failure code. */
    error: z.object({ message: z.string(), code: z.string() }),
    /** This process is draining: re-attach (the turn runs on another one). */
    restart: turnRef,
  },
})

// ---------------------------------------------------------------------------
// A mailbox client job's turn (routes.ts `POST /chat`, the transport route the
// web's job-turn-transport.ts and the phones' drainer use): an envelope-only
// prompt and the turn nonce the job's decrypt requests are bound to. The turn's
// text is the concatenated `text-delta`s; `restart` names the turn to follow.
// ---------------------------------------------------------------------------

const streamEvent = z.looseObject({})

registerNativeRoute({
  method: "POST",
  path: "/api/agent/chat",
  operationId: "runMailboxJobTurn",
  summary:
    "Run one server-side agent turn for a drained mailbox client job and stream it (message-start, text-delta, ..., then done, error or restart). Transport only: the prompt is envelope-only and the mail text reaches the turn through the nonce-bound decrypt answer.",
  auth: "bearer",
  requestBody: z.object({
    threadId: z.guid(),
    content: z.string().min(1),
    turnNonce: z.string().min(8).max(128),
  }),
  response: null,
  events: {
    "message-start": z.looseObject({
      userMessageId: z.string(),
      threadId: z.string(),
      turnId: z.string(),
    }),
    "text-delta": z.looseObject({ delta: z.string() }),
    "reasoning-start": streamEvent,
    "reasoning-delta": streamEvent,
    "reasoning-end": streamEvent,
    "tool-call": streamEvent,
    "tool-result": streamEvent,
    "step-finish": streamEvent,
    done: z.looseObject({ messageId: z.string().nullable().optional() }),
    error: z.looseObject({ message: z.string(), code: z.string().optional() }),
    restart: turnRef,
  },
  errors: { 503: ["RESTARTING"] },
})

// ---------------------------------------------------------------------------
// A private mailbox's answers to the agent (routes.ts): the user's unlocked app
// opens what the agent asked for, or searches its local index, and posts it back.
// ---------------------------------------------------------------------------

/**
 * How an answer proves it belongs to its request: the turn's nonce (the window
 * that started the turn), or the request's answer token, which every one of the
 * user's own connections received with it (mailbox-plaintext-registry.ts).
 */
const mailboxAnswerProof = {
  turnNonce: z.string().min(1).max(128).optional(),
  answerToken: z.string().min(1).max(128).optional(),
}
const hasAnswerProof = (body: { turnNonce?: string; answerToken?: string }) =>
  body.turnNonce !== undefined || body.answerToken !== undefined

export const mailboxPlaintextAnswerSchema = z
  .object({
    ...mailboxAnswerProof,
    items: z
      .array(
        z.object({
          messageId: z.string().min(1).max(200),
          subject: z.string().nullable().optional(),
          textBody: z.string().nullable().optional(),
          htmlBody: z.string().nullable().optional(),
          quotedBody: z.string().nullable().optional(),
          resolvedSubject: z.string().nullable().optional(),
          bytesBase64: z.string().nullable().optional(),
        }),
      )
      .max(25)
      // Absent on a refusal, which carries `denied` and nothing else.
      .optional(),
    undecryptable: z.array(z.string().max(200)).max(200).optional(),
    /** A client refusal is a real, named condition, not a silent non-answer. */
    denied: z
      .object({ reason: z.string().max(500), code: z.enum(["locked"]).optional() })
      .optional(),
    /**
     * The answering client started this turn (it answers with the turn's nonce).
     * A deliberate refusal from it settles the request at once; a locked or
     * empty answer waits for the user's other unlocked apps
     * (mailbox-plaintext-registry.ts).
     */
    turnOwner: z.boolean().optional(),
    /**
     * `mail.convert` only (blueprint Task 9.7). The mailbox owner confirmed, in
     * their own browser, that this content may become readable by everyone with
     * access to the target inbox. Absent means NOT confirmed, and the handler
     * creates no ticket: a missing confirmation is never a default yes.
     */
    consented: z.boolean().optional(),
  })
  .refine(hasAnswerProof, { message: "turnNonce or answerToken is required" })

export const mailboxSearchAnswerSchema = z
  .object({
    ...mailboxAnswerProof,
    messageIds: z.array(z.string().max(200)).max(500),
    indexComplete: z.boolean().optional(),
    turnOwner: z.boolean().optional(),
  })
  .refine(hasAnswerProof, { message: "turnNonce or answerToken is required" })

/** `<instanceId>:<uuid>`, as the minting process names a pending request. */
const mailboxRequestParam = z.object({ requestId: z.string().min(1) })

/**
 * Accepted, or a late duplicate: another of the user's apps answered first,
 * which is the protocol working, not an error.
 */
const mailboxAnswerAccepted = z.union([
  z.object({ accepted: z.literal(true) }),
  z.object({ accepted: z.literal(false), alreadyAnswered: z.literal(true) }),
])

registerNativeRoute({
  method: "POST",
  path: "/api/agent/mailbox-plaintext/:requestId",
  operationId: "answerMailboxPlaintextRequest",
  summary:
    "Answer the caller's own agent's request to read private mail: the opened messages, the ids that would not open, or a named refusal (locked). Proven with the turn's nonce or the request's answer token.",
  auth: "bearer",
  pathParams: mailboxRequestParam,
  requestBody: mailboxPlaintextAnswerSchema,
  response: mailboxAnswerAccepted,
})

registerNativeRoute({
  method: "POST",
  path: "/api/agent/mailbox-search/:requestId",
  operationId: "answerMailboxSearchRequest",
  summary:
    "Answer the caller's own agent's search over a private mailbox with the matching message ids from this device's local index, and whether that index is complete.",
  auth: "bearer",
  pathParams: mailboxRequestParam,
  requestBody: mailboxSearchAnswerSchema,
  response: mailboxAnswerAccepted,
})
