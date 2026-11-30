// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The calls service on the real database (spec C3, S1-S3, S8, S20, S25): one
// call per thread under 20 parallel starts, the ring compare-and-set (answer
// on one device stops the others, decline, 45 s expiry, the caller hanging up,
// answer/decline/expiry racing: exactly one line), who may call, group rings,
// transcription off once, the last one out ends the call and its card, the
// stale sweep and the reconcile after a media server restart. The media
// server, the sockets and the phone push are fakes at their boundary.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { sql } from "~/db"
import type { ConnectionFrame, NotifyPresenceEntry } from "~/infra/websocket"
import { redis } from "~/lib/redis"
import type { CallsCapability } from "~/modules/calls/capability"
import type { LiveKitApi, LiveKitRoom } from "~/modules/calls/livekit"
import { reconcileLiveCalls, sweepStaleCalls } from "~/modules/calls/reconcile"
import {
  CallError,
  type CallsDeps,
  CallsServiceTestAccess,
  declineCall,
  endCall,
  expireRing,
  getMyRing,
  joinCall,
  leaveCall,
  RING_CALLER_MAX_PER_MINUTE,
  RING_TTL_MS,
  ringCalleeKey,
  ringCallerKey,
  ringUsers,
  startCall,
  stopTranscriptionForCall,
  switchTranscriptionOff,
} from "~/modules/calls/service"
import { handleLiveKitEvent } from "~/modules/calls/webhook"
import { seedCallWebhookEventRows } from "~/seed/factories/calls/rows"
import { seedOrgRow, seedUserRows } from "~/seed/factories/org/rows"
import { seedThreadParticipantRow, seedThreadRow } from "~/seed/factories/threads/rows"

const ORG = crypto.randomUUID()
const ANA = crypto.randomUUID() // caller
const BEN = crypto.randomUUID() // callee in the 1:1
const CLEO = crypto.randomUUID() // third member of the group
const DAN = crypto.randomUUID() // fourth member of the group
const GONE = crypto.randomUUID() // deactivated member
const OUTSIDER = crypto.randomUUID() // same org, not in the threads
const tag = ORG.slice(0, 8)

let DM = "" // Ana + Ben
let GROUP = "" // Ana, Ben, Cleo, Dan, Gone
let SOLO = "" // agent chat: Ana alone with an agent
let SUBRUN = "" // hidden sub-run thread
let DM_GONE = "" // Ana + a deactivated user

// ---------------------------------------------------------------------------
// Fakes at the boundary.
// ---------------------------------------------------------------------------

interface Sent {
  userId: string
  connId: string
  frame: ConnectionFrame
}

let sent: Sent[] = []
let pushes: Array<{ userId: string; callId: string; expiresAt: Date }> = []
let expiries: Array<{ userId: string; callId: string; expiresAt: Date }> = []
let rooms = new Map<string, LiveKitRoom>()
let createdRooms: string[] = []
let createdMetadata = new Map<string, string>()
let metadataUpdates: Array<{ room: string; metadata: string }> = []
let failMetadata = false
let deletedRooms: string[] = []
let denied = new Set<string>()
let now = Date.now()
/** Calls whose after-end work (the finaliser and the orphan sweep) was armed. */
let afterEnded: string[] = []

/** Three devices each: two browser tabs and a phone app. */
function presenceOf(userId: string): NotifyPresenceEntry[] {
  return ["tab-a", "tab-b", "phone"].map((d, i) => ({
    connId: `${userId}:${d}`,
    instanceId: "i1",
    kind: d === "phone" ? "mobile_app" : "browser",
    lastActiveAt: i,
  }))
}

const liveKit: LiveKitApi = {
  createRoom: async (room) => {
    createdRooms.push(room.name)
    createdMetadata.set(room.name, room.metadata)
    rooms.set(room.name, { name: room.name, numParticipants: 0 })
  },
  listRooms: async (names) =>
    [...rooms.values()].filter((r) => !names?.length || names.includes(r.name)),
  deleteRoom: async (name) => {
    deletedRooms.push(name)
    rooms.delete(name)
  },
  revokeParticipant: async () => {},
  removeParticipant: async () => {},
  updateRoomMetadata: async (room, metadata) => {
    // Sent after the commit: another connection already sees the switch-off.
    const [row] = await sql<Array<{ off: Date | null }>>`
      SELECT transcription_off_at AS off FROM kernel.calls WHERE id = ${room}`
    if (!row?.off) throw new Error("room metadata sent before the switch-off committed")
    if (failMetadata) throw new Error("twirp: unavailable")
    metadataUpdates.push({ room, metadata })
  },
  probeReady: async () => ({ ok: true, status: 200 }),
}

const capability = (over: Partial<CallsCapability> = {}): CallsCapability => ({
  available: true,
  reason: null,
  healthReason: null,
  transcription: { available: true, reasons: [] },
  ringing: { apns: true, fcm: true },
  settings: { enabled: true, transcriptionDefault: true },
  ...over,
})

const deps: Partial<CallsDeps> = {
  liveKit: () => liveKit,
  config: () => ({
    apiUrl: "http://127.0.0.1:7880",
    publicUrl: "wss://rtc.example.test",
    apiKey: "APIkey",
    apiSecret: "secret-secret-secret-secret-secret-0123",
  }),
  capability: async () => capability(),
  frames: {
    presence: async (_orgId, userId) => presenceOf(userId),
    send: async (targets, frame) => {
      for (const t of targets)
        sent.push({ userId: t.connId.split(":")[0] as string, connId: t.connId, frame })
      return targets.length
    },
  },
  ringPush: async (ring) => {
    pushes.push({ userId: ring.userId, callId: ring.callId, expiresAt: ring.expiresAt })
  },
  scheduleRingExpiry: async (ring) => {
    expiries.push({ userId: ring.userId, callId: ring.callId, expiresAt: ring.expiresAt })
  },
  isDenied: async (_callId, identity) => denied.has(identity),
  afterCallEnded: async (_orgId, callId) => {
    afterEnded.push(callId)
  },
  now: () => now,
  leaveSecret: "x".repeat(40),
}

