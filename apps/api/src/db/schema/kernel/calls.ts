// SPDX-License-Identifier: FSL-1.1-ALv2
import { sql } from "drizzle-orm"
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { clientActions } from "./client-actions"
import { kernel, organizations } from "./organizations"
import { threads } from "./threads"
import { users } from "./users"

export const CALL_STATUSES = [
  "scheduled",
  "ringing",
  "active",
  "ended",
  "missed",
  "declined",
  "failed",
] as const
export type CallStatus = (typeof CALL_STATUSES)[number]

/** The statuses `calls_one_live_per_thread` allows once per thread. */
export const LIVE_CALL_STATUSES = ["ringing", "active"] as const satisfies readonly CallStatus[]

export const CALL_RING_STATES = ["ringing", "answered", "declined", "cancelled", "expired"] as const
export type CallRingState = (typeof CALL_RING_STATES)[number]

export const CALL_CHUNK_STATUSES = ["pending", "done", "failed"] as const
export type CallChunkStatus = (typeof CALL_CHUNK_STATUSES)[number]

/**
 * kernel.calls (migration 0365): one audio/video call in a chat thread. Every
 * member of the thread reads the row (who, when, status); the call's content
 * (summary, transcript chunks) lives in tables only call members read. At most
 * one call per thread is live (`calls_one_live_per_thread`). Request sessions
 * only read; the calls service writes on the privileged pool.
 */
