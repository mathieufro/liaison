// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Calls on a walk box, the transcript in both chunk containers (spec S9).
// Two 1:1 calls at once, each speaker's microphone playing the dictation
// bake-off's real clips back to back (AMI English, VoxPopuli French; the
// clips and references in apps/api/src/modules/assist/__fixtures__/dictation):
//   webm  tobias (English) calls amina (French): the browser records WebM/Opus
//   mp4   lucas (English) calls margot (French) with a Safari-like recorder:
//         MediaRecorder offers audio/mp4 only and records AAC in it, so the
//         web client's fallback path (PREFERRED_TYPES) uploads audio/mp4 chunks
// Each speaker's transcript lines are scored against the joined references
// with the bake-off's scorer (hesitations ignored).
//
// Audio (CALLS_AUDIO_DIR): corpus-en.wav / corpus-fr.wav (4 s of silence, the
// clips in id order with 1 s between them, silence to the end) and
// script-corpus-en.txt / script-corpus-fr.txt (the references in that order).
// The call is hung up in the closing silence, before the file loops.

import { expect, test } from "@playwright/test"
import {
  HESITATION_TOKENS,
  wordErrorRate,
} from "../../../../../api/src/modules/assist/dictation-scorer"
import {
  api,
  type CallUser,
  createThread,
  launchUser,
  leaveCall,
  openThread,
  record,
  script,
  sleep,
  waitConnected,
  waitFrame,
  walkConfigured,
} from "./walk-harness"

test.skip(!walkConfigured(), "needs a calls walk box (CALLS_WALK_* env)")
test.describe.configure({ mode: "serial" })

/** Safari's MediaRecorder: no WebM, and audio/mp4 means AAC. */
const SAFARI_LIKE_RECORDER = `(() => {
  const Native = window.MediaRecorder
  if (!Native || window.__mp4Recorder) return
  window.__mp4Recorder = true
  const supported = Native.isTypeSupported.bind(Native)
  const isTypeSupported = (t) => String(t).startsWith("audio/mp4") && supported(t)
  const Wrapped = function (stream, options) {
    const o = { ...(options || {}) }
    if (o.mimeType === "audio/mp4") o.mimeType = "audio/mp4;codecs=mp4a.40.2"
    return new Native(stream, o)
  }
  Wrapped.prototype = Native.prototype
  Wrapped.isTypeSupported = isTypeSupported
  window.MediaRecorder = Wrapped
})()`

/** The speech ends at about 270.6 s of the 282.6 s file; hang up in the silence after it. */
const TALK_MS = Number(process.env.CALLS_CORPUS_TALK_MS ?? 272_000)
const BOUND = 0.15

interface Line {
  speaker: string
  text: string
}

interface Pair {
  container: "webm" | "mp4"
  caller: CallUser
  callee: CallUser
  callId: string
}

const pairs: Pair[] = []

async function connect(caller: CallUser, callee: CallUser): Promise<string> {
  const threadId = await createThread([caller, callee], null)
  await openThread(caller.page, threadId)
  await openThread(callee.page, threadId)
  const since = Date.now()
  await caller.page.getByTestId("call-button").click()
  const ring = await waitFrame(callee, "call_ring", since, 10_000)
  if (!ring) throw new Error(`${callee.persona} got no call_ring frame within 10 s`)
  await callee.page.getByTestId("call-ring-answer").click()
  await waitConnected(caller.page)
  await waitConnected(callee.page)
  const id = caller.callIds.at(-1)
  if (!id) throw new Error("no call id")
  return id
}

test.beforeAll(async () => {
  const tobias = await launchUser("tobias", { wav: "corpus-en.wav" })
  const amina = await launchUser("amina", { wav: "corpus-fr.wav" })
  const lucas = await launchUser("lucas", {
    wav: "corpus-en.wav",
    initScript: SAFARI_LIKE_RECORDER,
  })
  const margot = await launchUser("margot", {
    wav: "corpus-fr.wav",
    initScript: SAFARI_LIKE_RECORDER,
  })
  pairs.push({ container: "webm", caller: tobias, callee: amina, callId: "" })
  pairs.push({ container: "mp4", caller: lucas, callee: margot, callId: "" })
})

