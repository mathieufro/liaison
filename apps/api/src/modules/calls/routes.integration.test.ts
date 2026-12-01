// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The calls routes through the real app stack (auth, scopes, body limits):
// the capability is false with no media server configured (S20) and so is the
// call button's start; Settings > Calls reads and writes for admins only, a
// member reads the capability; a start returns the call and a token; the closing beacon leaves
// with its leave token and no bearer; a bad leave token is refused.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { app } from "~/app"
import { sql } from "~/db"
import { CallsCapabilityTestAccess } from "~/modules/calls/capability"
import { CallsConfigTestAccess } from "~/modules/calls/config"
import { CallsLiveKitTestAccess, type LiveKitApi } from "~/modules/calls/livekit"
import { CallsServiceTestAccess } from "~/modules/calls/service"
import { handleLiveKitEvent } from "~/modules/calls/webhook"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

const config = {
  apiUrl: "http://127.0.0.1:7880",
  publicUrl: "wss://rtc.example.test",
  apiKey: "APIkey",
  apiSecret: "secret-secret-secret-secret-secret-0123",
}

const rooms: string[] = []
const liveKit: LiveKitApi = {
  createRoom: async (r) => {
    rooms.push(r.name)
  },
  listRooms: async () => [],
  deleteRoom: async () => {},
  revokeParticipant: async () => {},
  removeParticipant: async () => {},
  updateRoomMetadata: async () => {},
  probeReady: async () => ({ ok: true, status: 200 }),
}

