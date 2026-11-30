// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Calls on a walk box, guests (spec S15, S26 guest half; D22). Two members in
// a call; one invites an outside address from the panel; a third browser with
// no account opens the mailed link, types a name, takes the emailed code and
// joins; the members see the guest's tile and the guest is in the call. The
// member withdraws the guest: the guest is out of the room within 5 s and
// cannot rejoin. After the call ends, the link says "This call has ended".
//
// The link and the code are read from the box's mail sink (Mailpit, nothing
// leaves the box) over CALLS_WALK_SSH.

import { type Browser, chromium, expect, type Page, test } from "@playwright/test"
import {
  boxShell,
  type CallUser,
  createThread,
  launchUser,
  openThread,
  record,
  shot,
  sleep,
  waitConnected,
  waitFrame,
  walk,
  walkConfigured,
} from "./walk-harness"

test.skip(
  !walkConfigured() || !process.env.CALLS_WALK_SSH,
  "needs a calls walk box (CALLS_WALK_* env, CALLS_WALK_SSH)",
)
test.describe.configure({ mode: "serial" })

let tobias: CallUser
let amina: CallUser
let guestBrowser: Browser | null = null
let guest: Page
let threadId: string
const GUEST_EMAIL = `guest-${Date.now()}@outside.example`

/** The newest mail to `to` whose subject matches, from the box's mail sink (Mailpit). */
function mailBody(to: string, subject: RegExp, sinceIso: string): string | null {
  const q = encodeURIComponent(`to:${to}`)
  const list = JSON.parse(
    boxShell(`curl -s 'http://127.0.0.1:8025/api/v1/search?query=${q}&limit=20'`) || "{}",
  ) as { messages?: Array<{ ID: string; Subject: string; Created: string }> }
  const hit = (list.messages ?? [])
    .filter((m) => subject.test(m.Subject) && Date.parse(m.Created) >= Date.parse(sinceIso))
    .sort((x, y) => Date.parse(y.Created) - Date.parse(x.Created))[0]
  if (!hit) return null
  const msg = JSON.parse(boxShell(`curl -s 'http://127.0.0.1:8025/api/v1/message/${hit.ID}'`)) as {
    Text?: string
    HTML?: string
  }
  return msg.Text || msg.HTML || null
}

async function waitMail(to: string, subject: RegExp, sinceIso: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const b = mailBody(to, subject, sinceIso)
    if (b) return b
    await sleep(1000)
  }
  throw new Error(`no "${subject}" mail to ${to} in the box log`)
}

test.beforeAll(async () => {
  tobias = await launchUser("tobias")
  amina = await launchUser("amina")
  threadId = await createThread([tobias, amina], null)
  await openThread(tobias.page, threadId)
  await openThread(amina.page, threadId)
})

test.afterAll(async () => {
  await guestBrowser?.close().catch(() => {})
  await tobias?.close()
  await amina?.close()
})

