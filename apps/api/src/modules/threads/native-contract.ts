// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for threads and messages (routes.ts). The request
// schemas routes.ts validates with live here, so the contract and the
// validation are one definition (lib/native-contract.ts). Response shapes are
// read off thread.ts (listThreads, getThread, getDiscoverableChannelProjection,
// createOrGetAgentDm) and message.ts (listMessages, sendMessage).
//
// Timestamps are strings on the wire (ISO from a Date, Postgres text from a raw
// row); jsonb columns are loose objects (their keys are open).
import { clientSurfaceSchema, sendMessageSchema } from "@liaison/shared"
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

const timestamp = z.string()

/** P4b-D8: the requester's 1:1 chat with one agent (their personal agent when omitted). */
export const createAgentDmSchema = z.object({ agentId: z.string().uuid().optional() })

/**
 * Parity with the agent panel's /agent/chat body (P4c-T10). The thread surface
 * is the only one left once the panel retires, so a message posted here must be
 * able to carry the same two things a panel turn carried: the app the user is
 * actually looking at, and the mailbox turn nonce that lets the turn ask THIS
 * browser to decrypt the user's mail. Same shapes as the agent route's schema.
 */
export const messageTurnContextSchema = z.object({
  currentView: z
    .object({
      tabType: z.string(),
      entityId: z.string(),
    })
    .optional(),
  turnNonce: z.string().min(8).max(128).optional(),
  /**
   * THIS AGENT'S TURN RUNS ON THE SENDER'S MACHINE. The desktop sends it for a
   * conversation whose runtime is "This machine", once its local session is
   * running; the server then never starts that agent's turn for this message,
   * whether or not the session's claim is live when the message lands. It
   * suppresses nothing else: other agents the message names are dispatched as
   * usual.
   */
  localAgentId: z.string().uuid().optional(),
  /** Where the sender is (desktop app, browser, mobile app), so a server turn
   *  gives the right steps to computer mode. Absent means unknown. */
  clientSurface: clientSurfaceSchema.optional(),
})

export const postMessageBodySchema = z.intersection(sendMessageSchema, messageTurnContextSchema)

/** `threads.created_from`: the entity a thread belongs to. */
const createdFromSchema = z
  .looseObject({
    app: z.string(),
    entityType: z.string(),
    entityId: z.string(),
    actorId: z.string().optional(),
  })
  .nullable()

/** A seat in the listing: a person, or an agent seated in the room. */
const listParticipantSchema = z.discriminatedUnion("participantType", [
  z.object({
    participantType: z.literal("user"),
    id: z.string(),
    name: z.string().nullable(),
    avatarUrl: z.string().nullable(),
    agentId: z.null(),
  }),
  z.object({
    participantType: z.literal("agent"),
    id: z.string(),
    name: z.string().nullable(),
    avatarUrl: z.null(),
    agentId: z.string(),
    role: z.string().nullable(),
    seatOrigin: z.string().nullable(),
  }),
])

/** A seat as the thread read answers it (readThreadParticipants). */
const threadParticipantSchema = z.discriminatedUnion("participantType", [
  z.object({
    participantType: z.literal("user"),
    id: z.string(),
    role: z.string(),
    name: z.string().nullable(),
    avatarUrl: z.string().nullable(),
    agentId: z.null(),
  }),
  z.object({
    participantType: z.literal("agent"),
    id: z.string(),
    role: z.string(),
    seatOrigin: z.string().nullable(),
    name: z.string().nullable(),
    avatarUrl: z.null(),
    /** The disc's colour slot (0..7), for an agent the reader's directory does not list. */
    avatarColor: z.number().int().nullable(),
    agentId: z.string(),
  }),
])

/** The channel's last line, as the sidebar previews it. */
const lastMessageSchema = z
  .object({
    content: z.string().nullable(),
    authorId: z.string(),
    authorName: z.string().nullable(),
    authorType: z.string(),
    authorAgentId: z.string().nullable(),
    /** An agent notice, or a platform line (`type: "approval-decision"`) rebuilt in the reader's language. */
    metadata: z
      .object({
        agentNotice: z.string().optional(),
        type: z.string().optional(),
        decision: z.string().nullable().optional(),
        reason: z.string().nullable().optional(),
      })
      .optional(),
    createdAt: timestamp,
  })
  .nullable()