// ---------------------------------------------------------------------------
// Rows.
// ---------------------------------------------------------------------------

async function makeThread(type: string, members: string[], hidden = false): Promise<string> {
  const id = crypto.randomUUID()
  await seedThreadRow({
    id,
    orgId: ORG,
    handle: `calls-svc-${id.slice(0, 8)}`,
    type,
    createdBy: ANA,
    hiddenFromList: hidden,
  })
  for (const user of members)
    await seedThreadParticipantRow({ threadId: id, userId: user, orgId: ORG })
  return id
}

const callRows = (threadId: string) =>
  sql<
    Array<{ id: string; status: string; ended_at: Date | null; transcription_off_at: Date | null }>
  >`
    SELECT id, status, ended_at, transcription_off_at FROM kernel.calls WHERE thread_id = ${threadId}`

const ringOf = async (callId: string, userId: string) =>
  (
    await sql<Array<{ state: string; answered_device: string | null }>>`
      SELECT state, answered_device FROM kernel.call_rings WHERE call_id = ${callId} AND user_id = ${userId}`
  )[0]

const lines = (callId: string) =>
  sql<Array<{ type: string; content: string }>>`
    SELECT metadata->>'type' AS type, content FROM kernel.messages
    WHERE org_id = ${ORG} AND author_type = 'system' AND metadata->>'callId' = ${callId}
      AND metadata->>'type' IN ('call_missed', 'call_declined')`

const card = async (callId: string) =>
  (
    await sql<Array<{ metadata: Record<string, unknown>; content: string }>>`
      SELECT metadata, content FROM kernel.messages
      WHERE org_id = ${ORG} AND metadata->>'type' = 'call' AND metadata->>'callId' = ${callId}`
  )[0]

const callEvents = (callId: string) =>
  sql<Array<{ action: string; data: Record<string, unknown> }>>`
    SELECT payload->>'action' AS action, payload->'data' AS data FROM kernel.pending_events
    WHERE org_id = ${ORG} AND payload->>'entity' = 'call' AND payload->>'entityId' = ${callId}
    ORDER BY seq`

/**
 * The media server's participant_joined for this identity: what makes it a
 * call member (webhook.ts sets joined_at; /join alone does not, D16).
 */
async function connect(callId: string, identity: string): Promise<void> {
  const out = await handleLiveKitEvent({
    id: `join-${callId}-${identity}-${crypto.randomUUID()}`,
    event: "participant_joined",
    createdAtSec: Math.floor(now / 1000),
    roomName: callId,
    participant: { identity, joinedAtMs: Date.now() },
  })
  expect(out).toMatchObject({ outcome: "applied", kicked: false })
}

const framesTo = (userId: string, type: ConnectionFrame["type"]) =>
  sent.filter((s) => s.userId === userId && s.frame.type === type)

async function codeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
    return "ok"
  } catch (err) {
    return err instanceof CallError ? `${err.status}:${err.code}` : `threw:${String(err)}`
  }
}

beforeAll(async () => {
  await seedOrgRow({ id: ORG, name: `calls-svc-${tag}`, slug: `calls-svc-${tag}` })
  await seedUserRows(
    (
      [
        [ANA, "Ana"],
        [BEN, "Ben"],
        [CLEO, "Cleo"],
        [DAN, "Dan"],
        [GONE, "Gone"],
        [OUTSIDER, "Outsider"],
      ] as const
    ).map(([id, name]) => ({
      id,
      orgId: ORG,
      email: `calls-svc-${name.toLowerCase()}-${tag}@test.com`,
      name,
      passwordHash: "x",
    })),
  )
  await sql`UPDATE kernel.users SET status = 'deactivated' WHERE id = ${GONE}`
  GROUP = await makeThread("thread", [ANA, BEN, CLEO, DAN, GONE])
  SOLO = await makeThread("agent_chat", [ANA])
  SUBRUN = await makeThread("subrun", [ANA, BEN], true)
  DM_GONE = await makeThread("thread", [ANA, GONE])
})

beforeEach(async () => {
  DM = await makeThread("thread", [ANA, BEN])
  sent = []
  pushes = []
  expiries = []
  rooms = new Map()
  createdRooms = []
  createdMetadata = new Map()
  metadataUpdates = []
  failMetadata = false
  deletedRooms = []
  denied = new Set()
  now = Date.now()
  afterEnded = []
  await redis.del(...[ANA, BEN, CLEO, DAN].map((u) => ringCallerKey(ORG, u)))
  CallsServiceTestAccess.set(deps)
})

afterEach(() => CallsServiceTestAccess.set(null))

afterAll(async () => {
  await sql`DELETE FROM kernel.pending_events WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.calls WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.messages WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.thread_participants WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.threads WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.users WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.organizations WHERE id = ${ORG}`
})

// ---------------------------------------------------------------------------

