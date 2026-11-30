// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A call chunk through the voice layer (D3, D21, D22): one model and no hedge,
// only WebM and MP4, only in a container the model takes, a guest metered to
// the org with the inviter recorded, and every usage row tagged with its
// purpose (dictation's too). The provider and the spend path are stubbed and
// record what they were asked.
import { beforeEach, describe, expect, it } from "bun:test"
import { DemoSpendRefusedError } from "~/modules/demo/demo-spend"
import { VISITOR_TRANSCRIPTION_MICRO_EUR_PER_SECOND } from "~/modules/demo/demo-spend-ceiling"
import { MAX_PLAUSIBLE_BYTES_PER_SECOND, maximumSecondsOf } from "./audio-duration"
import {
  CALL_CHUNK_MAX_SECONDS,
  CHUNK_CONTAINERS,
  defaultTranscribeDeps,
  type TranscribeDeps,
  TranscribeError,
  transcribe,
  transcribeChunk,
  VISITOR_TRANSCRIPTION_MAX_RESERVED_SECONDS,
} from "./transcribe-service"
import {
  findTranscriptionModel,
  GEMINI_TRANSCRIPTION_KEY,
  HEDGE_TRANSCRIPTION_KEY,
  MEASURED_DEFAULT_TRANSCRIPTION_KEY,
  TRANSCRIPTION_MODELS,
  type TranscriptionModel,
  type TranscriptionPlan,
} from "./transcription-models"

const ORG_ID = "00000000-0000-4000-8000-0000000f7001"
const USER_ID = "00000000-0000-4000-8000-0000000f7002"
const INVITER_ID = "00000000-0000-4000-8000-0000000f7003"
const PRIMARY = findTranscriptionModel(MEASURED_DEFAULT_TRANSCRIPTION_KEY) as TranscriptionModel
const HEDGE = findTranscriptionModel(HEDGE_TRANSCRIPTION_KEY) as TranscriptionModel
const GEMINI = findTranscriptionModel(GEMINI_TRANSCRIPTION_KEY) as TranscriptionModel
/** The measured default on an org that chose no model: dictation hedges it. */
const HEDGED_PLAN: TranscriptionPlan = { model: PRIMARY, hedge: HEDGE }

let calls: Array<{ model: string; wireFormat: string | undefined }> = []
let metered: Array<{
  modelId: string
  userId: string | null
  metadata: Record<string, unknown> | undefined
}> = []
let gated = 0

function deps(plan: TranscriptionPlan): TranscribeDeps {
  return {
    ...defaultTranscribeDeps,
    resolvePlan: async () => plan,
    callProvider: async (call) => {
      calls.push({ model: call.model.key, wireFormat: call.wireFormat })
      return { text: ` words of ${call.model.key} `, seconds: 30, costUsd: 0.0001 }
    },
    clean: async (input) => ({ cleaned: input.text, cleanModel: null }),
    log: { warn: () => {}, error: () => {} } as never,
    spend: {
      resolveKey: async () => ({ key: "sk-or-test-placeholder", source: "byok" }),
      spendGate: async () => {
        gated++
        return null
      },
      finalizeUsage: async (_orgId, params) => {
        metered.push({
          modelId: params.model.modelId,
          userId: params.userId,
          metadata: params.metadata,
        })
        return { creditCost: "0" }
      },
      recordReservedDemoSideSpend: async () => {},
      releaseDemoTurnReservation: async () => {},
    },
  }
}

const CHUNK = new Uint8Array([1, 2, 3, 4])

beforeEach(() => {
  calls = []
  metered = []
  gated = 0
})

