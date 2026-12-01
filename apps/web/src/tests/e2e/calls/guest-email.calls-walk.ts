// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Calls on a walk box: a guest emailed the summary and transcript (D66). Two
// members in a transcribed call invite two guests from the panel: one with
// "Email them the summary and transcript after the call" ticked, one without.
// Both join by link and code, the call panel names the one who will be
// emailed, everyone leaves. Once the call is finalised:
//   D66-1 the invite form's option, off by default (screenshot)
//   D66-2 the call panel's notice next to Transcribing (screenshot)
//   D66-3 the box's mail sink holds exactly one summary-and-transcript email,
//         to the guest who asked, none to the other (body + attachment saved)
//   D66-4 a finaliser retry, a direct resend and the minute sweep send no
//         second email
//
// Mail is read from the box's sink (Mailpit, nothing leaves the box) over
// CALLS_WALK_SSH.

import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { type Browser, chromium, expect, type Page, test } from "@playwright/test"
import {
  api,
  boxShell,
  type CallUser,
  callSurface,
  createThread,
  launchUser,
  leaveCall,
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
const browsers: Browser[] = []
let threadId = ""
let callId = ""
const STAMP = Date.now()
const ASKED = { email: `asked-${STAMP}@outside.example`, name: "Gail Asked" }
const PLAIN = { email: `plain-${STAMP}@outside.example`, name: "Pat Plain" }
const NOTES_SUBJECT = /^(Summary and transcript|Transcript):/

interface SinkMessage {
  ID: string
  Subject: string
  Created: string
  To?: Array<{ Address: string }>
}

function sinkSearch(to: string): SinkMessage[] {
  const q = encodeURIComponent(`to:${to}`)
  const list = JSON.parse(
    boxShell(`curl -s 'http://127.0.0.1:8025/api/v1/search?query=${q}&limit=50'`) || "{}",
  ) as { messages?: SinkMessage[] }
  return list.messages ?? []
}

function sinkMessage(id: string): {
  Text?: string
  HTML?: string
  Subject?: string
  Attachments?: Array<{ FileName: string; ContentType: string; Size: number; PartID: string }>
} {
  return JSON.parse(boxShell(`curl -s 'http://127.0.0.1:8025/api/v1/message/${id}'`))
}

async function waitMail(to: string, subject: RegExp, sinceIso: string, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const hit = sinkSearch(to)
      .filter((m) => subject.test(m.Subject) && Date.parse(m.Created) >= Date.parse(sinceIso))
      .sort((x, y) => Date.parse(y.Created) - Date.parse(x.Created))[0]
    if (hit) return { hit, msg: sinkMessage(hit.ID) }
    await sleep(1500)
  }
  throw new Error(`no "${subject}" mail to ${to} in the sink`)
}

const notesTo = (to: string) => sinkSearch(to).filter((m) => NOTES_SUBJECT.test(m.Subject))