export const calls = kernel.table(
  "calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    room: text("room").notNull(),
    startedBy: uuid("started_by").references(() => users.id, { onDelete: "set null" }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    calendarEventRef: text("calendar_event_ref"),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    status: text("status", { enum: CALL_STATUSES }).notNull().default("ringing"),
    transcription: boolean("transcription").notNull().default(false),
    transcriptionOffAt: timestamp("transcription_off_at", { withTimezone: true }),
    /** The transcript document (app_knowledge.documents), once the finaliser wrote it. */
    documentId: uuid("document_id"),
    /** The summary document, when the call has a summary (migration 0377). */
    summaryDocumentId: uuid("summary_document_id"),
    /** When the transcript and summary documents were written in their current shape (0377). */
    documentsAt: timestamp("documents_at", { withTimezone: true }),
    /** When the finaliser was done with the call (transcript, summary, card), once. */
    finalisedAt: timestamp("finalised_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("calls_one_live_per_thread")
      .on(t.threadId)
      .where(sql`${t.status} IN ('ringing', 'active')`),
    index("calls_org_thread_idx").on(t.orgId, t.threadId, t.createdAt),
    index("calls_started_by_idx").on(t.startedBy),
    check(
      "calls_status_check",
      sql`${t.status} IN ('scheduled', 'ringing', 'active', 'ended', 'missed', 'declined', 'failed')`,
    ),
  ],
)

/**
 * kernel.call_participants: one row per LiveKit identity that took part in a
 * call, a member (`userId`, identity `<userId>:<deviceId>`) or a guest
 * (`clientActionId`, identity `guest:<clientActionId>`), never both. A "call
 * member" is a user with a row that has `joinedAt` (D16). Thread members read
 * every row (the card shows who and how long).
 */
export const callParticipants = kernel.table(
  "call_participants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    callId: uuid("call_id")
      .notNull()
      .references(() => calls.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    clientActionId: uuid("client_action_id").references(() => clientActions.id, {
      onDelete: "cascade",
    }),
    identity: text("identity").notNull(),
    deviceId: text("device_id"),
    joinedAt: timestamp("joined_at", { withTimezone: true }),
    leftAt: timestamp("left_at", { withTimezone: true }),
    /** The last chunk seq the participant's client sent, given on leave (D17). */
    finalSeq: integer("final_seq"),
  },
  (t) => [
    unique("call_participants_identity_key").on(t.callId, t.identity),
    index("call_participants_user_idx").on(t.userId, t.callId),
    index("call_participants_client_action_idx")
      .on(t.clientActionId)
      .where(sql`${t.clientActionId} IS NOT NULL`),
    check("call_participants_one_party", sql`num_nonnulls(${t.userId}, ${t.clientActionId}) = 1`),
  ],
)

/**
 * kernel.call_summaries: the summary, follow-ups and transcript lines the finaliser wrote. Read
 * by call members only (`kernel.is_call_member`, D16); never on the call row
 * or in an event payload.
 */
export const callSummaries = kernel.table("call_summaries", {
  callId: uuid("call_id")
    .primaryKey()
    .references(() => calls.id, { onDelete: "cascade" }),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  summary: jsonb("summary"),
  followups: jsonb("followups"),
  /** The transcript's lines (`StoredTranscriptLine[]`); speaker names resolve at read. */
  transcript: jsonb("transcript"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
})

/**
 * kernel.call_rings: one ring per rung user (D18). Every transition (answer,
 * decline, cancel, expiry) is a compare-and-set from `ringing`, so only one
 * wins.
 */
export const callRings = kernel.table(
  "call_rings",
  {
    callId: uuid("call_id")
      .notNull()
      .references(() => calls.id, { onDelete: "cascade" }),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    state: text("state", { enum: CALL_RING_STATES }).notNull().default("ringing"),
    answeredDevice: text("answered_device"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "call_rings_pkey", columns: [t.callId, t.userId] }),
    index("call_rings_user_ringing_idx").on(t.userId).where(sql`${t.state} = 'ringing'`),
    check(
      "call_rings_state_check",
      sql`${t.state} IN ('ringing', 'answered', 'declined', 'cancelled', 'expired')`,
    ),
  ],
)

/**
 * kernel.call_chunks: one uploaded audio chunk of one participant (D17, D21),
 * idempotent per (call, participant, seq). `text` is the chunk's transcript,
 * nulled once the call document is written (D16). Call members only.
 */
export const callChunks = kernel.table(
  "call_chunks",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    callId: uuid("call_id")
      .notNull()
      .references(() => calls.id, { onDelete: "cascade" }),
    participantKey: text("participant_key").notNull(),
    seq: integer("seq").notNull(),
    capturedAtMs: bigint("captured_at_ms", { mode: "number" }).notNull(),
    durationMs: integer("duration_ms").notNull(),
    objectKey: text("object_key").notNull(),
    status: text("status", { enum: CALL_CHUNK_STATUSES }).notNull().default("pending"),
    text: text("text"),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "call_chunks_pkey", columns: [t.callId, t.participantKey, t.seq] }),
    index("call_chunks_pending_idx").on(t.createdAt).where(sql`${t.status} = 'pending'`),
    check("call_chunks_status_check", sql`${t.status} IN ('pending', 'done', 'failed')`),
    check("call_chunks_seq_check", sql`${t.seq} >= 0`),
    check("call_chunks_duration_ms_check", sql`${t.durationMs} >= 0`),
    check("call_chunks_attempts_check", sql`${t.attempts} >= 0`),
  ],
)

/**
 * kernel.call_webhook_events: the media server's webhook deliveries seen, by
 * event id, so a redelivery is a no-op. Privileged pool only (no policy).
 */
export const callWebhookEvents = kernel.table(
  "call_webhook_events",
  {
    eventId: text("event_id").primaryKey(),
    orgId: uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("call_webhook_events_received_idx").on(t.receivedAt)],
)

export type Call = typeof calls.$inferSelect
export type NewCall = typeof calls.$inferInsert
export type CallParticipant = typeof callParticipants.$inferSelect
export type NewCallParticipant = typeof callParticipants.$inferInsert
export type CallSummary = typeof callSummaries.$inferSelect
export type CallRing = typeof callRings.$inferSelect
export type CallChunk = typeof callChunks.$inferSelect
export type NewCallChunk = typeof callChunks.$inferInsert
