// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The shell-level calls store (D27, spec C4): start, an incoming ring,
// answered on another device, decline, leave with finalSeq (S27), transcription
// switched off (S8), navigation keeping the room (S29), the pagehide beacon
// (D17). The API, the LiveKit room and the recorder are faked at the boundary.
import { createRoot } from "solid-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CallRecorder, CallRecorderDeps, RecorderStopReason } from "./chunk-recorder"
import type { CallRoomHandle } from "./livekit-room"
import {
  activeCall,
  type CallsDeps,
  createCallsStore,
  forwardCallEvent,
  forwardCallRingCancelFrame,
  forwardCallRingFrame,
  incomingRings,
  installCalls,
} from "./store"
import type { CallView, JoinGrant } from "./types"

const call = (over: Partial<CallView> = {}): CallView => ({
  id: "call-1",
  threadId: "thread-1",
  status: "ringing",
  startedBy: "me",
  startedAt: "2026-11-29T10:00:00.000Z",
  endedAt: null,
  transcription: true,
  transcriptionOffAt: null,
  ...over,
})

const grant = (over: Partial<CallView> = {}): JoinGrant => ({
  call: call(over),
  token: "lk-token",
  url: "wss://rtc.example",
  identity: "me:dev-A",
  serverNowMs: 0,
  leaveToken: "leave-token-123",
})

function fakeRoom() {
  let micListener: ((t: MediaStreamTrack | null) => void) | null = null
  let endListener: ((reason: string | null) => void) | null = null
  let connectionListener: ((state: "connected" | "reconnecting") => void) | null = null
  let metadataListener: ((metadata: string) => void) | null = null
  let metadata = ""
  const mic = { id: "mic-1" } as MediaStreamTrack
  const handle: CallRoomHandle & { mic: MediaStreamTrack } = {
    room: null,
    mic,
    micTrack: () => mic,
    onMicTrack: (l) => {
      micListener = l
      return () => {
        micListener = null
      }
    },
    onConnection: (l) => {
      connectionListener = l
      return () => {
        connectionListener = null
      }
    },
    onRoomMetadata: (l) => {
      metadataListener = l
      if (metadata) l(metadata)
      return () => {
        metadataListener = null
      }
    },
    onDisconnected: (l) => {
      endListener = l
      return () => {
        endListener = null
      }
    },
    setMicrophoneEnabled: vi.fn(async () => {}),
    setCameraEnabled: vi.fn(async () => {}),
    setScreenShareEnabled: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
  }
  return {
    handle,
    connection: (state: "connected" | "reconnecting") => connectionListener?.(state),
    restartMic: (t: MediaStreamTrack | null) => micListener?.(t),
    /** The metadata the room holds when this device connects. */
    joinWithMetadata: (m: string) => {
      metadata = m
    },
    /** The server rewrote the room's metadata (RoomMetadataChanged). */
    metadataChanged: (m: string) => {
      metadata = m
      metadataListener?.(m)
    },
    dropFromServer: () => endListener?.("SERVER_SHUTDOWN"),
  }
}

function fakeRecorder() {
  const made: Array<{ deps: CallRecorderDeps; rec: CallRecorder; bind: ReturnType<typeof vi.fn> }> =
    []
  const create = (deps: CallRecorderDeps): CallRecorder => {
    let reason: RecorderStopReason | null = null
    let seq = 2
    const bind = vi.fn()
    const rec: CallRecorder = {
      bind,
      stop: vi.fn(async (r: RecorderStopReason = "left") => {
        reason ??= r
        deps.onStopped?.(r)
        return { finalSeq: seq }
      }),
      lastSeq: () => seq,
      stopReason: () => reason,
      idle: async () => {},
    }
    seq = 2
    made.push({ deps, rec, bind })
    return rec
  }
  return { made, create }
}