export const threadListItemSchema = z.object({
  id: z.string(),
  handle: z.string(),
  title: z.string().nullable(),
  /** `thread`, `agent_chat`, ...: a titled row is a channel unless it is an agent_chat. */
  type: z.string(),
  isPinned: z.boolean(),
  isPinnedByUser: z.boolean(),
  isMuted: z.boolean(),
  notifyAllPosts: z.boolean(),
  tainted: z.boolean(),
  discoverable: z.boolean(),
  topic: z.string().nullable(),
  description: z.string().nullable(),
  createdFrom: createdFromSchema,
  participants: z.array(listParticipantSchema),
  lastMessage: lastMessageSchema,
  unreadCount: z.number().int(),
  createdAt: timestamp,
  updatedAt: timestamp,
})

/** The cursor of a list: pass `cursor` back for the next page while `hasMore`. */
const cursorMetaSchema = z.object({
  cursor: z.string().nullable(),
  hasMore: z.boolean(),
})

/** The entity a thread belongs to, in the reader's own visibility (@liaison/shared ThreadAnchor). */
const threadAnchorSchema = z.object({
  app: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  kindLabel: z.string(),
  label: z.string().nullable(),
  secondaryLabel: z.string().nullable(),
  state: z.literal("gone").optional(),
})

const threadReferenceSchema = z.object({
  id: z.string(),
  app: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  addedBy: z.string().nullable(),
  createdAt: timestamp,
})

/** A member's read of the thread. */
const memberThreadSchema = z.object({
  access: z.literal("member"),
  id: z.string(),
  handle: z.string(),
  title: z.string().nullable(),
  type: z.string(),
  isPinned: z.boolean(),
  tainted: z.boolean(),
  discoverable: z.boolean(),
  topic: z.string().nullable(),
  description: z.string().nullable(),
  hiddenFromList: z.boolean(),
  agentModelId: z.string().nullable(),
  /** What "Default" resolves to: the effective model is `agentModelId ?? agentDefaultModelId`. */
  agentDefaultModelId: z.string().nullable(),
  /** Per model id: `off`, `low`, `medium` or `high`. */
  agentReasoningLevels: z.record(z.string(), z.string()),
  /** The message the agent's fed context resumes after, or null. */
  agentContextFrom: z.string().nullable(),
  agentContextAgentId: z.string().nullable(),
  agentContextAgentName: z.string().nullable(),
  isPinnedByUser: z.boolean(),
  createdFrom: createdFromSchema,
  createdBy: z.string(),
  createdAt: timestamp,
  updatedAt: timestamp,
  isMuted: z.boolean(),
  isArchived: z.boolean(),
  notifyAllPosts: z.boolean(),
  participants: z.array(threadParticipantSchema),
  references: z.array(threadReferenceSchema),
  anchor: threadAnchorSchema.nullable(),
})

/** A non-member's read of a discoverable channel: the listing row, enough to decide to join. */
const channelPreviewSchema = z.object({
  access: z.literal("preview"),
  id: z.string(),
  handle: z.string(),
  title: z.string().nullable(),
  topic: z.string().nullable(),
  description: z.string().nullable(),
  discoverable: z.literal(true),
  participantCount: z.number().int(),
  agentCount: z.number().int(),
  agents: z.array(z.object({ id: z.string(), handle: z.string(), displayName: z.string() })),
})

export const threadReadSchema = z.discriminatedUnion("access", [
  memberThreadSchema,
  channelPreviewSchema,
])

/** `messages.mentions`: who and what a message names. */
const mentionSchema = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("user"), id: z.string() }),
  z.looseObject({ type: z.literal("thread"), id: z.string() }),
  z.looseObject({
    type: z.literal("entity"),
    app: z.string(),
    entityType: z.string(),
    id: z.string(),
  }),
  z.looseObject({ type: z.literal("agent") }),
])

