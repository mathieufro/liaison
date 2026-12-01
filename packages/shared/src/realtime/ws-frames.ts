// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * THE REALTIME SOCKET'S FRAMES, as one definition.
 *
 * `wss://<host>/ws?ticket=<ticket>` carries JSON text frames both ways. The
 * web reads them with ad hoc checks; the native apps are compiled against a
 * description of them, so it lives here: the API validates every frame it
 * sends against `wsServerFrameSchema` in tests (apps/api/src/infra/websocket.ts,
 * `sendWsFrame`), and `scripts/native-contract.ts` emits these schemas into
 * apps/native/contract/openapi.json under `components.schemas` (marked
 * `x-liaison-ws`), next to the HTTP routes.
 *
 * Every union has a discriminator: `type` on a frame, `action` on an
 * `agent_stream` event. Objects are LOOSE (a field the server adds later is
 * not a breaking change for an app already installed): what a schema states
 * is required and typed, what it does not state is ignored by a reader.
 *
 * PURE: zod only.
 */
import { z } from "zod"
import {
  DEMO_WORKSPACE_EXPIRED_WS_CLOSE,
  ORG_MOVING_WS_CLOSE,
  ORG_SUSPENDED_WS_CLOSE,
} from "../validation/org-kernel-settings"

// ── Close codes ─────────────────────────────────────────────────────────────

/**
 * Every close code the server ends a socket with, by name. The demo, suspended
 * and moving codes are the constants their own modules define; the rest were
 * literals in apps/api/src/lib/server.ts and are named here.
 */
export const WS_CLOSE = {
  /** A normal close: the client asked, or the server is done with it. */
  NORMAL: 1000,
  /** This process is restarting: reconnect at once, with 0-250 ms of jitter. */
  SERVICE_RESTART: 1012,
  /** The ticket or token was refused: get a fresh ticket (refresh first). */
  UNAUTHORIZED: 4001,
  /** The demo workspace is over (reason `demo_workspace_expired`). */
  DEMO_WORKSPACE_EXPIRED: DEMO_WORKSPACE_EXPIRED_WS_CLOSE,
  /** The org is suspended (reason `org_suspended`): retry, never sign out. */
  ORG_SUSPENDED: ORG_SUSPENDED_WS_CLOSE,
  /** The org is moving to another instance (reason `org_moving`): retry every few seconds. */
  ORG_MOVING: ORG_MOVING_WS_CLOSE,
  /** A client frame was over the size limit (16 KiB). */
  MESSAGE_TOO_LARGE: 4008,
  /** The session or its permissions changed: force-refresh the access token, reconnect. */
  SESSION_INVALIDATED: 4010,
  /** Too many client frames: back off before reconnecting. */
  RATE_LIMITED: 4029,
} as const

export type WsCloseName = keyof typeof WS_CLOSE
export type WsCloseCode = (typeof WS_CLOSE)[WsCloseName]

/** A client frame over this many characters closes the socket with MESSAGE_TOO_LARGE. */
export const WS_CLIENT_FRAME_MAX_CHARS = 16_384

// ── Client to server ────────────────────────────────────────────────────────

export const wsClientKindSchema = z.enum(["mobile_app", "desktop_app", "browser"])
export const wsNotificationPermissionSchema = z.enum(["granted", "denied", "not_determined"])

/** What the connection shows right now: push for these threads is suppressed while focused. */
export const wsViewingSchema = z.looseObject({
  threadIds: z.array(z.string().min(1).max(128)).max(4),
  focused: z.boolean(),
})

/**
 * Sent on open. `lastEventId` 0 is a fresh start (no replay: hydrate over REST
 * first); otherwise the server replays the buffered events after it, or answers
 * `sync` when it cannot.
 */
export const wsHelloFrameSchema = z.looseObject({
  type: z.literal("hello"),
  lastEventId: z.number().int().nonnegative(),
  nodeSessionEvents: z.literal("top").optional(),
  clientKind: wsClientKindSchema,
  /** Epoch milliseconds of the person's last activity on this device. */
  lastActiveAt: z.number().optional(),
  deviceId: z.string().min(1).max(128).optional(),
  notificationPermission: wsNotificationPermissionSchema.optional(),
  viewing: wsViewingSchema.optional(),
  /** Desktop app nodes only. */
  nodeCredential: z.string().optional(),
})

/** Every 5 s; the client drops the socket when no `pong` comes within 4 s. */
export const wsPingFrameSchema = z.looseObject({ type: z.literal("ping") })

/** Every 30 s, and on every change of what is on screen. */
export const wsPresenceFrameSchema = z.looseObject({
  type: z.literal("presence"),
  lastActiveAt: z.number().optional(),
  viewing: wsViewingSchema.optional(),
  notificationPermission: wsNotificationPermissionSchema.optional(),
})

