// SPDX-License-Identifier: FSL-1.1-ALv2
//
// After a call, on the real database and app stack (spec C3 "Finaliser",
// "Call document", "Call card", "Follow-ups"; D16, D17, D23, D25, D32):
//   S11/S27  the finaliser waits for every final chunk, or the 2-minute cap;
//            the card says what there is and never carries summary text;
//   S10      every object under the call's prefix is gone, an orphan included;
//   ordering lines across speakers by capture time, seam repeats dropped,
//            "[inaudible]" for failed spans; a chunk still pending holds the
//            finaliser past the 2-minute cap (its words land), and is
//            "[inaudible]" only past the pending ceiling (D63);
//   S12      a follow-up becomes a task once, as the clicking member, linked
//            to the call document; a thread member who was not in the call
//            gets 403; an email follow-up is a draft;
//   S13      the content reads for exactly the call members, through REST,
//            the Knowledge read policy (an agent's read path), the search
//            projection, and nothing of it is on the thread's messages;
//   D23      a member removed from the thread loses the document grant;
//   D32      a rejoin on the first device makes it the transcribed one again.
// The object store, the summary model and the job queue are fakes at their
// boundary; the media server is a fake Twirp client.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { sql as drizzleSql } from "drizzle-orm"
import { app } from "~/app"
import { extractRows, sql } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import { type UserContext, withRlsContext } from "~/db/rls"
import { executeTool } from "~/modules/apps/execute-tool"
import { ensureAppsForOrg } from "~/modules/apps/init"
import type { CallsCapability } from "~/modules/calls/capability"
import { CallChunksTestAccess, callObjectPrefix, ingestChunk } from "~/modules/calls/chunks"
import {
  CallFinaliseTestAccess,
  callDocumentCreatorId,
  FINALISE_CAP_MS,
  FINALISE_PENDING_CAP_MS,
  type FinaliseDeps,
  finaliseCall,
  finaliseDeps,
  sweepCallObjects,
} from "~/modules/calls/finalise"
import type { LiveKitApi } from "~/modules/calls/livekit"
import { handleParticipantRemoved } from "~/modules/calls/removal"
import {
  CallError,
  type CallsDeps,
  CallsServiceTestAccess,
  defaultCallsDeps,
  joinCall,
  leaveCall,
  startCall,
} from "~/modules/calls/service"
import { handleLiveKitEvent } from "~/modules/calls/webhook"
import { loadEffectivePermissions } from "~/modules/permissions/permissions"
import { seedCallChunkRow } from "~/seed/factories/calls/rows"
import { seedThreadParticipantRow } from "~/seed/factories/threads/rows"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

// ---------------------------------------------------------------------------
// Fakes at the boundary.
// ---------------------------------------------------------------------------

const objects = new Map<string, Uint8Array>()
let finaliseQueued: Array<{ callId: string; delayMs: number }> = []
let modelCalls = 0
let knowledgeOn = true
let now: () => number = () => Date.now()

const SUMMARY_MARK = "Zebra-summary-7731"
const TRANSCRIPT_MARK = "quokka"

const modelAnswer = JSON.stringify({
  summary: `${SUMMARY_MARK}: we agreed to ship on Friday.`,
  points: ["Ship on Friday"],
  followups: [
    { kind: "task", title: "Prepare the release notes", description: "For Friday" },
    { kind: "email", to: ["sam@example.com"], subject: "Friday release", body: "We ship Friday." },
  ],
})

const finaliseFakes: Partial<FinaliseDeps> = {
  purge: async (orgId, callId) => {
    const prefix = callObjectPrefix(orgId, callId)
    let n = 0
    for (const key of [...objects.keys()]) {
      if (key.startsWith(prefix)) {
        objects.delete(key)
        n++
      }
    }
    return n
  },
  knowledgeOn: async () => knowledgeOn,
  complete: async () => {
    modelCalls++
    return modelAnswer
  },
  enqueueFinalise: async (job, delayMs) => {
    finaliseQueued.push({ callId: job.callId, delayMs })
  },
  enqueueOrphanSweep: async () => {},
  now: () => now(),
}

const liveKit: LiveKitApi = {
  createRoom: async () => {},
  listRooms: async () => [],
  deleteRoom: async () => {},
  revokeParticipant: async () => {},
  removeParticipant: async () => {},
  updateRoomMetadata: async () => {},
  probeReady: async () => ({ ok: true, status: 200 }),
}

const capability: CallsCapability = {
  available: true,
  reason: null,
  healthReason: null,
  transcription: { available: true, reasons: [] },
  ringing: { apns: true, fcm: true },
  settings: { enabled: true, transcriptionDefault: true },
}

