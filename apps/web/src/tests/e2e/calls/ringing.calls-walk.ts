// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Calls on a walk box, ringing (spec S1, S2, S25). Signalling only: the
// microphones are silent, nothing is transcribed.
//   S1  click Call -> the callee's `call_ring` frame, p50 over 20 trials (< 2 s)
//   S2  two tabs of the callee both ring; answering on one cancels the other
//       (< 2 s); the caller leaving ends the 1:1 for the callee too; a caller
//       hang-up cancels both; one declined line per call
//   S25 20 x two parallel starts in one thread -> one call, both get a token

import { randomUUID } from "node:crypto"
import { expect, test } from "@playwright/test"
import {
  api,
  type CallUser,
  createThread,
  launchUser,
  leaveCall,
  openTab,
  openThread,
  percentile,
  record,
  shot,
  sleep,
  waitConnected,
  waitFrame,
  walkConfigured,
} from "./walk-harness"

test.skip(!walkConfigured(), "needs a calls walk box (CALLS_WALK_* env)")
test.describe.configure({ mode: "serial" })

let caller: CallUser
let callee: CallUser
let threadId: string

test.beforeAll(async () => {
  caller = await launchUser("tobias")
  callee = await launchUser("amina")
  threadId = await createThread([caller, callee], null)
  await openThread(caller.page, threadId)
})

test.afterAll(async () => {
  await caller?.close()
  await callee?.close()
})

/** The calls' ring lines (missed / declined) in the thread, by call id. */
async function ringLines(user: CallUser): Promise<Array<{ type: string; callId: string }>> {
  const res = await api<Array<{ metadata?: { type?: string; callId?: string } }>>(
    user,
    "GET",
    `/api/threads/${threadId}/messages?limit=200`,
  )
  const rows = (res.body.data ?? []) as Array<{ metadata?: { type?: string; callId?: string } }>
  return rows
    .filter((m) => m.metadata?.type === "call_missed" || m.metadata?.type === "call_declined")
    .map((m) => ({ type: String(m.metadata?.type), callId: String(m.metadata?.callId) }))
}

test("S1 click to ring frame, 20 trials", async () => {
  const latencies: number[] = []
  const failures: string[] = []
  for (let i = 0; i < 20; i++) {
    const since = Date.now()
    await caller.page.getByTestId("call-button").click()
    const ring = await waitFrame(callee, "call_ring", since, 10_000)
    if (!ring) {
      failures.push(`trial ${i}: no call_ring within 10 s`)
    } else {
      latencies.push(ring.at - since)
      await expect(callee.page.getByTestId("call-ring-toast")).toBeVisible()
      if (i === 0) {
        await shot(callee.page, "ring-toast-callee")
        await shot(caller.page, "call-panel-caller-ringing")
      }
    }
    const hang = Date.now()
    await leaveCall(caller.page)
    const cancel = await waitFrame(callee, "call_ring_cancel", hang, 10_000)
    if (!cancel) failures.push(`trial ${i}: no call_ring_cancel after hang-up`)
    await expect(callee.page.getByTestId("call-ring-toast")).toBeHidden({ timeout: 10_000 })
    await expect(caller.page.getByTestId("call-button")).toBeVisible({ timeout: 15_000 })
    await sleep(500)
  }
  const p50 = percentile(latencies, 50)
  const p95 = percentile(latencies, 95)
  record({
    criterion: "S1",
    result: failures.length === 0 && latencies.length === 20 && p50 < 2000 ? "PASS" : "FAIL",
    number: `p50 ${p50} ms, p95 ${p95} ms, max ${Math.max(...latencies)} ms (n=${latencies.length})`,
    evidence: "results/S1.json, screens/ring-toast-callee.png",
    details: { latencies, failures },
  })
  expect(failures).toEqual([])
  expect(p50).toBeLessThan(2000)
})