/** A guest's browser: open the mailed link, name, code, join. */
async function guestJoins(who: { email: string; name: string }, since: string): Promise<Page> {
  const linkMail = await waitMail(who.email, /call/i, since)
  const body = linkMail.msg.Text || linkMail.msg.HTML || ""
  const token = decodeURIComponent(body.match(/#t=([A-Za-z0-9_%-]+)/)?.[1] ?? "")
  expect(token).not.toBe("")
  const browser = await chromium.launch({
    headless: true,
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
  })
  browsers.push(browser)
  const ctx = await browser.newContext({ baseURL: walk.base, permissions: ["microphone"] })
  const page = await ctx.newPage()
  await page.goto(`/a#t=${encodeURIComponent(token)}`)
  await expect(page.getByTestId("call-guest-page")).toBeVisible({ timeout: 30_000 })
  await page.getByTestId("call-guest-name").fill(who.name)
  const codeSince = new Date(Date.now() - 2_000).toISOString()
  await page.getByTestId("call-guest-send-code").click()
  await expect(page.getByTestId("call-guest-code-sent")).toBeVisible()
  const codeMail = await waitMail(who.email, /code/i, codeSince)
  const code = (codeMail.msg.Text ?? "").match(/\b(\d{6})\b/)?.[1] ?? ""
  expect(code).toMatch(/^\d{6}$/)
  await page.getByTestId("call-guest-code").fill(code)
  await page.getByTestId("call-guest-join").click()
  await expect(page.getByTestId("call-guest-in-call")).toBeVisible({ timeout: 30_000 })
  return page
}

/** The org of a session, from its access token's claims. */
function orgOf(u: CallUser): string {
  const claims = JSON.parse(
    Buffer.from(u.bearer().split(".")[1] ?? "", "base64url").toString("utf8"),
  ) as { orgId?: string; org_id?: string; org?: string }
  const org = claims.orgId ?? claims.org_id ?? claims.org ?? ""
  if (!org) throw new Error(`no org in the token claims: ${Object.keys(claims).join(", ")}`)
  return org
}

/** Run a module function in the box's app container (the finaliser's own code path). */
function inApp(script: string): string {
  const c = "$(docker ps -q --filter label=com.docker.compose.service=app | head -n 1)"
  const b64 = Buffer.from(script).toString("base64")
  // The app container's root is read-only: the script goes to its /tmp through stdin.
  return boxShell(
    `echo ${b64} | base64 -d | docker exec -i ${c} sh -c 'cat > /tmp/d66-retry.ts' && docker exec -w /app/apps/api ${c} timeout 60 bun /tmp/d66-retry.ts`,
  )
}

test.beforeAll(async () => {
  tobias = await launchUser("tobias", { wav: "en.wav" })
  amina = await launchUser("amina", { wav: "fr.wav" })
  // The summary runs on Auto: the admin picks a model when Auto has none (as the D64 walk).
  const elodie = await launchUser("elodie", { wav: "silence.wav" })
  const set = await api(elodie, "PATCH", "/api/settings/calls", { transcriptionDefault: true })
  const cap = await api<{ transcription: { available: boolean; reasons: string[] } }>(
    elodie,
    "GET",
    "/api/settings/calls",
  )
  if (set.status >= 300 || !cap.body.data?.transcription.available)
    throw new Error(`transcription unavailable: ${set.status} ${JSON.stringify(cap.body)}`)
  type ModelsState = {
    auto: { resolvedKey: string | null }
    models: Array<{ key: string; available: boolean }>
  }
  const models = await api<ModelsState>(elodie, "GET", "/api/settings/ai/models")
  if (!models.body.data?.auto.resolvedKey) {
    let usable = (models.body.data?.models ?? []).filter((m) => m.available).map((m) => m.key)
    if (usable.length === 0) {
      // A cheap flash model the catalogue offers today.
      const cat = await api<{ models: Array<{ upstreamId: string; addable: boolean }> }>(
        elodie,
        "GET",
        "/api/settings/ai/openrouter/catalogue?q=flash",
      )
      const upstreamId =
        cat.body.data?.models.find((m) => m.addable && /gemini.*flash/i.test(m.upstreamId))
          ?.upstreamId ?? cat.body.data?.models.find((m) => m.addable)?.upstreamId
      if (!upstreamId) throw new Error(`no catalogue model: ${cat.status}`)
      const added = await api(elodie, "POST", "/api/settings/ai/openrouter/models", { upstreamId })
      if (added.status >= 300)
        throw new Error(
          `model not added: ${added.status} ${JSON.stringify(added.body).slice(0, 300)}`,
        )
      const again = await api<ModelsState>(elodie, "GET", "/api/settings/ai/models")
      usable = (again.body.data?.models ?? []).filter((m) => m.available).map((m) => m.key)
    }
    const pick = usable.find((k) => /flash/i.test(k)) ?? usable[0]
    if (!pick) throw new Error("no model for Auto")
    const auto = await api(elodie, "PATCH", "/api/settings/ai/models", { autoModelKey: pick })
    if (auto.status >= 300) throw new Error(`Auto not set: ${auto.status}`)
  }
  await elodie.close()
  threadId = await createThread([tobias, amina], null)
  await openThread(tobias.page, threadId)
  await openThread(amina.page, threadId)
})

test.afterAll(async () => {
  for (const b of browsers) await b.close().catch(() => {})
  await tobias?.close()
  await amina?.close()
})

test("D66: one guest asked for the email, one not; exactly one email, once", async () => {
  test.setTimeout(15 * 60_000)
  const since = new Date(Date.now() - 5_000).toISOString()
  const t0 = Date.now()
  await tobias.page.getByTestId("call-button").click()
  const ring = await waitFrame(amina, "call_ring", t0, 10_000)
  if (!ring) throw new Error("amina got no call_ring")
  await amina.page.getByTestId("call-ring-answer").click()
  await waitConnected(tobias.page)
  await waitConnected(amina.page)
  callId = tobias.callIds.at(-1) ?? ""

  // D66-1: the option, off by default; ticked for one guest only.
  // The stage view keeps Invite a guest in its More menu; the panel shows it directly.
  const more = tobias.page.getByTestId("call-stage-more")
  if (await more.isVisible()) await more.click()
  await tobias.page.getByTestId("call-guest-invite-trigger").click()
  const box = tobias.page.getByTestId("call-guest-email-after-call-input")
  await expect(box).not.toBeChecked()
  await shot(tobias.page, "d66-invite-option-default-off")
  await tobias.page.getByTestId("call-guest-invite-input").fill(ASKED.email)
  await box.check()
  await shot(tobias.page, "d66-invite-option-ticked")
  await tobias.page.getByTestId("call-guest-invite-send").click()
  await expect(tobias.page.getByTestId("call-guest-invite-note")).toContainText(ASKED.email)
  await expect(box).not.toBeChecked()
  await tobias.page.getByTestId("call-guest-invite-input").fill(PLAIN.email)
  await tobias.page.getByTestId("call-guest-invite-send").click()
  await expect(tobias.page.getByTestId("call-guest-invite-note")).toContainText(PLAIN.email)
  await tobias.page.keyboard.press("Escape")
  record({
    criterion: "D66-1",
    result: "PASS",
    number: "option unticked by default; reset after each invite",
    evidence: "screens/d66-invite-option-default-off.png, screens/d66-invite-option-ticked.png",
  })

  const asked = await guestJoins(ASKED, since)
  const plain = await guestJoins(PLAIN, since)

  // D66-2: everyone in the call reads who will be emailed, next to Transcribing.
  for (const u of [tobias, amina]) {
    await expect(
      u.page
        .getByTestId("call-stage-transcribing")
        .or(u.page.getByTestId("call-transcribing-badge")),
    ).toBeVisible()
    await expect(
      u.page
        .getByTestId("call-stage-emailed-after-call")
        .or(u.page.getByTestId("call-emailed-after-call")),
    ).toHaveText(`Summary and transcript will be emailed to ${ASKED.name}`, { timeout: 15_000 })
  }
  await shot(tobias.page, "d66-call-notice-tobias")
  await shot(amina.page, "d66-call-notice-amina")
  const notice = await amina.page
    .getByTestId("call-stage-emailed-after-call")
    .or(amina.page.getByTestId("call-emailed-after-call"))
    .textContent()
  record({
    criterion: "D66-2",
    result: "PASS",
    number: notice ?? "",
    evidence: "screens/d66-call-notice-tobias.png, screens/d66-call-notice-amina.png",
  })

  // Talk, then everyone leaves: the guests first, then the members.
  await sleep(25_000)
  for (const g of [asked, plain]) await g.getByTestId("call-guest-leave").click()
  await leaveCall(amina.page)
  // A 1:1 call ends when the other member leaves; leave only if it is still up.
  await expect(callSurface(tobias.page))
    .toBeHidden({ timeout: 20_000 })
    .catch(() => leaveCall(tobias.page))
  const hangup = Date.now()

  // The card's Summary link: the finaliser wrote the documents.
  const card = tobias.page.locator(`[data-testid="call-card"][data-call-id="${callId}"]`)
  await expect(card.getByTestId("call-card-summary")).toBeVisible({ timeout: 300_000 })
  const finalisedMs = Date.now() - hangup

  // D66-3: one email to the guest who asked, none to the other.
  const mail = await waitMail(ASKED.email, NOTES_SUBJECT, since, 60)
  const mailMs = Date.now() - hangup
  const html = mail.msg.HTML ?? ""
  const shotPage = await (browsers[0] as Browser).newPage()
  await shotPage.setContent(html)
  await shotPage.screenshot({
    path: join(walk.evidence, "screens", "d66-email-asked-guest.png"),
    fullPage: true,
  })
  await shotPage.close()
  writeFileSync(join(walk.evidence, "results", "d66-email-asked-guest.txt"), mail.msg.Text ?? "")
  const attachments = (mail.msg.Attachments ?? []).map((a) => ({
    name: a.FileName,
    type: a.ContentType,
    size: a.Size,
  }))
  const transcript = attachments[0]
    ? boxShell(
        `curl -s 'http://127.0.0.1:8025/api/v1/message/${mail.hit.ID}/part/${mail.msg.Attachments?.[0]?.PartID}'`,
      )
    : ""
  writeFileSync(join(walk.evidence, "results", "d66-email-transcript.txt"), transcript)
  const askedCount = notesTo(ASKED.email).length
  const plainCount = notesTo(PLAIN.email).length
  const pass3 =
    askedCount === 1 &&
    plainCount === 0 &&
    attachments.some((a) => a.name === "transcript.txt") &&
    transcript.includes(":")
  record({
    criterion: "D66-3",
    result: pass3 ? "PASS" : "FAIL",
    number: `asked guest ${askedCount} email, other guest ${plainCount}; card ${Math.round(finalisedMs / 1000)} s, email ${Math.round(mailMs / 1000)} s after the hang-up`,
    evidence:
      "screens/d66-email-asked-guest.png, results/d66-email-asked-guest.txt, results/d66-email-transcript.txt",
    details: { subject: mail.hit.Subject, attachments, callId },
  })
  expect(askedCount).toBe(1)
  expect(plainCount).toBe(0)

  // D66-4: a finaliser retry (the job again: the call is already finalised), a direct resend,
  // and the minute sweep send nothing more.
  const out = inApp(`
    const { finaliseCall } = await import("/app/apps/api/src/modules/calls/finalise.ts")
    const { mailGuestCallNotes } = await import("/app/apps/api/src/modules/calls/guest-mail.ts")
    const orgId = ${JSON.stringify(orgOf(tobias))}
    const callId = ${JSON.stringify(callId)}
    const retry = await finaliseCall({ orgId, callId, rearm: false })
    const resend = await mailGuestCallNotes(orgId, callId)
    console.log("D66RESULT " + JSON.stringify({ retry, resend }))
    process.exit(0)
  `)
  const result = JSON.parse(out.split("D66RESULT ")[1]?.split("\n")[0] ?? "{}") as {
    retry?: string
    resend?: number
  }
  await sleep(75_000)
  const afterCount = notesTo(ASKED.email).length
  const pass4 = result.retry === "already" && result.resend === 0 && afterCount === 1
  record({
    criterion: "D66-4",
    result: pass4 ? "PASS" : "FAIL",
    number: `finaliser retry -> ${result.retry}, direct resend -> ${result.resend} sent, sink after a minute sweep: ${afterCount} email`,
    evidence: "results/D66-4.json",
    details: { result, afterCount },
  })
  expect(pass4).toBe(true)
})
