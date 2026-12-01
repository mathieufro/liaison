// SPDX-License-Identifier: FSL-1.1-ALv2
//
// After a call has ended (S11): a chunk that settles runs the finaliser at
// once (it may be the one the finaliser waits on) instead of leaving the card
// to the finaliser's next 10 s look. During the call a settled chunk kicks
// nothing. Every chunk's transcription, live or ended, carries its upstream
// timeout and its one backup (D63).
import { describe, expect, it } from "bun:test"
import {
  afterChunkSettled,
  type ChunkDeps,
  type ChunkJob,
  capturedAfterLeaving,
  chunkRequestPolicy,
  defaultChunkDeps,
  LEAVE_SLACK_MS,
} from "~/modules/calls/chunks"

const job: ChunkJob = {
  orgId: "00000000-0000-4000-8000-0000000c1101",
  callId: "00000000-0000-4000-8000-0000000c1102",
  participantKey: "u1:a",
  seq: 7,
}

function deps(ended: boolean | Error, kick?: () => Promise<void>) {
  const kicks: string[] = []
  const asked: string[] = []
  const d: ChunkDeps = {
    ...defaultChunkDeps,
    callEnded: async (_orgId, callId) => {
      asked.push(callId)
      if (ended instanceof Error) throw ended
      return ended
    },
    kickFinalise: async (_orgId, callId, key) => {
      kicks.push(`${callId}/${key}`)
      await kick?.()
    },
    backupAfterMs: 15_000,
    upstreamTimeoutMs: 20_000,
  }
  return { d, kicks, asked }
}

describe("afterChunkSettled", () => {
  it("an ended call's settled chunk runs the finaliser now, one job per chunk", async () => {
    const { d, kicks } = deps(true)
    await afterChunkSettled(job, d)
    expect(kicks).toEqual([`${job.callId}/u1:a:7`])
  })

  it("a live call's settled chunk kicks nothing", async () => {
    const { d, kicks, asked } = deps(false)
    await afterChunkSettled(job, d)
    expect(asked).toEqual([job.callId])
    expect(kicks).toEqual([])
  })

  it("a failing read or kick only logs: the finaliser's own look is the backstop", async () => {
    await afterChunkSettled(job, deps(new Error("db down")).d)
    await afterChunkSettled(
      job,
      deps(true, async () => {
        throw new Error("redis down")
      }).d,
    )
  })
})

describe("chunkRequestPolicy", () => {
  it("a live call's chunk gets the upstream timeout and one backup too, without asking about the call", async () => {
    const { d, asked } = deps(false)
    expect(chunkRequestPolicy(d)).toEqual({
      upstreamTimeoutMs: 20_000,
      backup: { afterMs: 15_000 },
    })
    expect(asked).toEqual([])
  })

  it("0 turns the backup off; the timeout stays", () => {
    const { d } = deps(false)
    expect(chunkRequestPolicy({ ...d, backupAfterMs: 0 })).toEqual({ upstreamTimeoutMs: 20_000 })
  })

  it("the defaults: backup after 15 s, each request cut off at 20 s", () => {
    expect(defaultChunkDeps.backupAfterMs).toBe(15_000)
    expect(defaultChunkDeps.upstreamTimeoutMs).toBe(20_000)
  })
})

describe("capturedAfterLeaving", () => {
  // Found on the walk box (S11, 30-min call): the media server reports a
  // leave in whole seconds, so left_at can sit up to a second before the
  // real leave; a final chunk started in that second was refused (409) and
  // the finaliser waited for it until its 2-minute cap.
  const left = new Date("2026-11-30T18:54:38.000Z")
  it("a chunk started within the leave's second-precision slack is in", () => {
    expect(capturedAfterLeaving(left.getTime() + 900, left)).toBe(false)
    expect(capturedAfterLeaving(left.getTime() - 1, left)).toBe(false)
  })
  it("a chunk started clearly after the leave is out", () => {
    expect(capturedAfterLeaving(left.getTime() + LEAVE_SLACK_MS, left)).toBe(true)
    expect(capturedAfterLeaving(left.getTime() + 60_000, left)).toBe(true)
  })
})
