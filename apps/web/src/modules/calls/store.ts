// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE CALLS STORE, AT SHELL LEVEL (D27, spec C4). The live call (its LiveKit
// room and transcript recorder), the rings this person's devices show, and
// whether the org can call, all held here and not in a thread view: going to
// another thread, tab or app view keeps the call (S29); the call panel and the
// mini call bar (T2.3) only read it.
//
// Ring state comes from the socket: a `call_ring` frame reaches every device
// of the person rung, a `call_ring_cancel` stops it on all of them (answered
// on another device, declined, the caller hung up, expired). `kernel/call/*`
// events tell every participant that transcription went off (S8) or the call
// ended. A `kernel/call/updated` naming another identity of this person that
// joined after this device tells it the server now transcribes that newer
// device (D32): the recorder stops at once with "Transcribing on your other
// device", without waiting for a chunk to be refused.
//
// LiveKit recovering the connection (the signal's ping timed out, or ICE
// failed) puts the call in the `reconnecting` phase until it reconnects (S7):
// the panel and the mini bar say "Reconnecting…" instead of the clock.
//
// Leaving stops the recorder and sends `/leave` with the last seq it gave out
// (finalSeq, S27/D17); a page that closes mid-call sends the same by
// `navigator.sendBeacon`, with the leave token start/join returned (the beacon
// carries no Authorization header).

import { type Accessor, createSignal } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import type { ApiClient } from "~/lib/api-client"
import { apiBase } from "~/lib/env"
import { type CallGuestLink, guestsEmailedAfterCall } from "./calls-api"
import {
  type CallRecorder,
  type CallRecorderDeps,
  createCallRecorder,
  type RecorderStopReason,
} from "./chunk-recorder"
import { clockOffset } from "./clock"
import { callDeviceId } from "./device-id"
import { type CallRoomHandle, type ConnectCallRoom, connectCallRoom } from "./livekit-room"
import { transcriptionOffIn } from "./room-metadata"
import { userIdOfIdentity } from "./room-view"
import { noteScreenShareFailure } from "./screen-share-support"
import type {
  CallEventData,
  CallRingCancelFrame,
  CallRingFrame,
  CallsCapability,
  CallView,
  JoinGrant,
} from "./types"

export type CallPhase = "connecting" | "connected" | "reconnecting" | "leaving"

export interface ActiveCall {
  callId: string
  threadId: string
  identity: string
  phase: CallPhase
  status: CallView["status"]
  startedAt: string | null
  /** Transcription on for this call (off once anyone switched it off, S8). */
  transcription: boolean
  /** This device's recorder: recording, or why it stopped. */
  recorder: "recording" | "idle" | RecorderStopReason
  micEnabled: boolean
  cameraEnabled: boolean
  screenSharing: boolean
  /** Guests who will be emailed the summary and transcript after the call (D66). */
  emailedAfterCall: string[]
}

export interface IncomingRing {
  callId: string
  threadId: string
  callerId: string
  callerName: string
  /** Server epoch ms. */
  expiresAt: number
  inCallId: string | null
}

export interface CallsState {
  capability: CallsCapability | null
  rings: IncomingRing[]
  active: ActiveCall | null
  /** The last action that failed, in words from the server (the UI shows it). */
  error: string | null
}

export interface CallsDeps {
  api: Pick<ApiClient, "get" | "post" | "patch">
  connect?: ConnectCallRoom
  createRecorder?: (deps: CallRecorderDeps) => CallRecorder
  deviceId?: () => string
  now?: () => number
  sendBeacon?: (url: string, body: Blob) => boolean
}

