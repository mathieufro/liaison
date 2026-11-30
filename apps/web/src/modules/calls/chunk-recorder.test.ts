// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The call's transcript recorder (spec C4, S9, S27, S28/D32): 30 s segments of
// the published mic with the dictation overlap, uploaded in order with the
// x-call-* headers, retried three times, stopped by a 409 or by transcription
// switched off, and re-bound when the mic track changes. MediaRecorder,
// AudioContext and the API are faked at the boundary.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "~/lib/api-error"
import {
  FakeMediaRecorder,
  installAudioContext,
  installMic,
  removeMic,
} from "~/modules/assist/dictation-fakes"
import { SEGMENT_OVERLAP_MS } from "~/modules/assist/dictation-recorder"
import { CALL_SEGMENT_MS, type CallRecorderDeps, createCallRecorder } from "./chunk-recorder"

interface Sent {
  path: string
  body: unknown
  headers: Record<string, string>
}

function fakeApi(answer?: (sent: Sent, attempt: number) => Promise<unknown>) {
  const sent: Sent[] = []
  const attempts = new Map<string, number>()
  const post = vi.fn(
    async (path: string, body?: unknown, init?: { headers?: Record<string, string> }) => {
      const entry = { path, body, headers: init?.headers ?? {} }
      sent.push(entry)
      const key = entry.headers["x-call-seq"] ?? ""
      const n = (attempts.get(key) ?? 0) + 1
      attempts.set(key, n)
      return answer ? answer(entry, n) : { stored: true }
    },
  )
  return { post, sent }
}

const track = (id = "mic-1") => ({ id, kind: "audio" }) as MediaStreamTrack