const callsFakes: Partial<CallsDeps> = {
  liveKit: () => liveKit,
  config: () => ({
    apiUrl: "http://127.0.0.1:7880",
    publicUrl: "wss://rtc.example.test",
    apiKey: "APIkey",
    apiSecret: "secret-secret-secret-secret-secret-0123",
  }),
  capability: async () => capability,
  frames: { presence: async () => [], send: async () => 0 },
  ringPush: async () => {},
  scheduleRingExpiry: async () => {},
  afterCallEnded: async () => {},
}

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

async function ctxOf(orgId: string, userId: string): Promise<UserContext> {
  const perms = await withPrivilegedDb(orgId, "calls-finalise-test-perms", (tx) =>
    loadEffectivePermissions(tx, userId, orgId),
  )
  return {
    actorType: "user",
    userId,
    orgId,
    scopes: perms.scopes,
    dimensionGrants: perms.dimensionGrants,
    roles: perms.roles,
  }
}

async function addChunk(
  orgId: string,
  callId: string,
  key: string,
  seq: number,
  atMs: number,
  text: string | null,
  status: "done" | "failed" | "pending" = "done",
) {
  await seedCallChunkRow({
    orgId,
    callId,
    participantKey: key,
    seq,
    capturedAtMs: atMs,
    durationMs: 30000,
    objectKey: `${callObjectPrefix(orgId, callId)}${key.replace(":", "_")}/${seq}.webm`,
    status,
    text,
  })
}

const callRow = async (callId: string) =>
  (
    await sql<
      Array<{
        status: string
        document_id: string | null
        finalised_at: Date | string | null
        started_at: Date | string | null
        ended_at: Date | string | null
      }>
    >`SELECT status, document_id, finalised_at, started_at, ended_at FROM kernel.calls WHERE id = ${callId}`
  )[0]

/** A timestamp column as epoch ms (the driver may hand back a string). */
const ms = (v: Date | string | null | undefined): number => (v ? new Date(v).getTime() : 0)

const cardOf = async (callId: string) =>
  (
    await sql<Array<{ content: string; metadata: Record<string, unknown> }>>`
      SELECT content, metadata FROM kernel.messages
       WHERE metadata->>'type' = 'call' AND metadata->>'callId' = ${callId}`
  )[0]

function get(path: string, s: minimal.Session) {
  return app.request(path, { headers: { Authorization: `Bearer ${s.bearer}` } })
}