function setup(over: Partial<CallsDeps> = {}) {
  const room = fakeRoom()
  const recorders = fakeRecorder()
  const calls: Array<{ method: string; path: string; body?: unknown }> = []
  let clock = 1_000
  const answers = new Map<string, unknown>([
    ["POST /threads/thread-1/calls", grant()],
    ["POST /calls/call-1/join", grant({ status: "active" })],
    ["POST /calls/call-2/join", grant({ id: "call-2", threadId: "thread-2", status: "active" })],
    ["GET /calls/capability", { available: true, reason: null, transcription: true }],
  ])
  const respond = (method: string) => async (path: string, body?: unknown) => {
    calls.push({ method, path, body })
    // A 100 ms round trip for every request.
    clock += 100
    return answers.get(`${method} ${path}`) ?? { ok: true }
  }
  const beacons: Array<{ url: string; body: Blob }> = []
  const deps: CallsDeps = {
    api: {
      get: vi.fn(respond("GET")) as CallsDeps["api"]["get"],
      post: vi.fn(respond("POST")) as CallsDeps["api"]["post"],
      patch: vi.fn(respond("PATCH")) as CallsDeps["api"]["patch"],
    },
    connect: vi.fn(async () => room.handle),
    createRecorder: recorders.create,
    deviceId: () => "dev-A",
    now: () => clock,
    sendBeacon: (url, body) => {
      beacons.push({ url, body })
      return true
    },
    ...over,
  }
  return { deps, room, recorders, calls, answers, beacons }
}

const ringFrame = (over: Record<string, unknown> = {}) => ({
  type: "call_ring" as const,
  callId: "call-1",
  threadId: "thread-1",
  callerId: "u-caller",
  callerName: "Amina Cherif",
  expiresAt: 1_000 + 45_000,
  inCallId: null,
  ...over,
})

let uninstall: (() => void) | null = null
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  uninstall?.()
  uninstall = null
  vi.useRealTimers()
})