/** The person is typing in a thread they are a member of (needs `kernel:threads:write`). */
export const wsTypingFrameSchema = z.looseObject({
  type: z.literal("typing"),
  threadId: z.string().min(1),
})

/**
 * The mailbox unlock ASSERTION (apps/api/src/lib/mailbox-status-frame.ts): on
 * unlock, lock, reconnect and every 45 s while unlocked or while a turn this
 * client started is open. Held for 90 s. `keyIds` is empty when locked; `turns`
 * are the turn nonces this client started and still has open.
 */
export const wsMailboxStatusFrameSchema = z.looseObject({
  type: z.literal("status"),
  scope: z.literal("mailbox"),
  unlocked: z.boolean(),
  keyIds: z.array(z.number().int()).max(64),
  turns: z.array(z.string().min(1).max(128)).max(16),
})

export const wsClientFrameSchema = z.discriminatedUnion("type", [
  wsHelloFrameSchema,
  wsPingFrameSchema,
  wsPresenceFrameSchema,
  wsTypingFrameSchema,
  wsMailboxStatusFrameSchema,
])
export type WsClientFrame = z.infer<typeof wsClientFrameSchema>

// ── agent_stream: the live agent turn ───────────────────────────────────────

/** Who and which turn a frame belongs to. A client keys a live block on (threadId, agentId, turnId). */
const streamIdentity = {
  threadId: z.string().min(1),
  /** The speaking agent; null only for a producer that names none. */
  agentId: z.string().nullable(),
  /** The message that started the turn; absent or null when the producer names none. */
  turnId: z.string().nullable().optional(),
  /** The person's message the turn answers (differs from turnId on a handed-back approved call). */
  askId: z.string().nullable().optional(),
  /** The reply thread the answer lands in; null on a channel answer. */
  replyRootId: z.string().nullable().optional(),
  /** The scopes the turn has read so far; the fan-out gates the frame on them. */
  accumulatedScopes: z.array(z.string()).optional(),
}

/**
 * The frames the live registry records carry the per-turn `seq` it allocated:
 * a client drops `seq <= last`, applies `last + 1`, parks a gap and reseeds
 * from `GET /api/agent/stream-state/:threadId` when the gap does not close.
 *
 * A frame whose record Redis failed is still sent, with no `seq` and
 * `unsequenced: true` instead: a client treats it as a gap and reseeds before
 * it applies anything newer. A frame with neither does not conform.
 */
const recorded = {
  ...streamIdentity,
  seq: z.number().int().positive().optional(),
  /** Set, instead of `seq`, on a frame the live registry failed to record. */
  unsequenced: z.literal(true).optional(),
  /** The live item (`r<n>` reasoning run, `t<n>` text run, or the tool call id). */
  itemId: z.string().optional(),
}

/** A recorded frame's `data`: `seq`, or `unsequenced: true` in its place (the contract says so too). */
function sequenced<S extends z.core.$ZodLooseShape>(shape: S) {
  return z
    .looseObject(shape)
    .refine(
      (d) =>
        (d as { seq?: unknown }).seq !== undefined ||
        (d as { unsequenced?: unknown }).unsequenced === true,
      { message: "seq is required unless unsequenced is true", path: ["seq"] },
    )
    .meta({ anyOf: [{ required: ["seq"] }, { required: ["unsequenced"] }] })
}

export const cardLabelSchema = z.looseObject({
  label: z.string(),
  labelKey: z.string().optional(),
})