test("S15: a guest invited from the call joins by link and code, without an account", async () => {
  const since = new Date(Date.now() - 5_000).toISOString()
  const t0 = Date.now()
  await tobias.page.getByTestId("call-button").click()
  const ring = await waitFrame(amina, "call_ring", t0, 10_000)
  if (!ring) throw new Error("amina got no call_ring")
  await amina.page.getByTestId("call-ring-answer").click()
  await waitConnected(tobias.page)
  await waitConnected(amina.page)

  await tobias.page.getByTestId("call-guest-invite-trigger").click()
  await tobias.page.getByTestId("call-guest-invite-input").fill(GUEST_EMAIL)
  await tobias.page.getByTestId("call-guest-invite-send").click()
  await expect(tobias.page.getByTestId("call-guest-invite-note")).toContainText(GUEST_EMAIL)
  await shot(tobias.page, "guest-invite-panel")
  await tobias.page.keyboard.press("Escape")

  const linkMail = await waitMail(GUEST_EMAIL, /call/i, since)
  const token = decodeURIComponent(linkMail.match(/#t=([A-Za-z0-9_%-]+)/)?.[1] ?? "")
  expect(token).not.toBe("")

  guestBrowser = await chromium.launch({
    headless: true,
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
  })
  const ctx = await guestBrowser.newContext({
    baseURL: walk.base,
    permissions: ["microphone", "camera"],
  })
  guest = await ctx.newPage()
  await guest.goto(`/a#t=${encodeURIComponent(token)}`)
  await expect(guest.getByTestId("call-guest-page")).toBeVisible({ timeout: 30_000 })
  // The call alone: no conversation, no document steps.
  await expect(guest.getByTestId("client-action-doc")).toHaveCount(0)
  await guest.getByTestId("call-guest-name").fill("Gail Guest")
  await guest.getByTestId("call-guest-mic-test").click()
  await shot(guest, "guest-intro")
  const codeSince = new Date(Date.now() - 2_000).toISOString()
  await guest.getByTestId("call-guest-send-code").click()
  await expect(guest.getByTestId("call-guest-code-sent")).toBeVisible()
  const codeMail = await waitMail(GUEST_EMAIL, /code/i, codeSince)
  const code = codeMail.match(/\b(\d{6})\b/)?.[1] ?? ""
  expect(code).toMatch(/^\d{6}$/)
  await guest.getByTestId("call-guest-code").fill(code)
  const joinAt = Date.now()
  await guest.getByTestId("call-guest-join").click()
  await expect(guest.getByTestId("call-guest-in-call")).toBeVisible({ timeout: 30_000 })
  // The members see the guest's tile.
  await expect(tobias.page.getByTestId("call-tile")).toHaveCount(3, { timeout: 20_000 })
  const joinMs = Date.now() - joinAt
  await shot(guest, "guest-in-call")
  await shot(tobias.page, "member-sees-guest")
  record({
    criterion: "S15",
    result: "PASS",
    number: `guest joined, members saw the tile ${joinMs} ms after Join`,
    evidence: "guests.calls-walk.ts: invite from the panel, link + code from the box log, 3 tiles",
  })
})

test("S26 guest half: a withdrawn guest is out of the room within 5 s and cannot rejoin", async () => {
  await tobias.page.getByTestId("call-guest-invite-trigger").click()
  const row = tobias.page.locator('[data-testid^="call-guest-row-"]').first()
  await expect(row).toContainText("In the call", { timeout: 15_000 })
  const withdraw = tobias.page.locator('[data-testid^="call-guest-withdraw-"]').first()
  const t0 = Date.now()
  await withdraw.click()
  await expect(guest.getByTestId("call-guest-left")).toBeVisible({ timeout: 5_000 })
  const outMs = Date.now() - t0
  await expect(tobias.page.getByTestId("call-tile")).toHaveCount(2, { timeout: 10_000 })
  await guest.getByTestId("call-guest-rejoin").click()
  await expect(guest.getByTestId("call-guest-withdrawn")).toBeVisible({ timeout: 15_000 })
  await shot(guest, "guest-withdrawn")
  record({
    criterion: "S26-guest",
    result: outMs <= 5_000 ? "PASS" : "FAIL",
    number: `guest out ${outMs} ms after Withdraw; rejoin refused`,
    evidence: "guests.calls-walk.ts",
  })
  await tobias.page.keyboard.press("Escape")
})

test("the link of an ended call says This call has ended", async () => {
  // A second guest, invited while the call runs, opens the link after it ended.
  const since = new Date(Date.now() - 5_000).toISOString()
  const late = `late-${Date.now()}@outside.example`
  await tobias.page.getByTestId("call-guest-invite-trigger").click()
  await tobias.page.getByTestId("call-guest-invite-input").fill(late)
  await tobias.page.getByTestId("call-guest-invite-send").click()
  await expect(tobias.page.getByTestId("call-guest-invite-note")).toContainText(late)
  await tobias.page.keyboard.press("Escape")
  const mail = await waitMail(late, /call/i, since)
  const token = decodeURIComponent(mail.match(/#t=([A-Za-z0-9_%-]+)/)?.[1] ?? "")
  await tobias.page.getByTestId("call-leave").click()
  await expect(tobias.page.getByTestId("call-panel")).toBeHidden({ timeout: 15_000 })
  await expect(amina.page.getByTestId("call-panel")).toBeHidden({ timeout: 15_000 })
  // A fresh browser of the late guest (the first guest's tab keeps its own page).
  const lateCtx = await (guestBrowser as Browser).newContext({ baseURL: walk.base })
  const lateGuest = await lateCtx.newPage()
  await lateGuest.goto(`/a#t=${encodeURIComponent(token)}`)
  await expect(lateGuest.getByTestId("call-guest-ended")).toHaveText("This call has ended", {
    timeout: 20_000,
  })
  await shot(lateGuest, "guest-call-ended")
  record({
    criterion: "S15-ended",
    result: "PASS",
    number: "ended call's link: This call has ended",
    evidence: "guests.calls-walk.ts",
  })
})
