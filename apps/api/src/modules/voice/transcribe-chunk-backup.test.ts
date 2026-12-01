// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A call chunk's backup request (S11): once the call has ended, the finaliser
// and the call card wait on its outstanding chunks, so a chunk whose request is
// still unanswered after `afterMs` (or that failed) gets ONE backup request, on
// the plan's hedge model when there is one, else on the same model. During the
// call nobody waits on a chunk: it keeps one request and no backup. A backup
// costs only when a transcription is slow. The provider is faked and slow on
// demand.
import { beforeEach, describe, expect, it } from "bun:test"
import {
  type ChunkBackup,
  defaultTranscribeDeps,
  type TranscribeDeps,
  TranscribeError,
  transcribeChunk,
} from "./transcribe-service"
import {
  findTranscriptionModel,
  HEDGE_TRANSCRIPTION_KEY,
  MEASURED_DEFAULT_TRANSCRIPTION_KEY,
  type TranscriptionModel,
  type TranscriptionPlan,
} from "./transcription-models"

const ORG_ID = "00000000-0000-4000-8000-0000000f7101"
const USER_ID = "00000000-0000-4000-8000-0000000f7102"
const PRIMARY = findTranscriptionModel(MEASURED_DEFAULT_TRANSCRIPTION_KEY) as TranscriptionModel
const HEDGE = findTranscriptionModel(HEDGE_TRANSCRIPTION_KEY) as TranscriptionModel
const HEDGED_PLAN: TranscriptionPlan = { model: PRIMARY, hedge: HEDGE }
const CHUNK = new Uint8Array([1, 2, 3, 4])

/** How each model answers: after `ms`, with text, or with an error. */
type Behaviour = { ms: number; fail?: boolean }

let started: Array<{ model: string; at: number }> = []
let aborted: string[] = []
let metered: Array<{ modelId: string; metadata: Record<string, unknown> | undefined }> = []
let t0 = 0

function deps(plan: TranscriptionPlan, behaviour: Behaviour[]): TranscribeDeps {
  let n = 0
  return {
    ...defaultTranscribeDeps,
    resolvePlan: async () => plan,
    callProvider: (call) => {
      const b = behaviour[n++] ?? { ms: 0 }
      started.push({ model: call.model.key, at: Date.now() - t0 })
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (b.fail) reject(new Error("HTTP 502: upstream"))
          else resolve({ text: `words of ${call.model.key}#${n}`, seconds: 30, costUsd: 0.0001 })
        }, b.ms)
        call.signal.addEventListener("abort", () => {
          clearTimeout(timer)
          aborted.push(call.model.key)
          reject(call.signal.reason ?? new Error("aborted"))
        })
      })
    },
    log: { warn: () => {}, error: () => {} } as never,
    spend: {
      resolveKey: async () => ({ key: "sk-or-test-placeholder", source: "byok" }),
      spendGate: async () => null,
      finalizeUsage: async (_orgId, params) => {
        metered.push({ modelId: params.model.modelId, metadata: params.metadata })
        return { creditCost: "0" }
      },
      recordReservedDemoSideSpend: async () => {},
      releaseDemoTurnReservation: async () => {},
    },
  }
}

function backup(
  ended: () => boolean,
  afterMs = 40,
  recheckMs = 20,
): ChunkBackup & { asked: number } {
  const b = {
    afterMs,
    recheckMs,
    asked: 0,
    eligible: async () => {
      b.asked++
      return ended()
    },
  }
  return b
}

const run = (plan: TranscriptionPlan, behaviour: Behaviour[], b?: ChunkBackup) =>
  transcribeChunk(
    {
      orgId: ORG_ID,
      userId: USER_ID,
      audio: CHUNK,
      contentType: "audio/webm",
      ...(b ? { backup: b } : {}),
    },
    deps(plan, behaviour),
  )

beforeEach(() => {
  started = []
  aborted = []
  metered = []
  t0 = Date.now()
})

