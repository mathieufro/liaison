// SPDX-License-Identifier: FSL-1.1-ALv2
//
// When the finaliser may stop waiting for chunks (spec S11, S27, D17, D32).
// Found on the walk box (P2 T2.7): a user on two devices is transcribed from
// the device they joined on last, so the older device's chunks all get 409;
// its final seq can never be met, and waiting for it held the call card and
// summary until the 2-min cap (160 s instead of < 60 s).
import { describe, expect, it } from "bun:test"
import { chunksSettled } from "~/modules/calls/finalise"
import type { TranscriptChunk } from "~/modules/calls/transcript"

const at = (s: number) => new Date(Date.UTC(2026, 10, 29, 18, 0, s))
const member = (userId: string, device: string, joinedS: number, finalSeq: number | null) => ({
  identity: `${userId}:${device}`,
  userId,
  clientActionId: null,
  joinedAt: at(joinedS),
  finalSeq,
})
const chunk = (
  participantKey: string,
  seq: number,
  status: TranscriptChunk["status"] = "done",
): TranscriptChunk => ({
  participantKey,
  seq,
  capturedAtMs: 0,
  durationMs: 30_000,
  status,
  text: "words",
})

describe("chunksSettled", () => {
  it("waits for every identity's chunks up to its final seq", () => {
    const parts = [member("u1", "a", 0, 1), member("u2", "b", 1, 0)]
    expect(chunksSettled(parts, [chunk("u1:a", 0), chunk("u2:b", 0)])).toBe(false)
    expect(chunksSettled(parts, [chunk("u1:a", 0), chunk("u1:a", 1), chunk("u2:b", 0)])).toBe(true)
  })

  it("waits while a chunk is still pending or a final seq is unknown", () => {
    expect(chunksSettled([member("u1", "a", 0, 0)], [chunk("u1:a", 0, "pending")])).toBe(false)
    expect(chunksSettled([member("u1", "a", 0, null)], [])).toBe(false)
  })

  it("does not wait for a member's older device, whose chunks are refused once a newer one joined (D32)", () => {
    // tobias joined on device a, then on device b; a's chunk 0 got 409, its leave said finalSeq 0
    const parts = [
      member("tobias", "a", 0, 0),
      member("tobias", "b", 20, -1),
      member("amina", "c", 5, 0),
    ]
    expect(chunksSettled(parts, [chunk("amina:c", 0)])).toBe(true)
  })

  it("still waits for the newest device of a member", () => {
    const parts = [member("tobias", "a", 0, -1), member("tobias", "b", 20, 0)]
    expect(chunksSettled(parts, [])).toBe(false)
    expect(chunksSettled(parts, [chunk("tobias:b", 0)])).toBe(true)
  })

  it("ignores a participant that never joined", () => {
    const parts = [member("u1", "a", 0, 0), { ...member("u2", "b", 0, null), joinedAt: null }]
    expect(chunksSettled(parts, [chunk("u1:a", 0)])).toBe(true)
  })
})

describe("kickFinalise", () => {
  it("a kick is its own job, run at once, and never starts a re-arm chain of its own", async () => {
    const { kickFinalise, defaultFinaliseDeps } = await import("~/modules/calls/finalise")
    const queued: Array<{ job: unknown; delayMs: number; key?: string }> = []
    await kickFinalise({ orgId: "o", callId: "c" }, "u1:a:3", {
      ...defaultFinaliseDeps,
      enqueueFinalise: async (job, delayMs, key) => {
        queued.push({ job, delayMs, ...(key ? { key } : {}) })
      },
    })
    expect(queued).toEqual([
      { job: { orgId: "o", callId: "c", kick: true }, delayMs: 0, key: "u1:a:3" },
    ])
  })
})
