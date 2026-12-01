// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The media server's webhook and removal from a call, on the real database
// (spec C3 "Webhook" and "Removal", D19, S26, S31):
//
//   - S31: the same deliveries in another order (a left before its joined,
//     room_finished before the last left, every event twice, all reversed)
//     leave the same final call state as the in-order delivery; a replayed
//     event is a no-op (a replayed non-member join is kicked once, not twice);
//   - S26: a member removed from the thread during a call is denied, stripped
//     of permissions, then removed; /join refuses them as removed; a reconnect
//     with the token they held is kicked again at participant_joined;
//   - the guest withdraw hook denies and removes the guest; a guest identity
//     the call holds no row for is kicked at participant_joined;
//   - POST /webhooks/livekit: a signed body is applied, a tampered body or a
//     missing signature is 401, an event older than 5 minutes is refused.
//
// The media server is a fake at its Twirp boundary; the denied list is the
// real Redis set.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { createHash } from "node:crypto"
import { AccessToken } from "livekit-server-sdk"
import { app } from "~/app"
import { sql } from "~/db"
import { redis } from "~/lib/redis"
import type { CallsCapability } from "~/modules/calls/capability"
import type { LiveKitApi } from "~/modules/calls/livekit"
import { sweepStaleCalls } from "~/modules/calls/reconcile"
import { handleParticipantRemoved, withdrawGuestFromCall } from "~/modules/calls/removal"
import {
  CallError,
  type CallsDeps,
  CallsServiceTestAccess,
  deniedKey,
  joinCall,
  leaveCall,
  startCall,
} from "~/modules/calls/service"
import { handleLiveKitEvent, type LiveKitWebhookEvent } from "~/modules/calls/webhook"
import { seedOrgRow, seedUserRows } from "~/seed/factories/org/rows"
import { seedThreadParticipantRow, seedThreadRow } from "~/seed/factories/threads/rows"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

const ORG = crypto.randomUUID()
const ANA = crypto.randomUUID() // caller
const BEN = crypto.randomUUID() // callee
const CLEO = crypto.randomUUID() // third member of a group thread, not in its call
const OUTSIDER = crypto.randomUUID() // same org, not in the thread
const tag = ORG.slice(0, 8)

const config = {
  apiUrl: "http://127.0.0.1:7880",
  publicUrl: "wss://rtc.example.test",
  apiKey: "APIwebhookkey",
  apiSecret: "webhook-secret-webhook-secret-0123456789",
}

let calls: Array<{ op: "revoke" | "remove"; room: string; identity: string }> = []
let deletedRooms: string[] = []