describe("start (S1, S25)", () => {
  it("a 1:1 start creates the room, rings the other member on every device, posts the card, and returns a token", async () => {
    const res = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    expect(res.created).toBe(true)
    expect(res.call).toMatchObject({
      threadId: DM,
      status: "ringing",
      startedBy: ANA,
      transcription: true,
    })
    expect(res.identity).toBe(`${ANA}:web1`)
    expect(res.url).toBe("wss://rtc.example.test")
    expect(res.token.split(".")).toHaveLength(3)
    expect(res.leaveToken).toContain(".")
    expect(typeof res.serverNowMs).toBe("number")
    expect(createdRooms).toEqual([res.call.id])
    // Every presence entry of Ben, not one chosen browser (S2).
    expect(
      framesTo(BEN, "call_ring")
        .map((s) => s.connId)
        .sort(),
    ).toEqual(
      presenceOf(BEN)
        .map((e) => e.connId)
        .sort(),
    )
    expect(framesTo(ANA, "call_ring")).toHaveLength(0)
    expect(pushes.map((p) => p.userId)).toEqual([BEN])
    expect(expiries).toHaveLength(1)
    expect(expiries[0]?.expiresAt.getTime()).toBe(now + RING_TTL_MS)
    expect(await ringOf(res.call.id, BEN)).toMatchObject({ state: "ringing" })
    expect((await card(res.call.id))?.metadata).toMatchObject({ type: "call", status: "ringing" })
    const events = await callEvents(res.call.id)
    expect(events.map((e) => e.action)).toEqual(["started"])
    // Every call event carries its thread (an absent threadId would pass the WS gate).
    expect(events[0]?.data.threadId).toBe(DM)
    expect(JSON.stringify(events[0]?.data)).not.toContain("summary")
  })

  it("20 parallel starts by both members make one call; every start gets it and a token (S25)", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        startCall({
          orgId: ORG,
          userId: i % 2 === 0 ? ANA : BEN,
          threadId: DM,
          deviceId: `dev${i}`,
        }),
      ),
    )
    const rows = await callRows(DM)
    expect(rows).toHaveLength(1)
    expect(new Set(results.map((r) => r.call.id))).toEqual(new Set([rows[0]?.id]))
    expect(results.filter((r) => r.created)).toHaveLength(1)
    for (const r of results) expect(r.token.length).toBeGreaterThan(20)
    expect(createdRooms).toHaveLength(1)
  })

  it("the callee pressing Call while rung joins the call and answers the ring", async () => {
    const first = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    const second = await startCall({ orgId: ORG, userId: BEN, threadId: DM, deviceId: "phone" })
    expect(second.created).toBe(false)
    expect(second.call).toMatchObject({ id: first.call.id, status: "active" })
    expect(await ringOf(first.call.id, BEN)).toEqual({
      state: "answered",
      answered_device: "phone",
    })
  })

  it("refuses who may not call: not a member, an agent-only chat, a sub-run, a deactivated other, a deactivated caller", async () => {
    expect(
      await codeOf(() => startCall({ orgId: ORG, userId: OUTSIDER, threadId: DM, deviceId: "d" })),
    ).toBe("403:not_thread_member")
    expect(
      await codeOf(() => startCall({ orgId: ORG, userId: ANA, threadId: SOLO, deviceId: "d" })),
    ).toBe("422:no_one_to_call")
    expect(
      await codeOf(() => startCall({ orgId: ORG, userId: ANA, threadId: SUBRUN, deviceId: "d" })),
    ).toBe("422:call_not_allowed")
    expect(
      await codeOf(() => startCall({ orgId: ORG, userId: ANA, threadId: DM_GONE, deviceId: "d" })),
    ).toBe("422:no_one_to_call")
    expect(
      await codeOf(() => startCall({ orgId: ORG, userId: GONE, threadId: GROUP, deviceId: "d" })),
    ).toBe("403:not_thread_member")
    expect(
      await codeOf(() =>
        startCall({ orgId: ORG, userId: ANA, threadId: crypto.randomUUID(), deviceId: "d" }),
      ),
    ).toBe("404:thread_not_found")
    expect(createdRooms).toEqual([])
  })

  it("refuses with the reason when calls are unavailable, and never reaches the media server (S20)", async () => {
    CallsServiceTestAccess.set({
      ...deps,
      capability: async () => capability({ available: false, reason: "media_server_unhealthy" }),
    })
    expect(
      await codeOf(() => startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "d" })),
    ).toBe("503:calls_unavailable")
    expect(createdRooms).toEqual([])
    expect(await callRows(DM)).toHaveLength(0)
  })

  it("a room the media server refuses fails the call, so the thread can call again", async () => {
    CallsServiceTestAccess.set({
      ...deps,
      liveKit: () => ({
        ...liveKit,
        createRoom: async () => {
          throw new Error("twirp unavailable")
        },
      }),
    })
    expect(
      await codeOf(() => startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "d" })),
    ).toBe("503:media_server_error")
    expect((await callRows(DM)).map((r) => r.status)).toEqual(["failed"])
    CallsServiceTestAccess.set(deps)
    const again = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "d" })
    expect(again.created).toBe(true)
  })
})

