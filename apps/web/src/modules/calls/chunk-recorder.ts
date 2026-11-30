// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE CALL'S TRANSCRIPT RECORDER (spec C4, S9, S27, S28/D32). Each device
// records only its own published microphone, in CALL_SEGMENT_MS pieces cut by
// the dictation recorder (a fresh MediaRecorder per piece, the next one
// starting SEGMENT_OVERLAP_MS before the previous stops, so a word at the cut
// is whole in one of them; the server drops the words heard twice). Each piece
// is judged by the dictation speech gate before it costs an upload or a
// transcription: silence is never sent and takes no seq.
//
// Pieces go up one at a time, in order, to POST /api/calls/:id/chunks with
// x-call-device / x-call-seq / x-call-captured-at (SERVER clock, from the
// offset the store measured) / x-call-duration-ms and x-call-final on the
// last. A failed upload is tried three times in all and then dropped (the
// transcript says "[inaudible]" for it). A 409 that says another device of
// this person is transcribing (D32), or that transcription is off, stops the
// recorder for good; a 403 (removed) as well. A chunk refused for its own
// sake (outside the window, malformed) is dropped and recording goes on.
//
// The recorder follows the mic track: LiveKit restarts the track on a device
// switch and republishes it after a reconnect, and `bind` closes the old
// piece (it is uploaded) and records the new track.

import type { RequestInitLike } from "~/lib/api-client"
import { ApiError } from "~/lib/api-error"
import {
  type LiveSegment,
  levelMeter,
  pickAudioMimeType,
  recordSegments,
  type SegmentRecorder,
} from "~/modules/assist/dictation-recorder"
import { ambientOf, heardSpeech } from "~/modules/assist/dictation-speech"

/** One transcript piece of a call (the server accepts up to 45 s). */
export const CALL_SEGMENT_MS = 30_000
/** Tries per chunk: one send and two retries, then the chunk is dropped. */
export const CHUNK_RETRY_DELAYS_MS: readonly number[] = [1_000, 4_000]
/** Level readings kept to estimate the room (about five minutes). */
const AMBIENT_HISTORY_FRAMES = 6_000

/** Why the recorder stopped for good (null while it may still record). */
export type RecorderStopReason =
  | "left"
  | "other_device"
  | "transcription_off"
  | "removed"
  | "unsupported"

export interface CallRecorderDeps {
  /** The session API client (only `post`; the answer is not read). */
  api: { post: (path: string, body: unknown, init: RequestInitLike) => Promise<unknown> }
  callId: string
  deviceId: string
  /** This device's clock (Date.now) to the server's (store clock offset). */
  serverNow: (localMs: number) => number
  onStopped?: (reason: RecorderStopReason) => void
  retryDelaysMs?: readonly number[]
  segmentMs?: number
  /** The stream a track records from (a test passes a stand-in). */
  streamOf?: (track: MediaStreamTrack) => MediaStream
}

export interface CallRecorder {
  /** Record this mic track (null: the mic is gone; wait for the next). Same track: no-op. */
  bind: (track: MediaStreamTrack | null) => void
  /**
   * Close the open piece (uploaded as the final chunk) and stop recording.
   * Answers the last seq given out, -1 when none: `/leave` carries it.
   */
  stop: (reason?: RecorderStopReason) => Promise<{ finalSeq: number }>
  /** The last seq given out so far (-1: none), for the closing beacon. */
  lastSeq: () => number
  stopReason: () => RecorderStopReason | null
  /** Resolves when every queued upload has settled (tests, leave). */
  idle: () => Promise<void>
}

interface Pending {
  seq: number
  segment: LiveSegment
  final: boolean
}

const defaultStreamOf = (track: MediaStreamTrack) => new MediaStream([track])

/** The 409 codes after which this device must not send another chunk. */
function stopReasonOf(err: unknown): RecorderStopReason | null {
  if (!(err instanceof ApiError)) return null
  if (err.status === 409 && err.code === "transcribing_on_other_device") return "other_device"
  if (err.status === 409 && err.code === "transcription_off") return "transcription_off"
  if (err.status === 403 || err.status === 404) return "removed"
  return null
}

/** Worth sending again: the network, a rate limit or a server fault. */
function retryable(err: unknown): boolean {
  if (err instanceof ApiError) return err.retryable
  return !(err instanceof DOMException && err.name === "AbortError")
}