export const messageAttachmentSchema = z.object({
  id: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number(),
  thumbnailKey: z.string().nullable(),
  disposition: z.string(),
  contentId: z.string().nullable(),
  ordinal: z.number().int(),
  createdAt: timestamp,
})

const reactionSchema = z.object({
  emoji: z.string(),
  count: z.number().int(),
  users: z.array(z.object({ id: z.string(), name: z.string().nullable() })),
  /** The reader reacted with this emoji. */
  reacted: z.boolean(),
})

/** The fields every message answer carries, read or just posted. */
const messageCore = {
  id: z.string(),
  threadId: z.string(),
  authorId: z.string(),
  /** The SPEAKING agent of an agent row. */
  authorAgentId: z.string().nullable(),
  parentMessageId: z.string().nullable(),
  /** The reply thread this row lives in; null on a channel message. */
  replyRootId: z.string().nullable(),
  alsoInChannel: z.boolean(),
  authorName: z.string().nullable(),
  authorAvatarUrl: z.string().nullable(),
  /** `user`, `agent` or `system`. */
  authorType: z.string(),
  content: z.string(),
  mentions: z.array(mentionSchema).nullable(),
  /** Open: quote, agent notice, tool calls, withheld block (projected for the reader). */
  metadata: z.record(z.string(), z.unknown()).nullable(),
  reactions: z.array(reactionSchema),
  attachments: z.array(messageAttachmentSchema),
  editedAt: timestamp.nullable(),
  deletedAt: timestamp.nullable(),
  createdAt: timestamp,
}

export const threadMessageSchema = z.object({
  ...messageCore,
  /** The reply summary a root shows; zero on every other row. */
  replyCount: z.number().int(),
  lastReplyAt: timestamp.nullable(),
  replyAuthors: z.array(
    z.object({ id: z.string(), name: z.string().nullable(), avatarUrl: z.string().nullable() }),
  ),
  /** The row's scope tag, only for a reader who holds every one of them. */
  requiredScopes: z.array(z.string()).optional(),
})

export const postedMessageSchema = z.object({
  ...messageCore,
  /** Thread type at send time: `agent_chat` marks a 1:1 agent conversation. */
  threadType: z.string(),
})

registerNativeRoute({
  method: "GET",
  path: "/api/threads",
  operationId: "listThreads",
  summary:
    "The caller's threads, pinned first then newest; `?limit` (max 100), `?cursor`, `?archived=true`.",
  auth: "bearer",
  response: z.array(threadListItemSchema),
  meta: cursorMetaSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/threads/dm",
  operationId: "createAgentDm",
  summary:
    "The caller's 1:1 chat with an agent, created (201) or the existing one (200); 404 personal_agent_missing.",
  auth: "bearer",
  requestBody: createAgentDmSchema,
  status: [200, 201],
  response: z.object({ id: z.string(), handle: z.string(), created: z.boolean() }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/threads/:threadId",
  operationId: "getThread",
  summary:
    "One thread: a member's full read (`access: member`), or a discoverable channel's preview for a non-member.",
  auth: "bearer",
  response: threadReadSchema,
})

registerNativeRoute({
  method: "GET",
  path: "/api/threads/:threadId/messages",
  operationId: "listThreadMessages",
  summary:
    "A page of a thread's messages, newest first; `?limit` (max 100), `?before` or `?after` (message ids).",
  auth: "bearer",
  response: z.array(threadMessageSchema),
  meta: cursorMetaSchema.extend({
    /** Where the reader's hidden messages sit and how many: a marker, never their content. */
    hiddenRuns: z.array(
      z.object({ afterMessageId: z.string().nullable(), count: z.number().int() }),
    ),
  }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/threads/:threadId/messages",
  operationId: "postThreadMessage",
  summary:
    "Post a message (dispatches the agents it addresses; the turn streams over the socket). A retried correlationId answers the first post.",
  auth: "bearer",
  requestBody: postMessageBodySchema,
  response: postedMessageSchema,
})