export interface CallsStore {
  state: CallsState
  /** The live call's LiveKit room handle (not reactive data, the room itself). */
  room: Accessor<CallRoomHandle | null>
  /** Milliseconds to add to this device's clock to read the server's. */
  clockOffset: () => number
  deviceId: () => string
  refreshCapability: () => Promise<CallsCapability | null>
  startCall: (threadId: string, ring?: string[]) => Promise<void>
  answer: (callId: string) => Promise<void>
  decline: (callId: string) => Promise<void>
  leave: () => Promise<void>
  end: () => Promise<void>
  ring: (userIds: string[]) => Promise<void>
  switchTranscriptionOff: () => Promise<void>
  setMicrophoneEnabled: (enabled: boolean) => Promise<void>
  setCameraEnabled: (enabled: boolean) => Promise<void>
  setScreenShareEnabled: (enabled: boolean) => Promise<void>
  handleRingFrame: (frame: CallRingFrame) => void
  handleRingCancelFrame: (frame: CallRingCancelFrame) => void
  handleCallEvent: (action: string, data: CallEventData) => void
  /** pagehide: tell the server this device left, with its last seq. */
  sendLeaveBeacon: () => boolean
  dispose: () => void
}

function messageOf(err: unknown): string {
  return err instanceof Error && err.message ? err.message : "The call could not connect"
}

