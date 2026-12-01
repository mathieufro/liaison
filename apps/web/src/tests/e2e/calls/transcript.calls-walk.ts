// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Calls on a walk box, group call and what it leaves (spec S3, S8, S9, S11,
// S13, S27, S28). One group thread of four: tobias (English script), amina
// (French script), lucas (a short English script) and margot, who never joins.
// Tobias also joins from a second device and speaks there (D32: the device
// joined last is the one transcribed; his first device stays silent).
//   S3  Call rings nobody; the others see the Join bar; Ring… rings the one picked
//   S9  each speaker's transcript lines vs the script: WER per language
//   S27 lucas hangs up right after his last sentence: it is in the transcript
//   S28 tobias on two devices: neither is kicked, his words appear once
//   S11 the card links its summary document within 60 s of the last hangup
//   S13 margot (in the thread, not in the call) sees no summary or transcript
//       link, and cannot read the documents
//   S8  a second call: switch off on one side, the other sees it within 2 s;
//       recorders stop; transcription_off_at set

import { expect, test } from "@playwright/test"
import {
  normalizeWords,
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
  shot,
  sleep,
  waitConnected,
  waitFrame,
  walkConfigured,
} from "./walk-harness"

test.skip(!walkConfigured(), "needs a calls walk box (CALLS_WALK_* env)")
test.describe.configure({ mode: "serial" })

let tobias: CallUser
let tobias2: CallUser
let amina: CallUser
let lucas: CallUser
let margot: CallUser
let threadId: string
let callId = ""
let lastHangup = 0

interface Line {
  speaker: string
  at: string
  text: string
  guest: boolean
}

test.beforeAll(async () => {
  // D32: a user on two devices is transcribed from the one joined last, so
  // tobias speaks into his second device and his first one stays silent
  tobias = await launchUser("tobias", { wav: "silence.wav" })
  amina = await launchUser("amina", { wav: "fr.wav" })
  lucas = await launchUser("lucas", { wav: "en2.wav" })
  margot = await launchUser("margot", { wav: "silence.wav" })
  tobias2 = await launchUser("tobias", { wav: "en.wav", stateName: "tobias-2" })
  threadId = await createThread([tobias, amina, lucas, margot], "Calls walk, dealer shipment")
  for (const u of [tobias, amina, lucas, margot, tobias2]) await openThread(u.page, threadId)
})

test.afterAll(async () => {
  for (const u of [tobias, tobias2, amina, lucas, margot]) await u?.close()
})

