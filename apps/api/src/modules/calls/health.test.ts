// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The media server probe (spec C1, S20, A25): `GET /` must be 200, ListRooms
// proves the key every 5 minutes and whenever the server comes back (a
// restart: the reconcile runs); a stored pass older than 60 s is not usable.
import { describe, expect, it } from "bun:test"
import {
  HEALTH_LIST_ROOMS_INTERVAL_MS,
  HEALTH_STALE_AFTER_MS,
  healthUsable,
  type ProbeState,
  probeOnce,
} from "~/modules/calls/health"
import type { LiveKitApi } from "~/modules/calls/livekit"

function fakeApi(over: Partial<LiveKitApi> = {}): LiveKitApi & { listCalls: number } {
  const api = {
    listCalls: 0,
    createRoom: async () => {},
    listRooms: async () => {
      api.listCalls++
      return []
    },
    deleteRoom: async () => {},
    revokeParticipant: async () => {},
    removeParticipant: async () => {},
    updateRoomMetadata: async () => {},
    probeReady: async () => ({ ok: true, status: 200 }),
    ...over,
  }
  return api
}

const fresh = (): ProbeState => ({ lastListRoomsAt: 0, lastOk: null })

describe("calls health probe", () => {
  it("not configured: fails with that reason, no reconcile", async () => {
    const out = await probeOnce(null, fresh(), 1_000)
    expect(out.health).toMatchObject({ ok: false, reason: "not_configured" })
    expect(out.reconcile).toBe(false)
  })

  it("406 Not Ready fails as not_ready; no answer fails as unreachable", async () => {
    const notReady = await probeOnce(
      fakeApi({ probeReady: async () => ({ ok: false, status: 406 }) }),
      fresh(),
    )
    expect(notReady.health).toMatchObject({ ok: false, reason: "not_ready" })
    const down = await probeOnce(
      fakeApi({ probeReady: async () => ({ ok: false, status: null, error: "ECONNREFUSED" }) }),
      fresh(),
    )
    expect(down.health).toMatchObject({ ok: false, reason: "unreachable" })
  })

  it("a ListRooms refusal (wrong key) fails as key_rejected", async () => {
    const out = await probeOnce(
      fakeApi({
        listRooms: async () => {
          throw new Error("twirp error unauthenticated")
        },
      }),
      fresh(),
    )
    expect(out.health).toMatchObject({ ok: false, reason: "key_rejected" })
  })

  it("lists rooms on the first pass, every 5 minutes, and when the server comes back (restart: reconcile)", async () => {
    const api = fakeApi()
    const state = fresh()
    const first = await probeOnce(api, state, 10_000)
    expect(first).toMatchObject({ health: { ok: true }, reconcile: true })
    expect(api.listCalls).toBe(1)
    const steady = await probeOnce(api, state, 30_000)
    expect(steady.reconcile).toBe(false)
    expect(api.listCalls).toBe(1)
    const due = await probeOnce(api, state, 10_000 + HEALTH_LIST_ROOMS_INTERVAL_MS)
    expect(due.reconcile).toBe(true)
    expect(api.listCalls).toBe(2)
    // Down, then back: the rooms it held are gone, so reconcile at once.
    await probeOnce(
      fakeApi({ probeReady: async () => ({ ok: false, status: null }) }),
      state,
      10_000 + HEALTH_LIST_ROOMS_INTERVAL_MS + 20_000,
    )
    const back = await probeOnce(api, state, 10_000 + HEALTH_LIST_ROOMS_INTERVAL_MS + 40_000)
    expect(back.reconcile).toBe(true)
    expect(api.listCalls).toBe(3)
  })

  it("a stored pass is usable for 60 s, a failure never", () => {
    const pass = { ok: true, reason: "ok" as const, checkedAt: 1_000 }
    expect(healthUsable(pass, 1_000 + HEALTH_STALE_AFTER_MS)).toBe(true)
    expect(healthUsable(pass, 1_001 + HEALTH_STALE_AFTER_MS)).toBe(false)
    expect(healthUsable({ ...pass, ok: false, reason: "not_ready" }, 1_000)).toBe(false)
    expect(healthUsable(null, 1_000)).toBe(false)
  })
})