export function createCallsStore(deps: CallsDeps): CallsStore {
  const connect = deps.connect ?? connectCallRoom
  const makeRecorder = deps.createRecorder ?? createCallRecorder
  const now = deps.now ?? Date.now
  const deviceId = deps.deviceId ?? (() => callDeviceId())
  const sendBeacon =
    deps.sendBeacon ??
    ((url: string, body: Blob) =>
      typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function"
        ? navigator.sendBeacon(url, body)
        : false)

  const [state, setState] = createStore<CallsState>({
    capability: null,
    rings: [],
    active: null,
    error: null,
  })
  const [room, setRoom] = createSignal<CallRoomHandle | null>(null)
  let offset = 0
  let recorder: CallRecorder | null = null
  let leaveToken: string | null = null
  /** Server time of this device's join (start/join answered after it, D32 order). */
  let joinedAtServerMs = 0
  let roomCleanup: Array<() => void> = []
  const ringTimers = new Map<string, ReturnType<typeof setTimeout>>()

  const removeRing = (callId: string) => {
    const timer = ringTimers.get(callId)
    if (timer) clearTimeout(timer)
    ringTimers.delete(callId)
    setState("rings", (rings) => rings.filter((r) => r.callId !== callId))
  }

  /** Time a request and keep the clock offset its serverNowMs gives. */
  async function timed<T extends { serverNowMs: number }>(send: () => Promise<T>): Promise<T> {
    const sentAt = now()
    const result = await send()
    offset = clockOffset({ sentAt, receivedAt: now(), serverNowMs: result.serverNowMs })
    return result
  }

  /** Release the room and the recorder locally (no request). */
  async function teardown(): Promise<{ finalSeq: number }> {
    const rec = recorder
    recorder = null
    const result = rec ? await rec.stop() : { finalSeq: -1 }
    for (const off of roomCleanup) off()
    roomCleanup = []
    const handle = room()
    setRoom(null)
    await handle?.disconnect().catch(() => {})
    return result
  }

  async function enter(grant: JoinGrant): Promise<void> {
    leaveToken = grant.leaveToken
    joinedAtServerMs = grant.serverNowMs
    removeRing(grant.call.id)
    setState("active", {
      callId: grant.call.id,
      threadId: grant.call.threadId,
      identity: grant.identity,
      phase: "connecting",
      status: grant.call.status,
      startedAt: grant.call.startedAt,
      transcription: grant.call.transcription,
      recorder: "idle",
      micEnabled: true,
      cameraEnabled: false,
      screenSharing: false,
      emailedAfterCall: [],
    })
    let handle: CallRoomHandle
    try {
      handle = await connect({ url: grant.url, token: grant.token })
    } catch (err) {
      setState("error", messageOf(err))
      await leaveRequest(grant.call.id, -1)
      setState("active", null)
      leaveToken = null
      return
    }
    if (state.active?.callId !== grant.call.id) {
      // Left (or the call ended) while connecting.
      await handle.disconnect().catch(() => {})
      return
    }
    setRoom(handle)
    setState("active", "phase", "connected")
    void readGuests(grant.call.id)
    if (grant.call.transcription) {
      const callId = grant.call.id
      const rec = makeRecorder({
        api: deps.api,
        callId,
        deviceId: deviceId(),
        serverNow: (local) => local + offset,
        onStopped: (reason) => {
          if (state.active?.callId === callId) setState("active", "recorder", reason)
        },
      })
      recorder = rec
      setState("active", "recorder", "recording")
      rec.bind(handle.micTrack())
      roomCleanup.push(handle.onMicTrack((track) => rec.bind(track)))
      // The same switch-off as the call event, over the media connection:
      // it arrives while the app socket is down or missed the frame (S8).
      roomCleanup.push(
        handle.onRoomMetadata((metadata) => {
          if (transcriptionOffIn(metadata)) transcriptionWentOff(callId)
        }),
      )
    }
    roomCleanup.push(
      handle.onConnection((connection) => {
        const phase = state.active?.callId === grant.call.id ? state.active.phase : null
        if (phase !== "connected" && phase !== "reconnecting") return
        setState("active", "phase", connection === "reconnecting" ? "reconnecting" : "connected")
      }),
      handle.onDisconnected(() => {
        if (state.active?.callId === grant.call.id) void leave()
      }),
    )
  }

  async function leaveRequest(callId: string, finalSeq: number) {
    await deps.api
      .post(
        `/calls/${callId}/leave`,
        { deviceId: deviceId(), finalSeq },
        { suppressGlobalError: true },
      )
      .catch((err: unknown) => console.warn("[calls] leave not recorded", err))
  }

  async function leave(): Promise<void> {
    const active = state.active
    if (!active || active.phase === "leaving") return
    setState("active", "phase", "leaving")
    const { finalSeq } = await teardown()
    await leaveRequest(active.callId, finalSeq)
    leaveToken = null
    setState("active", null)
  }

  async function refreshCapability() {
    try {
      const cap = await deps.api.get<CallsCapability>("/calls/capability", {
        suppressGlobalError: true,
      })
      setState("capability", reconcile(cap))
      return cap
    } catch {
      setState("capability", { available: false, reason: "unreachable", transcription: false })
      return null
    }
  }

  async function guarded(run: () => Promise<void>) {
    setState("error", null)
    try {
      await run()
    } catch (err) {
      setState("error", messageOf(err))
    }
  }

  const store: CallsStore = {
    state,
    room,
    clockOffset: () => offset,
    deviceId,
    refreshCapability,
    startCall: (threadId, ring) =>
      guarded(async () => {
        if (state.active?.threadId === threadId) return
        if (state.active) await leave()
        const grant = await timed(() =>
          deps.api.post<JoinGrant>(
            `/threads/${threadId}/calls`,
            ring && ring.length > 0 ? { deviceId: deviceId(), ring } : { deviceId: deviceId() },
            { suppressGlobalError: true },
          ),
        )
        await enter(grant)
      }),
    answer: (callId) =>
      guarded(async () => {
        if (state.active?.callId === callId) return
        // Answering while in another call leaves that one first (CH-CALL-RING).
        if (state.active) await leave()
        removeRing(callId)
        const grant = await timed(() =>
          deps.api.post<JoinGrant>(
            `/calls/${callId}/join`,
            { deviceId: deviceId() },
            { suppressGlobalError: true },
          ),
        )
        await enter(grant)
      }),
    decline: (callId) =>
      guarded(async () => {
        removeRing(callId)
        await deps.api.post(`/calls/${callId}/decline`, {}, { suppressGlobalError: true })
      }),
    leave: () => guarded(leave),
    end: () =>
      guarded(async () => {
        const callId = state.active?.callId
        if (!callId) return
        await leave()
        await deps.api.post(`/calls/${callId}/end`, {}, { suppressGlobalError: true })
      }),
    ring: (userIds) =>
      guarded(async () => {
        const callId = state.active?.callId
        if (!callId || userIds.length === 0) return
        await deps.api.post(`/calls/${callId}/ring`, { userIds }, { suppressGlobalError: true })
      }),
    switchTranscriptionOff: () =>
      guarded(async () => {
        const callId = state.active?.callId
        if (!callId) return
        await deps.api.patch(
          `/calls/${callId}`,
          { transcription: false },
          { suppressGlobalError: true },
        )
        transcriptionWentOff(callId)
      }),
    setMicrophoneEnabled: (enabled) =>
      guarded(async () => {
        await room()?.setMicrophoneEnabled(enabled)
        if (state.active) setState("active", "micEnabled", enabled)
      }),
    setCameraEnabled: (enabled) =>
      guarded(async () => {
        await room()?.setCameraEnabled(enabled)
        if (state.active) setState("active", "cameraEnabled", enabled)
      }),
    setScreenShareEnabled: (enabled) =>
      guarded(async () => {
        try {
          await room()?.setScreenShareEnabled(enabled)
        } catch (err) {
          noteScreenShareFailure(err)
          throw err
        }
        if (state.active) setState("active", "screenSharing", enabled)
      }),
    handleRingFrame: (frame) => {
      if (state.active?.callId === frame.callId) return
      const ring: IncomingRing = {
        callId: frame.callId,
        threadId: frame.threadId,
        callerId: frame.callerId,
        callerName: frame.callerName,
        expiresAt: frame.expiresAt,
        inCallId: frame.inCallId,
      }
      setState(
        "rings",
        produce((rings) => {
          const at = rings.findIndex((r) => r.callId === frame.callId)
          if (at >= 0) rings[at] = ring
          else rings.push(ring)
        }),
      )
      const previous = ringTimers.get(frame.callId)
      if (previous) clearTimeout(previous)
      // The server expires the ring too (and cancels it); this only keeps a
      // device whose socket missed the cancel from ringing on.
      const wait = Math.max(0, frame.expiresAt - (now() + offset))
      ringTimers.set(
        frame.callId,
        setTimeout(() => removeRing(frame.callId), wait),
      )
    },
    handleRingCancelFrame: (frame) => removeRing(frame.callId),
    handleCallEvent: (action, data) => {
      if (!data || typeof data.callId !== "string") return
      const over =
        action === "ended" || ["ended", "missed", "declined", "failed"].includes(data.status)
      if (over) removeRing(data.callId)
      const active = state.active
      if (!active || active.callId !== data.callId) return
      if (over) {
        void leave()
        return
      }
      setState("active", "status", data.status)
      if (data.transcription === false || data.transcriptionOffAt) transcriptionWentOff(data.callId)
      if (data.guestsChanged) void readGuests(data.callId)
      if (joinedOnMyOtherDevice(active.identity, data)) otherDeviceTookOver(data.callId)
    },
    sendLeaveBeacon: () => {
      const active = state.active
      if (!active || !leaveToken) return false
      const body = JSON.stringify({ leaveToken, finalSeq: recorder?.lastSeq() ?? -1 })
      return sendBeacon(`${apiBase()}/call-beacon/leave`, new Blob([body], { type: "text/plain" }))
    },
    dispose: () => {
      for (const timer of ringTimers.values()) clearTimeout(timer)
      ringTimers.clear()
      void teardown()
    },
  }

  /** Who of the call's guests will be emailed the summary and transcript (the panel's notice). */
  async function readGuests(callId: string): Promise<void> {
    try {
      const guests = await deps.api.get<CallGuestLink[]>(`/calls/${callId}/guests`, {
        suppressGlobalError: true,
      })
      if (state.active?.callId === callId) {
        setState("active", "emailedAfterCall", guestsEmailedAfterCall(guests))
      }
    } catch {
      // The notice waits for the next change; the call goes on.
    }
  }

  /** Another identity of this person joined after this device did (D32). */
  function joinedOnMyOtherDevice(identity: string, data: CallEventData): boolean {
    const joined = data.joinedIdentity
    if (typeof joined !== "string" || joined === identity) return false
    if (userIdOfIdentity(joined) !== userIdOfIdentity(identity)) return false
    // An event about a device that joined before this one (delivered late) is
    // not a takeover: this device is the newer one.
    return typeof data.joinedAtMs === "number" && data.joinedAtMs >= joinedAtServerMs
  }

  function otherDeviceTookOver(callId: string) {
    if (state.active?.callId !== callId || !state.active.transcription) return
    const rec = recorder
    if (rec && !rec.stopReason()) void rec.stop("other_device")
    else if (!rec) setState("active", "recorder", "other_device")
  }

  function transcriptionWentOff(callId: string) {
    if (state.active?.callId !== callId) return
    setState("active", "transcription", false)
    const rec = recorder
    if (rec && !rec.stopReason()) void rec.stop("transcription_off")
    else if (!rec) setState("active", "recorder", "transcription_off")
  }

  return store
}