function post(path: string, s: minimal.Session, body: unknown = {}) {
  return app.request(path, {
    method: "POST",
    headers: { Authorization: `Bearer ${s.bearer}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

async function codeOf(res: Response): Promise<string> {
  if (res.status < 300) return String(res.status)
  const body = (await res.json()) as { error?: { code?: string } }
  return `${res.status}:${body.error?.code ?? "?"}`
}

/** The media server reports this identity connected (webhook.ts sets joined_at, D16). */
async function connect(callId: string, identity: string): Promise<void> {
  const out = await handleLiveKitEvent({
    id: `join-${callId}-${identity}-${crypto.randomUUID()}`,
    event: "participant_joined",
    createdAtSec: Math.floor(Date.now() / 1000),
    roomName: callId,
    participant: { identity, joinedAtMs: Date.now() },
  })
  expect(out).toMatchObject({ outcome: "applied", kicked: false })
}

/** One call in `threadId`: Ana starts on a1, the others join and connect. */
async function runCall(
  orgId: string,
  threadId: string,
  starter: minimal.Session,
  joiners: Array<[minimal.Session, string]>,
): Promise<string> {
  const callId = (
    await startCall({ orgId, userId: starter.userId, threadId, deviceId: "a1", ring: [] })
  ).call.id
  await connect(callId, `${starter.userId}:a1`)
  for (const [s, device] of joiners) {
    await joinCall({ orgId, userId: s.userId, callId, deviceId: device })
    await connect(callId, `${s.userId}:${device}`)
  }
  return callId
}

async function leaveAll(
  orgId: string,
  callId: string,
  people: Array<[minimal.Session, string, number | null]>,
) {
  for (const [s, device, finalSeq] of people) {
    await leaveCall({
      orgId,
      userId: s.userId,
      callId,
      identity: `${s.userId}:${device}`,
      finalSeq,
    })
  }
}

describe("after a call", () => {
  let orgId = ""
  let ana: minimal.Session // starts the call
  let ben: minimal.Session // joins
  let cleo: minimal.Session // thread member: fetched a token for the main call, never connected
  let dan: minimal.Session // joins the thread after the call
  let outsider: minimal.Session // same org, not in the thread
  let stranger: { orgId: string; userId: string; session: minimal.Session } // another org
  let group = ""
  let callId = "" // the main call, finalised in the first test
  let documentId = ""

  beforeAll(async () => {
    await acquireTestLock()
    orgId = (await createTestOrg()).id
    await ensureAppsForOrg(orgId)
    ana = await minimal.adminSession(orgId)
    ben = await minimal.session(orgId)
    cleo = await minimal.session(orgId)
    dan = await minimal.session(orgId)
    outsider = await minimal.session(orgId)
    const other = await minimal.secondOrg({ name: "Calls Elsewhere" })
    stranger = {
      orgId: other.orgId,
      userId: other.adminUserId,
      session: await minimal.sessionOf({ id: other.adminUserId, orgId: other.orgId }),
    }
    // Everyone may read Knowledge: who reads the call's content is decided by the grants alone.
    for (const s of [ben, cleo, dan, outsider]) {
      await minimal.grantScope(s.userId, "knowledge:documents:read")
    }
    // A grant ends the person's sessions: sign them in again.
    const again = (s: minimal.Session) => minimal.sessionOf({ id: s.userId, orgId })
    ben = await again(ben)
    cleo = await again(cleo)
    dan = await again(dan)
    outsider = await again(outsider)
    group = await minimal.thread(orgId, ana.userId, {
      participantIds: [ben.userId, cleo.userId],
    })
  })

  beforeEach(() => {
    CallsServiceTestAccess.set(callsFakes)
    CallFinaliseTestAccess.set(finaliseFakes)
    finaliseQueued = []
    modelCalls = 0
    knowledgeOn = true
    now = () => Date.now()
  })

  afterEach(() => {
    CallsServiceTestAccess.set(null)
    CallFinaliseTestAccess.set(null)
    CallChunksTestAccess.set(null)
  })

  afterAll(async () => {
    await sql`DELETE FROM kernel.calls WHERE org_id = ${orgId}`
    await releaseTestLock()
  })

  it("S11/S27/S10: every final in, the call is finalised at once: ordered transcript, summary, document, card, nothing left in storage", async () => {
    callId = await runCall(orgId, group, ana, [[ben, "b1"]])
    // SK4/D16: Cleo fetches a token and never connects (no tile, never heard): not a call member.
    await joinCall({ orgId, userId: cleo.userId, callId, deviceId: "c1" })
    const started = ms((await callRow(callId))?.started_at)
    const a = `${ana.userId}:a1`
    const b = `${ben.userId}:b1`
    // Uploaded out of order; Ana's chunk 1 repeats the end of her chunk 0.
    await addChunk(orgId, callId, a, 1, started + 29_000, "on friday at noon")
    await addChunk(orgId, callId, b, 0, started + 2_000, `ok ${TRANSCRIPT_MARK}`)
    await addChunk(orgId, callId, a, 0, started, "we ship on Friday")
    await addChunk(orgId, callId, b, 1, started + 31_000, null, "failed")
    // Objects still under the prefix (a late delete) and one with no row at all.
    objects.set(`${callObjectPrefix(orgId, callId)}x/9.webm`, new Uint8Array(3))
    objects.set(
      `${callObjectPrefix(orgId, "00000000-0000-4000-8000-000000000000")}x/0.webm`,
      new Uint8Array(1),
    )
    await leaveAll(orgId, callId, [
      [cleo, "c1", null],
      [ben, "b1", 1],
      [ana, "a1", 1],
    ])
    expect((await callRow(callId))?.status).toBe("ended")

    expect(await finaliseCall({ orgId, callId })).toBe("finalised")
    expect(modelCalls).toBe(1)
    const row = await callRow(callId)
    expect(row?.finalised_at).not.toBeNull()
    documentId = row?.document_id ?? ""
    expect(documentId).not.toBe("")

    // S10: the call's prefix is empty, another call's object is untouched.
    expect(
      [...objects.keys()].filter((k) => k.startsWith(callObjectPrefix(orgId, callId))),
    ).toEqual([])
    expect(objects.size).toBe(1)

    const [doc] = await sql<
      Array<{
        body: string
        org_access: string
        document_scope: string
        created_by: string
        owner_user_id: string | null
        edit_scope: string | null
        author_reads: boolean
      }>
    >`SELECT body, org_access, document_scope, created_by, owner_user_id, edit_scope, author_reads
        FROM app_knowledge.documents WHERE id = ${documentId}`
    expect(doc?.org_access).toBe("none")
    expect(doc?.document_scope).toBe("organization")
    // SK5: the system writes it; no person owns or created it.
    expect(doc?.created_by).toBe(callDocumentCreatorId(orgId))
    const [creator] = await sql<Array<{ name: string; status: string }>>`
      SELECT name, status FROM kernel.users WHERE id = ${doc?.created_by ?? ""}`
    expect([creator?.name, creator?.status]).toEqual(["Liaison", "deactivated"])
    expect(doc?.owner_user_id).toBeNull()
    expect(doc?.edit_scope).toBeNull()
    const roles = await sql<Array<{ grantee: string; role: string }>>`
      SELECT grantee, role FROM kernel.resource_grants
       WHERE resource_type = 'knowledge.document' AND resource_id = ${documentId} ORDER BY grantee`
    expect(roles.map((r) => [r.grantee, r.role])).toEqual(
      [ana.userId, ben.userId].sort().map((grantee) => [grantee, "viewer"]),
    )
    expect(doc?.author_reads).toBe(false)
    const body = doc?.body ?? ""
    // Ordering across speakers by capture time; Ana's seam repeat dropped; Ben's failed span.
    const order = ["we ship on Friday", `ok ${TRANSCRIPT_MARK}`, "at noon", "[inaudible]"].map(
      (t) => body.indexOf(t),
    )
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((x, y) => x - y)).toEqual(order)
    expect(body).not.toContain("on friday at noon")
    expect(body).toContain(SUMMARY_MARK)

    // Chunk text is gone once the document holds the words.
    const texts = await sql<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM kernel.call_chunks WHERE call_id = ${callId} AND text IS NOT NULL`
    expect(texts[0]?.n).toBe(0)

    // The document is linked to the thread.
    const refs = await sql<Array<{ entity_id: string }>>`
      SELECT entity_id FROM kernel.thread_references
       WHERE thread_id = ${group} AND app = 'knowledge' AND entity_type = 'document'`
    expect(refs.map((r) => r.entity_id)).toContain(documentId)

    // The card: who and how long, a summary exists, the transcript is there; no text of either.
    const card = await cardOf(callId)
    expect(card?.metadata).toMatchObject({
      type: "call",
      status: "ended",
      hasSummary: true,
      transcript: "available",
      documentId,
    })
    expect(card?.metadata.participantIds).toEqual(expect.arrayContaining([ana.userId, ben.userId]))
    expect(JSON.stringify(card)).not.toContain(SUMMARY_MARK)
    expect(JSON.stringify(card)).not.toContain(TRANSCRIPT_MARK)

    // Idempotent: a second run writes nothing more.
    expect(await finaliseCall({ orgId, callId })).toBe("already")
    expect(modelCalls).toBe(1)
  })

  it("S11/S27/D63: a final that never comes holds the finaliser to the 2-minute cap; a chunk still pending holds it to the pending ceiling, then is [inaudible]", async () => {
    const id = await runCall(orgId, group, ana, [[ben, "b1"]])
    const started = ms((await callRow(id))?.started_at)
    await addChunk(orgId, id, `${ana.userId}:a1`, 0, started, "first words")
    // Ben's browser crashed: no final, his last chunk's object never landed.
    await addChunk(orgId, id, `${ben.userId}:b1`, 0, started + 1_000, null, "pending")
    await leaveAll(orgId, id, [
      [ben, "b1", null],
      [ana, "a1", 0],
    ])
    const endedAt = ms((await callRow(id))?.ended_at)

    now = () => endedAt + 30_000
    expect(await finaliseCall({ orgId, callId: id })).toBe("waiting")
    expect(finaliseQueued.map((q) => q.callId)).toEqual([id])
    expect((await callRow(id))?.finalised_at).toBeNull()
    expect((await cardOf(id))?.metadata.transcript).toBe("pending")

    // Past the 2-min cap Ben's chunk is still pending: no words are given up yet.
    now = () => endedAt + FINALISE_CAP_MS + 1
    expect(await finaliseCall({ orgId, callId: id })).toBe("waiting")
    expect((await callRow(id))?.finalised_at).toBeNull()

    now = () => endedAt + FINALISE_PENDING_CAP_MS + 1
    expect(await finaliseCall({ orgId, callId: id })).toBe("finalised")
    const docId = (await callRow(id))?.document_id ?? ""
    const [doc] = await sql<Array<{ body: string }>>`
      SELECT body FROM app_knowledge.documents WHERE id = ${docId}`
    expect(doc?.body).toContain("first words")
    expect(doc?.body).toContain("[inaudible]")
    expect((await cardOf(id))?.metadata).toMatchObject({
      hasSummary: true,
      transcript: "available",
    })
  })

  it("S11/D63: a chunk queued behind a backlog at the 2-minute cap is waited for, and its words land", async () => {
    const id = await runCall(orgId, group, ana, [[ben, "b1"]])
    const started = ms((await callRow(id))?.started_at)
    await addChunk(orgId, id, `${ana.userId}:a1`, 0, started, "first words")
    await addChunk(orgId, id, `${ben.userId}:b1`, 0, started + 1_000, null, "pending")
    await leaveAll(orgId, id, [
      [ben, "b1", 0],
      [ana, "a1", 0],
    ])
    const endedAt = ms((await callRow(id))?.ended_at)
    now = () => endedAt + FINALISE_CAP_MS + 30_000
    expect(await finaliseCall({ orgId, callId: id })).toBe("waiting")
    // The lane reaches Ben's chunk.
    await sql`UPDATE kernel.call_chunks SET status = 'done', text = 'late but heard'
      WHERE call_id = ${id} AND seq = 0 AND participant_key = ${`${ben.userId}:b1`}`
    expect(await finaliseCall({ orgId, callId: id })).toBe("finalised")
    const docId = (await callRow(id))?.document_id ?? ""
    const [doc] = await sql<Array<{ body: string }>>`
      SELECT body FROM app_knowledge.documents WHERE id = ${docId}`
    expect(doc?.body).toContain("late but heard")
    expect(doc?.body).not.toContain("[inaudible]")
  })

  it("S11: while another finaliser holds the call, a second one writes nothing (one summary)", async () => {
    const id = await runCall(orgId, group, ana, [[ben, "b1"]])
    const started = ms((await callRow(id))?.started_at)
    await addChunk(orgId, id, `${ana.userId}:a1`, 0, started, "first words")
    await addChunk(orgId, id, `${ben.userId}:b1`, 0, started + 1_000, "more words")
    await leaveAll(orgId, id, [
      [ben, "b1", 0],
      [ana, "a1", 0],
    ])
    CallFinaliseTestAccess.set({ ...finaliseFakes, claim: async () => null })
    expect(await finaliseCall({ orgId, callId: id })).toBe("busy")
    expect(modelCalls).toBe(0)
    expect((await callRow(id))?.finalised_at).toBeNull()
    // The holder (here the real lease) finalises once; it releases the lease.
    CallFinaliseTestAccess.set(finaliseFakes)
    expect(await finaliseCall({ orgId, callId: id })).toBe("finalised")
    expect(modelCalls).toBe(1)
    expect(await finaliseCall({ orgId, callId: id })).toBe("already")
  })

  it("S11: transcription off, or no Knowledge app: participants and duration only, no document, no summary", async () => {
    const off = await runCall(orgId, group, ana, [[ben, "b1"]])
    await sql`UPDATE kernel.calls SET transcription = false WHERE id = ${off}`
    await leaveAll(orgId, off, [
      [ben, "b1", null],
      [ana, "a1", null],
    ])
    expect(await finaliseCall({ orgId, callId: off })).toBe("finalised")
    expect((await callRow(off))?.document_id).toBeNull()
    expect((await cardOf(off))?.metadata).toMatchObject({
      hasSummary: false,
      transcript: "off",
      transcriptOffReason: "transcription_off",
    })
    expect(typeof (await cardOf(off))?.metadata.durationSec).toBe("number")

    knowledgeOn = false
    const noKnowledge = await runCall(orgId, group, ana, [[ben, "b1"]])
    const started = ms((await callRow(noKnowledge))?.started_at)
    await addChunk(orgId, noKnowledge, `${ana.userId}:a1`, 0, started, "hello there")
    await leaveAll(orgId, noKnowledge, [
      [ben, "b1", -1],
      [ana, "a1", 0],
    ])
    expect(await finaliseCall({ orgId, callId: noKnowledge })).toBe("finalised")
    expect(modelCalls).toBe(0)
    expect((await callRow(noKnowledge))?.document_id).toBeNull()
    expect((await cardOf(noKnowledge))?.metadata).toMatchObject({
      hasSummary: false,
      transcript: "off",
      transcriptOffReason: "knowledge_app_off",
    })
    const rows =
      await sql`SELECT 1 FROM kernel.call_summaries WHERE call_id IN (${off}, ${noKnowledge})`
    expect(rows.length).toBe(0)
    // GET /summary for a call member: none.
    expect(await codeOf(await get(`/api/calls/${off}/summary`, ana))).toBe("404:summary_not_found")
  })

  it("S10: the orphan sweep deletes whatever is left under the call's prefix", async () => {
    // The default purge deletes `orgs/<org>/` + `calls/<call>/`: exactly the call's prefix.
    expect(`orgs/${orgId}/calls/${callId}/`).toBe(callObjectPrefix(orgId, callId))
    const orphan = `${callObjectPrefix(orgId, callId)}${ben.userId}_b1/7.webm`
    objects.set(orphan, new Uint8Array(5)) // a retried upload whose row never existed
    expect(await sweepCallObjects({ orgId, callId })).toBe(1)
    expect(
      [...objects.keys()].filter((k) => k.startsWith(callObjectPrefix(orgId, callId))),
    ).toEqual([])
  })

  it("S10/D63: the orphan sweep keeps a not yet finalised call's audio and looks again after the pending ceiling", async () => {
    const id = await runCall(orgId, group, ana, [[ben, "b1"]])
    const started = ms((await callRow(id))?.started_at)
    await addChunk(orgId, id, `${ben.userId}:b1`, 0, started, null, "pending")
    await leaveAll(orgId, id, [
      [ben, "b1", 0],
      [ana, "a1", null],
    ])
    const endedAt = ms((await callRow(id))?.ended_at)
    const queued = `${callObjectPrefix(orgId, id)}${ben.userId}_b1/0.webm`
    objects.set(queued, new Uint8Array(5)) // a chunk still waiting for its transcription
    const later: Array<{ delayMs: number; key?: string }> = []
    const deps: FinaliseDeps = {
      ...finaliseDeps(),
      now: () => endedAt + 5 * 60_000,
      enqueueOrphanSweep: async (_job, delayMs, key) => {
        later.push({ delayMs, ...(key ? { key } : {}) })
      },
    }
    expect(await sweepCallObjects({ orgId, callId: id }, deps)).toBe(0)
    expect(objects.has(queued)).toBe(true)
    expect(later).toEqual([{ delayMs: FINALISE_PENDING_CAP_MS + 30_000 - 5 * 60_000, key: "late" }])
    // After the ceiling the sweep deletes everything, finalised or not.
    expect(
      await sweepCallObjects(
        { orgId, callId: id },
        { ...deps, now: () => endedAt + FINALISE_PENDING_CAP_MS + 30_001 },
      ),
    ).toBe(1)
    objects.delete(queued)
  })

  it("S13: the content reads for exactly the call members, across REST, Knowledge reads, search and the thread", async () => {
    // Dan joins the thread after the call.
    await seedThreadParticipantRow({ threadId: group, userId: dan.userId, orgId, role: "member" })

    // REST: the summary.
    const summaryCodes = await Promise.all(
      [ana, ben, cleo, dan, outsider, stranger.session].map(async (s) =>
        codeOf(await get(`/api/calls/${callId}/summary`, s)),
      ),
    )
    // ana, ben: in the call; cleo: fetched a token, never connected (SK4/D16); dan: joined the
    // thread later; outsider; stranger in another org.
    expect(summaryCodes).toEqual([
      "200",
      "200",
      "403:not_call_member",
      "403:not_call_member",
      "404:call_not_found",
      "404:call_not_found",
    ])
    const mine = (await (await get(`/api/calls/${callId}/summary`, ben)).json()) as {
      data: {
        summary: { text: string }
        followups: Array<{ kind: string; n: number }>
        documentId: string
      }
    }
    expect(mine.data.summary.text).toContain(SUMMARY_MARK)
    expect(mine.data.followups.map((f) => [f.n, f.kind])).toEqual([
      [0, "task"],
      [1, "email"],
    ])
    expect(mine.data.documentId).toBe(documentId)

    // REST: the Knowledge document.
    const docCodes = await Promise.all(
      [ana, ben, cleo, dan, outsider, stranger.session].map(
        async (s) => (await get(`/api/knowledge/documents/${documentId}`, s)).status,
      ),
    )

    // Search: the projection the search filter reads names exactly the call members.
    const [acl] = await sql<Array<{ acl_user_ids: string[]; org_wide: boolean }>>`
      SELECT acl_user_ids, org_wide FROM app_knowledge.documents WHERE id = ${documentId}`
    expect(acl?.org_wide).toBe(false)
    expect([...(acl?.acl_user_ids ?? [])].sort()).toEqual([ana.userId, ben.userId].sort())

    // The Knowledge read policy, as a person's (or their agent's) read path runs it,
    // and the content tables' own policies.
    const reads = async (orgOf: string, userId: string) => {
      const ctx = await ctxOf(orgOf, userId)
      return withRlsContext(ctx, async (tx) => {
        const d = extractRows(
          await tx.execute(
            drizzleSql`SELECT id FROM app_knowledge.documents WHERE id = ${documentId}::uuid`,
          ),
        )
        const s = extractRows(
          await tx.execute(
            drizzleSql`SELECT call_id FROM kernel.call_summaries WHERE call_id = ${callId}::uuid`,
          ),
        )
        const c = extractRows(
          await tx.execute(
            drizzleSql`SELECT seq FROM kernel.call_chunks WHERE call_id = ${callId}::uuid`,
          ),
        )
        return [d.length, s.length, c.length > 0 ? 1 : 0]
      })
    }
    expect(await reads(orgId, ana.userId)).toEqual([1, 1, 1])
    expect(await reads(orgId, ben.userId)).toEqual([1, 1, 1])
    for (const who of [cleo, dan, outsider])
      expect(await reads(orgId, who.userId)).toEqual([0, 0, 0])
    expect(await reads(stranger.orgId, stranger.userId)).toEqual([0, 0, 0])

    expect((await ctxOf(orgId, ben.userId)).scopes).toContain("knowledge:documents:read")
    expect(docCodes[0]).toBe(200)
    expect(docCodes[1]).toBe(200)
    for (const code of docCodes.slice(2)) expect([403, 404]).toContain(code)

    // The thread (its message index, the memory built from it): no summary or transcript text.
    const leaks = await sql<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM kernel.messages
       WHERE thread_id = ${group}
         AND (content ILIKE ${`%${SUMMARY_MARK}%`} OR content ILIKE ${`%${TRANSCRIPT_MARK}%`}
              OR metadata::text ILIKE ${`%${SUMMARY_MARK}%`} OR metadata::text ILIKE ${`%${TRANSCRIPT_MARK}%`})`
    expect(leaks[0]?.n).toBe(0)
  })

  it("SK5: nobody, the starter included, can share the call document org-wide or edit its transcript", async () => {
    const before = (
      await sql<Array<{ body: string; org_access: string; revision: number }>>`
        SELECT body, org_access, revision FROM app_knowledge.documents WHERE id = ${documentId}`
    )[0]
    const send = (method: string, path: string, s: minimal.Session, body: unknown) =>
      app.request(path, {
        method,
        headers: { Authorization: `Bearer ${s.bearer}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    // Ana started the call and is an org admin; Ben is a call member.
    for (const s of [ana, ben]) {
      const share = await send("PUT", `/api/knowledge/documents/${documentId}/sharing`, s, {
        orgAccess: "viewer",
        editScope: null,
        shares: [],
      })
      expect([403, 404]).toContain(share.status)
      const edit = await send("PATCH", `/api/knowledge/documents/${documentId}`, s, {
        body: "rewritten",
        revision: before?.revision ?? 1,
      })
      expect([403, 404]).toContain(edit.status)
    }
    const after = (
      await sql<Array<{ body: string; org_access: string; revision: number }>>`
        SELECT body, org_access, revision FROM app_knowledge.documents WHERE id = ${documentId}`
    )[0]
    expect(after).toEqual(before)
    // Still readable by the members.
    expect((await get(`/api/knowledge/documents/${documentId}`, ana)).status).toBe(200)
  })

  it("S12: a follow-up becomes a task once, as the clicking member, linked to the call document", async () => {
    const admin = await ctxOf(orgId, ana.userId)
    const project = await executeTool({
      toolName: "projects:createProject",
      orgId,
      actor: admin,
      params: { name: `Calls follow-ups ${Date.now()}` },
    })
    const projectId = (project as { data?: { id?: string; project?: { id?: string } } }).data
    const pid = projectId?.id ?? projectId?.project?.id ?? ""
    expect(pid).not.toBe("")

    expect(
      await codeOf(await post(`/api/calls/${callId}/followups/0/apply`, cleo, { projectId: pid })),
    ).toBe("403:not_call_member")
    expect(await codeOf(await post(`/api/calls/${callId}/followups/0/apply`, ana, {}))).toBe(
      "422:project_required",
    )
    const first = await post(`/api/calls/${callId}/followups/0/apply`, ana, { projectId: pid })
    expect(first.status).toBe(201)
    const created = ((await first.json()) as { data: { taskId: string; created: boolean } }).data
    expect(created.created).toBe(true)
    const again = await post(`/api/calls/${callId}/followups/0/apply`, ben, { projectId: pid })
    expect(again.status).toBe(200)
    expect(((await again.json()) as { data: { taskId: string } }).data.taskId).toBe(created.taskId)

    const tasks = await sql<Array<{ description: string | null; created_by: string | null }>>`
      SELECT description, created_by FROM app_projects.tasks WHERE id = ${created.taskId}`
    expect(tasks.length).toBe(1)
    expect(tasks[0]?.description ?? "").toContain(`knowledge:document:${documentId}`)

    const email = await post(`/api/calls/${callId}/followups/1/apply`, ben)
    expect(email.status).toBe(200)
    expect(((await email.json()) as { data: unknown }).data).toEqual({
      kind: "email",
      draft: { to: ["sam@example.com"], subject: "Friday release", body: "We ship Friday." },
    })
    expect(await codeOf(await post(`/api/calls/${callId}/followups/9/apply`, ben))).toBe(
      "404:followup_not_found",
    )
  })

  it("Share summary in thread: a call member posts it as their own message; others cannot", async () => {
    expect(await codeOf(await post(`/api/calls/${callId}/summary/share`, cleo))).toBe(
      "403:not_call_member",
    )
    const res = await post(`/api/calls/${callId}/summary/share`, ben)
    expect(res.status).toBe(201)
    const { messageId } = ((await res.json()) as { data: { messageId: string } }).data
    const [msg] = await sql<Array<{ content: string; author_id: string; author_type: string }>>`
      SELECT content, author_id, author_type FROM kernel.messages WHERE id = ${messageId}`
    expect(msg?.author_id).toBe(ben.userId)
    expect(msg?.author_type).toBe("user")
    expect(msg?.content).toContain(SUMMARY_MARK)
    await sql`DELETE FROM kernel.messages WHERE id = ${messageId}`
  })

  it("D23: a call member removed from the thread loses the document grant", async () => {
    await sql`DELETE FROM kernel.thread_participants WHERE thread_id = ${group} AND user_id = ${ben.userId}`
    await handleParticipantRemoved(
      {
        event: {
          app: "kernel",
          entity: "participant",
          action: "remove",
          entityId: group,
          orgId,
          data: { threadId: group, userId: ben.userId },
          actorId: ana.userId,
          actorType: "user",
          timestamp: new Date().toISOString(),
        },
      },
      { ...defaultCallsDeps, ...callsFakes },
    )
    const grants = await sql<Array<{ grantee: string }>>`
      SELECT grantee FROM kernel.resource_grants
       WHERE resource_type = 'knowledge.document' AND resource_id = ${documentId}`
    expect(grants.map((g) => g.grantee)).toEqual([ana.userId])
    const [acl] = await sql<Array<{ acl_user_ids: string[] }>>`
      SELECT acl_user_ids FROM app_knowledge.documents WHERE id = ${documentId}`
    expect(acl?.acl_user_ids).toEqual([ana.userId])
    const benReads = await withRlsContext(await ctxOf(orgId, ben.userId), async (tx) =>
      extractRows(
        await tx.execute(
          drizzleSql`SELECT id FROM app_knowledge.documents WHERE id = ${documentId}::uuid`,
        ),
      ),
    )
    expect(benReads.length).toBe(0)
    expect((await get(`/api/knowledge/documents/${documentId}`, ana)).status).toBe(200)
    // Back in the thread for the tests after this one.
    await seedThreadParticipantRow({ threadId: group, userId: ben.userId, orgId, role: "member" })
  })

  it("D32: a rejoin on the first device makes it the most recent identity again", async () => {
    const stored = new Map<string, Uint8Array>()
    CallChunksTestAccess.set({
      store: {
        put: async (key, body) => {
          stored.set(key, body)
        },
        get: async (key) => stored.get(key) ?? null,
        exists: async (key) => stored.has(key),
        delete: async (key) => {
          stored.delete(key)
        },
      },
      enqueue: async () => {},
    })
    const id = await runCall(orgId, group, ana, [
      [ben, "b1"],
      [ben, "b2"],
    ])
    const chunk = (device: string, seq: number) =>
      ingestChunk({
        orgId,
        callId: id,
        caller: { kind: "member", userId: ben.userId, deviceId: device },
        headers: { seq, capturedAtMs: Date.now() - 500, durationMs: 1_000, final: false },
        contentType: "audio/webm",
        audio: new Uint8Array(2_000).fill(1),
      })
    const refusal = async (p: Promise<unknown>) =>
      p.then(
        () => "ok",
        (err: unknown) => (err instanceof CallError ? `${err.status}:${err.code}` : String(err)),
      )
    expect(await refusal(chunk("b1", 0))).toBe("409:transcribing_on_other_device")
    // Back on the first device.
    await joinCall({ orgId, userId: ben.userId, callId: id, deviceId: "b1" })
    await connect(id, `${ben.userId}:b1`)
    expect(await refusal(chunk("b1", 0))).toBe("ok")
    expect(await refusal(chunk("b2", 0))).toBe("409:transcribing_on_other_device")
    await leaveAll(orgId, id, [
      [ben, "b1", 0],
      [ben, "b2", -1],
      [ana, "a1", -1],
    ])
  })
})