const liveKit: LiveKitApi = {
  createRoom: async () => {},
  listRooms: async () => [],
  deleteRoom: async (name) => {
    deletedRooms.push(name)
  },
  revokeParticipant: async (room, identity) => {
    calls.push({ op: "revoke", room, identity })
  },
  removeParticipant: async (room, identity) => {
    calls.push({ op: "remove", room, identity })
  },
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

// isDenied is NOT faked: the real Redis denied list is under test.
const deps: Partial<CallsDeps> = {
  liveKit: () => liveKit,
  config: () => config,
  capability: async () => capability,
  frames: { presence: async () => [], send: async () => 0 },
  ringPush: async () => {},
  scheduleRingExpiry: async () => {},
  now: () => Date.now(),
  leaveSecret: "x".repeat(40),
}

async function makeThreadOf(members: string[]): Promise<string> {
  const id = crypto.randomUUID()
  await seedThreadRow({
    id,
    orgId: ORG,
    handle: `calls-wh-${id.slice(0, 8)}`,
    type: "thread",
    createdBy: ANA,
  })
  for (const user of members)
    await seedThreadParticipantRow({ threadId: id, userId: user, orgId: ORG })
  return id
}

async function makeDm(): Promise<string> {
  const id = crypto.randomUUID()
  await seedThreadRow({
    id,
    orgId: ORG,
    handle: `calls-wh-${id.slice(0, 8)}`,
    type: "thread",
    createdBy: ANA,
  })
  for (const user of [ANA, BEN])
    await seedThreadParticipantRow({ threadId: id, userId: user, orgId: ORG })
  return id
}

const A = `${ANA}:desk`
const B = `${BEN}:phone`

/** A live 1:1 call: Ana started it on "desk", Ben answered on "phone", both connected. */
async function liveCall(): Promise<{ threadId: string; callId: string }> {
  const threadId = await makeDm()
  const started = await startCall({ orgId: ORG, userId: ANA, threadId, deviceId: "desk" })
  await joinCall({ orgId: ORG, userId: BEN, callId: started.call.id, deviceId: "phone" })
  const callId = started.call.id
  const t = Math.floor(Date.now() / 1000)
  await handleLiveKitEvent(ev(`${callId}-connect-a`, "participant_joined", callId, t, A))
  await handleLiveKitEvent(ev(`${callId}-connect-b`, "participant_joined", callId, t, B))
  return { threadId, callId }
}

function ev(
  id: string,
  event: string,
  callId: string,
  atSec: number,
  identity?: string,
): LiveKitWebhookEvent {
  return {
    id,
    event,
    createdAtSec: atSec,
    roomName: callId,
    participant: identity ? { identity, joinedAtMs: null } : null,
  }
}

async function finalState(callId: string) {
  const [call] = await sql<Array<{ status: string; ended: boolean }>>`
    SELECT status, ended_at IS NOT NULL AS ended FROM kernel.calls WHERE id = ${callId}`
  const people = await sql<
    Array<{ identity: string; joined_at: Date | string | null; out: boolean }>
  >`
    SELECT identity, joined_at, left_at IS NOT NULL AS out FROM kernel.call_participants
    WHERE call_id = ${callId} ORDER BY identity`
  return {
    call,
    people: people
      .map((p) => ({
        who: p.identity === A ? "A" : p.identity === B ? "B" : p.identity,
        joinedAt: p.joined_at === null ? null : new Date(p.joined_at).toISOString(),
        out: p.out,
      }))
      .sort((x, y) => x.who.localeCompare(y.who)),
  }
}

async function codeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
    return "ok"
  } catch (err) {
    return err instanceof CallError ? `${err.status}:${err.code}` : `threw:${String(err)}`
  }
}

beforeAll(async () => {
  await acquireTestLock()
  await seedOrgRow({ id: ORG, name: `calls-wh-${tag}`, slug: `calls-wh-${tag}` })
  await seedUserRows(
    (
      [
        [ANA, "Ana"],
        [BEN, "Ben"],
        [CLEO, "Cleo"],
        [OUTSIDER, "Outsider"],
      ] as const
    ).map(([id, name]) => ({
      id,
      orgId: ORG,
      email: `calls-wh-${name.toLowerCase()}-${tag}@test.com`,
      name,
      passwordHash: "x",
    })),
  )
})

beforeEach(() => {
  calls = []
  deletedRooms = []
  CallsServiceTestAccess.set(deps)
})

afterEach(() => CallsServiceTestAccess.set(null))

afterAll(async () => {
  await sql`DELETE FROM kernel.call_webhook_events WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.pending_events WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.calls WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.messages WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.thread_participants WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.threads WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.users WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.organizations WHERE id = ${ORG}`
  await releaseTestLock()
})

