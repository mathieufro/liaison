// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Call rows in a given state, for a test that needs a call, who was in it, a
// ring, an audio chunk, a summary or a webhook delivery with known columns: a
// call that ended before the test began, a chunk the transcriber already read,
// a dedupe row a day old. A test that needs a call as the product makes it
// goes through the calls service (`startCall`, `joinCall`, the webhook).
//
// `seedFinishedCall` writes a call exactly as the finaliser leaves it: ended,
// finalised, its members joined and gone, and their summary row (summary,
// follow-ups, transcript lines).
//
// Privileged: written over the system connection, as the calls service writes
// them. Every column is the schema's, so defaults (status, ring state, chunk
// status) are the product's.
import { withSystemDb } from "~/db/privileged"
import {
  callChunks,
  callParticipants,
  callRings,
  callSummaries,
  calls,
  callWebhookEvents,
} from "~/db/schema/kernel"

export type CallRowSeed = typeof calls.$inferInsert
export type CallParticipantRowSeed = typeof callParticipants.$inferInsert
export type CallRingRowSeed = typeof callRings.$inferInsert
export type CallSummaryRowSeed = typeof callSummaries.$inferInsert
export type CallChunkRowSeed = typeof callChunks.$inferInsert
export type CallWebhookEventRowSeed = typeof callWebhookEvents.$inferInsert

/** One call row; its id. */
export async function seedCallRow(row: CallRowSeed): Promise<string> {
  const [created] = await withSystemDb("seed-call-row", (db) =>
    db.insert(calls).values(row).returning({ id: calls.id }),
  )
  return created?.id as string
}

/** Who took part in a call (a member or a guest); the rows' ids in order. */
export async function seedCallParticipantRows(rows: CallParticipantRowSeed[]): Promise<string[]> {
  if (rows.length === 0) return []
  const out = await withSystemDb("seed-call-participant-rows", (db) =>
    db.insert(callParticipants).values(rows).returning({ id: callParticipants.id }),
  )
  return out.map((r) => r.id)
}

/** One participant row; its id. */
export async function seedCallParticipantRow(row: CallParticipantRowSeed): Promise<string> {
  const [id] = await seedCallParticipantRows([row])
  return id as string
}

/**
 * One ring of a call. `onConflict: "set-state"` moves a ring the user already
 * has on that call to the given state instead of failing.
 */
export async function seedCallRingRow(
  row: CallRingRowSeed,
  opts: { onConflict?: "error" | "set-state" } = {},
): Promise<void> {
  await withSystemDb("seed-call-ring-row", async (db) => {
    const insert = db.insert(callRings).values(row)
    await (opts.onConflict === "set-state"
      ? insert.onConflictDoUpdate({
          target: [callRings.callId, callRings.userId],
          set: { state: row.state ?? "ringing" },
        })
      : insert)
  })
}

/** A call's summary row: summary, follow-ups and transcript lines, as the finaliser writes them. */
export async function seedCallSummaryRow(row: CallSummaryRowSeed): Promise<void> {
  await withSystemDb("seed-call-summary-row", (db) => db.insert(callSummaries).values(row))
}

/** Uploaded audio chunks of a call (pending, or already transcribed with their text). */
export async function seedCallChunkRows(rows: CallChunkRowSeed[]): Promise<void> {
  if (rows.length === 0) return
  await withSystemDb("seed-call-chunk-rows", (db) => db.insert(callChunks).values(rows))
}

/** One audio chunk row. */
export async function seedCallChunkRow(row: CallChunkRowSeed): Promise<void> {
  await seedCallChunkRows([row])
}

/** Media server webhook deliveries already seen (the dedupe rows), at the given times. */
export async function seedCallWebhookEventRows(rows: CallWebhookEventRowSeed[]): Promise<void> {
  if (rows.length === 0) return
  await withSystemDb("seed-call-webhook-event-rows", (db) =>
    db.insert(callWebhookEvents).values(rows),
  )
}

export interface FinishedCallSeed {
  orgId: string
  threadId: string
  /** Who was in the call, the first one its starter; each joined from device `d1`. */
  memberIds: string[]
  startedAt: Date
  endedAt: Date
  summary: unknown
  followups: unknown
  /** The transcript's lines (`StoredTranscriptLine[]`). */
  transcript: unknown
}

/**
 * A call that ended and was finalised: the call row (ended, transcribed), one
 * participant row per member (joined at the start, left at the end, final seq
 * 0), the members' summary row, and its transcript and summary documents
 * written as the finaliser writes them. Its id.
 */
export async function seedFinishedCall(input: FinishedCallSeed): Promise<string> {
  const callId = crypto.randomUUID()
  await seedCallRow({
    id: callId,
    orgId: input.orgId,
    threadId: input.threadId,
    room: callId,
    startedBy: input.memberIds[0] ?? null,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    status: "ended",
    transcription: true,
    finalisedAt: input.endedAt,
  })
  await seedCallParticipantRows(
    input.memberIds.map((userId) => ({
      orgId: input.orgId,
      callId,
      userId,
      identity: `${userId}:d1`,
      deviceId: "d1",
      joinedAt: input.startedAt,
      leftAt: input.endedAt,
      finalSeq: 0,
    })),
  )
  await seedCallSummaryRow({
    callId,
    orgId: input.orgId,
    summary: input.summary,
    followups: input.followups,
    transcript: input.transcript,
  })
  const { rewriteCallDocuments } = await import("~/modules/calls/finalise")
  await rewriteCallDocuments(input.orgId, callId)
  return callId
}