describe("the ring (S2, D18)", () => {
  it("answering on one device stops the ring on every other device of that person", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    sent = []
    const joined = await joinCall({ orgId: ORG, userId: BEN, callId: call.id, deviceId: "tab-a" })
    expect(joined.identity).toBe(`${BEN}:tab-a`)
    expect(joined.call.status).toBe("active")
    expect(await ringOf(call.id, BEN)).toEqual({ state: "answered", answered_device: "tab-a" })
    const cancels = framesTo(BEN, "call_ring_cancel")
    expect(cancels.map((c) => c.connId).sort()).toEqual(
      presenceOf(BEN)
        .map((e) => e.connId)
        .sort(),
    )
    expect(
      cancels.every((c) => c.frame.type === "call_ring_cancel" && c.frame.reason === "answered"),
    ).toBe(true)
    expect((await lines(call.id)).length).toBe(0)
    // A late expiry after the answer is a no-op.
    expect(await expireRing({ orgId: ORG, callId: call.id, userId: BEN })).toEqual({
      expired: false,
      callEnded: false,
    })
    expect((await card(call.id))?.metadata).toMatchObject({ status: "active" })
  })

  it("a decline ends a 1:1 with exactly one declined line; a second decline is a no-op", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    expect(await declineCall({ orgId: ORG, userId: BEN, callId: call.id })).toEqual({
      declined: true,
      callEnded: true,
    })
    expect(await declineCall({ orgId: ORG, userId: BEN, callId: call.id })).toEqual({
      declined: false,
      callEnded: false,
    })
    expect((await lines(call.id)).map((l) => l.type)).toEqual(["call_declined"])
    expect((await lines(call.id))[0]?.content).toBe("Ben declined the call")
    expect((await callRows(DM))[0]?.status).toBe("declined")
    expect(deletedRooms).toEqual([call.id])
    // SK1/S10: a declined call arms its finaliser and its orphan sweep like any end.
    expect(afterEnded).toEqual([call.id])
    expect(framesTo(BEN, "call_ring_cancel")).toHaveLength(3)
    expect((await callEvents(call.id)).map((e) => e.action)).toEqual(["started", "ended"])
  })

  it("45 s unanswered: the expiry job expires it, posts one missed line, and the 1:1 ends as missed", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    // Not yet due: the job ran early (clock), nothing moves.
    expect((await expireRing({ orgId: ORG, callId: call.id, userId: BEN })).expired).toBe(false)
    await sql`UPDATE kernel.call_rings SET expires_at = now() - interval '1 second' WHERE call_id = ${call.id}`
    expect(await expireRing({ orgId: ORG, callId: call.id, userId: BEN })).toEqual({
      expired: true,
      callEnded: true,
    })
    expect((await ringOf(call.id, BEN))?.state).toBe("expired")
    expect((await lines(call.id)).map((l) => l.content)).toEqual(["Missed call from Ana"])
    expect((await callRows(DM))[0]?.status).toBe("missed")
    // SK1/S10: a missed call arms its finaliser and its orphan sweep like any end.
    expect(afterEnded).toEqual([call.id])
    expect(deletedRooms).toEqual([call.id])
    expect(
      framesTo(BEN, "call_ring_cancel").every(
        (c) => c.frame.type === "call_ring_cancel" && c.frame.reason === "expired",
      ),
    ).toBe(true)
  })

  it("the caller hanging up while it rings cancels the ring with one missed line", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    expect(await endCall({ orgId: ORG, userId: ANA, callId: call.id })).toEqual({ ended: true })
    expect((await ringOf(call.id, BEN))?.state).toBe("cancelled")
    expect((await lines(call.id)).map((l) => l.type)).toEqual(["call_missed"])
    expect((await callRows(DM))[0]?.status).toBe("missed")
    expect(
      framesTo(BEN, "call_ring_cancel").map(
        (c) => c.frame.type === "call_ring_cancel" && c.frame.reason,
      ),
    ).toEqual(["cancelled", "cancelled", "cancelled"])
    // Only the starter ends a call for everyone.
    const other = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    expect(await codeOf(() => endCall({ orgId: ORG, userId: BEN, callId: other.call.id }))).toBe(
      "403:not_call_starter",
    )
  })

  it("answer, decline, caller cancel and expiry racing: exactly one wins, at most one line (10 trials)", async () => {
    for (let trial = 0; trial < 10; trial++) {
      const thread = await makeThread("thread", [ANA, BEN])
      const { call } = await startCall({
        orgId: ORG,
        userId: ANA,
        threadId: thread,
        deviceId: "web1",
      })
      await sql`UPDATE kernel.call_rings SET expires_at = now() - interval '1 second' WHERE call_id = ${call.id}`
      const outcomes = await Promise.allSettled([
        joinCall({ orgId: ORG, userId: BEN, callId: call.id, deviceId: "tab-a" }),
        declineCall({ orgId: ORG, userId: BEN, callId: call.id }),
        expireRing({ orgId: ORG, callId: call.id, userId: BEN }),
        endCall({ orgId: ORG, userId: ANA, callId: call.id }),
      ])
      const state = (await ringOf(call.id, BEN))?.state
      expect(["answered", "declined", "expired", "cancelled"]).toContain(state as string)
      const said = await lines(call.id)
      expect(said.length).toBeLessThanOrEqual(1)
      if (state === "declined") expect(said.map((l) => l.type)).toEqual(["call_declined"])
      if (state === "expired" || state === "cancelled")
        expect(said.map((l) => l.type)).toEqual(["call_missed"])
      if (state === "answered") expect(said.length).toBe(0)
      const declined = outcomes[1]
      const expired = outcomes[2]
      const wins = [
        declined.status === "fulfilled" && declined.value.declined,
        expired.status === "fulfilled" && expired.value.expired,
      ].filter(Boolean)
      expect(wins.length).toBeLessThanOrEqual(1)
    }
  })

  it("the phone's ring poll reads its own ring state; a non-member gets 403", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    expect(await getMyRing({ orgId: ORG, userId: BEN, callId: call.id })).toMatchObject({
      state: "ringing",
      callStatus: "ringing",
    })
    expect(await getMyRing({ orgId: ORG, userId: ANA, callId: call.id })).toBeNull()
    expect(await codeOf(() => getMyRing({ orgId: ORG, userId: OUTSIDER, callId: call.id }))).toBe(
      "403:not_thread_member",
    )
  })

  it("a denied identity never gets a token again (D19)", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    denied.add(`${BEN}:tab-a`)
    expect(
      await codeOf(() => joinCall({ orgId: ORG, userId: BEN, callId: call.id, deviceId: "tab-a" })),
    ).toBe("403:removed_from_call")
  })
})

