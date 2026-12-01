// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The LiveKit room options (spec C4) and the mic-track feed the recorder
// follows. livekit-client is faked at the module boundary.
import { beforeEach, describe, expect, it, vi } from "vitest"

const fake = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void
  class Emitter {
    listeners = new Map<string, Set<Listener>>()
    on(event: string, l: Listener) {
      if (!this.listeners.has(event)) this.listeners.set(event, new Set())
      this.listeners.get(event)?.add(l)
      return this
    }
    off(event: string, l: Listener) {
      this.listeners.get(event)?.delete(l)
      return this
    }
    emit(event: string, ...args: unknown[]) {
      for (const l of this.listeners.get(event) ?? []) l(...args)
    }
  }
  const state = {
    rooms: [] as Array<FakeRoom>,
  }
  class FakeTrack extends Emitter {
    constructor(public mediaStreamTrack: { id: string }) {
      super()
    }
  }
  class FakeRoom extends Emitter {
    options: unknown
    metadata: string | undefined = undefined
    publication: { source: string; track: FakeTrack } | undefined
    localParticipant = {
      getTrackPublication: (source: string) =>
        this.publication?.source === source ? this.publication : undefined,
      setMicrophoneEnabled: vi.fn(async () => {
        this.publication = { source: "microphone", track: new FakeTrack({ id: "mic-1" }) }
        this.emit("localTrackPublished", this.publication)
      }),
      setCameraEnabled: vi.fn(async () => {}),
      setScreenShareEnabled: vi.fn(async () => {}),
    }
    connect = vi.fn(async () => {})
    disconnect = vi.fn(async () => {
      this.emit("disconnected", 1)
    })
    constructor(options: unknown) {
      super()
      this.options = options
      state.rooms.push(this)
    }
  }
  return { state, FakeRoom, FakeTrack }
})

vi.mock("livekit-client", () => ({
  Room: fake.FakeRoom,
  RoomEvent: {
    LocalTrackPublished: "localTrackPublished",
    LocalTrackUnpublished: "localTrackUnpublished",
    Disconnected: "disconnected",
    SignalReconnecting: "signalReconnecting",
    Reconnecting: "reconnecting",
    Reconnected: "reconnected",
    RoomMetadataChanged: "roomMetadataChanged",
  },
  TrackEvent: { Restarted: "restarted" },
  Track: { Source: { Microphone: "microphone", ScreenShare: "screen_share" } },
  VideoPresets: { h180: "h180", h360: "h360", h720: { resolution: "res-720" } },
  ScreenSharePresets: {
    h1080fps15: { encoding: "screen-1080-15", resolution: "screen-res-1080" },
  },
}))

import { callRoomOptions, connectCallRoom } from "./livekit-room"

beforeEach(() => {
  fake.state.rooms = []
})

describe("connectCallRoom", () => {
  it("uses adaptive stream, dynacast, simulcast camera, RED + DTX audio, its own screen share encoding", async () => {
    await connectCallRoom({ url: "wss://rtc.example", token: "t" })
    const room = fake.state.rooms[0]
    expect(room?.options).toEqual(callRoomOptions())
    expect(room?.options).toMatchObject({
      adaptiveStream: { pixelDensity: "screen" },
      dynacast: true,
      // 720p capture + two lower layers: three simulcast layers (S5).
      videoCaptureDefaults: { resolution: "res-720" },
      publishDefaults: {
        simulcast: true,
        videoSimulcastLayers: ["h180", "h360"],
        red: true,
        dtx: true,
        screenShareEncoding: "screen-1080-15",
      },
    })
    expect(room?.connect).toHaveBeenCalledWith("wss://rtc.example", "t")
    expect(room?.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(true)
  })

  it("reports the mic track, and the new one when the track restarts", async () => {
    const handle = await connectCallRoom({ url: "wss://x", token: "t" })
    const room = fake.state.rooms[0]
    expect(handle.micTrack()).toEqual({ id: "mic-1" })
    const seen: unknown[] = []
    handle.onMicTrack((t) => seen.push(t))
    const track = room?.publication?.track
    if (track) track.mediaStreamTrack = { id: "mic-2" }
    track?.emit("restarted")
    expect(seen).toEqual([{ id: "mic-2" }])
    room?.emit("localTrackUnpublished", { source: "microphone" })
    room!.publication = undefined
    room?.emit("localTrackUnpublished", { source: "microphone" })
    expect(seen.at(-1)).toBeNull()
  })

  it("screen share is its own track: the participant's screen share call", async () => {
    const handle = await connectCallRoom({ url: "wss://x", token: "t" })
    await handle.setScreenShareEnabled(true)
    // Captured at 1080p as text and kept at full resolution (design review B4).
    expect(fake.state.rooms[0]?.localParticipant.setScreenShareEnabled).toHaveBeenCalledWith(
      true,
      { resolution: "screen-res-1080", contentHint: "text", selfBrowserSurface: "exclude" },
      { degradationPreference: "maintain-resolution" },
    )
  })

  it("reports the signal or the media reconnecting, and connected again (S7)", async () => {
    const handle = await connectCallRoom({ url: "wss://x", token: "t" })
    const seen: string[] = []
    const off = handle.onConnection((s) => seen.push(s))
    const room = fake.state.rooms[0]
    room?.emit("signalReconnecting")
    room?.emit("reconnecting")
    room?.emit("reconnected")
    expect(seen).toEqual(["reconnecting", "reconnecting", "connected"])
    off()
    room?.emit("signalReconnecting")
    expect(seen).toHaveLength(3)
  })

  it("gives the room's metadata on subscribe and on every change (S8)", async () => {
    const handle = await connectCallRoom({ url: "wss://x", token: "t" })
    const room = fake.state.rooms[0]
    if (room) room.metadata = '{"v":1,"transcription":true,"transcriptionOffAt":null}'
    const seen: string[] = []
    const off = handle.onRoomMetadata((m) => seen.push(m))
    room?.emit("roomMetadataChanged", '{"v":1,"transcription":false,"transcriptionOffAt":"x"}')
    expect(seen).toEqual([
      '{"v":1,"transcription":true,"transcriptionOffAt":null}',
      '{"v":1,"transcription":false,"transcriptionOffAt":"x"}',
    ])
    off()
    room?.emit("roomMetadataChanged", "{}")
    expect(seen).toHaveLength(2)
  })

  it("an unasked disconnect is reported; our own leave is not", async () => {
    const handle = await connectCallRoom({ url: "wss://x", token: "t" })
    const ended = vi.fn()
    handle.onDisconnected(ended)
    fake.state.rooms[0]?.emit("disconnected", 2)
    expect(ended).toHaveBeenCalledWith("2")
    ended.mockClear()
    await handle.disconnect()
    expect(ended).not.toHaveBeenCalled()
  })
})
