// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Call chunk ingest and its transcription worker on the real database, through
// the real app stack (auth, scopes, the route's own body limit): S9 (a chunk
// is transcribed with the org's model, purpose call), S10 (its object is
// deleted once done or failed), S27 (late chunks inside the D17 window, none
// past the final seq, after left_at or 2 min after leave), S28/D32 (one user
// on two devices: only the newest identity), S30 (413, 415, 422, 429, 403, and
// none of the refusals reaches the transcription model), idempotent repeats,
// the retry budget, a spent demo reservation switching transcription off, and
// the minute re-enqueue sweep. The object store, the transcription model and
// the job queue are fakes at their boundary; the rate limiter and the denied
// list are the real Redis ones.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { app } from "~/app"
import { sql } from "~/db"
import { redis } from "~/lib/redis"
import type { CallsCapability } from "~/modules/calls/capability"
import {
  CallChunksTestAccess,
  type ChunkDeps,
  type ChunkJob,
  chunkObjectKey,
  ingestChunk,
  LEAVE_SLACK_MS,
  sweepPendingChunks,
  transcribeCallChunk,
} from "~/modules/calls/chunks"
import type { LiveKitApi } from "~/modules/calls/livekit"
import {
  CallError,
  type CallsDeps,
  CallsServiceTestAccess,
  deniedKey,
  joinCall,
  leaveCall,
  startCall,
} from "~/modules/calls/service"
import { handleLiveKitEvent } from "~/modules/calls/webhook"
import { TranscribeError, type transcribeChunk } from "~/modules/voice/transcribe-service"
import { seedCallChunkRows } from "~/seed/factories/calls/rows"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

// ---------------------------------------------------------------------------
// Fakes at the boundary.
// ---------------------------------------------------------------------------

const objects = new Map<string, Uint8Array>()
let puts = 0
let jobs: ChunkJob[] = []
type TranscribeInput = Parameters<typeof transcribeChunk>[0]
let transcribed: TranscribeInput[] = []
let answer: (input: TranscribeInput) => ReturnType<ChunkDeps["transcribe"]> = async () => ({
  status: "transcribed",
  text: "hello from the call",
  seconds: 30,
  model: "test-model",
})