const streamData = {
  /** The turn was taken on; its `start` (same agent, same turn) takes the block over. Requester only. */
  accepted: z.looseObject(streamIdentity),
  /** The accepted turn ended before `start`: remove its block. Requester only. */
  withdrawn: z.looseObject(streamIdentity),
  /** The block (re)starts empty. */
  start: sequenced(recorded),
  /** Thinking text to append to the trailing reasoning run. */
  reasoning: sequenced({ ...recorded, delta: z.string() }),
  /** Answer text to append to the trailing text run; the first one ends reasoningStreaming. */
  delta: sequenced({ ...recorded, delta: z.string() }),
  tool_call: sequenced({
    ...recorded,
    toolCallId: z.string().min(1),
    toolName: z.string(),
    args: z.unknown(),
    /** A step's one-line summary (a computer step: the command or file it acts on). */
    summary: z.string().optional(),
    readOnly: z.boolean().optional(),
    appLabel: z.string().optional(),
    runningLabel: z.string().optional(),
    runningLabelKey: z.string().optional(),
    /** Set on a call that acts on the requester's own screen. */
    requesterId: z.string().optional(),
  }),
  tool_result: sequenced({
    ...recorded,
    toolCallId: z.string().min(1),
    /** The call's result; `result.error` set (non null) means the call failed. */
    result: z.unknown(),
    /** The result card (shared tool-card.ts `ResolvedCard`). */
    card: z.record(z.string(), z.unknown()).optional(),
    /** A failed call of a tool that declares a card: draw `result.error` under this pill. */
    cardError: z.looseObject({ pill: cardLabelSchema }).optional(),
  }),
  /** The turn moved process and resumed: drop what came after `rewindToSeq`. */
  resume: sequenced({ ...recorded, rewindToSeq: z.number().int().nonnegative() }),
  /** The turn ended; the persisted reply arrives as `kernel:message:create`. */
  done: sequenced({ ...recorded, finishReason: z.string().optional() }),
  error: sequenced({ ...recorded, message: z.string(), code: z.string().optional() }),
  /** The block goes away without a reply (a computer turn that produced nothing). */
  clear: sequenced(recorded),
  /** Open a tab on the requester's screen. Requester only. */
  open_tab: z.looseObject({
    threadId: z.string().min(1),
    requesterId: z.string(),
    tab: z.looseObject({
      type: z.string(),
      entityId: z.string(),
      routePath: z.string().optional(),
    }),
    label: z.string(),
  }),
  /** An encrypted-mailbox read any of the requester's unlocked apps answers (the phones included). */
  mailbox_decrypt_request: z.looseObject({ threadId: z.string().min(1) }),
  mailbox_search_request: z.looseObject({ threadId: z.string().min(1) }),
} as const

export type AgentStreamAction = keyof typeof streamData
export const AGENT_STREAM_ACTIONS = Object.keys(streamData) as AgentStreamAction[]

/** The actions whose frames carry `seq` (the live registry recorded them). */
export const AGENT_STREAM_SEQUENCED_ACTIONS: ReadonlySet<AgentStreamAction> = new Set([
  "start",
  "reasoning",
  "delta",
  "tool_call",
  "tool_result",
  "resume",
  "done",
  "error",
  "clear",
])

function agentStreamPayload<A extends AgentStreamAction>(action: A) {
  return z.looseObject({
    app: z.literal("kernel"),
    entity: z.literal("agent_stream"),
    action: z.literal(action),
    /** The thread id. */
    entityId: z.string().optional(),
    orgId: z.string().optional(),
    actorId: z.string().nullable().optional(),
    data: streamData[action],
  })
}

/** The `payload` of an `event` frame whose entity is `agent_stream`, by `action`. */
export const agentStreamEventPayloadSchema = z.discriminatedUnion(
  "action",
  AGENT_STREAM_ACTIONS.map((a) => agentStreamPayload(a)) as unknown as [
    ReturnType<typeof agentStreamPayload>,
    ...ReturnType<typeof agentStreamPayload>[],
  ],
)

// ── Server to client ────────────────────────────────────────────────────────

/**
 * The payload of an `event` frame: `<app>:<entity>:<action>`, an open set (apps
 * add their own). A client handles the kinds it knows and ignores the rest.
 * `agent_stream` payloads are further typed by `agentStreamEventPayloadSchema`.
 */
export const wsEventPayloadSchema = z.looseObject({
  app: z.string().min(1),
  entity: z.string().min(1),
  action: z.string().min(1),
  entityId: z.string().optional(),
  data: z.unknown().optional(),
  orgId: z.string().optional(),
  actorId: z.string().nullable().optional(),
})

/** A domain event. `eventId` (per org, monotonic) is set on buffered events; persist the last one per org:user. */
export const wsEventFrameSchema = z.looseObject({
  type: z.literal("event"),
  eventId: z.number().int().positive().optional(),
  payload: wsEventPayloadSchema,
})

export const wsPongFrameSchema = z.looseObject({ type: z.literal("pong") })

/** After `hello`: who in the org is online, user id to status. */
export const wsPresenceSyncFrameSchema = z.looseObject({
  type: z.literal("presence_sync"),
  users: z.record(z.string(), z.string()),
})

/** The replay cannot cover the gap: refetch every cached state over REST. */
export const wsSyncFrameSchema = z.looseObject({ type: z.literal("sync") })

/** The reader's visibility changed for these threads: refetch them. */
export const wsVisibilityInvalidateFrameSchema = z.looseObject({
  type: z.literal("visibility:invalidate"),
  threadIds: z.array(z.string()),
})

/** A notification addressed to this connection (never buffered or replayed). */
export const wsNotifyFrameSchema = z.looseObject({
  type: z.literal("notify"),
  notifyId: z.string(),
  notificationId: z.string(),
  group: z.string(),
  title: z.string(),
  body: z.string(),
  route: z.string(),
  urgent: z.boolean(),
  tag: z.string().optional(),
})

