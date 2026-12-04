// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the owner's node sessions (routes-me.ts,
// routes-commands.ts): the sessions an agent runs on the owner's computers,
// listed, read, followed and stopped from the phone. Shapes are read off
// store.ts (publicRow, toStoredEvent) and the handlers. Status-like columns
// are open strings on the wire: a value a newer server adds must not break an
// installed app.
import {
  AUTONOMY_LEVELS,
  EFFORT_LEVELS,
  FINISH_WITH,
  NODE_LEVELS,
  nodeSessionCommandSchema,
} from "@liaison/shared"
import { z } from "zod"
import { nativeTimestamp, registerNativeRoute } from "~/lib/native-contract"

const timestamp = nativeTimestamp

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

/**
 * A command as the app sends it: the protocol's command plus the app's own id
 * for it (`clientCommandId`, a uuid kept for a resend after a lost answer; the
 * server answers a second use 409 `duplicate` naming the first command). The
 * node only ever sees the protocol's command.
 */
const [firstCommand, ...otherCommands] = nodeSessionCommandSchema.options.map((o) =>
  o.extend({ clientCommandId: z.string().uuid().optional() }),
)
export const nodeSessionCommandRequestSchema = z.discriminatedUnion("type", [
  firstCommand,
  ...otherCommands,
])

registerNativeRoute({
  method: "POST",
  path: "/api/me/node-sessions/:id/commands",
  operationId: "sendNodeSessionCommand",
  summary:
    'Steer a session: `{type: "stop", payload: {}}` stops it; a message, a decision or an answer goes the same way. 409 when the session cannot take it now, or `duplicate` (with the first `commandId` and `seq`) when its `clientCommandId` was already sent: the command is stored once.',
  auth: "bearer",
  requestBody: nodeSessionCommandRequestSchema,
  status: 201,
  response: z.object({
    commandId: z.string(),
    seq: z.number().int(),
    /** Applied to the row only (no live node to deliver it to). */
    applied: z.literal("row_only").optional(),
  }),
  errors: {
    404: ["not_found"],
    // A raise to confirm first; a token without kernel:threads:write (PERMISSION_DENIED), a
    // restricted device session (FORBIDDEN), a node credential (node_credential_refused).
    403: ["confirmation_required", "PERMISSION_DENIED", "FORBIDDEN", "node_credential_refused"],
    409: ["follow_read_only", "driven_elsewhere_confirm", "node_outdated", "duplicate"],
  },
})

/** Start a session from the app (S4): the start dialog's fields. */
export const nodeSessionStartSchema = z
  .object({
    prompt: z.string().min(1).max(200_000),
    folderName: z.string().min(1).max(200).optional(),
    model: z.string().min(1).max(200),
    agentId: z.string().uuid().optional(),
    // The owner's own computer to run it on (the phone's picker); absent: the
    // server picks (a folder's holders, online first, then the most recently seen).
    nodeId: z.string().uuid().optional(),
    level: z.enum(NODE_LEVELS).optional(),
    // S23: the reasoning effort; absent or null: the model's default.
    effort: z.enum(EFFORT_LEVELS).nullable().optional(),
    // S30: guided (absent) or autonomous.
    autonomy: z.enum(AUTONOMY_LEVELS).optional(),
    // S57: how it finishes; absent or null: a pull request when the folder is a
    // repository (the node decides), nothing otherwise.
    finishWith: z.enum(FINISH_WITH).nullable().optional(),
    confirmationId: z.string().uuid().optional(),
    // Every confirmation the app made for this start (m6); the bound one wins.
    confirmationIds: z.array(z.string().uuid()).max(10).optional(),
  })
  .strict()

registerNativeRoute({
  method: "POST",
  path: "/api/me/node-sessions",
  operationId: "createNodeSession",
  summary:
    "Start a session on one of the caller's computers: a prompt, a model the computer offers, optionally a shared folder by name and the computer (`nodeId`, one of the caller's own; else the server picks). 201 with the new row; a refusal names why (no computer can run it, the named computer is not one of the caller's, the folder or the model is not offered there, a level to confirm first).",
  auth: "bearer",
  // The phone starts with a prompt, a model and optionally a folder and an agent; the
  // level, effort, autonomy and finish options stay with the defaults (the web's start
  // dialog sets them). Any body valid here is valid for the route's own validation.
  requestBody: nodeSessionStartSchema.pick({
    prompt: true,
    folderName: true,
    model: true,
    agentId: true,
    nodeId: true,
  }),
  status: 201,
  response: nodeSessionRowSchema,
  errors: {
    // The phone never sends a level, so `confirmation_required` (a raise to confirm
    // first) is not expected from it; `agent_not_yours` only for an agentId sent; a token
    // without kernel:threads:write is PERMISSION_DENIED, a restricted device session FORBIDDEN.
    403: ["agent_not_yours", "confirmation_required", "PERMISSION_DENIED", "FORBIDDEN"],
    404: ["node_not_found"],
    409: ["no_node"],
    422: ["folder_unresolved", "model_unavailable"],
  },
})
