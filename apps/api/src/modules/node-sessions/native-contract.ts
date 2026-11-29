// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the owner's node sessions (routes-me.ts,
// routes-commands.ts): the sessions an agent runs on the owner's computers,
// listed, read, followed and stopped from the phone. Shapes are read off
// store.ts (publicRow, toStoredEvent) and the handlers. Status-like columns
// are open strings on the wire: a value a newer server adds must not break an
// installed app.
import { nodeSessionCommandSchema } from "@liaison/shared"
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

const timestamp = z.string()

/** One session row (publicRow): never its folder path. */
export const nodeSessionRowSchema = z.object({
  id: z.string(),
  ownerUserId: z.string(),
  nodeId: z.string().nullable(),
  jobId: z.string().nullable(),
  agentId: z.string(),
  source: z.string(),
  configKind: z.string(),
  sourceThreadId: z.string().nullable(),
  sourceMessageId: z.string().nullable(),
  title: z.string(),
  prompt: z.string(),
  folderName: z.string().nullable(),
  repo: z.string().nullable(),
  branch: z.string().nullable(),
  pushed: z.boolean(),
  prUrl: z.string().nullable(),
  model: z.string(),
  level: z.string(),
  effort: z.string().nullable(),
  /** `guided` or `autonomous`. */
  autonomy: z.string(),
  finishWith: z.string().nullable(),
  /** The last Atelier state the node read, or null. */
  atelier: z.record(z.string(), z.unknown()).nullable(),
  importMode: z.string().nullable(),
  importFrom: z.string().nullable(),
  following: z.boolean(),
  cwdSubdir: z.string().nullable(),
  worktreePath: z.string().nullable(),
  /** The legacy-safe status (older clients); `state` is the row's own. */
  status: z.string(),
  state: z.string(),
  muted: z.boolean(),
  pendingCount: z.number().int(),
  waitingReason: z.string().nullable(),
  claudeCode: z.string().nullable(),
  lastSeq: z.number().int(),
  latestActivity: z.string().nullable(),
  tokensIn: z.number(),
  tokensOut: z.number(),
  tokensCacheRead: z.number(),
  tokensCacheWrite5m: z.number(),
  tokensCacheWrite1h: z.number(),
  resultSummary: z.string().nullable(),
  /** The reason line as a code the client localises. */
  reasonCode: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: timestamp,
  startedAt: timestamp.nullable(),
  endedAt: timestamp.nullable(),
  updatedAt: timestamp,
})

/** One event of a session's output (toStoredEvent); `payload` is the node's own JSON. */
const nodeSessionEventSchema = z.object({
  seq: z.number().int(),
  at: timestamp,
  receivedAt: timestamp,
  type: z.string(),
  /** A subagent's event: its Agent call's tool use id. */
  parentToolUseId: z.string().optional(),
  payload: z.unknown(),
  /** The payload was cut; `fullBytes` is the size of the whole. */
  truncated: z.literal(true).optional(),
  fullBytes: z.number().int().optional(),
})

registerNativeRoute({
  method: "GET",
  path: "/api/me/node-sessions",
  operationId: "listNodeSessions",
  summary:
    "The caller's sessions on their computers, one group per call (`?group=needs_you|running|done|failed|older`, `?v=2`), pages of 50 (`?cursor`).",
  auth: "bearer",
  response: z.object({
    sessions: z.array(nodeSessionRowSchema),
    nextCursor: z.string().nullable(),
  }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/me/node-sessions/:id",
  operationId: "getNodeSession",
  summary: "One of the caller's sessions; 404 not_found for anyone else's.",
  auth: "bearer",
  response: nodeSessionRowSchema,
  errors: { 404: ["not_found"] },
})

registerNativeRoute({
  method: "GET",
  path: "/api/me/node-sessions/:id/events",
  operationId: "listNodeSessionEvents",
  summary:
    "A session's output in seq order: `?after=<seq>` (or `?before=<seq>`), `?limit` (max 500), `?scope=top` or `?parent=<id>` (then `through` says up to which seq the read is complete).",
  auth: "bearer",
  response: z.object({
    events: z.array(nodeSessionEventSchema),
    lastSeq: z.number().int(),
    through: z.number().int().optional(),
  }),
  errors: { 404: ["not_found"] },
})

registerNativeRoute({
  method: "POST",
  path: "/api/me/node-sessions/:id/commands",
  operationId: "sendNodeSessionCommand",
  summary:
    'Steer a session: `{type: "stop", payload: {}}` stops it; a message, a decision or an answer goes the same way. 409 when the session cannot take it now.',
  auth: "bearer",
  requestBody: nodeSessionCommandSchema,
  status: 201,
  response: z.object({
    commandId: z.string(),
    seq: z.number().int(),
    /** Applied to the row only (no live node to deliver it to). */
    applied: z.literal("row_only").optional(),
  }),
  errors: {
    404: ["not_found"],
    409: ["follow_read_only", "driven_elsewhere_confirm", "node_outdated"],
  },
})