test("S3 group call: rings nobody, Join bar, Ring… rings one; S28 second device", async () => {
  const problems: string[] = []
  const t0 = Date.now()
  await tobias.page.getByTestId("call-button").click()
  await waitConnected(tobias.page)
  const t0Connected = Date.now()
  for (const u of [amina, lucas, margot]) {
    await expect(u.page.getByTestId("call-join-bar")).toBeVisible({ timeout: 10_000 })
  }
  await shot(margot.page, "call-join-bar")
  await sleep(3000)
  const stray = [amina, lucas, margot].filter((u) =>
    u.frames.some((f) => f.type === "call_ring" && f.at >= t0),
  )
  if (stray.length > 0) problems.push(`group Call rang: ${stray.map((u) => u.persona).join(", ")}`)

  // Ring… amina from the panel
  const ringAt = Date.now()
  await tobias.page.getByTestId("call-panel-ring-trigger").click()
  await shot(tobias.page, "call-panel-ring-picker")
  await tobias.page.getByTestId(`call-panel-ring-option-${amina.userId}`).dispatchEvent("click")
  await tobias.page.getByTestId("call-panel-ring-confirm").click()
  const ring = await waitFrame(amina, "call_ring", ringAt, 10_000)
  if (!ring) problems.push("Ring… did not ring amina")
  callId = tobias.callIds.at(-1) ?? String(ring?.data.callId ?? "")
  await sleep(2000)
  for (const u of [lucas, margot]) {
    if (u.frames.some((f) => f.type === "call_ring" && f.at >= ringAt))
      problems.push(`Ring… also rang ${u.persona}`)
  }
  await amina.page.getByTestId("call-ring-answer").click()
  await waitConnected(amina.page)
  const aminaJoined = Date.now()
  // lucas joins from the bar; tobias's second device too
  await lucas.page.getByTestId("call-join-bar-join").click()
  await waitConnected(lucas.page)
  const lucasJoined = Date.now()
  await tobias2.page.getByTestId("call-join-bar-join").click()
  await waitConnected(tobias2.page)
  await shot(tobias.page, "call-panel-group-4")

  const ringMs = ring ? ring.at - ringAt : null
  record({
    criterion: "S3",
    result: problems.length === 0 ? "PASS" : "FAIL",
    number: `Call rang 0 of 3; Join bar on 3 of 3; Ring… rang amina in ${ringMs} ms and nobody else; join from bar OK (connected ${t0Connected - t0} ms after click)`,
    evidence:
      "results/S3.json, screens/call-join-bar.png, screens/call-panel-ring-picker.png, screens/call-panel-group-4.png",
    details: { problems, callId },
  })
  expect(problems).toEqual([])

  // S27: lucas speaks 3-10 s after his mic opens, then hangs up at ~12 s.
  await sleep(Math.max(0, 12_000 - (Date.now() - lucasJoined)))
  await leaveCall(lucas.page)
  // the others talk on: their scripts end ~12 s after their mic opened; stay to ~30 s
  const restUntil = Date.now() + 18_000
  const otherDevice = await tobias.page
    .getByTestId("call-transcribing-other-device")
    .waitFor({ state: "visible", timeout: 15_000 })
    .then(() => true)
    .catch(() => false)
  if (otherDevice) await shot(tobias.page, "call-panel-transcribing-other-device")
  // each scripted mic loops after ~36 s: everyone is out before their second pass
  await sleep(Math.max(0, Math.min(restUntil, aminaJoined + 30_000) - Date.now()))
  const devicesOk =
    (await tobias.page.getByTestId("call-panel").getAttribute("data-call-phase")) === "connected" &&
    (await tobias2.page.getByTestId("call-panel").getAttribute("data-call-phase")) === "connected"
  record({
    criterion: "S28-devices",
    result: devicesOk ? "PASS" : "FAIL",
    number: `both tobias devices still connected after ${Math.round((Date.now() - lucasJoined) / 1000)} s together`,
    evidence: "results/S28-devices.json",
  })
  await leaveCall(tobias2.page)
  await leaveCall(amina.page)
  await leaveCall(tobias.page)
  lastHangup = Date.now()
  expect(devicesOk).toBe(true)
})

