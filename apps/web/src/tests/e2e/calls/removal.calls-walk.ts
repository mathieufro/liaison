// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Calls on a walk box, a member removed mid-call when only one other person is
// in it (spec S26, D19). elodie (the admin, not in the call) removes amina from
// a thread of three while amina and tobias are in its call:
//   - amina is out, and her page shows no call UI for that thread at once: no
//     call panel, no "Call in progress" bar, no Join (she no longer belongs to it);
//   - the call goes on for tobias alone: still connected past the 1:1 grace and
//     the stale-call sweep (30 s + the minute sweep), the room is not closed.

import { expect, test } from "@playwright/test"
import {
  type CallUser,
  createThread,
  launchUser,
  leaveCall,
  openThread,
  record,
  shot,
  sleep,
  waitConnected,
  walkConfigured,
} from "./walk-harness"

test.skip(!walkConfigured(), "needs a calls walk box (CALLS_WALK_* env)")
test.describe.configure({ mode: "serial" })

let tobias: CallUser
let amina: CallUser
let elodie: CallUser
let threadId: string

test.beforeAll(async () => {
  tobias = await launchUser("tobias", { wav: "en.wav" })
  amina = await launchUser("amina", { wav: "fr.wav" })
  elodie = await launchUser("elodie", { wav: "silence.wav" })
  threadId = await createThread([elodie, tobias, amina], "Calls walk, removal leaves one")
  for (const u of [elodie, tobias, amina]) await openThread(u.page, threadId)
})

test.afterAll(async () => {
  await leaveCall(tobias.page).catch(() => {})
  for (const u of [elodie, tobias, amina]) await u?.close()
})

test("S26 removal with one person left: the call goes on for them; the removed member sees no call UI", async () => {
  test.setTimeout(240_000)
  await tobias.page.getByTestId("call-button").click()
  await waitConnected(tobias.page)
  await expect(amina.page.getByTestId("call-join-bar")).toBeVisible({ timeout: 15_000 })
  await amina.page.getByTestId("call-join-bar-join").click()
  await waitConnected(amina.page)
  await expect(tobias.page.getByTestId("call-tile")).toHaveCount(2, { timeout: 15_000 })
  await sleep(2000)

  await elodie.page.getByTestId("thread-header.actions").click()
  await elodie.page.getByRole("button", { name: /^Remove Amina/ }).click({ timeout: 10_000 })
  const t0 = Date.now()
  await elodie.page.getByRole("button", { name: "Remove", exact: true }).click({ timeout: 10_000 })

  let aminaOutMs: number | null = null
  let callUiGoneMs: number | null = null
  await Promise.all([
    expect(amina.page.getByTestId("call-panel"))
      .toBeHidden({ timeout: 15_000 })
      .then(() => {
        aminaOutMs = Date.now() - t0
      })
      .catch(() => {}),
    expect
      .poll(
        async () =>
          (await amina.page.getByTestId("call-join-bar").count()) +
          (await amina.page.getByTestId("call-join-bar-join").count()) +
          (await amina.page
            .locator('[data-testid="call-card"][data-call-status="active"]:visible')
            .count()),
        { timeout: 15_000, intervals: [100] },
      )
      .toBe(0)
      .then(() => {
        callUiGoneMs = Date.now() - t0
      })
      .catch(() => {}),
  ])
  await shot(amina.page, "s26-removal-amina")

  // Watch amina's page for a while: the bar must not come back from a card or an event.
  let barSeenAgain = false
  for (let i = 0; i < 10; i++) {
    await sleep(1000)
    if ((await amina.page.getByTestId("call-join-bar-join").count()) > 0) barSeenAgain = true
  }

  // tobias alone: still in past the 1:1 grace (30 s) and a sweep (every minute).
  const watchUntil = Date.now() + 80_000
  let tobiasDroppedAtMs: number | null = null
  while (Date.now() < watchUntil) {
    const phase = await tobias.page
      .getByTestId("call-panel")
      .getAttribute("data-call-phase")
      .catch(() => null)
    if (phase !== "connected") {
      tobiasDroppedAtMs = Date.now() - t0
      break
    }
    await sleep(2000)
  }
  await shot(tobias.page, "s26-removal-tobias-alone")
  const stillInAfterMs = Date.now() - t0

  const pass =
    tobiasDroppedAtMs === null &&
    aminaOutMs !== null &&
    (aminaOutMs as number) <= 5_000 &&
    callUiGoneMs !== null &&
    (callUiGoneMs as number) <= 5_000 &&
    !barSeenAgain
  record({
    criterion: "S26-removal-one-left",
    result: pass ? "PASS" : "FAIL",
    number: `amina removed by the admin (not in the call): her call panel gone ${aminaOutMs ?? "never"} ms, every call UI of the thread gone from her page ${callUiGoneMs ?? "never"} ms, Join back in the next 10 s: ${barSeenAgain}; tobias alone ${tobiasDroppedAtMs === null ? `still connected ${Math.round(stillInAfterMs / 1000)} s after the removal` : `dropped at ${tobiasDroppedAtMs} ms`}`,
    evidence: "results/S26-removal-one-left.json, screens/s26-removal-*.png",
    details: { aminaOutMs, callUiGoneMs, barSeenAgain, tobiasDroppedAtMs, stillInAfterMs },
  })
  expect(tobiasDroppedAtMs).toBeNull()
  expect(aminaOutMs as unknown as number).toBeLessThanOrEqual(5_000)
  expect(callUiGoneMs as unknown as number).toBeLessThanOrEqual(5_000)
  expect(barSeenAgain).toBe(false)
})