const chunkDeps: Partial<ChunkDeps> = {
  store: {
    put: async (key, body) => {
      puts++
      objects.set(key, body)
    },
    get: async (key) => objects.get(key) ?? null,
    exists: async (key) => objects.has(key),
    delete: async (key) => {
      objects.delete(key)
    },
  },
  transcribe: (input) => {
    transcribed.push(input)
    return answer(input)
  },
  enqueue: async (job) => {
    jobs.push(job)
  },
  // A settled chunk of an ended call runs the finaliser (chunk-settled.test.ts).
  kickFinalise: async () => {},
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

const callsDeps: Partial<CallsDeps> = {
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
}

// A WebM header is not needed: an unparsable container is bounded by its bytes.
const AUDIO = new Uint8Array(30_000).fill(7)

function post(
  callId: string,
  s: minimal.Session,
  h: { device: string; seq: number; capturedAt?: number; durationMs?: number; final?: boolean },
  body: Uint8Array = AUDIO,
  contentType = "audio/webm;codecs=opus",
) {
  return app.request(`/api/calls/${callId}/chunks`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${s.bearer}`,
      "Content-Type": contentType,
      "Content-Length": String(body.byteLength),
      "x-call-device": h.device,
      "x-call-seq": String(h.seq),
      "x-call-captured-at": String(h.capturedAt ?? Date.now() - 1_000),
      "x-call-duration-ms": String(h.durationMs ?? 30_000),
      ...(h.final ? { "x-call-final": "1" } : {}),
    },
    body,
  })
}

async function codeOf(res: Response): Promise<string> {
  if (res.status < 300) return String(res.status)
  const body = (await res.json()) as { error?: { code?: string } }
  return `${res.status}:${body.error?.code ?? "?"}`
}

const chunkRow = async (callId: string, key: string, seq: number) =>
  (
    await sql<Array<{ status: string; text: string | null; attempts: number; object_key: string }>>`
      SELECT status, text, attempts, object_key FROM kernel.call_chunks
      WHERE call_id = ${callId} AND participant_key = ${key} AND seq = ${seq}`
  )[0]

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

/** Run every queued job once, as the worker would. */
async function drain(): Promise<void> {
  const queued = jobs
  jobs = []
  for (const job of queued) await transcribeCallChunk(job)
}

describe("call chunks", () => {
  let orgId = ""
  let ana: minimal.Session // starts the group call; two devices
  let ben: minimal.Session // the ordinary speaker
  let cleo: minimal.Session // thread member who never joins
  let dan: minimal.Session // rate limit
  let eve: minimal.Session // duration and removal
  let fay: minimal.Session // retries
  let gus: minimal.Session // late chunks, in a 1:1 with Ana
  let outsider: minimal.Session // same org, not in the thread
  let group = ""
  let callId = ""

  const identity = (s: minimal.Session, device: string) => `${s.userId}:${device}`

  beforeAll(async () => {
    await acquireTestLock()
    const org = await createTestOrg()
    orgId = org.id
    ana = await minimal.adminSession(orgId)
    ben = await minimal.session(orgId)
    cleo = await minimal.session(orgId)
    dan = await minimal.session(orgId)
    eve = await minimal.session(orgId)
    fay = await minimal.session(orgId)
    gus = await minimal.session(orgId)
    outsider = await minimal.session(orgId)
    group = await minimal.thread(orgId, ana.userId, {
      participantIds: [ben, cleo, dan, eve, fay].map((s) => s.userId),
    })
    CallsServiceTestAccess.set(callsDeps)
    callId = (await startCall({ orgId, userId: ana.userId, threadId: group, deviceId: "a1" })).call
      .id
    for (const [s, device] of [
      [ben, "b1"],
      [dan, "d1"],
      [eve, "e1"],
      [fay, "f1"],
    ] as const) {
      await joinCall({ orgId, userId: s.userId, callId, deviceId: device })
      await connect(callId, identity(s, device))
    }
    await connect(callId, identity(ana, "a1"))
  })

  beforeEach(() => {
    CallsServiceTestAccess.set(callsDeps)
    CallChunksTestAccess.set(chunkDeps)
    jobs = []
    transcribed = []
    answer = async () => ({
      status: "transcribed",
      text: "hello from the call",
      seconds: 30,
      model: "test-model",
    })
  })

  afterEach(() => {
    CallsServiceTestAccess.set(null)
    CallChunksTestAccess.set(null)
  })

  afterAll(async () => {
    await sql`DELETE FROM kernel.calls WHERE org_id = ${orgId}`
    await releaseTestLock()
  })

  it("S9/S10: an accepted chunk is stored pending, transcribed for the call, then its object is gone", async () => {
    const res = await post(callId, ben, { device: "b1", seq: 0 })
    expect(await codeOf(res)).toBe("201")
    const key = identity(ben, "b1")
    const row = await chunkRow(callId, key, 0)
    expect(row?.status).toBe("pending")
    expect(row?.object_key).toBe(chunkObjectKey(orgId, callId, key, 0, "audio/webm"))
    expect(row?.object_key.startsWith(`orgs/${orgId}/calls/${callId}/`)).toBe(true)
    expect(objects.has(row?.object_key ?? "")).toBe(true)
    expect(jobs).toEqual([{ orgId, callId, participantKey: key, seq: 0 }])

    await drain()
    expect(transcribed).toHaveLength(1)
    expect(transcribed[0]).toMatchObject({
      orgId,
      userId: ben.userId,
      contentType: "audio/webm",
      purpose: "call",
    })
    const done = await chunkRow(callId, key, 0)
    expect(done?.status).toBe("done")
    expect(done?.text).toBe("hello from the call")
    expect(objects.has(row?.object_key ?? "")).toBe(false)
  })

  it("an idempotent repeat: the same seq answers 200 with no second object and no second job", async () => {
    expect(await codeOf(await post(callId, ben, { device: "b1", seq: 1 }))).toBe("201")
    const before = puts
    const again = await post(callId, ben, { device: "b1", seq: 1 })
    expect(await codeOf(again)).toBe("200")
    expect(((await again.json()) as { data: unknown }).data).toEqual({ seq: 1, stored: false })
    expect(puts).toBe(before)
    expect(jobs).toHaveLength(1)
    const [{ n }] = await sql<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM kernel.call_chunks
      WHERE call_id = ${callId} AND participant_key = ${identity(ben, "b1")} AND seq = 1`
    expect(n).toBe(1)
  })

  it("S30: 413, 415, 422, 429 and 403, and none of them reaches the transcription model", async () => {
    const putsBefore = puts
    const big = new Uint8Array(2 * 1024 * 1024 + 1)
    expect(await codeOf(await post(callId, eve, { device: "e1", seq: 0 }, big))).toBe(
      "413:too_large",
    )
    for (const type of ["audio/aac", "audio/ogg", "audio/wav", "video/webm"]) {
      expect(await codeOf(await post(callId, eve, { device: "e1", seq: 0 }, AUDIO, type))).toBe(
        "415:unsupported_format",
      )
    }
    // Longer than 45 s: by its header, or by its bytes (1.9 MB is over 45 s at 320 kbit/s).
    expect(
      await codeOf(await post(callId, eve, { device: "e1", seq: 0, durationMs: 46_000 })),
    ).toBe("422:chunk_too_long")
    expect(
      await codeOf(await post(callId, eve, { device: "e1", seq: 1 }, new Uint8Array(1_900_000))),
    ).toBe("422:chunk_too_long")

    // More than 3 within 10 s for one identity.
    for (const seq of [0, 1, 2]) {
      expect(await codeOf(await post(callId, dan, { device: "d1", seq }))).toBe("201")
    }
    expect(await codeOf(await post(callId, dan, { device: "d1", seq: 3 }))).toBe("429:rate_limited")

    // Not a participant: a thread member who never joined, a device that never
    // joined, someone outside the thread, a removed identity.
    expect(await codeOf(await post(callId, cleo, { device: "c1", seq: 0 }))).toBe("403:not_in_call")
    expect(await codeOf(await post(callId, ben, { device: "other", seq: 0 }))).toBe(
      "403:not_in_call",
    )
    expect(await codeOf(await post(callId, outsider, { device: "o1", seq: 0 }))).toBe(
      "403:not_in_call",
    )
    await redis.sadd(deniedKey(callId), identity(eve, "e1"))
    try {
      expect(await codeOf(await post(callId, eve, { device: "e1", seq: 2 }))).toBe(
        "403:removed_from_call",
      )
    } finally {
      await redis.srem(deniedKey(callId), identity(eve, "e1"))
    }

    // A guest session bound to another room (P5 supplies the session; the rule holds now).
    const otherRoom = crypto.randomUUID()
    const guest = await ingestChunk({
      orgId,
      callId,
      caller: { kind: "guest", clientActionId: crypto.randomUUID(), callId: otherRoom },
      headers: { seq: 0, capturedAtMs: Date.now(), durationMs: 30_000, final: false },
      contentType: "audio/webm",
      audio: AUDIO,
    }).catch((e: unknown) => e)
    expect(guest instanceof CallError ? `${guest.status}:${guest.code}` : String(guest)).toBe(
      "403:not_in_call",
    )

    // Only Dan's three accepted chunks were stored and queued; the model sees only them.
    expect(puts - putsBefore).toBe(3)
    expect(jobs.map((j) => j.participantKey)).toEqual(Array(3).fill(identity(dan, "d1")))
    await drain()
    expect(transcribed).toHaveLength(3)
    expect(transcribed.every((t) => t.userId === dan.userId)).toBe(true)
  })

  it("S28/D32: one user on two devices: the newer identity is transcribed, the older gets 409", async () => {
    await joinCall({ orgId, userId: ana.userId, callId, deviceId: "a2" })
    // Until a2 is connected, a1 stays the device transcribed and a2 is not in the call.
    expect(await codeOf(await post(callId, ana, { device: "a2", seq: 0 }))).toBe("403:not_in_call")
    await connect(callId, identity(ana, "a2"))
    expect(await codeOf(await post(callId, ana, { device: "a1", seq: 0 }))).toBe(
      "409:transcribing_on_other_device",
    )
    expect(await codeOf(await post(callId, ana, { device: "a2", seq: 0 }))).toBe("201")
    expect(jobs.map((j) => j.participantKey)).toEqual([identity(ana, "a2")])
  })

  it("S27: after hangup, a late chunk inside the window is accepted; past the final seq, after left_at, or 2 min after leave: 409", async () => {
    const dm = await minimal.thread(orgId, ana.userId, { participantIds: [gus.userId] })
    const call = (await startCall({ orgId, userId: ana.userId, threadId: dm, deviceId: "dm1" }))
      .call
    await joinCall({ orgId, userId: gus.userId, callId: call.id, deviceId: "g1" })
    await connect(call.id, identity(ana, "dm1"))
    await connect(call.id, identity(gus, "g1"))
    const spoke = Date.now() - 2_000
    await leaveCall({
      orgId,
      userId: gus.userId,
      callId: call.id,
      identity: identity(gus, "g1"),
      finalSeq: 1,
    })
    await leaveCall({ orgId, userId: ana.userId, callId: call.id, identity: identity(ana, "dm1") })
    const [ended] = await sql<Array<{ status: string }>>`
      SELECT status FROM kernel.calls WHERE id = ${call.id}`
    expect(ended?.status).toBe("ended")

    // The last span before hangup, uploaded after it: accepted.
    expect(
      await codeOf(await post(call.id, gus, { device: "g1", seq: 1, capturedAt: spoke })),
    ).toBe("201")
    // Past the final seq the device announced.
    expect(
      await codeOf(await post(call.id, gus, { device: "g1", seq: 2, capturedAt: spoke })),
    ).toBe("409:outside_window")
    // Captured after the participant left (past the second-precision slack).
    const [left] = await sql<Array<{ ms: string }>>`
      SELECT (extract(epoch FROM left_at) * 1000)::bigint::text AS ms FROM kernel.call_participants
      WHERE call_id = ${call.id} AND identity = ${identity(gus, "g1")}`
    expect(
      await codeOf(
        await post(call.id, gus, {
          device: "g1",
          seq: 0,
          capturedAt: Number(left?.ms) + LEAVE_SLACK_MS + 500,
        }),
      ),
    ).toBe("409:outside_window")
    // No final seq, left 3 minutes ago: the window has closed.
    await sql`UPDATE kernel.call_participants
      SET left_at = now() - interval '3 minutes', final_seq = NULL
      WHERE call_id = ${call.id} AND identity = ${identity(gus, "g1")}`
    expect(
      await codeOf(
        await post(call.id, gus, { device: "g1", seq: 0, capturedAt: Date.now() - 200_000 }),
      ),
    ).toBe("409:outside_window")
    // Captured long before the call started.
    await sql`UPDATE kernel.call_participants SET left_at = now()
      WHERE call_id = ${call.id} AND identity = ${identity(gus, "g1")}`
    expect(
      await codeOf(
        await post(call.id, gus, { device: "g1", seq: 0, capturedAt: Date.now() - 3_600_000 }),
      ),
    ).toBe("409:outside_window")

    // SK3: once the call is finalised, no chunk is taken, even inside the window.
    await sql`UPDATE kernel.call_participants SET left_at = now(), final_seq = 9
      WHERE call_id = ${call.id} AND identity = ${identity(gus, "g1")}`
    await sql`UPDATE kernel.calls SET finalised_at = now() WHERE id = ${call.id}`
    expect(
      await codeOf(
        await post(call.id, gus, { device: "g1", seq: 3, capturedAt: Date.now() - 5_000 }),
      ),
    ).toBe("409:call_finalised")
  })

  it("SK4/D16: a thread member who fetched a token but never connected sends no chunk", async () => {
    await joinCall({ orgId, userId: cleo.userId, callId, deviceId: "c1" })
    const before = jobs.length
    expect(await codeOf(await post(callId, cleo, { device: "c1", seq: 0 }))).toBe("403:not_in_call")
    expect(jobs.length).toBe(before)
    await leaveCall({ orgId, userId: cleo.userId, callId, identity: identity(cleo, "c1") })
  })

  it("x-call-final marks the device's last seq: a later seq is refused", async () => {
    expect(await codeOf(await post(callId, fay, { device: "f1", seq: 5, final: true }))).toBe("201")
    const [p] = await sql<Array<{ final_seq: number | null }>>`
      SELECT final_seq FROM kernel.call_participants WHERE call_id = ${callId} AND identity = ${identity(fay, "f1")}`
    expect(p?.final_seq).toBe(5)
    expect(await codeOf(await post(callId, fay, { device: "f1", seq: 6 }))).toBe(
      "409:outside_window",
    )
  })

  it("the worker: a passing failure is retried, the third attempt fails the chunk and deletes its object", async () => {
    // Fay's seq 5 (previous test) is pending; a provider down three times.
    answer = async () => {
      throw new TranscribeError("upstream_failed", { status: 503 })
    }
    const key = identity(fay, "f1")
    const job = { orgId, callId, participantKey: key, seq: 5 }
    const row = await chunkRow(callId, key, 5)
    for (const attempt of [1, 2]) {
      const err = await transcribeCallChunk(job).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(TranscribeError)
      expect((await chunkRow(callId, key, 5))?.attempts).toBe(attempt)
      expect(objects.has(row?.object_key ?? "")).toBe(true)
    }
    expect(await transcribeCallChunk(job)).toBe("failed")
    const failed = await chunkRow(callId, key, 5)
    expect(failed?.status).toBe("failed")
    expect(failed?.attempts).toBe(3)
    expect(objects.has(row?.object_key ?? "")).toBe(false)
    // A chunk already settled is not transcribed again.
    expect(await transcribeCallChunk(job)).toBe("skipped")
    expect(transcribed).toHaveLength(3)
  })

  it("the worker: a model that cannot take the container fails at once, its object deleted", async () => {
    answer = async () => ({
      status: "failed",
      reason: "model_container_unsupported",
      detail: "wav only",
    })
    expect(await codeOf(await post(callId, ben, { device: "b1", seq: 7 }))).toBe("201")
    const row = await chunkRow(callId, identity(ben, "b1"), 7)
    await drain()
    expect((await chunkRow(callId, identity(ben, "b1"), 7))?.status).toBe("failed")
    expect(objects.has(row?.object_key ?? "")).toBe(false)
  })

  it("a spent demo reservation switches transcription off for the call; later chunks are refused", async () => {
    const solo = await minimal.thread(orgId, ana.userId, { participantIds: [ben.userId] })
    const call = (await startCall({ orgId, userId: ana.userId, threadId: solo, deviceId: "r1" }))
      .call
    await connect(call.id, identity(ana, "r1"))
    answer = async () => ({
      status: "failed",
      reason: "reservation_exhausted",
      detail: "demo_budget_exhausted",
    })
    expect(await codeOf(await post(call.id, ana, { device: "r1", seq: 0 }))).toBe("201")
    await drain()
    const [row] = await sql<Array<{ transcription_off_at: Date | null; status: string }>>`
      SELECT transcription_off_at, status FROM kernel.calls WHERE id = ${call.id}`
    expect(row?.transcription_off_at).not.toBeNull()
    expect(row?.status).toBe("ringing") // the call itself goes on
    expect((await chunkRow(call.id, identity(ana, "r1"), 0))?.status).toBe("failed")
    expect(
      await codeOf(await post(call.id, ana, { device: "r1", seq: 1, capturedAt: Date.now() })),
    ).toBe("409:transcription_off")
  })

  it("the minute sweep re-enqueues an old pending chunk whose object exists, not one without", async () => {
    const key = identity(eve, "e1")
    await seedCallChunkRows(
      [40, 41].map((seq) => ({
        orgId,
        callId,
        participantKey: key,
        seq,
        capturedAtMs: Date.now(),
        durationMs: 30000,
        objectKey: chunkObjectKey(orgId, callId, key, seq, "audio/webm"),
        createdAt: new Date(Date.now() - 5 * 60_000),
      })),
    )
    objects.set(chunkObjectKey(orgId, callId, key, 40, "audio/webm"), AUDIO)
    await sweepPendingChunks()
    const mine = jobs.filter((j) => j.callId === callId && j.participantKey === key)
    expect(mine).toEqual([{ orgId, callId, participantKey: key, seq: 40 }])
  })
})