describe("transcribeChunk", () => {
  it("a call chunk sends exactly one upstream request, even where dictation hedges", async () => {
    const res = await transcribeChunk(
      { orgId: ORG_ID, userId: USER_ID, audio: CHUNK, contentType: "audio/webm;codecs=opus" },
      deps(HEDGED_PLAN),
    )
    expect(res).toEqual({
      status: "transcribed",
      text: `words of ${PRIMARY.key}`,
      seconds: 30,
      model: PRIMARY.key,
    })
    expect(calls).toEqual([{ model: PRIMARY.key, wireFormat: "webm" }])
    expect(metered).toHaveLength(1)
  })

  it("dictation on the same plan still asks both models (the hedge is kept there)", async () => {
    await transcribe(
      {
        orgId: ORG_ID,
        userId: USER_ID,
        audio: CHUNK,
        contentType: "audio/webm",
        clean: false,
        signal: new AbortController().signal,
      },
      deps(HEDGED_PLAN),
    )
    expect(calls.map((c) => c.model).sort()).toEqual([HEDGE.key, PRIMARY.key].sort())
    // Dictation sends the container as it always has: no chunk wire lookup.
    expect(calls.every((c) => c.wireFormat === undefined)).toBe(true)
    expect(metered.every((m) => m.metadata?.purpose === "dictation")).toBe(true)
  })

  it("a guest's chunk meters to the org with no user, the inviter recorded, purpose call", async () => {
    await transcribeChunk(
      {
        orgId: ORG_ID,
        userId: null,
        inviterUserId: INVITER_ID,
        audio: CHUNK,
        contentType: "audio/mp4",
      },
      deps({ model: PRIMARY, hedge: null }),
    )
    expect(metered).toHaveLength(1)
    expect(metered[0]?.userId).toBeNull()
    expect(metered[0]?.metadata).toMatchObject({
      kind: "transcription",
      purpose: "call",
      inviterUserId: INVITER_ID,
    })
  })

  it("refuses audio/aac (and any other container) with 415 before anything is spent", async () => {
    for (const contentType of ["audio/aac", "audio/ogg", "audio/wav", "video/webm", ""]) {
      const err = await transcribeChunk(
        { orgId: ORG_ID, userId: USER_ID, audio: CHUNK, contentType },
        deps(HEDGED_PLAN),
      ).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(TranscribeError)
      expect((err as TranscribeError).status).toBe(415)
      expect((err as TranscribeError).code).toBe("unsupported_format")
    }
    expect(calls).toEqual([])
    expect(gated).toBe(0)
  })

  it("a model that does not take the container: failed with the reason, nothing sent or spent", async () => {
    const wavOnly: TranscriptionModel = {
      key: "openrouter/example/wav-only-asr",
      provider: "openrouter",
      upstreamId: "example/wav-only-asr",
      label: "WAV only",
      pricePerSecondUsd: 0.00001,
    }
    const res = await transcribeChunk(
      { orgId: ORG_ID, userId: USER_ID, audio: CHUNK, contentType: "audio/webm" },
      deps({ model: wavOnly, hedge: null }),
    )
    expect(res.status).toBe("failed")
    if (res.status !== "failed") throw new Error("unreachable")
    expect(res.reason).toBe("model_container_unsupported")
    expect(res.detail).toContain(wavOnly.key)
    expect(calls).toEqual([])
    expect(gated).toBe(0)
    expect(metered).toEqual([])
  })

  it("Gemini direct receives audio/m4a for an MP4 chunk, OpenRouter the m4a format", async () => {
    await transcribeChunk(
      { orgId: ORG_ID, userId: USER_ID, audio: CHUNK, contentType: "audio/mp4" },
      deps({ model: GEMINI, hedge: null }),
    )
    await transcribeChunk(
      { orgId: ORG_ID, userId: USER_ID, audio: CHUNK, contentType: "audio/mp4" },
      deps({ model: PRIMARY, hedge: null }),
    )
    expect(calls).toEqual([
      { model: GEMINI.key, wireFormat: "audio/m4a" },
      { model: PRIMARY.key, wireFormat: "m4a" },
    ])
  })

  it("every transcription model has a chunk container entry for both accepted types", () => {
    for (const m of TRANSCRIPTION_MODELS) {
      expect(CHUNK_CONTAINERS[m.key]?.["audio/webm"]).toBeString()
      expect(CHUNK_CONTAINERS[m.key]?.["audio/mp4"]).toBeString()
    }
  })

  it("a chunk longer than 45 s by its bytes is refused 413 before anything is spent", async () => {
    const err = await transcribeChunk(
      {
        orgId: ORG_ID,
        userId: USER_ID,
        audio: new Uint8Array(46 * 40_000),
        contentType: "audio/webm",
      },
      deps({ model: PRIMARY, hedge: null }),
    ).catch((e: unknown) => e)
    expect((err as TranscribeError).code).toBe("too_large")
    expect((err as TranscribeError).status).toBe(413)
    expect(calls).toEqual([])
  })

  it("a demo visitor's chunk takes the visitor reservation; once it is spent, the demo refusal", async () => {
    const base = deps(HEDGED_PLAN)
    const reserved: number[] = []
    const visitor = (reserve: (maxMicroEur: number) => Promise<unknown>): TranscribeDeps => ({
      ...base,
      spend: {
        ...base.spend,
        resolveKey: async (_orgId, _provider, opts) => {
          if (!opts) throw new DemoSpendRefusedError("demo_budget_exhausted")
          return { key: "sk-or-box-placeholder", source: "liaison" }
        },
        reserveVisitorStep: (async (_org: string, _model: string, max: number) =>
          reserve(max)) as never,
        settleStep: (async () => {}) as never,
        releaseReservation: (async () => {}) as never,
      },
    })
    const ok = await transcribeChunk(
      { orgId: ORG_ID, userId: USER_ID, audio: CHUNK, contentType: "audio/webm" },
      visitor(async (max) => {
        reserved.push(max)
        return { id: "r1", maxMicroEur: max }
      }),
    )
    expect(ok.status).toBe("transcribed")
    expect(reserved).toHaveLength(1)
    expect(calls).toHaveLength(1)

    // Spent: a distinct reason (the worker turns transcription off for the
    // call on it), never a retry, and nothing more sent upstream.
    for (const code of ["demo_budget_exhausted", "demo_box_exhausted"] as const) {
      const spent = await transcribeChunk(
        { orgId: ORG_ID, userId: USER_ID, audio: CHUNK, contentType: "audio/webm" },
        visitor(async () => {
          throw new DemoSpendRefusedError(code)
        }),
      )
      expect(spent).toEqual({ status: "failed", reason: "reservation_exhausted", detail: code })
    }
    expect(calls).toHaveLength(1)

    // A passing refusal (busy, rate limited) still throws: the worker retries it.
    const busy = await transcribeChunk(
      { orgId: ORG_ID, userId: USER_ID, audio: CHUNK, contentType: "audio/webm" },
      visitor(async () => {
        throw new DemoSpendRefusedError("demo_busy")
      }),
    ).catch((e: unknown) => e)
    expect((busy as TranscribeError).code).toBe("demo_busy")
  })

  it("a visitor chunk is reserved like a visitor dictation: bytes at the lowest bitrate, within VISITOR_TRANSCRIPTION_MAX_RESERVED_SECONDS", async () => {
    const base = deps({ model: PRIMARY, hedge: null })
    const reserved: number[] = []
    const visitorDeps: TranscribeDeps = {
      ...base,
      spend: {
        ...base.spend,
        resolveKey: async (_orgId, _provider, opts) => {
          if (!opts) throw new DemoSpendRefusedError("demo_budget_exhausted")
          return { key: "sk-or-box-placeholder", source: "liaison" }
        },
        reserveVisitorStep: (async (_org: string, _model: string, max: number) => {
          reserved.push(max)
          return { id: "r1", maxMicroEur: max }
        }) as never,
        settleStep: (async () => {}) as never,
        releaseReservation: (async () => {}) as never,
      },
    }
    // The longest WebM chunk the 45 s byte bound lets through (45 s at 320 kbit/s).
    const bytes = CALL_CHUNK_MAX_SECONDS * MAX_PLAUSIBLE_BYTES_PER_SECOND
    for (const [contentType, size] of [
      ["audio/webm", 600_000],
      ["audio/mp4", 600_000],
      ["audio/webm", bytes],
    ] as const) {
      await transcribeChunk(
        { orgId: ORG_ID, userId: USER_ID, audio: new Uint8Array(size), contentType },
        visitorDeps,
      )
    }
    expect(reserved).toEqual([
      Math.ceil(maximumSecondsOf(600_000, "audio/webm")) *
        VISITOR_TRANSCRIPTION_MICRO_EUR_PER_SECOND,
      Math.ceil(maximumSecondsOf(600_000, "audio/mp4")) *
        VISITOR_TRANSCRIPTION_MICRO_EUR_PER_SECOND,
      Math.ceil(maximumSecondsOf(bytes, "audio/webm")) * VISITOR_TRANSCRIPTION_MICRO_EUR_PER_SECOND,
    ])
    // Every call chunk fits the visitor's per-recording reservation cap.
    expect(Math.max(...reserved)).toBeLessThanOrEqual(
      VISITOR_TRANSCRIPTION_MAX_RESERVED_SECONDS * VISITOR_TRANSCRIPTION_MICRO_EUR_PER_SECOND,
    )
  })
})