export function createCallRecorder(deps: CallRecorderDeps): CallRecorder {
  const retryDelays = deps.retryDelaysMs ?? CHUNK_RETRY_DELAYS_MS
  const streamOf = deps.streamOf ?? defaultStreamOf
  const mimeType = pickAudioMimeType()

  let stopped: RecorderStopReason | null = null
  let nextSeq = 0
  let boundTrack: MediaStreamTrack | null = null
  let segments: SegmentRecorder | null = null
  let meter: ReturnType<typeof levelMeter> = null
  /** Recent level readings, for the room's ambient level across pieces. */
  const history: number[] = []

  const queue: Pending[] = []
  let inFlight: Pending | null = null
  let draining: Promise<void> | null = null
  /** While stopping: the last pieces, held so the very last can carry x-call-final. */
  let holding: Pending[] | null = null

  const finish = (reason: RecorderStopReason) => {
    if (stopped) return
    stopped = reason
    deps.onStopped?.(reason)
  }

  /** Stop for good on the server's word: nothing open is sent, nothing queued either. */
  const halt = (reason: RecorderStopReason) => {
    queue.length = 0
    const open = segments
    segments = null
    open?.cancel()
    meter?.stop()
    meter = null
    finish(reason)
  }

  const onSegment = (segment: LiveSegment) => {
    if (stopped && stopped !== "left" && stopped !== "transcription_off") return
    if (segment.levels.length > 0) {
      history.push(...segment.levels)
      if (history.length > AMBIENT_HISTORY_FRAMES) {
        history.splice(0, history.length - AMBIENT_HISTORY_FRAMES)
      }
      const ambient = ambientOf(history)
      if (ambient !== null && !heardSpeech(segment.levels, ambient)) return
    }
    const item: Pending = { seq: nextSeq++, segment, final: false }
    if (holding) holding.push(item)
    else enqueue(item)
  }

  const enqueue = (...items: Pending[]) => {
    queue.push(...items)
    if (!draining) {
      draining = drain().finally(() => {
        draining = null
      })
    }
  }

  async function send(item: Pending): Promise<void> {
    const { segment } = item
    const headers: Record<string, string> = {
      "x-call-device": deps.deviceId,
      "x-call-seq": String(item.seq),
      "x-call-captured-at": String(Math.round(deps.serverNow(segment.startedAt))),
      "x-call-duration-ms": String(Math.max(1, segment.endedAt - segment.startedAt)),
    }
    if (item.final) headers["x-call-final"] = "1"
    for (let attempt = 0; ; attempt++) {
      try {
        await deps.api.post(`/calls/${deps.callId}/chunks`, segment.audio, {
          headers,
          suppressGlobalError: true,
        })
        return
      } catch (err) {
        const reason = stopReasonOf(err)
        if (reason) {
          halt(reason)
          return
        }
        if (!retryable(err) || attempt >= retryDelays.length) {
          console.warn("[calls] transcript chunk dropped", { seq: item.seq, err })
          return
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]))
        if (stopped && stopped !== "left" && stopped !== "transcription_off") return
      }
    }
  }

  async function drain(): Promise<void> {
    for (let item = queue.shift(); item; item = queue.shift()) {
      inFlight = item
      await send(item)
      inFlight = null
    }
  }

  const closeOpen = async () => {
    const open = segments
    segments = null
    const openMeter = meter
    meter = null
    // The recorder hands its last piece over before `stop` resolves.
    await open?.stop()
    openMeter?.stop()
  }

  const bind = (track: MediaStreamTrack | null) => {
    if (stopped) return
    if (track === boundTrack || (track && boundTrack && track.id === boundTrack.id)) return
    boundTrack = track
    void closeOpen()
    if (!track) return
    if (!mimeType) {
      finish("unsupported")
      return
    }
    const stream = streamOf(track)
    meter = levelMeter(stream)
    const readLevel = meter ? meter.rms : undefined
    segments = recordSegments(
      stream,
      mimeType,
      deps.segmentMs ?? CALL_SEGMENT_MS,
      readLevel,
      onSegment,
    )
  }

  const stop = async (reason: RecorderStopReason = "left") => {
    if (!stopped) {
      // The pieces still open are held until all are closed, so the very last
      // one goes as the device's final chunk. When none was open, one already
      // queued takes the flag; one on its way goes without it (/leave
      // carries finalSeq either way).
      holding = []
      await closeOpen()
      boundTrack = null
      const held = holding
      holding = null
      const last = held.at(-1) ?? queue.at(-1)
      if (last && last !== inFlight) last.final = true
      finish(reason)
      if (held.length > 0) enqueue(...held)
    }
    return { finalSeq: nextSeq - 1 }
  }

  return {
    bind,
    stop,
    lastSeq: () => nextSeq - 1,
    stopReason: () => stopped,
    idle: async () => {
      while (draining) await draining
    },
  }
}