test.afterAll(async () => {
  for (const p of pairs) {
    await p.caller?.close()
    await p.callee?.close()
  }
})

test("S9 corpus clips in WebM/Opus and audio/mp4 (AAC): WER per language per container", async () => {
  test.setTimeout(15 * 60_000)
  const [a, b] = await Promise.all(pairs.map((p) => connect(p.caller, p.callee)))
  ;(pairs[0] as Pair).callId = a
  ;(pairs[1] as Pair).callId = b
  const connectedAt = Date.now()
  await sleep(TALK_MS - (Date.now() - connectedAt))
  await Promise.all(pairs.flatMap((p) => [leaveCall(p.caller.page), leaveCall(p.callee.page)]))
  const hungUp = Date.now()

  const rows: Array<Record<string, unknown>> = []
  for (const p of pairs) {
    // the transcript is final once the summary exists (the finaliser writes both)
    let summaryMs: number | null = null
    for (let i = 0; i < 180; i++) {
      const s = await api<{ summary?: { text?: string } }>(
        p.caller,
        "GET",
        `/api/calls/${p.callId}/summary`,
      )
      if (s.status === 200 && s.body.data?.summary?.text) {
        summaryMs = Date.now() - hungUp
        break
      }
      await sleep(1000)
    }
    const res = await api<{ lines: Line[] }>(p.caller, "GET", `/api/calls/${p.callId}/transcript`)
    const lines = (res.body.data as { lines?: Line[] } | undefined)?.lines ?? []
    const of = (u: CallUser) =>
      lines
        .filter((l) => l.speaker.toLowerCase().startsWith(u.persona))
        .map((l) => l.text)
        .join(" ")
    const types = (u: CallUser) => [...new Set(u.chunks.map((c) => c.contentType))]
    const statuses = (u: CallUser) => u.chunks.map((c) => c.status)
    for (const [u, lang] of [
      [p.caller, "en"],
      [p.callee, "fr"],
    ] as const) {
      const score = wordErrorRate(script(`corpus-${lang}`), of(u), { ignore: HESITATION_TOKENS })
      rows.push({
        container: p.container,
        lang,
        speaker: u.persona,
        wer: Number(score.wer.toFixed(3)),
        errors: score.errors,
        referenceWords: score.referenceWords,
        chunkTypes: types(u),
        chunks: u.chunks.length,
        chunkStatuses: statuses(u),
        lines: lines.filter((l) => l.speaker.toLowerCase().startsWith(u.persona)).length,
        summaryMs,
      })
    }
  }
  const pass = rows.every(
    (r) =>
      (r.wer as number) <= BOUND &&
      (r.chunkStatuses as number[]).every((s) => s === 201 || s === 200) &&
      (r.chunks as number) > 0,
  )
  const mp4Typed = rows
    .filter((r) => r.container === "mp4")
    .every((r) => (r.chunkTypes as string[]).every((t) => t?.startsWith("audio/mp4")))
  const webmTyped = rows
    .filter((r) => r.container === "webm")
    .every((r) => (r.chunkTypes as string[]).every((t) => t?.startsWith("audio/webm")))
  record({
    criterion: "S9-containers",
    result: pass && mp4Typed && webmTyped ? "PASS" : "FAIL",
    number: rows
      .map(
        (r) =>
          `${r.container} ${r.lang} WER ${(r.wer as number).toFixed(3)} (${r.errors}/${r.referenceWords}, ${r.chunks} chunks ${(r.chunkTypes as string[]).join("|")})`,
      )
      .concat(`bound ${BOUND}`)
      .join("; "),
    evidence: "results/S9-containers.json",
    details: { rows, talkMs: TALK_MS, callIds: pairs.map((p) => p.callId) },
  })
  expect(mp4Typed, "the Safari-like recorder uploaded audio/mp4").toBe(true)
  expect(webmTyped).toBe(true)
  for (const r of rows)
    expect(r.wer as number, `${r.container} ${r.lang}`).toBeLessThanOrEqual(BOUND)
})
