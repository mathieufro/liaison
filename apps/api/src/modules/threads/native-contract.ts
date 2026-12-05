// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for threads and messages (routes.ts). The request
// schemas routes.ts validates with live here, so the contract and the
// validation are one definition (lib/native-contract.ts). Response shapes are
// read off thread.ts (listThreads, getThread, getDiscoverableChannelProjection,
// createOrGetAgentDm, createThread), message.ts (listMessages, sendMessage,
// editMessage, deleteMessage, listReplies, markRepliesRead), reaction.ts,
// participant.ts and mentions-routes.ts.
//
// Timestamps are ISO 8601 strings on the wire (from a Date, or from a raw row
// through the pool's parser, db/iso-timestamps.ts); jsonb columns are loose objects (their keys are open).
import {
  addParticipantSchema,
  addReactionSchema,
  clientSurfaceSchema,
  createThreadSchema,
  editMessageSchema,
  markReadSchema,
  sendMessageSchema,
  updateThreadStateSchema,
} from "@liaison/shared"
import { z } from "zod"
import { nativeTimestamp, registerNativeRoute } from "~/lib/native-contract"

const timestamp = nativeTimestamp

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

/** A message page's cursor plus where the reader's hidden messages sit and how many: a marker, never their content. */
const messagePageMetaSchema = cursorMetaSchema.extend({
  hiddenRuns: z.array(z.object({ afterMessageId: z.string().nullable(), count: z.number().int() })),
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
  /** Null on a deleted message (`deletedAt` set), whose replies stay readable. */
  content: z.string().nullable(),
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
  /**
   * The people the message @-mentioned who may not see the record its thread
   * belongs to (a private contact's discussion): neither seated nor notified,
   * so the writer can be told. Null when nobody was left out; absent on a
   * retried post's answer.
   */
  mentionsWithoutAccess: z
    .object({
      kindLabel: z.string(),
      people: z.array(z.object({ id: z.string(), name: z.string() })),
    })
    .nullable()
    .optional(),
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
  meta: messagePageMetaSchema,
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

/** A seat as a new thread answers it. */
const createdParticipantSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  avatarUrl: z.string().nullable(),
})

/** The thread a create answers: a new one, or the participants' existing plain thread (`deduplicated`). */
const createdThreadSchema = z.discriminatedUnion("deduplicated", [
  z.object({
    deduplicated: z.literal(false),
    id: z.string(),
    handle: z.string(),
    title: z.string().nullable(),
    isPinned: z.boolean(),
    discoverable: z.boolean(),
    createdFrom: createdFromSchema,
    participants: z.array(createdParticipantSchema),
    /** The first message, when the create carried one. */
    initialMessageId: z.string().optional(),
    createdAt: timestamp,
    updatedAt: timestamp,
  }),
  z.object({
    deduplicated: z.literal(true),
    id: z.string(),
    handle: z.string(),
    title: z.string().nullable(),
    isPinned: z.boolean(),
    createdFrom: createdFromSchema,
    participants: z.array(createdParticipantSchema),
    createdAt: timestamp,
    updatedAt: timestamp,
  }),
])

registerNativeRoute({
  method: "POST",
  path: "/api/threads",
  operationId: "createThread",
  summary:
    "Create a conversation with people (a DM, or a titled group or channel). Untitled with the same people answers their existing thread (`deduplicated`); 409 duplicate_thread names it for a titled one.",
  auth: "bearer",
  requestBody: createThreadSchema,
  response: createdThreadSchema,
  errors: { 409: ["duplicate_thread"] },
})