describe("group calls (S3, D24)", () => {
  it("Call in a group rings nobody and the call is active; start with ring[] rings those picked only", async () => {
    const plain = await startCall({ orgId: ORG, userId: ANA, threadId: GROUP, deviceId: "web1" })
    expect(plain.call.status).toBe("active")
    expect(sent.filter((s) => s.frame.type === "call_ring")).toHaveLength(0)
    expect(pushes).toEqual([])
    await endCall({ orgId: ORG, userId: ANA, callId: plain.call.id })

    sent = []
    const picked = await startCall({
      orgId: ORG,
      userId: ANA,
      threadId: GROUP,
      deviceId: "web1",
      ring: [CLEO],
    })
    expect(new Set(sent.filter((s) => s.frame.type === "call_ring").map((s) => s.userId))).toEqual(
      new Set([CLEO]),
    )
    expect(await ringOf(picked.call.id, CLEO)).toMatchObject({ state: "ringing" })
    expect(await ringOf(picked.call.id, BEN)).toBeUndefined()
    await endCall({ orgId: ORG, userId: ANA, callId: picked.call.id })

    expect(
      await codeOf(() =>
        startCall({ orgId: ORG, userId: ANA, threadId: GROUP, deviceId: "web1", ring: [OUTSIDER] }),
      ),
    ).toBe("422:not_ringable")
  })

  it("Ring… by someone in the call rings members not in it, each with its own state; a deactivated member or one not in the call is refused", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: GROUP, deviceId: "web1" })
    // A token is not a connection: until the media server says Ana is in, she is not in the call.
    expect(
      await codeOf(() => ringUsers({ orgId: ORG, userId: ANA, callId: call.id, userIds: [BEN] })),
    ).toBe("403:not_in_call")
    await connect(call.id, `${ANA}:web1`)
    expect(
      await ringUsers({ orgId: ORG, userId: ANA, callId: call.id, userIds: [BEN, CLEO] }),
    ).toEqual({
      rung: expect.arrayContaining([BEN, CLEO]),
    })
    await declineCall({ orgId: ORG, userId: BEN, callId: call.id })
    expect(await ringOf(call.id, BEN)).toMatchObject({ state: "declined" })
    expect(await ringOf(call.id, CLEO)).toMatchObject({ state: "ringing" })
    // A group call goes on after a decline.
    expect((await callRows(GROUP)).find((r) => r.id === call.id)?.status).toBe("active")
    // SK9: ringing Ben again within 30 s is refused; once that is past, it rings again.
    const pushesBefore = pushes.length
    expect(
      await codeOf(() => ringUsers({ orgId: ORG, userId: ANA, callId: call.id, userIds: [BEN] })),
    ).toBe("429:ring_rate_limited")
    expect(pushes.length).toBe(pushesBefore)
    expect(await ringOf(call.id, BEN)).toMatchObject({ state: "declined" })
    await redis.del(ringCalleeKey(call.id, BEN)) // 30 s later
    expect(
      (await ringUsers({ orgId: ORG, userId: ANA, callId: call.id, userIds: [BEN] })).rung,
    ).toEqual([BEN])
    expect(
      await codeOf(() => ringUsers({ orgId: ORG, userId: ANA, callId: call.id, userIds: [GONE] })),
    ).toBe("422:not_ringable")
    expect(
      await codeOf(() => ringUsers({ orgId: ORG, userId: DAN, callId: call.id, userIds: [BEN] })),
    ).toBe("403:not_in_call")
    await endCall({ orgId: ORG, userId: ANA, callId: call.id })
  })

  it("SK9: the start's own ring counts: a callee who declines it is not rung again within 30 s", async () => {
    const { call } = await startCall({
      orgId: ORG,
      userId: ANA,
      threadId: GROUP,
      deviceId: "web1",
      ring: [BEN],
    })
    try {
      await connect(call.id, `${ANA}:web1`)
      expect(await ringOf(call.id, BEN)).toMatchObject({ state: "ringing" })
      await declineCall({ orgId: ORG, userId: BEN, callId: call.id })
      // Only the start's ring marked Ben: no Ring… has run in this call yet.
      const pushesBefore = pushes.length
      expect(
        await codeOf(() => ringUsers({ orgId: ORG, userId: ANA, callId: call.id, userIds: [BEN] })),
      ).toBe("429:ring_rate_limited")
      expect(pushes.length).toBe(pushesBefore)
    } finally {
      await endCall({ orgId: ORG, userId: ANA, callId: call.id })
    }
  })

  it("SK9: one caller rings at most 10 people a minute; the 11th ring is refused with 429", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: GROUP, deviceId: "web1" })
    await connect(call.id, `${ANA}:web1`)
    try {
      for (let i = 0; i < RING_CALLER_MAX_PER_MINUTE; i++) {
        // Each round: Ben was declined and his 30 s are past.
        await redis.del(ringCalleeKey(call.id, BEN))
        await sql`UPDATE kernel.call_rings SET state = 'declined' WHERE call_id = ${call.id}`
        expect(
          (await ringUsers({ orgId: ORG, userId: ANA, callId: call.id, userIds: [BEN] })).rung,
        ).toEqual([BEN])
      }
      await redis.del(ringCalleeKey(call.id, BEN))
      await sql`UPDATE kernel.call_rings SET state = 'declined' WHERE call_id = ${call.id}`
      expect(
        await codeOf(() => ringUsers({ orgId: ORG, userId: ANA, callId: call.id, userIds: [BEN] })),
      ).toBe("429:ring_rate_limited")
      // Another caller in the same call is counted on their own.
      await joinCall({ orgId: ORG, userId: CLEO, callId: call.id, deviceId: "c1" })
      await connect(call.id, `${CLEO}:c1`)
      expect(
        (await ringUsers({ orgId: ORG, userId: CLEO, callId: call.id, userIds: [BEN] })).rung,
      ).toEqual([BEN])
    } finally {
      await endCall({ orgId: ORG, userId: ANA, callId: call.id })
    }
  })
})

