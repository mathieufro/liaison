// SPDX-License-Identifier: FSL-1.1-ALv2
//
// After a call has ended (S11): a chunk that settles runs the finaliser at
// once (it may be the one the finaliser waits on) instead of leaving the card
// to the finaliser's next 10 s look, and a chunk's transcription carries the
// backup that asks whether the call has ended. During the call a settled
// chunk kicks nothing.
import { describe, expect, it } from "bun:test"
import {
  afterChunkSettled,
  type ChunkDeps,
  type ChunkJob,
  capturedAfterLeaving,
  chunkBackup,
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

describe("chunkBackup", () => {
  it("waits the configured time and asks whether this chunk's call has ended", async () => {
    const { d, asked } = deps(true)
    const b = chunkBackup(job, d)
    expect(b.afterMs).toBe(15_000)
    expect(await b.eligible()).toBe(true)
    expect(asked).toEqual([job.callId])
  })

  it("the default waits 15 s", () => {
    expect(defaultChunkDeps.backupAfterMs).toBe(15_000)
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