describe("transcribeChunk backup (ended call)", () => {
  it("a slow chunk of an ended call gets one backup on the hedge model, whose transcript wins", async () => {
    const b = backup(() => true)
    const res = await run(HEDGED_PLAN, [{ ms: 2_000 }, { ms: 5 }], b)
    expect(res.status).toBe("transcribed")
    if (res.status !== "transcribed") throw new Error("unreachable")
    expect(res.model).toBe(HEDGE.key)
    expect(started.map((s) => s.model)).toEqual([PRIMARY.key, HEDGE.key])
    // The backup started only after afterMs, not beside the first request.
    expect(started[1]?.at ?? 0).toBeGreaterThanOrEqual(35)
    // The slow first request is cut off and metered as a billed loser.
    expect(aborted).toEqual([PRIMARY.key])
    expect(metered.map((m) => m.modelId).sort()).toEqual([HEDGE.key, PRIMARY.key].sort())
    expect(Date.now() - t0).toBeLessThan(1_000)
  })

  it("an admin's chosen model (no hedge) is retried on the same model", async () => {
    const res = await run(
      { model: PRIMARY, hedge: null },
      [{ ms: 2_000 }, { ms: 5 }],
      backup(() => true),
    )
    expect(res.status).toBe("transcribed")
    expect(started.map((s) => s.model)).toEqual([PRIMARY.key, PRIMARY.key])
  })

  it("a chunk that answers within afterMs costs one request, no backup asked", async () => {
    const b = backup(() => true)
    const res = await run(HEDGED_PLAN, [{ ms: 5 }], b)
    expect(res.status).toBe("transcribed")
    expect(started.map((s) => s.model)).toEqual([PRIMARY.key])
    expect(b.asked).toBe(0)
    expect(metered).toHaveLength(1)
  })

  it("a first request that fails on an ended call is backed up at once", async () => {
    const res = await run(
      HEDGED_PLAN,
      [{ ms: 5, fail: true }, { ms: 5 }],
      backup(() => true, 10_000),
    )
    expect(res.status).toBe("transcribed")
    expect(started.map((s) => s.model)).toEqual([PRIMARY.key, HEDGE.key])
    expect(Date.now() - t0).toBeLessThan(1_000)
  })

  it("the first request still wins when it answers before the backup", async () => {
    const res = await run(
      HEDGED_PLAN,
      [{ ms: 60 }, { ms: 2_000 }],
      backup(() => true),
    )
    expect(res.status).toBe("transcribed")
    if (res.status !== "transcribed") throw new Error("unreachable")
    expect(res.model).toBe(PRIMARY.key)
    expect(aborted).toEqual([HEDGE.key])
  })
})

describe("transcribeChunk without backup (live call)", () => {
  it("a slow chunk while the call is live keeps its one request (no hedge, no backup)", async () => {
    const b = backup(() => false)
    const res = await run(HEDGED_PLAN, [{ ms: 150 }], b)
    expect(res.status).toBe("transcribed")
    expect(started.map((s) => s.model)).toEqual([PRIMARY.key])
    expect(b.asked).toBeGreaterThan(0)
  })

  it("a slow chunk gets its backup once the call ends while it is still running", async () => {
    let ended = false
    setTimeout(() => {
      ended = true
    }, 70)
    const res = await run(
      HEDGED_PLAN,
      [{ ms: 2_000 }, { ms: 5 }],
      backup(() => ended),
    )
    expect(res.status).toBe("transcribed")
    expect(started.map((s) => s.model)).toEqual([PRIMARY.key, HEDGE.key])
    expect(started[1]?.at ?? 0).toBeGreaterThanOrEqual(65)
  })

  it("a failure while the call is live throws for the job's retry, with no backup", async () => {
    const err = await run(
      HEDGED_PLAN,
      [{ ms: 5, fail: true }],
      backup(() => false),
    ).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(TranscribeError)
    expect(started.map((s) => s.model)).toEqual([PRIMARY.key])
  })

  it("no backup option: one request, as before", async () => {
    const res = await run(HEDGED_PLAN, [{ ms: 60 }])
    expect(res.status).toBe("transcribed")
    expect(started.map((s) => s.model)).toEqual([PRIMARY.key])
  })
})