describe("calls routes", () => {
  let admin: minimal.Session
  let member: minimal.Session
  let threadId: string

  const call = (method: string, path: string, bearer: string | null, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

  beforeAll(async () => {
    await acquireTestLock()
    const org = await createTestOrg()
    admin = await minimal.adminSession(org.id)
    member = await minimal.session(org.id, { role: "member" })
    threadId = await minimal.thread(org.id, admin.userId, { participantIds: [member.userId] })
  })

  afterEach(() => {
    CallsConfigTestAccess.set(undefined)
    CallsCapabilityTestAccess.set(null)
    CallsLiveKitTestAccess.set(null)
    CallsServiceTestAccess.set(null)
  })

  afterAll(async () => {
    await sql`DELETE FROM kernel.calls WHERE org_id = ${admin.orgId}`
    await releaseTestLock()
  })

  it("no media server configured: the capability is false with its reason, and a start is refused", async () => {
    CallsConfigTestAccess.set(null)
    const cap = await call("GET", "/api/calls/capability", member.bearer)
    expect(cap.status).toBe(200)
    expect(((await cap.json()) as { data: unknown }).data).toMatchObject({
      available: false,
      reason: "not_configured",
    })
    const start = await call("POST", `/api/threads/${threadId}/calls`, admin.bearer, {
      deviceId: "web1",
    })
    expect(start.status).toBe(503)
    expect(((await start.json()) as { error: { code: string } }).error.code).toBe(
      "calls_unavailable",
    )
  })

  it("configured but no fresh probe: still false (health stale or unknown)", async () => {
    CallsConfigTestAccess.set(config)
    CallsCapabilityTestAccess.set({
      health: async () => ({ ok: true, reason: "ok", checkedAt: 1 }),
    })
    const cap = await call("GET", "/api/calls/capability", member.bearer)
    expect(((await cap.json()) as { data: unknown }).data).toMatchObject({
      available: false,
      reason: "media_server_unhealthy",
    })
  })

  it("Settings > Calls: only an admin reads or changes it; a member reads the capability", async () => {
    CallsConfigTestAccess.set(null)
    expect((await call("GET", "/api/settings/calls", member.bearer)).status).toBe(403)
    expect((await call("GET", "/api/calls/capability", member.bearer)).status).toBe(200)
    const read = await call("GET", "/api/settings/calls", admin.bearer)
    expect(read.status).toBe(200)
    expect(((await read.json()) as { data: unknown }).data).toMatchObject({
      available: false,
      reason: "not_configured",
      settings: { enabled: true, transcriptionDefault: true },
    })
    expect(
      (await call("PATCH", "/api/settings/calls", member.bearer, { enabled: false })).status,
    ).toBe(403)
    const changed = await call("PATCH", "/api/settings/calls", admin.bearer, {
      transcriptionDefault: false,
    })
    expect(changed.status).toBe(200)
    expect(((await changed.json()) as { data: { settings: unknown } }).data.settings).toEqual({
      enabled: true,
      transcriptionDefault: false,
    })
    await call("PATCH", "/api/settings/calls", admin.bearer, { transcriptionDefault: true })
  })

  it("start returns the call and a token; the beacon leaves with its leave token, no bearer; a bad token is 401", async () => {
    CallsConfigTestAccess.set(config)
    CallsLiveKitTestAccess.set(liveKit)
    CallsCapabilityTestAccess.set({
      health: async () => ({ ok: true, reason: "ok", checkedAt: Date.now() }),
    })
    CallsServiceTestAccess.set({
      ringPush: async () => {},
      scheduleRingExpiry: async () => {},
    })
    const start = await call("POST", `/api/threads/${threadId}/calls`, admin.bearer, {
      deviceId: "web1",
    })
    expect(start.status).toBe(201)
    const body = (await start.json()) as {
      data: { call: { id: string; status: string }; token: string; url: string; leaveToken: string }
    }
    expect(body.data.call.status).toBe("ringing")
    expect(body.data.url).toBe(config.publicUrl)
    expect(rooms).toContain(body.data.call.id)

    // A thread member reads the call; the ring poll answers the callee.
    const ring = await call("GET", `/api/calls/${body.data.call.id}/ring`, member.bearer)
    expect(((await ring.json()) as { data: { state: string } }).data.state).toBe("ringing")

    const bad = await app.request("/api/call-beacon/leave", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ leaveToken: `${body.data.leaveToken}x` }),
    })
    expect(bad.status).toBe(401)
    const beacon = await app.request("/api/call-beacon/leave", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ leaveToken: body.data.leaveToken, finalSeq: 2 }),
    })
    expect(beacon.status).toBe(200)
    expect(((await beacon.json()) as { data: unknown }).data).toEqual({
      left: true,
      callEnded: true,
    })
    const [row] = await sql<
      Array<{ status: string }>
    >`SELECT status FROM kernel.calls WHERE id = ${body.data.call.id}`
    expect(row?.status).toBe("missed")
  })

  // Every answer of a route with a native contract is checked against it
  // under test (lib/native-contract.ts): a shape the phones would not parse
  // is a 500 here. This walks the call routes the other tests do not reach.
  it("the call lifecycle over HTTP answers each route's native contract", async () => {
    CallsConfigTestAccess.set(config)
    CallsLiveKitTestAccess.set(liveKit)
    CallsCapabilityTestAccess.set({
      health: async () => ({ ok: true, reason: "ok", checkedAt: Date.now() }),
    })
    CallsServiceTestAccess.set({
      ringPush: async () => {},
      scheduleRingExpiry: async () => {},
    })
    const ok = async (res: Response, status = 200) => {
      const text = await res.text()
      expect(`${res.status} ${text}`).toStartWith(`${status} `)
      return (JSON.parse(text) as { data: Record<string, unknown> }).data
    }
    const started = await ok(
      await call("POST", `/api/threads/${threadId}/calls`, admin.bearer, { deviceId: "web1" }),
      201,
    )
    const callId = (started.call as { id: string }).id
    // A second start in the same conversation joins the live call: 200, not created.
    const again = await ok(
      await call("POST", `/api/threads/${threadId}/calls`, admin.bearer, { deviceId: "web2" }),
    )
    expect(again.created).toBe(false)
    expect((again.call as { id: string }).id).toBe(callId)

    expect((await ok(await call("GET", `/api/calls/${callId}`, member.bearer))).id).toBe(callId)
    const joined = await ok(
      await call("POST", `/api/calls/${callId}/join`, member.bearer, { deviceId: "phone1" }),
    )
    expect(joined.identity).toBe(`${member.userId}:phone1`)
    // The media server reports both connected (a token alone is not being in the call, D16).
    for (const identity of [`${admin.userId}:web1`, `${member.userId}:phone1`]) {
      await handleLiveKitEvent({
        id: `join-${callId}-${identity}`,
        event: "participant_joined",
        createdAtSec: Math.floor(Date.now() / 1000),
        roomName: callId,
        participant: { identity, joinedAtMs: Date.now() },
      })
    }
    // Already in the call: nobody new is rung.
    expect(
      await ok(
        await call("POST", `/api/calls/${callId}/ring`, admin.bearer, {
          userIds: [member.userId],
        }),
      ),
    ).toEqual({ rung: [] })
    const off = await ok(
      await call("PATCH", `/api/calls/${callId}`, admin.bearer, { transcription: false }),
    )
    // The switch-off is a moment: the transcript stops there (S8).
    expect(typeof off.transcriptionOffAt).toBe("string")
    // A 1:1: the callee leaving ends it for both, so /end has nothing left to end.
    expect(
      await ok(
        await call("POST", `/api/calls/${callId}/leave`, member.bearer, {
          deviceId: "phone1",
          finalSeq: -1,
        }),
      ),
    ).toEqual({ left: true, callEnded: true })
    expect(await ok(await call("POST", `/api/calls/${callId}/end`, admin.bearer))).toEqual({
      ended: false,
    })

    // A 1:1 ring the callee declines ends the call as declined.
    const fresh = await ok(
      await call("POST", `/api/threads/${threadId}/calls`, admin.bearer, { deviceId: "web1" }),
      201,
    )
    const freshId = (fresh.call as { id: string }).id
    expect(await ok(await call("POST", `/api/calls/${freshId}/decline`, member.bearer))).toEqual({
      declined: true,
      callEnded: true,
    })
  })
})