describe("in the call (S8) and leaving", () => {
  it("transcription off is set once, by a participant only", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    expect(
      await codeOf(() => switchTranscriptionOff({ orgId: ORG, userId: BEN, callId: call.id })),
    ).toBe("403:not_in_call")
    const first = await switchTranscriptionOff({ orgId: ORG, userId: ANA, callId: call.id })
    expect(first.transcriptionOffAt).not.toBeNull()
    await joinCall({ orgId: ORG, userId: BEN, callId: call.id, deviceId: "tab-a" })
    const second = await switchTranscriptionOff({ orgId: ORG, userId: BEN, callId: call.id })
    expect(second.transcriptionOffAt).toBe(first.transcriptionOffAt)
    const off = (await callEvents(call.id)).filter((e) => e.data.transcriptionOffBy)
    expect(off).toHaveLength(1)
  })

  it("the room carries the transcription state: set at creation, updated once after the switch-off commits", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    expect(JSON.parse(createdMetadata.get(call.id) ?? "null")).toEqual({
      v: 1,
      transcription: true,
      transcriptionOffAt: null,
    })
    const first = await switchTranscriptionOff({ orgId: ORG, userId: ANA, callId: call.id })
    await switchTranscriptionOff({ orgId: ORG, userId: ANA, callId: call.id })
    expect(metadataUpdates).toHaveLength(1)
    expect(metadataUpdates[0]?.room).toBe(call.id)
    expect(JSON.parse(metadataUpdates[0]?.metadata ?? "null")).toEqual({
      v: 1,
      transcription: false,
      transcriptionOffAt: first.transcriptionOffAt,
    })
  })

  it("a media server that refuses the metadata never fails the switch-off", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    failMetadata = true
    const off = await switchTranscriptionOff({ orgId: ORG, userId: ANA, callId: call.id })
    expect(off.transcriptionOffAt).not.toBeNull()
    expect(metadataUpdates).toHaveLength(0)
  })

  it("a spent demo reservation tells the room too", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    await stopTranscriptionForCall(ORG, call.id)
    await stopTranscriptionForCall(ORG, call.id)
    expect(metadataUpdates).toHaveLength(1)
    expect(JSON.parse(metadataUpdates[0]?.metadata ?? "null")).toMatchObject({
      v: 1,
      transcription: false,
    })
  })

  it("the last one out ends the call; the card says ended, who was in it and how long", async () => {
    const GROUP2 = await makeThread("thread", [ANA, BEN, CLEO])
    const { call } = await startCall({
      orgId: ORG,
      userId: ANA,
      threadId: GROUP2,
      deviceId: "web1",
    })
    await joinCall({ orgId: ORG, userId: BEN, callId: call.id, deviceId: "tab-a" })
    await connect(call.id, `${ANA}:web1`)
    await connect(call.id, `${BEN}:tab-a`)
    expect(
      await leaveCall({
        orgId: ORG,
        userId: BEN,
        callId: call.id,
        identity: `${BEN}:tab-a`,
        finalSeq: 3,
      }),
    ).toEqual({ left: true, callEnded: false })
    // SK8/D17: a second leave (a replayed beacon, an older session's token) never moves the final.
    await leaveCall({
      orgId: ORG,
      userId: BEN,
      callId: call.id,
      identity: `${BEN}:tab-a`,
      finalSeq: 1,
    })
    expect(
      await leaveCall({
        orgId: ORG,
        userId: ANA,
        callId: call.id,
        identity: `${ANA}:web1`,
        finalSeq: 4,
      }),
    ).toEqual({ left: true, callEnded: true })
    expect((await callRows(GROUP2))[0]?.status).toBe("ended")
    const c = await card(call.id)
    expect(c?.content).toBe("Call ended")
    expect(c?.metadata).toMatchObject({ status: "ended", hasSummary: false })
    expect(new Set(c?.metadata.participantIds as string[])).toEqual(new Set([ANA, BEN]))
    expect(typeof c?.metadata.durationSec).toBe("number")
    const finals = await sql<Array<{ identity: string; final_seq: number }>>`
      SELECT identity, final_seq FROM kernel.call_participants WHERE call_id = ${call.id} ORDER BY final_seq`
    expect(finals.map((f) => f.final_seq)).toEqual([3, 4])
    expect(deletedRooms).toEqual([call.id])
    // Ended stays ended: a join is refused.
    expect(
      await codeOf(() => joinCall({ orgId: ORG, userId: BEN, callId: call.id, deviceId: "tab-a" })),
    ).toBe("409:call_ended")
  })

  it("the live card lists who is in the call now: a leave drops them, the participants stay", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: GROUP, deviceId: "web1" })
    try {
      await connect(call.id, `${ANA}:web1`)
      await joinCall({ orgId: ORG, userId: BEN, callId: call.id, deviceId: "tab-a" })
      // SK4/D16: Ben fetched a token but is not connected yet: not in the call.
      expect((await card(call.id))?.metadata.inCallIds).toEqual([ANA])
      await connect(call.id, `${BEN}:tab-a`)
      expect(new Set((await card(call.id))?.metadata.inCallIds as string[])).toEqual(
        new Set([ANA, BEN]),
      )
      // Cleo fetches a token and never connects: never in the call, never a participant.
      await joinCall({ orgId: ORG, userId: CLEO, callId: call.id, deviceId: "c1" })
      await leaveCall({ orgId: ORG, userId: BEN, callId: call.id, identity: `${BEN}:tab-a` })
      const live = await card(call.id)
      expect(live?.metadata.inCallIds).toEqual([ANA])
      // Cleo never connected: she was never a participant.
      expect(new Set(live?.metadata.participantIds as string[])).toEqual(new Set([ANA, BEN]))
    } finally {
      await endCall({ orgId: ORG, userId: ANA, callId: call.id })
    }
    expect((await card(call.id))?.metadata.inCallIds).toEqual([])
  })

  it("one person on two devices is two participants; leaving on one keeps the call", async () => {
    const { call } = await startCall({
      orgId: ORG,
      userId: ANA,
      threadId: GROUP,
      deviceId: "laptop",
    })
    await joinCall({ orgId: ORG, userId: ANA, callId: call.id, deviceId: "phone" })
    await connect(call.id, `${ANA}:laptop`)
    await connect(call.id, `${ANA}:phone`)
    expect(
      (await leaveCall({ orgId: ORG, userId: ANA, callId: call.id, identity: `${ANA}:laptop` }))
        .callEnded,
    ).toBe(false)
    expect(
      (await leaveCall({ orgId: ORG, userId: ANA, callId: call.id, identity: `${ANA}:phone` }))
        .callEnded,
    ).toBe(true)
  })
})