// ---------------------------------------------------------------------------
// The one store of the page, installed by the shell; read by T2.2/T2.3.
// ---------------------------------------------------------------------------

const [current, setCurrent] = createSignal<CallsStore | null>(null)

/** The page's calls store, or null before the shell installed it. */
export const callsStore: Accessor<CallsStore | null> = current

/** The call this device is in (or joining), null when none. */
export const activeCall = (): ActiveCall | null => current()?.state.active ?? null
/** The rings showing on this device, oldest first. */
export const incomingRings = (): IncomingRing[] => current()?.state.rings ?? []
/** Whether the org can call right now (null until read). */
export const callsCapability = (): CallsCapability | null => current()?.state.capability ?? null
/** The live call's room handle, for tiles (T2.3). */
export const callRoom = (): CallRoomHandle | null => current()?.room() ?? null
/** This device is in a call on this thread. */
export const isInCallOnThread = (threadId: string): boolean => activeCall()?.threadId === threadId
/** The store's last failed action in words, or null. */
export const callsError = (): string | null => current()?.state.error ?? null

/** The store for components: throws when the shell has not installed it. */
export function useCalls(): CallsStore {
  const store = current()
  if (!store) throw new Error("useCalls: the calls store is not installed (installCalls in Shell)")
  return store
}

