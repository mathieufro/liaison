// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the live agent turn (routes.ts): the snapshot
// a view seeds from when it opens mid-run, and the re-attach stream of a turn
// that moved process. The frames themselves ride the socket
// (@liaison/shared realtime/ws-frames.ts). Shapes are read off
// runtime/stream-fold.ts (LiveAgentStreamSnapshot) and the two handlers.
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