describe("a 1:1 ends when either side is out (gestalt, CH-CALL-PANEL)", () => {
  it("the caller hanging up an answered 1:1 ends it for both; the callee's late leave keeps its final seq (D17)", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    await joinCall({ orgId: ORG, userId: BEN, callId: call.id, deviceId: "tab-a" })
    expect(
      await leaveCall({
        orgId: ORG,
        userId: ANA,
        callId: call.id,
        identity: `${ANA}:web1`,
        finalSeq: 2,
      }),
    ).toEqual({ left: true, callEnded: true })
    expect((await callRows(DM))[0]?.status).toBe("ended")
    expect((await callEvents(call.id)).map((e) => e.action)).toContain("ended")
    expect(deletedRooms).toEqual([call.id])
    // Ben is marked out with the end; his client's leave still records his final seq.
    const ben = await sql<Array<{ left_at: Date | null }>>`
      SELECT left_at FROM kernel.call_participants WHERE call_id = ${call.id} AND identity = ${`${BEN}:tab-a`}`
    expect(ben[0]?.left_at).not.toBeNull()
    expect(
      await leaveCall({
        orgId: ORG,
        userId: BEN,
        callId: call.id,
        identity: `${BEN}:tab-a`,
        finalSeq: 5,
      }),
    ).toEqual({ left: true, callEnded: false })
    const finals = await sql<Array<{ identity: string; final_seq: number | null }>>`
      SELECT identity, final_seq FROM kernel.call_participants WHERE call_id = ${call.id} ORDER BY final_seq`
    expect(finals.map((f) => f.final_seq)).toEqual([2, 5])
  })

  it("the callee leaving ends it too; leaving one of two devices does not", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    await joinCall({ orgId: ORG, userId: BEN, callId: call.id, deviceId: "tab-a" })
    await joinCall({ orgId: ORG, userId: BEN, callId: call.id, deviceId: "phone" })
    for (const id of [`${ANA}:web1`, `${BEN}:tab-a`, `${BEN}:phone`]) await connect(call.id, id)
    expect(
      (await leaveCall({ orgId: ORG, userId: BEN, callId: call.id, identity: `${BEN}:tab-a` }))
        .callEnded,
    ).toBe(false)
    expect((await callRows(DM))[0]?.status).toBe("active")
    expect(
      (await leaveCall({ orgId: ORG, userId: BEN, callId: call.id, identity: `${BEN}:phone` }))
        .callEnded,
    ).toBe(true)
    expect((await callRows(DM))[0]?.status).toBe("ended")
  })

  it("a group call goes on when one person leaves", async () => {
    const GROUP3 = await makeThread("thread", [ANA, BEN, CLEO])
    const { call } = await startCall({
      orgId: ORG,
      userId: ANA,
      threadId: GROUP3,
      deviceId: "web1",
    })
    await joinCall({ orgId: ORG, userId: BEN, callId: call.id, deviceId: "tab-a" })
    for (const id of [`${ANA}:web1`, `${BEN}:tab-a`]) await connect(call.id, id)
    expect(
      (await leaveCall({ orgId: ORG, userId: ANA, callId: call.id, identity: `${ANA}:web1` }))
        .callEnded,
    ).toBe(false)
    expect((await callRows(GROUP3))[0]?.status).toBe("active")
    await leaveCall({ orgId: ORG, userId: BEN, callId: call.id, identity: `${BEN}:tab-a` })
  })

  it("a side only the webhook marked out ends the 1:1 at the sweep after 30 s, not before", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    await joinCall({ orgId: ORG, userId: BEN, callId: call.id, deviceId: "tab-a" })
    for (const id of [`${ANA}:web1`, `${BEN}:tab-a`]) await connect(call.id, id)
    // Ana's tab closed without a beacon: only participant_left marked her out.
    await sql`UPDATE kernel.call_participants SET left_at = now() - interval '10 seconds'
      WHERE call_id = ${call.id} AND identity = ${`${ANA}:web1`}`
    await sweepStaleCalls()
    expect((await callRows(DM))[0]?.status).toBe("active")
    await sql`UPDATE kernel.call_participants SET left_at = now() - interval '40 seconds'
      WHERE call_id = ${call.id} AND identity = ${`${ANA}:web1`}`
    await sweepStaleCalls()
    expect((await callRows(DM))[0]?.status).toBe("ended")
  })
})