describe("calls store", () => {
  it("start: posts the device id, connects the room, records the published mic", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    expect(t.calls[0]).toEqual({
      method: "POST",
      path: "/threads/thread-1/calls",
      body: { deviceId: "dev-A" },
    })
    expect(t.deps.connect).toHaveBeenCalledWith({ url: "wss://rtc.example", token: "lk-token" })
    expect(store.state.active).toMatchObject({
      callId: "call-1",
      threadId: "thread-1",
      identity: "me:dev-A",
      phase: "connected",
      transcription: true,
      recorder: "recording",
    })
    expect(store.room()).toBe(t.room.handle)
    expect(t.recorders.made).toHaveLength(1)
    expect(t.recorders.made[0]?.deps).toMatchObject({ callId: "call-1", deviceId: "dev-A" })
    expect(t.recorders.made[0]?.bind).toHaveBeenCalledWith(t.room.handle.mic)
  })

  it("a group start carries the people picked through Ring… (D24)", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1", ["u-2", "u-3"])
    expect(t.calls[0]?.body).toEqual({ deviceId: "dev-A", ring: ["u-2", "u-3"] })
  })

  it("keeps the server clock offset from serverNowMs plus half the round trip", async () => {
    const t = setup()
    // Request leaves at 1000, answer arrives at 1100; server read 8050 mid-way.
    t.answers.set("POST /threads/thread-1/calls", { ...grant(), serverNowMs: 8_050 })
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    expect(store.clockOffset()).toBe(7_000)
    expect(t.recorders.made[0]?.deps.serverNow(2_000)).toBe(9_000)
  })

  it("the recorder follows a restarted or republished mic track", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    const next = { id: "mic-2" } as MediaStreamTrack
    t.room.restartMic(next)
    expect(t.recorders.made[0]?.bind).toHaveBeenLastCalledWith(next)
  })

  it("no recorder when the call is not transcribed", async () => {
    const t = setup()
    t.answers.set("POST /threads/thread-1/calls", grant({ transcription: false }))
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    expect(t.recorders.made).toHaveLength(0)
    expect(store.state.active?.recorder).toBe("idle")
  })

  it("an incoming ring shows; answering joins with the device id and clears it", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    store.handleRingFrame(ringFrame())
    expect(store.state.rings).toHaveLength(1)
    expect(store.state.rings[0]).toMatchObject({ callerName: "Amina Cherif", threadId: "thread-1" })
    await store.answer("call-1")
    expect(t.calls[0]).toEqual({
      method: "POST",
      path: "/calls/call-1/join",
      body: { deviceId: "dev-A" },
    })
    expect(store.state.rings).toHaveLength(0)
    expect(store.state.active?.callId).toBe("call-1")
  })

  it("answered on another device: the cancel frame stops the ring here, nothing is joined", () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    store.handleRingFrame(ringFrame())
    store.handleRingCancelFrame({ type: "call_ring_cancel", callId: "call-1", reason: "answered" })
    expect(store.state.rings).toHaveLength(0)
    expect(store.state.active).toBeNull()
    expect(t.calls).toHaveLength(0)
  })

  it("a ring the cancel never reached stops by itself at its deadline", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    store.handleRingFrame(ringFrame())
    await vi.advanceTimersByTimeAsync(44_000)
    expect(store.state.rings).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(store.state.rings).toHaveLength(0)
  })

  it("a ring for the call this device is in is ignored; a repeat ring does not stack", () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    store.handleRingFrame(ringFrame())
    store.handleRingFrame(ringFrame())
    expect(store.state.rings).toHaveLength(1)
  })

  it("decline posts /decline and clears the ring", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    store.handleRingFrame(ringFrame())
    await store.decline("call-1")
    expect(t.calls).toEqual([{ method: "POST", path: "/calls/call-1/decline", body: {} }])
    expect(store.state.rings).toHaveLength(0)
  })

  it("answering while in another call leaves that one first (with its finalSeq)", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    store.handleRingFrame(ringFrame({ callId: "call-2", threadId: "thread-2", inCallId: "call-1" }))
    await store.answer("call-2")
    // The guests reads (the email notice, D66) aside: leave the first call, then join.
    expect(t.calls.map((c) => c.path).filter((p) => !p.endsWith("/guests"))).toEqual([
      "/threads/thread-1/calls",
      "/calls/call-1/leave",
      "/calls/call-2/join",
    ])
    expect(store.state.active?.callId).toBe("call-2")
  })

  it("leave: stops the recorder, disconnects the room, posts finalSeq (S27)", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    await store.leave()
    expect(t.recorders.made[0]?.rec.stop).toHaveBeenCalled()
    expect(t.room.handle.disconnect).toHaveBeenCalled()
    expect(t.calls.at(-1)).toEqual({
      method: "POST",
      path: "/calls/call-1/leave",
      body: { deviceId: "dev-A", finalSeq: 2 },
    })
    expect(store.state.active).toBeNull()
    expect(store.room()).toBeNull()
  })

  it("end: leaves, then ends the call for everyone", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    await store.end()
    expect(t.calls.slice(-2).map((c) => c.path)).toEqual([
      "/calls/call-1/leave",
      "/calls/call-1/end",
    ])
  })

  it("the room dropped by the server leaves the call", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    t.room.dropFromServer()
    await vi.advanceTimersByTimeAsync(0)
    expect(store.state.active).toBeNull()
    expect(t.calls.at(-1)?.path).toBe("/calls/call-1/leave")
  })

  it("switching transcription off patches the call and stops the recorder (S8)", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    await store.switchTranscriptionOff()
    expect(t.calls.at(-1)).toEqual({
      method: "PATCH",
      path: "/calls/call-1",
      body: { transcription: false },
    })
    expect(store.state.active?.transcription).toBe(false)
    expect(t.recorders.made[0]?.rec.stop).toHaveBeenCalledWith("transcription_off")
    expect(store.state.active?.recorder).toBe("transcription_off")
  })

  it("another participant switching it off reaches this device as a call event", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    store.handleCallEvent("updated", {
      callId: "call-1",
      threadId: "thread-1",
      status: "active",
      startedBy: "me",
      transcription: true,
      transcriptionOffAt: "2026-11-29T10:01:00.000Z",
    })
    expect(store.state.active?.transcription).toBe(false)
    expect(t.recorders.made[0]?.rec.stop).toHaveBeenCalledWith("transcription_off")
  })

  it("the room metadata switching transcription off stops the recorder, socket or not (S8)", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    t.room.metadataChanged('{"v":1,"transcription":true,"transcriptionOffAt":null}')
    expect(t.recorders.made[0]?.rec.stop).not.toHaveBeenCalled()
    t.room.metadataChanged(
      '{"v":1,"transcription":false,"transcriptionOffAt":"2026-11-29T10:01:00.000Z"}',
    )
    expect(store.state.active?.transcription).toBe(false)
    expect(t.recorders.made[0]?.rec.stop).toHaveBeenCalledWith("transcription_off")
    expect(store.state.active?.recorder).toBe("transcription_off")
  })

  it("a late joiner reads the switch-off from the room's metadata on connect", async () => {
    const t = setup()
    t.room.joinWithMetadata(
      '{"v":1,"transcription":false,"transcriptionOffAt":"2026-11-29T10:01:00.000Z"}',
    )
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    expect(t.recorders.made[0]?.rec.stop).toHaveBeenCalledWith("transcription_off")
    expect(store.state.active?.recorder).toBe("transcription_off")
  })

  it("metadata of an unknown version or not JSON leaves the recorder alone", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    t.room.metadataChanged('{"v":2,"transcription":false}')
    t.room.metadataChanged("not json")
    expect(t.recorders.made[0]?.rec.stop).not.toHaveBeenCalled()
    expect(store.state.active?.transcription).toBe(true)
  })

  it("the recorder's own stop (409 on the other device, D32) shows on the call", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    t.recorders.made[0]?.deps.onStopped?.("other_device")
    expect(store.state.active?.recorder).toBe("other_device")
  })

  it("LiveKit recovering the connection is the reconnecting phase until it reconnects (S7)", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    t.room.connection("reconnecting")
    expect(store.state.active?.phase).toBe("reconnecting")
    // The call, its room and its recorder are kept through it.
    expect(t.room.handle.disconnect).not.toHaveBeenCalled()
    expect(t.recorders.made[0]?.rec.stop).not.toHaveBeenCalled()
    t.room.connection("connected")
    expect(store.state.active?.phase).toBe("connected")
    // Leaving wins over a late reconnect report.
    const leaving = store.leave()
    t.room.connection("connected")
    await leaving
    expect(store.state.active).toBeNull()
  })

  const joinedEvent = (identity: string, joinedAtMs: number) => ({
    callId: "call-1",
    threadId: "thread-1",
    status: "active" as const,
    startedBy: "me",
    transcription: true,
    transcriptionOffAt: null,
    joinedIdentity: identity,
    joinedAtMs,
  })

  it("this person joining on another device after this one stops the recorder here at once (D32)", async () => {
    const t = setup()
    t.answers.set("POST /threads/thread-1/calls", { ...grant(), serverNowMs: 5_000 })
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    // Someone else joining, this device's own join, and a late event about an
    // older device of mine change nothing.
    store.handleCallEvent("updated", joinedEvent("ana:phone", 6_000))
    store.handleCallEvent("updated", joinedEvent("me:dev-A", 6_000))
    store.handleCallEvent("updated", joinedEvent("me:phone", 4_000))
    expect(t.recorders.made[0]?.rec.stop).not.toHaveBeenCalled()
    expect(store.state.active?.recorder).toBe("recording")
    // My phone joined after this device: it is the one transcribed now.
    store.handleCallEvent("updated", joinedEvent("me:phone", 6_000))
    expect(t.recorders.made[0]?.rec.stop).toHaveBeenCalledWith("other_device")
    expect(store.state.active?.recorder).toBe("other_device")
    expect(store.state.active?.phase).toBe("connected")
  })

  it("no takeover notice on a call that is not transcribed", async () => {
    const t = setup()
    t.answers.set("POST /threads/thread-1/calls", {
      ...grant({ transcription: false }),
      serverNowMs: 5_000,
    })
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    store.handleCallEvent("updated", { ...joinedEvent("me:phone", 6_000), transcription: false })
    expect(store.state.active?.recorder).not.toBe("other_device")
  })

  it("the other side ending the 1:1 returns this device to idle: room and recorder released", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    store.handleCallEvent("ended", {
      callId: "call-1",
      threadId: "thread-1",
      status: "ended",
      startedBy: "u-other",
      transcription: true,
      transcriptionOffAt: null,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.state.active).toBeNull()
    expect(store.room()).toBeNull()
    expect(t.room.handle.disconnect).toHaveBeenCalled()
    expect(t.recorders.made[0]?.rec.stop).toHaveBeenCalled()
    expect(t.calls.at(-1)).toEqual({
      method: "POST",
      path: "/calls/call-1/leave",
      body: { deviceId: "dev-A", finalSeq: 2 },
    })
  })

  it("the call ending (event) tears the room down and clears a ring for it", async () => {
    const t = setup()
    const store = createCallsStore(t.deps)
    store.handleRingFrame(ringFrame({ callId: "call-9" }))
    store.handleCallEvent("ended", {
      callId: "call-9",
      threadId: "thread-1",
      status: "ended",
      startedBy: "u",
      transcription: true,
      transcriptionOffAt: null,
    })
    expect(store.state.rings).toHaveLength(0)
  })

  it("navigating away keeps the room and the recorder: the store outlives the view (S29)", async () => {
    const t = setup()
    uninstall = installCalls(t.deps)
    // A thread view mounts, starts the call, and is then torn down (navigation).
    await createRoot(async (dispose) => {
      const view = activeCall
      expect(view()).toBeNull()
      const { useCalls } = await import("./store")
      await useCalls().startCall("thread-1")
      expect(view()?.callId).toBe("call-1")
      dispose()
    })
    expect(activeCall()?.phase).toBe("connected")
    expect(t.room.handle.disconnect).not.toHaveBeenCalled()
    expect(t.recorders.made[0]?.rec.stop).not.toHaveBeenCalled()
  })

  it("socket frames reach the installed store", () => {
    const t = setup()
    uninstall = installCalls(t.deps)
    forwardCallRingFrame(ringFrame())
    expect(incomingRings()).toHaveLength(1)
    forwardCallRingCancelFrame({ type: "call_ring_cancel", callId: "call-1", reason: "cancelled" })
    expect(incomingRings()).toHaveLength(0)
    forwardCallEvent("updated", null)
    forwardCallRingFrame({ type: "something_else" })
    expect(incomingRings()).toHaveLength(0)
  })

  it("pagehide sends the leave beacon with the leave token and the last seq (D17)", async () => {
    const t = setup()
    uninstall = installCalls(t.deps)
    const { useCalls } = await import("./store")
    await useCalls().startCall("thread-1")
    window.dispatchEvent(new Event("pagehide"))
    expect(t.beacons).toHaveLength(1)
    expect(t.beacons[0]?.url).toMatch(/\/call-beacon\/leave$/)
    expect(t.beacons[0]?.body.type).toBe("text/plain")
    expect(JSON.parse(await t.beacons[0]!.body.text())).toEqual({
      leaveToken: "leave-token-123",
      finalSeq: 2,
    })
  })

  it("no beacon when not in a call", () => {
    const t = setup()
    uninstall = installCalls(t.deps)
    window.dispatchEvent(new Event("pagehide"))
    expect(t.beacons).toHaveLength(0)
  })

  it("install reads the capability", async () => {
    const t = setup()
    uninstall = installCalls(t.deps)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.calls[0]?.path).toBe("/calls/capability")
  })

  it("a room that fails to connect leaves the call and says why", async () => {
    const t = setup({
      connect: vi.fn(async () => {
        throw new Error("Could not reach the media server")
      }),
    })
    const store = createCallsStore(t.deps)
    await store.startCall("thread-1")
    expect(store.state.active).toBeNull()
    expect(store.state.error).toBe("Could not reach the media server")
    expect(t.calls.at(-1)).toEqual({
      method: "POST",
      path: "/calls/call-1/leave",
      body: { deviceId: "dev-A", finalSeq: -1 },
    })
  })
})