/** Why a ring stopped: answered on another device, declined, the caller hung up, or it expired. */
export const CALL_RING_CANCEL_REASONS = ["answered", "declined", "cancelled", "expired"] as const

/**
 * A call ringing for this person: sent to every connection of the person rung
 * (browser tabs, desktop app, a phone app in the foreground). `inCallId` is the
 * callee's own live call when they are already in one.
 */
export const wsCallRingFrameSchema = z.looseObject({
  type: z.literal("call_ring"),
  callId: z.string().min(1),
  threadId: z.string().min(1),
  callerId: z.string().min(1),
  callerName: z.string(),
  /** The ring's deadline, epoch milliseconds. */
  expiresAt: z.number().int().nonnegative(),
  inCallId: z.string().nullable(),
})
export type WsCallRingFrame = z.infer<typeof wsCallRingFrameSchema>

/** The ring stopped on every device of the person rung. */
export const wsCallRingCancelFrameSchema = z.looseObject({
  type: z.literal("call_ring_cancel"),
  callId: z.string().min(1),
  reason: z.enum(CALL_RING_CANCEL_REASONS),
})
export type WsCallRingCancelFrame = z.infer<typeof wsCallRingCancelFrameSchema>

/**
 * A desktop notification with action buttons (desktop app connections only):
 * a ring's Answer / Decline. The app posts the chosen action back.
 */
export const wsNotifyActionFrameSchema = z.looseObject({
  type: z.literal("notify_action"),
  notifyId: z.string().min(1),
  title: z.string(),
  body: z.string(),
  route: z.string(),
  actions: z.array(z.looseObject({ id: z.enum(["answer", "decline"]) })),
  callId: z.string().min(1),
})
export type WsNotifyActionFrame = z.infer<typeof wsNotifyActionFrameSchema>

/** Desktop app node frames: never sent to a mobile connection. */
const nodeFrames = [
  z.looseObject({ type: z.literal("node_job_offer"), jobId: z.string(), agentId: z.string() }),
  z.looseObject({ type: z.literal("node_session_command"), sessionId: z.string() }),
  z.looseObject({
    type: z.literal("node_session_full_output"),
    sessionId: z.string(),
    toolUseId: z.string(),
  }),
  z.looseObject({ type: z.literal("node_folder_request"), requestId: z.string() }),
  z.looseObject({ type: z.literal("node_import_request"), requestId: z.string() }),
] as const

export const wsServerFrameSchema = z.discriminatedUnion("type", [
  wsEventFrameSchema,
  wsPongFrameSchema,
  wsPresenceSyncFrameSchema,
  wsSyncFrameSchema,
  wsVisibilityInvalidateFrameSchema,
  wsNotifyFrameSchema,
  wsCallRingFrameSchema,
  wsCallRingCancelFrameSchema,
  wsNotifyActionFrameSchema,
  ...nodeFrames,
])
export type WsServerFrame = z.infer<typeof wsServerFrameSchema>

/**
 * The problems of one outgoing frame (the JSON text the server sends), empty
 * when it conforms: the frame by `type`, and an `agent_stream` event's payload
 * by `action`. Used by the API's send path in tests.
 */
export function wsServerFrameIssues(text: string): string[] {
  let frame: unknown
  try {
    frame = JSON.parse(text)
  } catch {
    return ["(root): not JSON"]
  }
  const parsed = wsServerFrameSchema.safeParse(frame)
  if (!parsed.success) return parsed.error.issues.map((i) => issueText(i))
  const f = parsed.data
  if (f.type !== "event" || f.payload.entity !== "agent_stream") return []
  const stream = agentStreamEventPayloadSchema.safeParse(f.payload)
  return stream.success ? [] : stream.error.issues.map((i) => issueText(i, ["payload"]))
}

function issueText(issue: z.core.$ZodIssue, prefix: PropertyKey[] = []): string {
  const path = [...prefix, ...issue.path]
  return `${path.length === 0 ? "(root)" : path.join(".")}: ${issue.message}`
}

/** The schemas the native contract publishes, by component name. */
export const WS_CONTRACT_SCHEMAS = {
  WsClientFrame: { direction: "client-to-server", schema: wsClientFrameSchema },
  WsServerFrame: { direction: "server-to-client", schema: wsServerFrameSchema },
  WsAgentStreamEvent: { direction: "server-to-client", schema: agentStreamEventPayloadSchema },
  WsCallRingFrame: { direction: "server-to-client", schema: wsCallRingFrameSchema },
  WsCallRingCancelFrame: { direction: "server-to-client", schema: wsCallRingCancelFrameSchema },
  WsNotifyActionFrame: { direction: "server-to-client", schema: wsNotifyActionFrameSchema },
} as const