registerNativeRoute({
  method: "GET",
  path: "/api/threads/unread-count",
  operationId: "getThreadsUnreadCount",
  summary: "Unread messages over the caller's threads (muted and archived ones skipped).",
  auth: "bearer",
  response: z.object({ count: z.number().int() }),
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/threads/:threadId/messages/:messageId",
  operationId: "editThreadMessage",
  summary:
    "Edit one's own message (an admin may edit any); 404 when it is not editable by the caller.",
  auth: "bearer",
  requestBody: editMessageSchema,
  response: z.object({
    id: z.string(),
    content: z.string(),
    mentions: z.array(mentionSchema).nullable(),
    editedAt: timestamp.nullable(),
    createdAt: timestamp,
  }),
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/threads/:threadId/messages/:messageId",
  operationId: "deleteThreadMessage",
  summary: "Delete one's own message (soft; an admin may delete any). Its reactions go with it.",
  auth: "bearer",
  response: z.object({ id: z.string(), deletedAt: timestamp.nullable() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/threads/:threadId/messages/:messageId/reactions",
  operationId: "addMessageReaction",
  summary: "React with one emoji; `added: false` when the caller had already reacted with it.",
  auth: "bearer",
  requestBody: addReactionSchema,
  response: z.object({ added: z.boolean() }),
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/threads/:threadId/messages/:messageId/reactions/:emoji",
  operationId: "removeMessageReaction",
  summary:
    "Remove the caller's reaction (`emoji` URL-encoded); `removed: false` when there was none.",
  auth: "bearer",
  response: z.object({ removed: z.boolean() }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/threads/:threadId/messages/:messageId/replies",
  operationId: "listMessageReplies",
  summary:
    "A reply thread: its root and a page of replies, oldest first; `?limit` (max 100), `?before` or `?after` (message ids).",
  auth: "bearer",
  response: z.object({ root: threadMessageSchema, replies: z.array(threadMessageSchema) }),
  meta: messagePageMetaSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/threads/:threadId/messages/:messageId/replies/read",
  operationId: "markRepliesRead",
  summary: "The caller has read this reply thread up to now (and follows it).",
  auth: "bearer",
  response: z.object({ ok: z.literal(true), following: z.boolean() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/threads/:threadId/participants",
  operationId: "addThreadParticipant",
  summary:
    "Seat a person (`userId`) or an agent (`agentId`); `added: false` when already seated. Participants are read with getThread.",
  auth: "bearer",
  requestBody: addParticipantSchema,
  response: z.object({
    added: z.boolean(),
    /** An agent seat: the agent seated. */
    agentHandle: z.string().optional(),
    agentName: z.string().optional(),
  }),
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/threads/:threadId/participants/:userId",
  operationId: "removeThreadParticipant",
  summary:
    "Remove a seat (leave, with the caller's own id); 404 when the caller may not remove it.",
  auth: "bearer",
  response: z.object({ removed: z.boolean() }),
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/threads/:threadId/read",
  operationId: "markThreadRead",
  summary:
    "Mark the thread read up to a message (the newest when omitted); answers what is still unread. A message earlier than the last read marks the rest unread.",
  auth: "bearer",
  requestBody: markReadSchema,
  response: z.object({ ok: z.literal(true), unreadCount: z.number().int() }),
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/threads/:threadId/state",
  operationId: "updateThreadState",
  summary: "The caller's own flags on a thread: archived, muted, pinned, notify on every post.",
  auth: "bearer",
  requestBody: updateThreadStateSchema,
  response: z.object({ ok: z.literal(true) }),
})

/** Away today, on a person row: until when (null: no end given), or null when not away. */
const awaySchema = z.object({ until: z.string().nullable() }).nullable()

/** One autocomplete row of the composer's @ picker. */
const mentionHitSchema = z.object({
  /** `user`, `agent`, `thread`, or an app entity type. */
  type: z.string(),
  id: z.string(),
  label: z.string(),
  secondaryLabel: z.string().optional(),
  app: z.string().optional(),
  entityType: z.string().optional(),
  threadId: z.string().optional(),
  away: awaySchema.optional(),
})

registerNativeRoute({
  method: "GET",
  path: "/api/mentions",
  operationId: "searchMentions",
  summary:
    "Mention autocomplete (people, agents, threads, entities the caller may read); `?q`, `?type`, `?limit` (max 10). 503 SEARCH_UNAVAILABLE while the index is down.",
  auth: "bearer",
  response: z.array(mentionHitSchema),
  errors: { 503: ["SEARCH_UNAVAILABLE"] },
})

registerNativeRoute({
  method: "GET",
  path: "/api/mentions/members",
  operationId: "listMembers",
  summary:
    "Active members for a people picker, from the database (answers while search is down); `?q` (name or email), `?limit`, `?ids` (comma-separated user ids: only those).",
  auth: "bearer",
  response: z.array(
    z.object({ id: z.string(), name: z.string(), email: z.string(), away: awaySchema.optional() }),
  ),
  meta: z.object({ total: z.number().int(), limit: z.number().int() }),
})

const DISCUSSION_IDENT = /^[a-z][a-z0-9_-]*$/i

/** POST /api/threads/entity-discussion: the record whose discussion to open. */
export const entityDiscussionSchema = z.object({
  app: z.string().regex(DISCUSSION_IDENT).max(64),
  entityType: z.string().regex(DISCUSSION_IDENT).max(64),
  entityId: z.string().min(1).max(200),
})

registerNativeRoute({
  method: "POST",
  path: "/api/threads/entity-discussion",
  operationId: "openEntityDiscussion",
  summary:
    "The discussion thread of one record (an add-on's discussion anchor), created the first " +
    "time it is opened, with the caller enrolled. Needs kernel:threads:read. 404 `not_found`: " +
    "the record does not exist or the caller cannot see it (nothing is created); 422 " +
    "`discussion_not_declared`: that kind of record holds no discussion.",
  auth: "bearer",
  requestBody: entityDiscussionSchema,
  response: z.object({ threadId: z.string(), created: z.boolean() }),
  errors: { 404: ["not_found"], 422: ["discussion_not_declared"] },
})