test("S2 two tabs ring; answer on one cancels the other; caller hang-up; one declined line", async () => {
  const tab2 = await openTab(callee, "/")
  await sleep(2000)
  const notes: Record<string, unknown> = {}
  const problems: string[] = []

  // (a) answer on tab 1, tab 2 stops ringing
  let since = Date.now()
  await caller.page.getByTestId("call-button").click()
  const r0 = await waitFrame(callee, "call_ring", since, 10_000, (f) => f.page === 0)
  const r1 = await waitFrame(callee, "call_ring", since, 10_000, (f) => f.page === 1)
  if (!r0 || !r1) problems.push(`ring frames: tab1 ${Boolean(r0)} tab2 ${Boolean(r1)}`)
  await expect(tab2.getByTestId("call-ring-toast")).toBeVisible()
  await shot(tab2, "ring-toast-second-tab")
  const answerAt = Date.now()
  await callee.page.getByTestId("call-ring-answer").click()
  await expect(tab2.getByTestId("call-ring-toast")).toBeHidden({ timeout: 5_000 })
  const hiddenAfter = Date.now() - answerAt
  const cancel1 = await waitFrame(callee, "call_ring_cancel", answerAt, 5_000, (f) => f.page === 1)
  notes.answerElsewhereToastHiddenMs = hiddenAfter
  notes.answerElsewhereCancelFrameMs = cancel1 ? cancel1.at - answerAt : null
  if (hiddenAfter > 2000) problems.push(`tab 2 kept ringing ${hiddenAfter} ms`)
  await waitConnected(caller.page)
  await shot(caller.page, "call-panel-connected-1to1")
  await shot(callee.page, "call-mini-bar-callee-home")
  const leftAt = Date.now()
  await leaveCall(caller.page)
  // a 1:1 ends for both when one side leaves: the callee is back to idle
  // (no panel, no mini bar) without touching anything
  // the panel and the mini bar can both be up on the callee (answered away
  // from the thread): each must go
  await expect(callee.page.getByTestId("call-leave")).toBeHidden({ timeout: 10_000 })
  await expect(callee.page.getByTestId("call-mini-bar-leave")).toBeHidden({ timeout: 10_000 })
  await expect(callee.page.getByTestId("call-panel")).toBeHidden({ timeout: 5_000 })
  notes.oneToOneEndedForCalleeMs = Date.now() - leftAt
  await sleep(1500)

  // (b) caller hangs up while ringing: both tabs stop
  since = Date.now()
  await caller.page.getByTestId("call-button").click()
  const rb = await waitFrame(callee, "call_ring", since, 10_000, (f) => f.page === 1)
  if (!rb) problems.push("(b) no ring on tab 2")
  const hangAt = Date.now()
  await leaveCall(caller.page)
  const c0 = await waitFrame(callee, "call_ring_cancel", hangAt, 5_000, (f) => f.page === 0)
  const c1 = await waitFrame(callee, "call_ring_cancel", hangAt, 5_000, (f) => f.page === 1)
  notes.callerHangupCancelMs = [c0 ? c0.at - hangAt : null, c1 ? c1.at - hangAt : null]
  if (!c0 || !c1 || c0.at - hangAt > 2000 || c1.at - hangAt > 2000)
    problems.push("hang-up cancel late or missing")
  await sleep(1500)

  // (c) decline on tab 2: tab 1 stops, exactly one declined line for this call
  since = Date.now()
  await caller.page.getByTestId("call-button").click()
  const ring = await waitFrame(callee, "call_ring", since, 10_000, (f) => f.page === 1)
  if (!ring) problems.push("(c) no ring on tab 2")
  const callId = String(ring?.data.callId ?? "")
  await expect(tab2.getByTestId("call-ring-decline")).toBeVisible()
  const declineAt = Date.now()
  await tab2.getByTestId("call-ring-decline").click()
  await expect(callee.page.getByTestId("call-ring-toast")).toBeHidden({ timeout: 5_000 })
  notes.declineElsewhereHiddenMs = Date.now() - declineAt
  await expect(caller.page.getByTestId("call-panel")).toBeHidden({ timeout: 15_000 })
  await sleep(2000)
  const lines = (await ringLines(caller)).filter((l) => l.callId === callId)
  notes.declinedLinesForCall = lines
  if (lines.length !== 1 || lines[0]?.type !== "call_declined")
    problems.push(`declined lines: ${JSON.stringify(lines)}`)
  await shot(caller.page, "thread-declined-line")
  await tab2.close()
  callee.pages.pop()

  record({
    criterion: "S2",
    result: problems.length === 0 ? "PASS" : "FAIL",
    number: `answer elsewhere: other tab stopped in ${notes.answerElsewhereToastHiddenMs} ms; caller hang-up cancel ${JSON.stringify(notes.callerHangupCancelMs)} ms; declined lines ${lines.length}`,
    evidence:
      "results/S2.json, screens/ring-toast-second-tab.png, screens/thread-declined-line.png",
    details: { ...notes, problems },
  })
  expect(problems).toEqual([])
})

test("S25 20 x two parallel starts -> one call", async () => {
  const problems: string[] = []
  const trials: Array<{ a: number; b: number; same: boolean }> = []
  for (let i = 0; i < 20; i++) {
    const [a, b] = await Promise.all([
      api<{ call: { id: string; startedBy: string }; token: string }>(
        caller,
        "POST",
        `/api/threads/${threadId}/calls`,
        {
          deviceId: `s25a${randomUUID().slice(0, 8)}`,
        },
      ),
      api<{ call: { id: string; startedBy: string }; token: string }>(
        callee,
        "POST",
        `/api/threads/${threadId}/calls`,
        {
          deviceId: `s25b${randomUUID().slice(0, 8)}`,
        },
      ),
    ])
    const ca = a.body.data as
      | { call?: { id: string; startedBy: string }; token?: string }
      | undefined
    const cb = b.body.data as
      | { call?: { id: string; startedBy: string }; token?: string }
      | undefined
    const same = Boolean(ca?.call?.id) && ca?.call?.id === cb?.call?.id
    trials.push({ a: a.status, b: b.status, same })
    if (!same || !ca?.token || !cb?.token)
      problems.push(`trial ${i}: ${a.status}/${b.status} ${ca?.call?.id} vs ${cb?.call?.id}`)
    const id = ca?.call?.id ?? cb?.call?.id
    if (id) {
      const starter = ca?.call?.startedBy === caller.userId ? caller : callee
      const end = await api(starter, "POST", `/api/calls/${id}/end`, {})
      if (end.status >= 300)
        problems.push(`trial ${i}: end ${end.status} ${JSON.stringify(end.body).slice(0, 200)}`)
    }
    await sleep(300)
  }
  const created = trials.filter((t) => t.a === 201 || t.b === 201).length
  record({
    criterion: "S25",
    result: problems.length === 0 ? "PASS" : "FAIL",
    number: `${trials.filter((t) => t.same).length}/20 trials one call (one 201 + one 200 in ${created})`,
    evidence: "results/S25.json",
    details: { trials, problems },
  })
  expect(problems).toEqual([])
})