function recorder(api: ReturnType<typeof fakeApi>, extra: Partial<CallRecorderDeps> = {}) {
  return createCallRecorder({
    api,
    callId: "call-1",
    deviceId: "dev-A",
    // Server clock 5 s ahead of this one.
    serverNow: (local) => local + 5_000,
    retryDelaysMs: [100, 200],
    streamOf: (t) => ({ id: `stream-${t.id}` }) as MediaStream,
    ...extra,
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  installMic()
})

afterEach(() => {
  vi.useRealTimers()
  removeMic()
})

describe("call chunk recorder", () => {
  it("cuts 30 s segments that overlap by a second and uploads each with its headers", async () => {
    expect(CALL_SEGMENT_MS).toBe(30_000)
    const api = fakeApi()
    const rec = recorder(api)
    rec.bind(track())
    await vi.advanceTimersByTimeAsync(CALL_SEGMENT_MS)
    // The next recorder runs before the first one stops.
    expect(FakeMediaRecorder.instances).toHaveLength(2)
    expect(FakeMediaRecorder.instances[0]?.state).toBe("recording")
    await vi.advanceTimersByTimeAsync(SEGMENT_OVERLAP_MS)
    expect(FakeMediaRecorder.instances[0]?.state).toBe("inactive")
    await rec.idle()
    expect(api.sent).toHaveLength(1)
    const first = api.sent[0] as Sent
    expect(first.path).toBe("/calls/call-1/chunks")
    expect(first.body).toBeInstanceOf(Blob)
    expect(first.headers).toEqual({
      "x-call-device": "dev-A",
      "x-call-seq": "0",
      "x-call-captured-at": String(1_000_000 + 5_000),
      "x-call-duration-ms": String(CALL_SEGMENT_MS + SEGMENT_OVERLAP_MS),
    })
    await vi.advanceTimersByTimeAsync(CALL_SEGMENT_MS)
    await rec.idle()
    expect(api.sent.map((s) => s.headers["x-call-seq"])).toEqual(["0", "1"])
    expect(api.sent[1]?.headers["x-call-captured-at"]).toBe(
      String(1_000_000 + CALL_SEGMENT_MS + 5_000),
    )
  })

  it("on stop flushes the open segment as the final chunk and answers finalSeq", async () => {
    const api = fakeApi()
    const rec = recorder(api)
    rec.bind(track())
    await vi.advanceTimersByTimeAsync(CALL_SEGMENT_MS + SEGMENT_OVERLAP_MS)
    await rec.idle()
    await vi.advanceTimersByTimeAsync(10_000)
    const result = rec.stop()
    await vi.advanceTimersByTimeAsync(0)
    expect(await result).toEqual({ finalSeq: 1 })
    await rec.idle()
    expect(api.sent).toHaveLength(2)
    expect(api.sent[1]?.headers["x-call-final"]).toBe("1")
    // The second piece started at 30 s (the overlap), stopped at 41 s.
    expect(api.sent[1]?.headers["x-call-duration-ms"]).toBe("11000")
    expect(api.sent[0]?.headers["x-call-final"]).toBeUndefined()
  })

  it("answers finalSeq -1 when nothing was sent", async () => {
    const api = fakeApi()
    const rec = recorder(api)
    expect(await rec.stop()).toEqual({ finalSeq: -1 })
    expect(api.sent).toHaveLength(0)
  })

  it("retries a failed upload three times in all, then drops it and goes on", async () => {
    const api = fakeApi(async (sent) => {
      if (sent.headers["x-call-seq"] === "0") throw new ApiError("down", 503)
      return { stored: true }
    })
    const rec = recorder(api)
    rec.bind(track())
    await vi.advanceTimersByTimeAsync(CALL_SEGMENT_MS + SEGMENT_OVERLAP_MS)
    await vi.advanceTimersByTimeAsync(1_000)
    await rec.idle()
    expect(api.sent.filter((s) => s.headers["x-call-seq"] === "0")).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(CALL_SEGMENT_MS)
    await rec.idle()
    expect(api.sent.at(-1)?.headers["x-call-seq"]).toBe("1")
    expect(rec.stopReason()).toBeNull()
  })

  it("a network failure that clears on the second try sends the chunk once more only", async () => {
    const api = fakeApi(async (_sent, attempt) => {
      if (attempt === 1) throw new TypeError("Failed to fetch")
      return { stored: true }
    })
    const rec = recorder(api)
    rec.bind(track())
    await vi.advanceTimersByTimeAsync(CALL_SEGMENT_MS + SEGMENT_OVERLAP_MS + 500)
    await rec.idle()
    expect(api.sent).toHaveLength(2)
  })

  it("stops on 409 'transcribing on your other device' (D32) and sends nothing more", async () => {
    const onStopped = vi.fn()
    const api = fakeApi(async () => {
      throw new ApiError("Transcribing on your other device", 409, "transcribing_on_other_device")
    })
    const rec = recorder(api, { onStopped })
    rec.bind(track())
    await vi.advanceTimersByTimeAsync(CALL_SEGMENT_MS + SEGMENT_OVERLAP_MS)
    await rec.idle()
    expect(api.sent).toHaveLength(1)
    expect(onStopped).toHaveBeenCalledWith("other_device")
    expect(rec.stopReason()).toBe("other_device")
    expect(FakeMediaRecorder.instances.every((r) => r.state === "inactive")).toBe(true)
    await vi.advanceTimersByTimeAsync(CALL_SEGMENT_MS * 3)
    await rec.idle()
    expect(api.sent).toHaveLength(1)
  })

  it("stops when the server says transcription is off", async () => {
    const onStopped = vi.fn()
    const api = fakeApi(async () => {
      throw new ApiError("off", 409, "transcription_off")
    })
    const rec = recorder(api, { onStopped })
    rec.bind(track())
    await vi.advanceTimersByTimeAsync(CALL_SEGMENT_MS + SEGMENT_OVERLAP_MS)
    await rec.idle()
    expect(onStopped).toHaveBeenCalledWith("transcription_off")
    expect(FakeMediaRecorder.instances.every((r) => r.state === "inactive")).toBe(true)
  })

  it("a chunk refused as outside the window is dropped, recording goes on", async () => {
    const api = fakeApi(async (sent) => {
      if (sent.headers["x-call-seq"] === "0") throw new ApiError("late", 409, "outside_window")
      return { stored: true }
    })
    const rec = recorder(api)
    rec.bind(track())
    await vi.advanceTimersByTimeAsync(2 * CALL_SEGMENT_MS + SEGMENT_OVERLAP_MS)
    await rec.idle()
    expect(api.sent.map((s) => s.headers["x-call-seq"])).toEqual(["0", "1"])
    expect(rec.stopReason()).toBeNull()
  })

  it("re-binds to a restarted mic track: the old recorder closes its segment, a new one records", async () => {
    const api = fakeApi()
    const rec = recorder(api)
    rec.bind(track("mic-1"))
    await vi.advanceTimersByTimeAsync(12_000)
    rec.bind(track("mic-1")) // same track: nothing happens
    expect(FakeMediaRecorder.instances).toHaveLength(1)
    rec.bind(track("mic-2"))
    await vi.advanceTimersByTimeAsync(0)
    expect(FakeMediaRecorder.instances).toHaveLength(2)
    expect(FakeMediaRecorder.instances[0]?.state).toBe("inactive")
    expect(FakeMediaRecorder.instances[1]?.state).toBe("recording")
    expect(FakeMediaRecorder.instances[1]?.stream).toEqual({ id: "stream-mic-2" })
    await rec.idle()
    expect(api.sent).toHaveLength(1)
    expect(api.sent[0]?.headers["x-call-duration-ms"]).toBe("12000")
    await vi.advanceTimersByTimeAsync(CALL_SEGMENT_MS + SEGMENT_OVERLAP_MS)
    await rec.idle()
    expect(api.sent.map((s) => s.headers["x-call-seq"])).toEqual(["0", "1"])
  })

  it("unbinding (mic unpublished) closes the segment and waits for the next track", async () => {
    const api = fakeApi()
    const rec = recorder(api)
    rec.bind(track("mic-1"))
    await vi.advanceTimersByTimeAsync(5_000)
    rec.bind(null)
    await vi.advanceTimersByTimeAsync(0)
    await rec.idle()
    expect(api.sent).toHaveLength(1)
    expect(FakeMediaRecorder.instances.every((r) => r.state === "inactive")).toBe(true)
  })

  it("a segment with no speech is not uploaded and takes no seq", async () => {
    // Silence (128) for the first 31 s, then a voice well above the room.
    let t = 0
    installAudioContext(() => (t <= 31_000 ? 129 : 200))
    const api = fakeApi()
    const rec = recorder(api, { streamOf: () => ({}) as MediaStream })
    rec.bind(track())
    for (let i = 0; i < 62; i++) {
      t += 1_000
      await vi.advanceTimersByTimeAsync(1_000)
    }
    await rec.idle()
    expect(api.sent).toHaveLength(1)
    expect(api.sent[0]?.headers["x-call-seq"]).toBe("0")
    expect(api.sent[0]?.headers["x-call-captured-at"]).toBe(
      String(1_000_000 + CALL_SEGMENT_MS + 5_000),
    )
  })

  it("stop(reason) for transcription switched off ends recording and reports it", async () => {
    const onStopped = vi.fn()
    const api = fakeApi()
    const rec = recorder(api, { onStopped })
    rec.bind(track())
    await vi.advanceTimersByTimeAsync(3_000)
    await rec.stop("transcription_off")
    await rec.idle()
    expect(onStopped).toHaveBeenCalledWith("transcription_off")
    rec.bind(track("mic-9"))
    expect(FakeMediaRecorder.instances).toHaveLength(1)
  })
})