describe("S31: replayed and out-of-order deliveries", () => {
  // One call's deliveries, in order: Ana in, Ben in, Ben out, Ana out, room closed.
  type Step = "Aj" | "Bj" | "Bl" | "Al" | "rf"
  async function deliver(order: Step[]) {
    const { callId } = await liveCall()
    const t = Math.floor(Date.now() / 1000) - 120
    const all: Record<Step, LiveKitWebhookEvent> = {
      Aj: ev(`${callId}-1`, "participant_joined", callId, t, A),
      Bj: ev(`${callId}-2`, "participant_joined", callId, t + 5, B),
      Bl: ev(`${callId}-3`, "participant_left", callId, t + 60, B),
      Al: ev(`${callId}-4`, "participant_left", callId, t + 70, A),
      rf: ev(`${callId}-5`, "room_finished", callId, t + 75),
    }
    const outcomes: string[] = []
    for (const step of order) outcomes.push((await handleLiveKitEvent(all[step])).outcome)
    const raw = await finalState(callId)
    // joined_at is the earliest join the server knows (the event's, before the /join one),
    // compared as seconds after this run's first event (each run has its own clock base).
    const state = {
      ...raw,
      people: raw.people.map((p) => ({
        ...p,
        joinedAt: p.joinedAt === null ? null : Date.parse(p.joinedAt) / 1000 - t,
      })),
    }
    expect(state.people.map((p) => [p.who, p.joinedAt])).toEqual([
      ["A", 0],
      ["B", 5],
    ])
    return { state, outcomes }
  }

  it("left before joined, room_finished before the last left, every event twice and all reversed end in the in-order state", async () => {
    const inOrder = await deliver(["Aj", "Bj", "Bl", "Al", "rf"])
    expect(inOrder.state.call).toEqual({ status: "ended", ended: true })
    expect(inOrder.state.people.every((p) => p.out)).toBe(true)

    const leftFirst = await deliver(["Aj", "Bl", "Bj", "Al", "rf"])
    const finishedFirst = await deliver(["Aj", "Bj", "Bl", "rf", "Al"])
    const twice = await deliver(["Aj", "Aj", "Bj", "Bj", "Bl", "Bl", "Al", "Al", "rf", "rf"])
    const reversed = await deliver(["rf", "Al", "Bl", "Bj", "Aj"])

    for (const run of [leftFirst, finishedFirst, twice, reversed]) {
      expect(run.state).toEqual(inOrder.state)
    }
    expect(twice.outcomes).toEqual([
      "applied",
      "duplicate",
      "applied",
      "duplicate",
      "applied",
      "duplicate",
      "applied",
      "duplicate",
      "applied",
      "duplicate",
    ])
  })

  it("participant_left takes the person off the live card; a rejoin puts them back", async () => {
    const { callId } = await liveCall()
    const t = Math.floor(Date.now() / 1000)
    const inCall = async () => {
      const [row] = await sql<Array<{ ids: string[] }>>`
        SELECT metadata->'inCallIds' AS ids FROM kernel.messages
        WHERE org_id = ${ORG} AND metadata->>'callId' = ${callId} AND metadata->>'type' = 'call'`
      return row?.ids
    }
    expect(new Set(await inCall())).toEqual(new Set([ANA, BEN]))
    await handleLiveKitEvent(ev(`${callId}-bl`, "participant_left", callId, t, B))
    expect(await inCall()).toEqual([ANA])
    await handleLiveKitEvent(ev(`${callId}-bj`, "participant_joined", callId, t + 1, B))
    expect(new Set(await inCall())).toEqual(new Set([ANA, BEN]))
  })

  it("a joined that arrives after the call ended does not bring it back", async () => {
    const { callId } = await liveCall()
    const t = Math.floor(Date.now() / 1000) - 30
    await handleLiveKitEvent(ev(`${callId}-rf`, "room_finished", callId, t + 10))
    await handleLiveKitEvent(ev(`${callId}-late`, "participant_joined", callId, t + 20, B))
    const state = await finalState(callId)
    expect(state.call).toEqual({ status: "ended", ended: true })
    expect(state.people.every((p) => p.out)).toBe(true)
  })

  it("SK4/D16: /join leaves joined_at empty; the media server's participant_joined sets it", async () => {
    const threadId = await makeDm()
    const started = await startCall({ orgId: ORG, userId: ANA, threadId, deviceId: "desk" })
    const callId = started.call.id
    await joinCall({ orgId: ORG, userId: BEN, callId, deviceId: "phone" })
    expect((await finalState(callId)).people.map((p) => [p.who, p.joinedAt])).toEqual([
      ["A", null],
      ["B", null],
    ])
    const t = Math.floor(Date.now() / 1000)
    await handleLiveKitEvent(ev(`${callId}-bj`, "participant_joined", callId, t, B))
    const people = (await finalState(callId)).people
    expect(people.find((p) => p.who === "A")?.joinedAt).toBeNull()
    expect(people.find((p) => p.who === "B")?.joinedAt).not.toBeNull()
    // A rejoin (a fresh token) clears it again until that connection is reported.
    await joinCall({ orgId: ORG, userId: BEN, callId, deviceId: "phone" })
    expect((await finalState(callId)).people.find((p) => p.who === "B")?.joinedAt).toBeNull()
  })

  it("SK3: after the end, a late join adds no identity and a late leave never moves left_at past ended_at", async () => {
    const { callId } = await liveCall()
    const t = Math.floor(Date.now() / 1000)
    await handleLiveKitEvent(ev(`${callId}-rf`, "room_finished", callId, t))
    const [ended] = await sql<Array<{ ended_at: Date | string }>>`
      SELECT ended_at FROM kernel.calls WHERE id = ${callId}`
    const endedMs = new Date(ended?.ended_at ?? 0).getTime()
    // A new identity of a thread member reported after the end: no row.
    const late = `${BEN}:tablet`
    await handleLiveKitEvent(ev(`${callId}-late-new`, "participant_joined", callId, t + 30, late))
    const rows = await sql<Array<{ identity: string }>>`
      SELECT identity FROM kernel.call_participants WHERE call_id = ${callId} AND identity = ${late}`
    expect(rows.length).toBe(0)
    // A leave reported a minute after the end stays at the end.
    await handleLiveKitEvent(ev(`${callId}-late-left`, "participant_left", callId, t + 60, B))
    const [b] = await sql<Array<{ left_at: Date | string }>>`
      SELECT left_at FROM kernel.call_participants WHERE call_id = ${callId} AND identity = ${B}`
    expect(new Date(b?.left_at ?? 0).getTime()).toBeLessThanOrEqual(endedMs)
  })

  it("a replayed join of someone not in the thread is kicked once, the replay is a no-op", async () => {
    const { callId } = await liveCall()
    const intruder = `${OUTSIDER}:laptop`
    const join = ev(`${callId}-intruder`, "participant_joined", callId, Date.now() / 1000, intruder)
    expect(await handleLiveKitEvent(join)).toEqual({
      outcome: "applied",
      kicked: true,
      callEnded: false,
    })
    expect(await handleLiveKitEvent(join)).toEqual({ outcome: "duplicate" })
    expect(calls.filter((c) => c.identity === intruder)).toEqual([
      { op: "revoke", room: callId, identity: intruder },
      { op: "remove", room: callId, identity: intruder },
    ])
    const rows = await sql<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM kernel.call_webhook_events WHERE event_id = ${join.id}`
    const n = rows[0]?.n
    expect(n).toBe(1)
  })

  it("an event older than 5 minutes is refused and changes nothing", async () => {
    const { callId } = await liveCall()
    const old = ev(`${callId}-old`, "room_finished", callId, Date.now() / 1000 - 6 * 60)
    expect(await handleLiveKitEvent(old)).toEqual({ outcome: "stale" })
    expect((await finalState(callId)).call).toEqual({ status: "active", ended: false })
  })
})

describe("S26: removal", () => {
  it("a member removed from the thread is denied, revoked then removed, refused on /join and kicked again on reconnect", async () => {
    const { threadId, callId } = await liveCall()
    // threads/participant.ts deletes the row and queues kernel/participant/remove.
    await sql`DELETE FROM kernel.thread_participants WHERE thread_id = ${threadId} AND user_id = ${BEN}`
    await handleParticipantRemoved({
      event: {
        app: "kernel",
        entity: "participant",
        action: "remove",
        entityId: threadId,
        orgId: ORG,
        actorId: ANA,
        actorType: "user",
        data: { threadId, userId: BEN },
        timestamp: new Date().toISOString(),
      },
    })

    expect(calls).toEqual([
      { op: "revoke", room: callId, identity: B },
      { op: "remove", room: callId, identity: B },
    ])
    expect(await redis.sismember(deniedKey(callId), B)).toBe(1)
    const state = await finalState(callId)
    expect(state.people.find((p) => p.who === "B")?.out).toBe(true)
    // Ana is still in: the call goes on.
    expect(state.call).toEqual({ status: "active", ended: false })

    // The removed member asks for a new token: refused as removed (the denied list).
    expect(
      await codeOf(() => joinCall({ orgId: ORG, userId: BEN, callId, deviceId: "phone" })),
    ).toBe("403:removed_from_call")

    // Reconnecting with the token held before the removal: out again.
    calls = []
    const back = await handleLiveKitEvent(
      ev(`${callId}-back`, "participant_joined", callId, Date.now() / 1000, B),
    )
    expect(back).toEqual({ outcome: "applied", kicked: true, callEnded: false })
    expect(calls).toEqual([
      { op: "revoke", room: callId, identity: B },
      { op: "remove", room: callId, identity: B },
    ])
    expect((await finalState(callId)).people.find((p) => p.who === "B")?.out).toBe(true)
  })

  it("removing one of two people in a group call leaves the other in it: the removed member's leave and the sweep do not end it", async () => {
    // Ana, Ben and Cleo in the thread; Ana and Ben in the call; Cleo removes Ben.
    // The thread is down to two people, but Ben is not one of them: the 1:1 rule
    // (either side out ends it) is not his to trigger.
    const threadId = await makeThreadOf([ANA, BEN, CLEO])
    const started = await startCall({ orgId: ORG, userId: ANA, threadId, deviceId: "desk" })
    const callId = started.call.id
    await joinCall({ orgId: ORG, userId: BEN, callId, deviceId: "phone" })
    const t = Math.floor(Date.now() / 1000)
    await handleLiveKitEvent(ev(`${callId}-g-a`, "participant_joined", callId, t, A))
    await handleLiveKitEvent(ev(`${callId}-g-b`, "participant_joined", callId, t, B))

    await sql`DELETE FROM kernel.thread_participants WHERE thread_id = ${threadId} AND user_id = ${BEN}`
    await handleParticipantRemoved({
      event: {
        app: "kernel",
        entity: "participant",
        action: "remove",
        entityId: threadId,
        orgId: ORG,
        actorId: CLEO,
        actorType: "user",
        data: { threadId, userId: BEN },
        timestamp: new Date().toISOString(),
      },
    })
    expect((await finalState(callId)).call).toEqual({ status: "active", ended: false })

    // Ben's client, kicked, says it left (and the media server says so too).
    expect(await leaveCall({ orgId: ORG, userId: BEN, callId, identity: B })).toEqual({
      left: true,
      callEnded: false,
    })
    await handleLiveKitEvent(
      ev(`${callId}-g-bl`, "participant_left", callId, Math.floor(Date.now() / 1000), B),
    )
    // Past the 1:1 grace, the sweep leaves it alone too.
    await sql`UPDATE kernel.call_participants SET left_at = now() - interval '40 seconds'
      WHERE call_id = ${callId} AND identity = ${B}`
    await sweepStaleCalls()

    const state = await finalState(callId)
    expect(state.call).toEqual({ status: "active", ended: false })
    expect(state.people.find((p) => p.who === "A")?.out).toBe(false)
    expect(deletedRooms).not.toContain(callId)
    // Only Ben was taken out of the room.
    expect(calls.map((c) => c.identity)).toEqual([B, B])
  })

  it("the last person taken out ends the call", async () => {
    const { threadId, callId } = await liveCall()
    await handleLiveKitEvent(ev(`${callId}-al`, "participant_left", callId, Date.now() / 1000, A))
    await sql`DELETE FROM kernel.thread_participants WHERE thread_id = ${threadId} AND user_id = ${BEN}`
    await handleParticipantRemoved({
      event: {
        app: "kernel",
        entity: "participant",
        action: "remove",
        entityId: threadId,
        orgId: ORG,
        actorId: ANA,
        actorType: "user",
        data: { threadId, userId: BEN },
        timestamp: new Date().toISOString(),
      },
    })
    expect((await finalState(callId)).call).toEqual({ status: "ended", ended: true })
  })

  it("a withdrawn guest is denied and removed; a guest the call holds no row for is kicked on join", async () => {
    const { callId } = await liveCall()
    const clientActionId = crypto.randomUUID()
    const guest = `guest:${clientActionId}`
    await withdrawGuestFromCall({ orgId: ORG, callId, clientActionId })
    expect(await redis.sismember(deniedKey(callId), guest)).toBe(1)
    expect(calls).toEqual([
      { op: "revoke", room: callId, identity: guest },
      { op: "remove", room: callId, identity: guest },
    ])

    calls = []
    const other = `guest:${crypto.randomUUID()}`
    expect(
      await handleLiveKitEvent(
        ev(`${callId}-guest`, "participant_joined", callId, Date.now() / 1000, other),
      ),
    ).toEqual({ outcome: "applied", kicked: true, callEnded: false })
    expect(calls.map((c) => c.identity)).toEqual([other, other])
  })
})

describe("POST /webhooks/livekit", () => {
  async function signed(body: string): Promise<string> {
    const token = new AccessToken(config.apiKey, config.apiSecret)
    token.sha256 = createHash("sha256").update(body).digest("base64")
    return token.toJwt()
  }

  const post = (body: string, auth?: string) =>
    app.request("/webhooks/livekit", {
      method: "POST",
      headers: {
        "Content-Type": "application/webhook+json",
        ...(auth ? { Authorization: auth } : {}),
      },
      body,
    })

  const bodyOf = (callId: string, id: string, createdAt: number) =>
    JSON.stringify({
      event: "participant_left",
      id,
      createdAt: String(createdAt),
      room: { name: callId },
      participant: { identity: B },
    })

  it("applies a signed event, refuses a tampered body or a missing signature, and an old event", async () => {
    const { callId } = await liveCall()
    const now = Math.floor(Date.now() / 1000)

    const body = bodyOf(callId, `${callId}-http`, now)
    const tampered = body.replace(B, A)
    expect((await post(tampered, await signed(body))).status).toBe(401)
    expect((await post(body)).status).toBe(401)
    expect((await finalState(callId)).people.find((p) => p.who === "A")?.out).toBe(false)

    const ok = await post(body, await signed(body))
    expect(ok.status).toBe(200)
    expect(((await ok.json()) as { data: unknown }).data).toEqual({
      outcome: "applied",
      kicked: false,
      callEnded: false,
    })
    expect((await finalState(callId)).people.find((p) => p.who === "B")?.out).toBe(true)

    const again = await post(body, await signed(body))
    expect(((await again.json()) as { data: unknown }).data).toEqual({ outcome: "duplicate" })

    const old = bodyOf(callId, `${callId}-http-old`, now - 6 * 60)
    expect((await post(old, await signed(old))).status).toBe(400)
  })

  it("is not found when calls are not configured", async () => {
    CallsServiceTestAccess.set({ ...deps, config: () => null })
    const body = JSON.stringify({ event: "room_finished", id: "x", createdAt: "1" })
    expect((await post(body, await signed(body))).status).toBe(404)
  })
})