describe("one person on two devices (D32)", () => {
  it("every join names the identity that joined and when, so the older device learns it", async () => {
    const GROUP4 = await makeThread("thread", [ANA, BEN, CLEO])
    const { call } = await startCall({
      orgId: ORG,
      userId: ANA,
      threadId: GROUP4,
      deviceId: "laptop",
    })
    try {
      await joinCall({ orgId: ORG, userId: ANA, callId: call.id, deviceId: "phone" })
      const joins = (await callEvents(call.id)).filter((e) => e.data.joinedIdentity)
      expect(joins.at(-1)?.data).toMatchObject({
        joinedUserId: ANA,
        joinedIdentity: `${ANA}:phone`,
        joinedAtMs: now,
      })
    } finally {
      await endCall({ orgId: ORG, userId: ANA, callId: call.id })
    }
  })
})

describe("sweeps (PS7, A25)", () => {
  it("ends a call still ringing after 2 minutes and an active call nobody was in for 10", async () => {
    const ringing = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    await sql`UPDATE kernel.calls SET created_at = now() - interval '3 minutes' WHERE id = ${ringing.call.id}`
    const group = await startCall({ orgId: ORG, userId: ANA, threadId: GROUP, deviceId: "web1" })
    await sql`UPDATE kernel.calls SET created_at = now() - interval '20 minutes', started_at = now() - interval '20 minutes'
      WHERE id = ${group.call.id}`
    await sql`UPDATE kernel.call_participants SET left_at = now() - interval '11 minutes' WHERE call_id = ${group.call.id}`
    const fresh = await startCall({
      orgId: ORG,
      userId: ANA,
      threadId: await makeThread("thread", [ANA, BEN]),
      deviceId: "w",
    })
    // SK7: the webhook's dedupe rows go after a day, the recent ones stay.
    const oldEvent = `evt-old-${crypto.randomUUID()}`
    const newEvent = `evt-new-${crypto.randomUUID()}`
    await seedCallWebhookEventRows([
      { eventId: oldEvent, orgId: ORG, receivedAt: new Date(Date.now() - 25 * 3_600_000) },
      { eventId: newEvent, orgId: ORG, receivedAt: new Date(Date.now() - 3_600_000) },
    ])
    const result = await sweepStaleCalls()
    expect(result.ended).toBeGreaterThanOrEqual(2)
    expect(result.prunedEvents).toBeGreaterThanOrEqual(1)
    const kept = await sql<Array<{ event_id: string }>>`
      SELECT event_id FROM kernel.call_webhook_events WHERE event_id IN (${oldEvent}, ${newEvent})`
    expect(kept.map((r) => r.event_id)).toEqual([newEvent])
    await sql`DELETE FROM kernel.call_webhook_events WHERE event_id = ${newEvent}`
    expect((await callRows(DM))[0]?.status).toBe("missed")
    expect((await callRows(GROUP)).find((r) => r.id === group.call.id)?.status).toBe("ended")
    expect(
      (
        await sql<
          Array<{ status: string }>
        >`SELECT status FROM kernel.calls WHERE id = ${fresh.call.id}`
      )[0]?.status,
    ).toBe("ringing")
    await endCall({ orgId: ORG, userId: ANA, callId: fresh.call.id })
  })

  it("after a media server restart: the lost room is recreated, and the call ends as failed when nobody rejoins within 30 s", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    await sql`UPDATE kernel.calls SET created_at = now() - interval '1 minute' WHERE id = ${call.id}`
    await redis.del(`calls:room-missing:${call.id}`)
    rooms.clear() // the restart lost every room
    createdRooms = []
    const first = await reconcileLiveCalls()
    expect(first.missing).toBeGreaterThanOrEqual(1)
    expect(createdRooms).toContain(call.id)
    expect((await callRows(DM))[0]?.status).toBe("ringing")
    // 31 s later the recreated room is still empty: the clients failed to rejoin.
    now += 31_000
    await reconcileLiveCalls()
    expect((await callRows(DM))[0]?.status).toBe("failed")
    expect((await card(call.id))?.content).toBe("Call ended: connection lost")
  })

  it("a lost room that people rejoined keeps its call", async () => {
    const { call } = await startCall({ orgId: ORG, userId: ANA, threadId: DM, deviceId: "web1" })
    await sql`UPDATE kernel.calls SET created_at = now() - interval '1 minute' WHERE id = ${call.id}`
    await redis.del(`calls:room-missing:${call.id}`)
    rooms.clear()
    await reconcileLiveCalls()
    rooms.set(call.id, { name: call.id, numParticipants: 2 })
    now += 31_000
    await reconcileLiveCalls()
    expect((await callRows(DM))[0]?.status).toBe("ringing")
    await endCall({ orgId: ORG, userId: ANA, callId: call.id })
  })
})
