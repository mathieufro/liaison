// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Calls on a walk box, a member removed mid-call (spec S26 member half, D19).
// elodie (the admin) makes a group thread with tobias and amina; tobias starts
// a call there and amina joins from the Join bar. elodie removes amina from the
// thread in the thread header (the real UI; the admin may remove members).
// amina is out of the room within 5 s. Then the media server token amina was
// given when she joined (TTL 60 s, still valid) connects a bare LiveKit client
// straight to the media server, as a client that kept it would: it is let in
// (self-hosted LiveKit does not revoke tokens) and the server removes it again
// at `participant_joined`.

import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { type Browser, chromium, expect, test } from "@playwright/test"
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
let lucas: CallUser
let bare: Browser | null = null
let threadId: string

test.beforeAll(async () => {
  tobias = await launchUser("tobias", { wav: "en.wav" })
  amina = await launchUser("amina", { wav: "fr.wav" })
  lucas = await launchUser("lucas", { wav: "en2.wav" })
  elodie = await launchUser("elodie", { wav: "silence.wav" })
  threadId = await createThread([elodie, tobias, amina, lucas], "Calls walk, member removal")
  for (const u of [elodie, tobias, amina, lucas]) await openThread(u.page, threadId)
})

test.afterAll(async () => {
  await leaveCall(tobias.page).catch(() => {})
  await bare?.close()
  for (const u of [elodie, tobias, amina, lucas]) await u?.close()
})

test("S26 member half: removed from the thread mid-call, out within 5 s, its token kicked again", async () => {
  await tobias.page.getByTestId("call-button").click()
  await waitConnected(tobias.page)
  await expect(amina.page.getByTestId("call-join-bar")).toBeVisible({ timeout: 15_000 })
  await amina.page.getByTestId("call-join-bar-join").click()
  await waitConnected(amina.page)
  // lucas stays in the call with tobias, so the room lives on after amina is out
  await expect(lucas.page.getByTestId("call-join-bar")).toBeVisible({ timeout: 15_000 })
  await lucas.page.getByTestId("call-join-bar-join").click()
  await waitConnected(lucas.page)
  await expect(tobias.page.getByTestId("call-tile")).toHaveCount(3, { timeout: 15_000 })
  const grant = amina.grants.at(-1)
  if (!grant) throw new Error("no media grant seen on amina's join")
  await sleep(2000)

  // elodie (admin, the thread's creator) removes amina in the thread header
  await elodie.page.getByTestId("thread-header.actions").click()
  await elodie.page.getByRole("button", { name: /^Remove Amina/ }).click({ timeout: 10_000 })
  const t0 = Date.now()
  await elodie.page.getByRole("button", { name: "Remove", exact: true }).click({ timeout: 10_000 })
  let aminaOutMs: number | null = null
  let tileGoneMs: number | null = null
  await Promise.all([
    expect(amina.page.getByTestId("call-panel"))
      .toBeHidden({ timeout: 15_000 })
      .then(() => {
        aminaOutMs = Date.now() - t0
      })
      .catch(() => {}),
    expect(tobias.page.getByTestId("call-tile"))
      .toHaveCount(2, { timeout: 15_000 })
      .then(() => {
        tileGoneMs = Date.now() - t0
      })
      .catch(() => {}),
  ])
  await shot(tobias.page, "s26-member-removed-caller")
  await shot(amina.page, "s26-member-removed-amina")

  // the token amina held, used again by a bare client while it is still valid
  const tokenAgeMs = Date.now() - grant.at
  const umd = readFileSync(
    // the package exports only its ESM entry: the UMD build sits beside it in dist/
    join(
      dirname(createRequire(import.meta.url).resolve("livekit-client")),
      "livekit-client.umd.js",
    ),
    "utf8",
  )
  bare = await chromium.launch({ headless: true })
  const page = await (await bare.newContext()).newPage()
  await page.route("https://bare-client.test/**", (r) =>
    r.fulfill({ body: "<html><body>bare</body></html>", contentType: "text/html" }),
  )
  await page.goto("https://bare-client.test/")
  await page.addScriptTag({ content: umd })
  const reuse = await page.evaluate(
    async ({ url, token }) => {
      const LK = (window as unknown as { LivekitClient: typeof import("livekit-client") })
        .LivekitClient
      const room = new LK.Room()
      const t = performance.now()
      let disconnectedAfterMs: number | null = null
      let reason: string | null = null
      const gone = new Promise<void>((resolve) => {
        room.on(LK.RoomEvent.Disconnected, (r?: unknown) => {
          disconnectedAfterMs = Math.round(performance.now() - t)
          reason = r === undefined ? null : String(LK.DisconnectReason?.[r as number] ?? r)
          resolve()
        })
      })
      let connected = false
      let connectError: string | null = null
      try {
        await room.connect(url, token)
        connected = true
      } catch (err) {
        connectError = String(err).slice(0, 200)
      }
      const connectedAfterMs = Math.round(performance.now() - t)
      if (connected) await Promise.race([gone, new Promise((r) => setTimeout(r, 15_000))])
      const still = room.state
      await room.disconnect().catch(() => {})
      return { connected, connectError, connectedAfterMs, disconnectedAfterMs, reason, still }
    },
    { url: grant.url, token: grant.token },
  )
  const callerStillIn =
    (await tobias.page
      .getByTestId("call-panel")
      .getAttribute("data-call-phase")
      .catch(() => null)) === "connected"
  const kickedMs =
    reuse.connected && reuse.disconnectedAfterMs !== null
      ? reuse.disconnectedAfterMs - reuse.connectedAfterMs
      : null
  const refused = !reuse.connected
  const pass =
    callerStillIn &&
    aminaOutMs !== null &&
    (aminaOutMs as number) <= 5_000 &&
    tileGoneMs !== null &&
    (tileGoneMs as number) <= 5_000 &&
    (refused || (kickedMs !== null && kickedMs <= 5_000))
  record({
    criterion: "S26-member",
    result: pass ? "PASS" : "FAIL",
    number: `removed by the admin in the thread header: amina's panel gone ${aminaOutMs ?? "none"} ms, her tile gone at tobias ${tileGoneMs ?? "none"} ms; her token (age ${Math.round(tokenAgeMs / 1000)} s, TTL 60 s) reused by a bare client: ${refused ? `refused (${reuse.connectError})` : `admitted, removed ${kickedMs ?? "never"} ms after connecting (reason ${reuse.reason})`}; tobias and lucas still in the call: ${callerStillIn}`,
    evidence: "results/S26-member.json, screens/s26-member-removed-*.png",
    details: { aminaOutMs, tileGoneMs, tokenAgeMs, reuse, callerStillIn, callId: grant.callId },
  })
  expect(aminaOutMs).not.toBeNull()
  expect(aminaOutMs as unknown as number).toBeLessThanOrEqual(5_000)
  expect(tileGoneMs as unknown as number).toBeLessThanOrEqual(5_000)
  expect(refused || (kickedMs !== null && kickedMs <= 5_000)).toBe(true)
})