/**
 * Install the page's calls store (Shell, once): reads the capability, closes
 * the call by beacon on pagehide. Returns the cleanup.
 */
export function installCalls(deps: CallsDeps): () => void {
  current()?.dispose()
  const store = createCallsStore(deps)
  setCurrent(store)
  void store.refreshCapability()
  const onPageHide = () => {
    store.sendLeaveBeacon()
  }
  globalThis.addEventListener?.("pagehide", onPageHide)
  return () => {
    globalThis.removeEventListener?.("pagehide", onPageHide)
    store.dispose()
    if (current() === store) setCurrent(null)
  }
}

/** Socket frames, wired in Shell beside the other connection frames. */
export function forwardCallRingFrame(msg: unknown): void {
  const frame = msg as CallRingFrame
  if (frame?.type !== "call_ring" || typeof frame.callId !== "string") return
  current()?.handleRingFrame(frame)
}

export function forwardCallRingCancelFrame(msg: unknown): void {
  const frame = msg as CallRingCancelFrame
  if (frame?.type !== "call_ring_cancel" || typeof frame.callId !== "string") return
  current()?.handleRingCancelFrame(frame)
}

/** `kernel:call` entity events (registered in bootstrap). */
export function forwardCallEvent(action: string, data: unknown): void {
  current()?.handleCallEvent(action, data as CallEventData)
}