test("S11 card links the summary within 60 s; S13 non-member sees none", async () => {
  const card = tobias.page.getByTestId("call-card").last()
  let cardMs: number | null = null
  let summaryMs: number | null = null
  const deadline = lastHangup + 180_000
  while (Date.now() < deadline) {
    if (cardMs === null && (await card.isVisible().catch(() => false)))
      cardMs = Date.now() - lastHangup
    if (
      await tobias.page
        .getByTestId("call-card-summary")
        .last()
        .isVisible()
        .catch(() => false)
    ) {
      summaryMs = Date.now() - lastHangup
      break
    }
    await sleep(500)
  }
  await shot(tobias.page, "call-card-member")
  // The Summary link opens the summary document in the Knowledge viewer; its
  // id is the last segment of the document tab's URL.
  let summaryDocId: string | null = null
  if (summaryMs !== null) {
    await tobias.page.getByTestId("call-card-summary").last().click()
    await expect(tobias.page.getByTestId("knowledge-document-view").last()).toBeVisible({
      timeout: 15_000,
    })
    summaryDocId = /\/knowledge\/documents\/([^/?#]+)/.exec(tobias.page.url())?.[1] ?? null
    await shot(tobias.page, "call-summary-document")
    await tobias.page.goBack().catch(() => {})
  }
  const summary = await api<{ summary: { text: string; points: string[] } }>(
    tobias,
    "GET",
    `/api/calls/${callId}/summary`,
  )
  const sum = summary.body.data
  record({
    criterion: "S11",
    result:
      summaryMs !== null && summaryMs <= 60_000 && sum?.summary.text && summaryDocId
        ? "PASS"
        : "FAIL",
    number: `card ${cardMs ?? "none"} ms, summary link ${summaryMs ?? "none"} ms after last hangup; summary document ${summaryDocId ?? "(not opened)"}`,
    evidence: "results/S11.json, screens/call-card-member.png, screens/call-summary-document.png",
    details: { summary: sum },
  })

  // S13: margot was in the thread, never in the call
  const problems: string[] = []
  await expect(margot.page.getByTestId("call-card").last()).toBeVisible({ timeout: 30_000 })
  await expect(margot.page.getByTestId("call-card-members-only").last()).toBeVisible({
    timeout: 10_000,
  })
  for (const link of ["call-card-summary", "call-card-transcript"]) {
    if ((await margot.page.getByTestId(link).count()) > 0) problems.push(`${link} shown to margot`)
  }
  await shot(margot.page, "call-card-non-member")
  const ms = await api(margot, "GET", `/api/calls/${callId}/summary`)
  const mt = await api(margot, "GET", `/api/calls/${callId}/transcript`)
  if (ms.status !== 403 && ms.status !== 404) problems.push(`summary ${ms.status}`)
  if (mt.status !== 403 && mt.status !== 404) problems.push(`transcript ${mt.status}`)
  let docStatus: number | null = null
  if (summaryDocId) {
    const doc = await api(margot, "GET", `/api/knowledge/documents/${summaryDocId}`)
    docStatus = doc.status
    if (doc.status < 400) problems.push(`knowledge document ${doc.status}`)
    const search = await api<unknown[]>(
      margot,
      "GET",
      `/api/search?q=${encodeURIComponent("amplifier Berlin")}`,
    )
    if (JSON.stringify(search.body).includes(summaryDocId))
      problems.push("document in margot's search")
  }
  record({
    criterion: "S13",
    result: problems.length === 0 ? "PASS" : "FAIL",
    number: `non-member: summary ${ms.status}, transcript ${mt.status}, document ${docStatus}; card shows members-only line`,
    evidence: "results/S13.json, screens/call-card-non-member.png",
    details: { problems },
  })
  expect(summaryMs).not.toBeNull()
  expect(summaryMs as number).toBeLessThanOrEqual(60_000)
  expect(problems).toEqual([])
})

test("S9 transcript vs script; S27 last words; S28 words once", async () => {
  const res = await api<{ lines: Line[] }>(tobias, "GET", `/api/calls/${callId}/transcript`)
  const lines = (res.body.data as { lines?: Line[] } | undefined)?.lines ?? []
  const of = (first: string) =>
    lines
      .filter((l) => l.speaker.toLowerCase().startsWith(first))
      .map((l) => l.text)
      .join(" ")
  const scores = {
    en: wordErrorRate(script("en"), of("tobias")),
    fr: wordErrorRate(script("fr"), of("amina")),
    en2: wordErrorRate(script("en2"), of("lucas")),
  }
  const bound = 0.15
  record({
    criterion: "S9",
    result:
      scores.en.wer <= bound && scores.fr.wer <= bound && scores.en2.wer <= bound ? "PASS" : "FAIL",
    number: `WER en ${scores.en.wer.toFixed(3)}, fr ${scores.fr.wer.toFixed(3)}, en (lucas) ${scores.en2.wer.toFixed(3)} (bound ${bound}); ${lines.length} lines, speakers ${[...new Set(lines.map((l) => l.speaker))].join(", ")}`,
    evidence: "results/S9.json, screens/call-transcript-document.png",
    details: { scores, lines },
  })
  const lucasWords = normalizeWords(of("lucas"))
  const tail = normalizeWords("review the backlog")
  const hasTail = tail.every((w) => lucasWords.includes(w))
  record({
    criterion: "S27",
    result: hasTail ? "PASS" : "FAIL",
    number: `lucas left ~2 s after "…review the backlog": ${hasTail ? "present" : "missing"} (${lucasWords.slice(-6).join(" ")})`,
    evidence: "results/S9.json (lines)",
  })
  const tobiasWords = normalizeWords(of("tobias"))
  const opener = normalizeWords("good morning everyone")
  let openers = 0
  for (let i = 0; i + opener.length <= tobiasWords.length; i++) {
    if (opener.every((w, k) => tobiasWords[i + k] === w)) openers++
  }
  record({
    criterion: "S28",
    result: openers === 1 && scores.en.wer <= bound ? "PASS" : "FAIL",
    number: `tobias on two devices: "good morning everyone" ${openers}x, ${tobiasWords.length} words for a ${normalizeWords(script("en")).length}-word script`,
    evidence: "results/S9.json, results/S28-devices.json",
  })
  // the transcript document, opened from the card in the Knowledge viewer
  const link = tobias.page.getByTestId("call-card-transcript").last()
  if (await link.isVisible().catch(() => false)) {
    await link.click()
    await expect(tobias.page.getByTestId("knowledge-document-view").last()).toBeVisible({
      timeout: 15_000,
    })
    await expect(tobias.page.getByTestId("knowledge-doc-header").last()).toBeVisible({
      timeout: 15_000,
    })
    await shot(tobias.page, "call-transcript-document")
    await tobias.page.goBack().catch(() => {})
  }
  expect(scores.en.wer).toBeLessThanOrEqual(bound)
  expect(scores.fr.wer).toBeLessThanOrEqual(bound)
  expect(hasTail).toBe(true)
  expect(openers).toBe(1)
})

test("S8 Transcribing badge; switch off propagates < 2 s; recorders stop", async () => {
  await openThread(tobias.page, threadId)
  await openThread(amina.page, threadId)
  await tobias.page.getByTestId("call-button").click()
  await waitConnected(tobias.page)
  await expect(amina.page.getByTestId("call-join-bar")).toBeVisible({ timeout: 10_000 })
  await amina.page.getByTestId("call-join-bar-join").click()
  await waitConnected(amina.page)
  await expect(tobias.page.getByTestId("call-transcribing-badge")).toBeVisible()
  await expect(amina.page.getByTestId("call-transcribing-badge")).toBeVisible()
  await shot(amina.page, "call-panel-transcribing-badge")
  await sleep(3000)
  const off = Date.now()
  await tobias.page.getByTestId("call-transcription-switch").getByRole("switch").click()
  await expect(amina.page.getByTestId("call-transcription-off")).toBeVisible({ timeout: 10_000 })
  const seenMs = Date.now() - off
  await shot(amina.page, "call-panel-transcription-off")
  await sleep(40_000)
  const late = [...tobias.chunks, ...amina.chunks].filter(
    (c) => c.at > off + 3000 && c.status < 300,
  )
  const view = await api<{ id: string; transcriptionOffAt: string | null }>(
    tobias,
    "GET",
    `/api/calls/${tobias.callIds.at(-1) ?? ""}`,
  )
  await leaveCall(amina.page)
  await leaveCall(tobias.page)
  const offAt =
    (view.body.data as { transcriptionOffAt?: string | null } | undefined)?.transcriptionOffAt ??
    null
  record({
    criterion: "S8",
    result: seenMs <= 2000 && late.length === 0 ? "PASS" : "FAIL",
    number: `badge on both; off seen by the other in ${seenMs} ms; chunks after off: ${late.length}; transcription_off_at ${offAt ?? "(not read)"}`,
    evidence:
      "results/S8.json, screens/call-panel-transcribing-badge.png, screens/call-panel-transcription-off.png",
    details: { late, view: view.body },
  })
  expect(seenMs).toBeLessThanOrEqual(2000)
  expect(late).toEqual([])
})
