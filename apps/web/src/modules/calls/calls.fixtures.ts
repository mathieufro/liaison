// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Test fixtures for the call surfaces (T2.2, T2.3): the real shell-level
// calls store, installed with the API, the LiveKit room and the recorder faked
// at the boundary, and a LiveKit-shaped fake room the panel can read tiles
// from. Test-only: imported by *.test.tsx files.

import { vi } from "vitest"
import type { CallRecorder, CallRecorderDeps, RecorderStopReason } from "./chunk-recorder"
import type { CallRoomHandle } from "./livekit-room"
import type { ParticipantLike, RoomLike } from "./room-view"
import { installCalls } from "./store"
import type { CallsCapability, CallView, JoinGrant } from "./types"

export function callView(over: Partial<CallView> = {}): CallView {
  return {
    id: "call-1",
    threadId: "t-1",
    status: "active",
    startedBy: "me",
    startedAt: new Date(Date.now() - 65_000).toISOString(),
    endedAt: null,
    transcription: true,
    transcriptionOffAt: null,
    ...over,
  }
}

export function joinGrant(over: Partial<CallView> = {}): JoinGrant {
  return {
    call: callView(over),
    token: "lk-token",
    url: "wss://rtc.example",
    identity: "me:dev-A",
    serverNowMs: Date.now(),
    leaveToken: "leave-token-123",
  }
}

type Listener = (...args: unknown[]) => void

/** A LiveKit-shaped room: participants, publications, events. */
export function fakeLiveRoom() {
  const listeners = new Map<string, Set<Listener>>()
  const participant = (identity: string, over: Partial<ParticipantLike> = {}) => {
    const pubs = new Map<string, { track?: unknown; isMuted?: boolean }>()
    const p: ParticipantLike & {
      pubs: typeof pubs
      trackPublications: Map<string, { track?: unknown }>
    } = {
      identity,
      name: "",
      isSpeaking: false,
      connectionQuality: "excellent",
      isMicrophoneEnabled: true,
      getTrackPublication: (source) => pubs.get(String(source)),
      pubs,
      trackPublications: pubs,
      ...over,
    }
    return p
  }
  const local = participant("me:dev-A")
  const remote = new Map<string, ReturnType<typeof participant>>()
  const room: RoomLike & {
    trackPublications?: never
    canPlaybackAudio: boolean
    startAudio: () => Promise<void>
  } = {
    localParticipant: local,
    remoteParticipants: remote as unknown as Map<string, ParticipantLike>,
    canPlaybackAudio: true,
    startAudio: vi.fn(async () => {}),
    on: (event, l) => {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)?.add(l)
      return room
    },
    off: (event, l) => {
      listeners.get(event)?.delete(l)
      return room
    },
  }
  const emit = (event: string, ...args: unknown[]) => {
    for (const l of [...(listeners.get(event) ?? [])]) l(...args)
  }
  const addRemote = (identity: string, over: Partial<ParticipantLike> = {}) => {
    const p = participant(identity, over)
    remote.set(identity, p)
    emit("participantConnected", p)
    return p
  }
  return {
    room,
    local,
    addRemote,
    emit,
    listenerCount: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
  }
}

export function fakeVideoTrack() {
  return {
    attach: vi.fn((el: HTMLMediaElement) => el),
    detach: vi.fn((el: HTMLMediaElement) => el),
  }
}

/** A CallRoomHandle around a fake room (or none). */
export function fakeHandle(room: RoomLike | null = null) {
  let endListener: ((reason: string | null) => void) | null = null
  const handle: CallRoomHandle = {
    room: room as unknown as CallRoomHandle["room"],
    micTrack: () => ({ id: "mic-1" }) as MediaStreamTrack,
    onMicTrack: () => () => {},
    // The fake room's LiveKit events, as livekit-room.ts maps them.
    onConnection: (l) => {
      if (!room) return () => {}
      const down = () => l("reconnecting")
      const up = () => l("connected")
      room.on("signalReconnecting", down)
      room.on("reconnecting", down)
      room.on("reconnected", up)
      return () => {
        room.off("signalReconnecting", down)
        room.off("reconnecting", down)
        room.off("reconnected", up)
      }
    },
    onRoomMetadata: () => () => {},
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
  return { handle, dropFromServer: () => endListener?.("SERVER_SHUTDOWN") }
}

export interface CallsHarness {
  api: {
    get: ReturnType<typeof vi.fn>
    post: ReturnType<typeof vi.fn>
    patch: ReturnType<typeof vi.fn>
  }
  handle: CallRoomHandle
  /** Stop the recorder as the server would (409 other device, D32). */
  stopRecorder: (reason: RecorderStopReason) => void
  /** Let a held connect go through. */
  releaseConnect: () => void
  dispose: () => void
}

export function installTestCalls(
  opts: {
    capability?: CallsCapability
    room?: RoomLike | null
    holdConnect?: boolean
    startStatus?: CallView["status"]
  } = {},
): CallsHarness {
  const capability = opts.capability ?? { available: true, reason: null, transcription: true }
  const { handle } = fakeHandle(opts.room ?? null)
  let release: () => void = () => {}
  const held = opts.holdConnect
    ? new Promise<void>((resolve) => {
        release = resolve
      })
    : Promise.resolve()
  let recorderDeps: CallRecorderDeps | null = null
  const api = {
    get: vi.fn(async (path: string) => (path === "/calls/capability" ? capability : {})),
    post: vi.fn(async (path: string) => {
      const started = /^\/threads\/([^/]+)\/calls$/.exec(path)
      if (started) {
        return joinGrant({ threadId: started[1], status: opts.startStatus ?? "active" })
      }
      const joined = /^\/calls\/([^/]+)\/join$/.exec(path)
      if (joined) return joinGrant({ id: joined[1], threadId: "t-1", status: "active" })
      return {}
    }),
    patch: vi.fn(async () => callView({ transcription: false })),
  }
  const createRecorder = (deps: CallRecorderDeps): CallRecorder => {
    recorderDeps = deps
    let reason: RecorderStopReason | null = null
    return {
      bind: vi.fn(),
      stop: vi.fn(async (r: RecorderStopReason = "left") => {
        reason ??= r
        deps.onStopped?.(r)
        return { finalSeq: 1 }
      }),
      lastSeq: () => 1,
      stopReason: () => reason,
      idle: async () => {},
    }
  }
  const dispose = installCalls({
    api: api as never,
    connect: async () => {
      await held
      return handle
    },
    createRecorder,
    deviceId: () => "dev-A",
    sendBeacon: () => true,
  })
  return {
    api,
    handle,
    stopRecorder: (reason) => recorderDeps?.onStopped?.(reason),
    releaseConnect: () => release(),
    dispose,
  }
}

/** Let queued promises settle. */
export async function flush(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}
