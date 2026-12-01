// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE CALL STAGE ON A WALK BOX (S33-S36, S5 layers). Up to nine people, each
// in a headless Chromium with a camera clip of their own
// (CALLS_VIDEO_DIR/<persona>.y4m: four 1280x720 publishers, so simulcast has
// a high layer to send, the others 640x360 to keep one machine's CPU in
// budget) and a voice (CALLS_AUDIO_DIR/<persona>.wav; two personas carry
// silence, so an open mic with no voice shows no icon and no glow). The
// viewer (elodie) is shot at 1440x900 and 1920x1080, light and dark: alone,
// two people (self-view inside the other's tile), 4 / 6 / 9 cameras with a
// speaker talking on an OPEN mic, the speaker stage following turns, the
// received layer of every tile (getStats per element), fullscreen with the
// bar hidden and shown, a share of a real app page (its scale), the chat
// beside a share, the presenter's own view and the minimised strip. The
// viewer's recording is cut to the speaker turns.
//
// Extra environment: CALLS_VIDEO_DIR (the .y4m clips), CALLS_EVIDENCE_DIR
// (screens/, results/ and the recording go there).

import { mkdirSync, readdirSync, renameSync } from "node:fs"
import { join } from "node:path"
import { expect, type Page, test } from "@playwright/test"
import {
  type CallUser,
  createThread,
  launchUser,
  openThread,
  record,
  shot,
  sleep,
  waitConnected,
  walk,
  walkConfigured,
} from "./walk-harness"

const videoDir = process.env.CALLS_VIDEO_DIR ?? ""
/** Joined in this order; the first four publish 720p. */
const PEOPLE = ["tobias", "amina", "lucas", "henrik", "margot", "giulia", "noemie", "joel"] as const
/** Open mics that carry no voice (the "no icon = live mic" proof). */
const SILENT = new Set(["noemie", "joel"])
const SHARE_TAB = "Dealer price list Q4"
const SHARE_TAB_2 = "Shipping plan week 49"

// Headless Chromium cannot capture another tab (the tab-capture title flag is
// ignored and the fake device shares a test pattern), so a sharer's screen is
// a canvas track fed with screenshots of a real page of the app open in a
// second tab: the same pixels a tab capture would send, at 1440x900.
const SHARE_SHIM = `(() => {
  const md = navigator.mediaDevices
  if (!md || window.__paintShare) return
  let canvas = null
  md.getDisplayMedia = async () => {
    canvas = document.createElement("canvas")
    canvas.width = 1440
    canvas.height = 900
    const g = canvas.getContext("2d")
    g.fillStyle = "#fff"
    g.fillRect(0, 0, 1440, 900)
    const stream = canvas.captureStream(5)
    stream.getVideoTracks()[0].contentHint = "detail"
    return stream
  }
  window.__paintShare = async (b64) => {
    if (!canvas) return
    const img = new Image()
    img.src = "data:image/jpeg;base64," + b64
    await img.decode()
    canvas.getContext("2d").drawImage(img, 0, 0, 1440, 900)
  }
})()`

/** Feeds the sharer's canvas with the page's pixels until stopped. */
function pumpShare(doc: Page, call: Page): () => void {
  let on = true
  void (async () => {
    while (on) {
      const shotBuf = await doc.screenshot({ type: "jpeg", quality: 88 }).catch(() => null)
      if (shotBuf) {
        await call
          .evaluate(
            (b64) =>
              (window as unknown as { __paintShare: (b: string) => Promise<void> }).__paintShare(
                b64,
              ),
            shotBuf.toString("base64"),
          )
          .catch(() => {})
      }
      await sleep(600)
    }
  })()
  return () => {
    on = false
  }
}

test.skip(!walkConfigured() || !videoDir, "no calls walk box / video clips configured")

async function stageOf(page: Page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-testid="call-stage"]') as HTMLElement | null
    if (!el) return null
    const speaking = [...document.querySelectorAll('[data-speaking="true"]')].map(
      (t) => (t as HTMLElement).dataset.identity ?? "",
    )
    const stage = document.querySelector(
      '[data-testid="call-stage-tile-stage"]',
    ) as HTMLElement | null
    const area = document.querySelector('[data-testid="call-stage-area"]')?.getBoundingClientRect()
    const tiles = [...document.querySelectorAll('[data-testid^="call-stage-tile-"]')].map((t) => {
      const r = t.getBoundingClientRect()
      return {
        size: (t as HTMLElement).dataset.testid?.replace("call-stage-tile-", ""),
        identity: (t as HTMLElement).dataset.identity,
        kind: (t as HTMLElement).dataset.kind,
        picture: (t as HTMLElement).dataset.picture,
        x: Math.round(r.x),
        y: Math.round(r.y),
        w: Math.round(r.width),
        h: Math.round(r.height),
      }
    })
    return {
      layout: el.dataset.layout,
      reason: el.dataset.stageReason,
      controls: el.dataset.controls,
      stage: stage ? `${stage.dataset.identity}:${stage.dataset.kind}` : null,
      area: area ? { w: Math.round(area.width), h: Math.round(area.height) } : null,
      sidebarFolded: Boolean(document.querySelector("[data-folded-for-call]")),
      speaking,
      tiles,
    }
  })
}

/**
 * No two tiles overlap and none leaves the stage area (S35); the floating
 * self-view is either fully inside ONE tile or outside all of them, never
 * straddling an edge (design review B2c).
 */
async function overlapFree(page: Page): Promise<{ ok: boolean; why: string }> {
  return page.evaluate(() => {
    const area = document.querySelector('[data-testid="call-stage-area"]')?.getBoundingClientRect()
    const rects = [
      ...document.querySelectorAll(
        '[data-testid="call-stage-tile-grid"], [data-testid="call-stage-tile-stage"], [data-testid="call-stage-tile-film"]',
      ),
    ].map((t) => t.getBoundingClientRect())
    if (!area) return { ok: false, why: "no area" }
    for (const r of rects) {
      if (
        r.left < area.left - 1 ||
        r.right > area.right + 1 ||
        r.top < area.top - 1 ||
        r.bottom > area.bottom + 1
      )
        return { ok: false, why: `tile outside the area ${JSON.stringify(r)}` }
    }
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]
        const b = rects[j]
        if (
          a.left < b.right - 1 &&
          b.left < a.right - 1 &&
          a.top < b.bottom - 1 &&
          b.top < a.bottom - 1
        )
          return { ok: false, why: `tiles ${i} and ${j} overlap` }
      }
    const self = document.querySelector('[data-testid="call-stage-self-view"]')
    if (self) {
      const s = self.getBoundingClientRect()
      const inside = (r: DOMRect) =>
        s.left >= r.left - 1 &&
        s.right <= r.right + 1 &&
        s.top >= r.top - 1 &&
        s.bottom <= r.bottom + 1
      const touches = (r: DOMRect) =>
        s.left < r.right && r.left < s.right && s.top < r.bottom && r.top < s.bottom
      const hosts = rects.filter(inside)
      const touched = rects.filter(touches)
      if (!(hosts.length === 1 && touched.length === 1) && touched.length !== 0)
        return { ok: false, why: `self-view straddles a tile ${JSON.stringify(s)}` }
    }
    return { ok: true, why: "" }
  })
}

/**
 * The layer each tile receives: its element's size against the decoded frame
 * of the inbound RTP stream that feeds it (matched by track id), from the
 * viewer's own getStats (S5: big tiles high, small ones low).
 */
async function tileLayers(page: Page) {
  return page.evaluate(async () => {
    const pcs = (window as unknown as { __callPcs?: RTCPeerConnection[] }).__callPcs ?? []
    const inbound = new Map<string, { w: number; h: number; fps: number }>()
    for (const pc of pcs) {
      const stats = await pc.getStats()
      stats.forEach((s) => {
        if (s.type === "inbound-rtp" && s.kind === "video" && s.trackIdentifier)
          inbound.set(s.trackIdentifier, {
            w: s.frameWidth ?? 0,
            h: s.frameHeight ?? 0,
            fps: Math.round(s.framesPerSecond ?? 0),
          })
      })
    }
    return [...document.querySelectorAll('[data-testid^="call-stage-tile-"]')].map((t) => {
      const el = t as HTMLElement
      const v = el.querySelector("video") as HTMLVideoElement | null
      const track = (v?.srcObject as MediaStream | null)?.getVideoTracks()[0]
      const r = el.getBoundingClientRect()
      const rx = track ? inbound.get(track.id) : undefined
      return {
        size: el.dataset.testid?.replace("call-stage-tile-", ""),
        identity: el.dataset.identity?.split(":")[0].slice(0, 8),
        kind: el.dataset.kind,
        tile: `${Math.round(r.width)}x${Math.round(r.height)}`,
        received: rx ? `${rx.w}x${rx.h}@${rx.fps}` : track ? "local" : "none",
        receivedH: rx?.h ?? 0,
      }
    })
  })
}

/** The camera layers a publisher sends (rid, size, active), from its own getStats. */
async function sentLayers(page: Page) {
  return page.evaluate(async () => {
    const pcs = (window as unknown as { __callPcs?: RTCPeerConnection[] }).__callPcs ?? []
    const out: string[] = []
    for (const pc of pcs) {
      const stats = await pc.getStats()
      stats.forEach((s) => {
        if (s.type === "outbound-rtp" && s.kind === "video")
          out.push(
            `${s.rid ?? "-"}:${s.frameWidth ?? 0}x${s.frameHeight ?? 0}${s.active === false ? " off" : ""}${s.qualityLimitationReason && s.qualityLimitationReason !== "none" ? ` lim:${s.qualityLimitationReason}` : ""}`,
          )
      })
    }
    return out
  })
}

async function setTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((t) => {
    if (t === "light") document.documentElement.dataset.theme = "light"
    else delete document.documentElement.dataset.theme
  }, theme)
  await sleep(300)
}

async function both(page: Page, name: string): Promise<string[]> {
  await setTheme(page, "dark")
  const a = await shot(page, `${name}-dark`)
  await setTheme(page, "light")
  const b = await shot(page, `${name}-light`)
  await setTheme(page, "dark")
  return [a, b]
}

async function setMic(user: CallUser, on: boolean) {
  const mute = user.page.getByTestId("call-stage-mute")
  const pressed = (await mute.getAttribute("aria-pressed")) === "true" // pressed = muted
  if (pressed === on) await mute.click()
}

async function setCamera(user: CallUser, on: boolean) {
  const cam = user.page.getByTestId("call-stage-camera")
  if (((await cam.getAttribute("aria-pressed")) === "true") !== on) await cam.click()
}

/** The source page the sharer captures (SHARE_SHIM's canvas). */
const SHARE_SOURCE_W = 1440

/**
 * The shown share's scale (S36): its picture on screen against the shared
 * page's own pixels (1440 wide), and the layer received (a smaller tile may
 * take a lower layer, which costs sharpness on top of the scale).
 */
async function shareScale(page: Page) {
  return page.evaluate((sourceW) => {
    const v = document.querySelector(
      '[data-testid="call-stage-tile-stage"] video',
    ) as HTMLVideoElement | null
    if (!v?.videoWidth) return null
    const r = v.getBoundingClientRect()
    return {
      received: `${v.videoWidth}x${v.videoHeight}`,
      shown: `${Math.round(r.width)}x${Math.round(r.height)}`,
      scale: Math.round((r.width / sourceW) * 100) / 100,
    }
  }, SHARE_SOURCE_W)
}

/** The minimised strip's camera tiles: each has a decoded picture, none is black (S2). */
async function stripPictures(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="call-tile-video"]')].map((v) => {
      const video = v as HTMLVideoElement
      return { w: video.videoWidth, h: video.videoHeight, picture: video.dataset.picture }
    }),
  )
}

test("S33-S36 the call stage: 2 to 9 people, the speaker, shares, fullscreen, layers", async () => {
  test.setTimeout(30 * 60_000)
  const rec = join(walk.evidence, "rec-raw")
  mkdirSync(rec, { recursive: true })
  const notes: Record<string, unknown> = {}
  const t0 = Date.now()
  // The viewer stays silent: a muted voice would hold the "You are muted"
  // hint up, and the hint keeps fullscreen's bar shown (by design).
  const elodie = await launchUser("elodie", {
    wav: "silence.wav",
    video: join(videoDir, "elodie.y4m"),
    viewport: { width: 1440, height: 900 },
    recordVideoDir: rec,
  })
  const others: Record<string, CallUser> = {}
  for (const p of PEOPLE) {
    others[p] = await launchUser(p, {
      wav: SILENT.has(p) ? "silence.wav" : `${p}.wav`,
      video: join(videoDir, `${p}.y4m`),
      shareTabTitle: p === "amina" ? SHARE_TAB : p === "lucas" ? SHARE_TAB_2 : undefined,
    })
  }
  await others.amina.context.addInitScript(SHARE_SHIM)
  await others.lucas.context.addInitScript(SHARE_SHIM)
  const all = [elodie, ...PEOPLE.map((p) => others[p])]
  const mark = (label: string) => {
    ;(notes.marks as Record<string, number>)[label] = Date.now() - t0
  }
  notes.marks = {}
  try {
    const threadId = await createThread(all, "Dealer shipment, week 49")
    await openThread(elodie.page, threadId)
    await elodie.page.getByTestId("call-button").click()
    await waitConnected(elodie.page)
    await setMic(elodie, false)
    await setCamera(elodie, true)
    await sleep(2500)
    // Alone: my camera and the card (S6); the conversation list folded away (B4).
    notes.alone = await stageOf(elodie.page)
    notes.aloneShots = await both(elodie.page, "stage-alone-1440")

    const join = async (u: CallUser, opts: { camera: boolean; mic?: boolean }) => {
      await openThread(u.page, threadId)
      await u.page.getByTestId("call-join-bar-join").click()
      await waitConnected(u.page)
      await setMic(u, opts.mic ?? false)
      if (opts.camera) await setCamera(u, true)
    }
    await join(others.tobias, { camera: true })
    await sleep(4000)
    // Two people: my camera inside Tobias's tile (B2a).
    notes.two = { state: await stageOf(elodie.page), overlap: await overlapFree(elodie.page) }
    notes.twoShots = await both(elodie.page, "stage-2-cameras-1440")

    await join(others.amina, { camera: true })
    await join(others.lucas, { camera: true })
    await sleep(3000)
    // Four people: a 2x2 grid, me the last tile; Tobias talks on an OPEN mic (S4).
    await setMic(others.tobias, true)
    await sleep(2500)
    notes.four = { state: await stageOf(elodie.page), overlap: await overlapFree(elodie.page) }
    notes.fourShots = await both(elodie.page, "stage-4-speaker-1440")
    notes.fourLayers = await tileLayers(elodie.page)
    await setMic(others.tobias, false)

    await join(others.henrik, { camera: true })
    await join(others.margot, { camera: true })
    await elodie.page.getByTestId("call-stage-more").click()
    await elodie.page.getByTestId("call-stage-layout-tiled").click()
    await elodie.page.keyboard.press("Escape")
    await sleep(3500)
    notes.six = { state: await stageOf(elodie.page), overlap: await overlapFree(elodie.page) }
    notes.sixShots = await both(elodie.page, "stage-6-tiled-1440")
    await elodie.page.setViewportSize({ width: 1920, height: 1080 })
    await sleep(2000)
    notes.six1920 = { state: await stageOf(elodie.page), overlap: await overlapFree(elodie.page) }
    notes.six1920Shots = await both(elodie.page, "stage-6-tiled-1920")
    await elodie.page.setViewportSize({ width: 1440, height: 900 })

    // Auto with six: the speaker takes the stage, turns taken one by one.
    await elodie.page.getByTestId("call-stage-more").click()
    await elodie.page.getByTestId("call-stage-layout-auto").click()
    await elodie.page.keyboard.press("Escape")
    await sleep(1500)
    mark("turnsStart")
    const timeline: Array<{
      t: number
      speaker: string
      stage: string | null
      lit: boolean
    }> = []
    const order = ["tobias", "amina", "lucas", "henrik", "margot"] as const
    for (const p of order) {
      const started = Date.now()
      await setMic(others[p], true)
      const until = started + 5500
      while (Date.now() < until) {
        const s = await stageOf(elodie.page)
        timeline.push({
          t: Date.now() - started,
          speaker: p,
          stage: s?.stage ?? null,
          lit: s?.speaking.some((id) => id.startsWith(others[p].userId)) === true,
        })
        if (p === "lucas" && Date.now() > until - 2200 && !notes.speakerShot) {
          notes.speakerShot = await both(elodie.page, "stage-auto-speaker-1440")
          notes.speakerLayers = await tileLayers(elodie.page)
          notes.sentLayersLucas = await sentLayers(others.lucas.page)
        }
        await sleep(150)
      }
      await setMic(others[p], false)
    }
    mark("turnsEnd")
    // From the unmute click, and from the voice first being heard (the ring
    // lights SPEAK_IN_MS = 300 ms after it): the stage's own switch delay.
    notes.speakerFollow = order.map((p) => {
      const rows = timeline.filter((r) => r.speaker === p)
      const hit = rows.find((r) => r.stage?.startsWith(others[p].userId) === true)
      const lit = rows.find((r) => r.lit)
      return {
        speaker: p,
        followedAfterMs: hit ? hit.t : null,
        afterVoiceMs: hit && lit ? hit.t - (lit.t - 300) : null,
      }
    })

    // Nine cameras, tiled; two open silent mics and one speaker (S35, review S5).
    await join(others.giulia, { camera: true })
    await join(others.noemie, { camera: true, mic: true })
    await join(others.joel, { camera: true, mic: true })
    await elodie.page.getByTestId("call-stage-more").click()
    await elodie.page.getByTestId("call-stage-layout-tiled").click()
    await elodie.page.keyboard.press("Escape")
    await setMic(others.amina, true)
    await sleep(4000)
    notes.nine = { state: await stageOf(elodie.page), overlap: await overlapFree(elodie.page) }
    notes.nineShots = await both(elodie.page, "stage-9-tiled-open-mics-1440")
    notes.nineLayers = await tileLayers(elodie.page)
    await elodie.page.setViewportSize({ width: 1920, height: 1080 })
    await sleep(2000)
    notes.nine1920 = { state: await stageOf(elodie.page), overlap: await overlapFree(elodie.page) }
    notes.nine1920Shots = await both(elodie.page, "stage-9-tiled-1920")
    notes.nine1920Layers = await tileLayers(elodie.page)
    await elodie.page.setViewportSize({ width: 1440, height: 900 })
    await setMic(others.amina, false)
    // Three leave to spare the machine for the shares.
    for (const p of ["giulia", "noemie", "joel"] as const) {
      await others[p].page.getByTestId("call-stage-leave").click()
    }
    await elodie.page.getByTestId("call-stage-more").click()
    await elodie.page.getByTestId("call-stage-layout-auto").click()
    await elodie.page.keyboard.press("Escape")
    await sleep(2000)

    // Fullscreen: shown, then after 3 s idle the bar and cursor go (B5); a move brings them.
    await elodie.page.getByTestId("call-stage-fullscreen").click()
    await setMic(others.henrik, true)
    await sleep(800)
    notes.fullscreenShown = (await stageOf(elodie.page))?.controls
    notes.fullscreenShots = await both(elodie.page, "stage-fullscreen-shown-1440")
    await elodie.page.mouse.move(600, 400)
    await sleep(3800)
    notes.fullscreenIdle = await stageOf(elodie.page)
    await shot(elodie.page, "stage-fullscreen-hidden-1440-dark")
    await elodie.page.mouse.move(700, 500)
    await elodie.page.mouse.move(720, 520)
    await sleep(500)
    notes.fullscreenAfterMove = (await stageOf(elodie.page))?.controls
    await setMic(others.henrik, false)
    await elodie.page.keyboard.press("Escape")
    await sleep(800)
    notes.fullscreenAfterEsc = await elodie.page
      .getByTestId("call-stage")
      .getAttribute("data-fullscreen")

    // Amina shares a real page of the app.
    const doc = await others.amina.context.newPage()
    await doc.setViewportSize({ width: 1440, height: 900 })
    await doc.goto("/knowledge")
    await doc.waitForLoadState("networkidle").catch(() => {})
    await doc.evaluate((title) => {
      document.title = title
    }, SHARE_TAB)
    await others.amina.page.bringToFront()
    await others.amina.page.getByTestId("call-stage-share").click()
    const stopPumpA = pumpShare(doc, others.amina.page)
    await expect(elodie.page.getByTestId("call-stage")).toHaveAttribute(
      "data-stage-reason",
      "share",
      { timeout: 20_000 },
    )
    await sleep(6000)
    notes.share = {
      scale: await shareScale(elodie.page),
      state: await stageOf(elodie.page),
      overlap: await overlapFree(elodie.page),
      layers: await tileLayers(elodie.page),
      sent: await sentLayers(others.amina.page),
    }
    notes.shareShots = await both(elodie.page, "stage-share-1440")
    await elodie.page.getByTestId("call-stage-chat").click()
    await sleep(1200)
    notes.shareChat = { scale: await shareScale(elodie.page), state: await stageOf(elodie.page) }
    notes.shareChatShots = await both(elodie.page, "stage-share-chat-1440")
    await elodie.page.getByTestId("call-stage-chat").click()
    await elodie.page.setViewportSize({ width: 1920, height: 1080 })
    await sleep(1500)
    notes.share1920 = { scale: await shareScale(elodie.page) }
    notes.share1920Shots = await both(elodie.page, "stage-share-1920")
    await elodie.page.setViewportSize({ width: 1440, height: 900 })
    // The presenter keeps the people, with a small "Your screen" tile (S7).
    notes.sharerState = await stageOf(others.amina.page)
    notes.sharerShot = await shot(others.amina.page, "stage-sharer-presenting")

    // Lucas shares too: his is the latest, Amina's one click away.
    const doc2 = await others.lucas.context.newPage()
    await doc2.setViewportSize({ width: 1440, height: 900 })
    await doc2.goto("/projects")
    await doc2.waitForLoadState("networkidle").catch(() => {})
    await others.lucas.page.bringToFront()
    await others.lucas.page.getByTestId("call-stage-share").click()
    const stopPumpL = pumpShare(doc2, others.lucas.page)
    notes.lucasOnStage = await expect
      .poll(
        async () => {
          const s = (await stageOf(elodie.page))?.stage ?? ""
          return s.startsWith(others.lucas.userId) && s.endsWith(":screen")
        },
        { timeout: 30_000 },
      )
      .toBe(true)
      .then(() => true)
      .catch(() => false)
    await sleep(3000)
    notes.twoSharers = await stageOf(elodie.page)
    notes.twoSharersShot = await shot(elodie.page, "stage-two-sharers-1440-dark")
    await others.lucas.page.getByTestId("call-stage-share").click()
    await others.amina.page.getByTestId("call-stage-share").click()
    stopPumpA()
    stopPumpL()
    await sleep(3000)
    notes.afterShares = await stageOf(elodie.page)

    // Minimise: the strip shows the cameras (S2), then back.
    await elodie.page.getByTestId("call-stage-minimise").click()
    await expect(elodie.page.getByTestId("call-panel")).toBeVisible()
    await sleep(3000)
    notes.strip = await stripPictures(elodie.page)
    notes.stripSidebarBack = await elodie.page.evaluate(
      () =>
        Boolean(document.querySelector('[data-testid="sidebar"]')) &&
        !document.querySelector("[data-folded-for-call]"),
    )
    notes.minimisedShots = await both(elodie.page, "stage-minimised-strip-1440")
    await elodie.page.getByTestId("call-expand").click()
    await expect(elodie.page.getByTestId("call-stage")).toBeVisible()

    const follow = notes.speakerFollow as Array<{
      followedAfterMs: number | null
      afterVoiceMs: number | null
    }>
    const followOk = follow.every((f) => f.afterVoiceMs !== null && f.afterVoiceMs <= 1800)
    record({
      criterion: "S33-S36-stage",
      result: notes.lucasOnStage && followOk ? "PASS" : "PARTIAL",
      number: `stage follows the voice after ${JSON.stringify(follow.map((f) => f.afterVoiceMs))} ms (after the unmute click ${JSON.stringify(follow.map((f) => f.followedAfterMs))}); share ${JSON.stringify((notes.share as { scale: unknown }).scale)}, with chat ${JSON.stringify((notes.shareChat as { scale: unknown }).scale)}`,
      evidence: "video/results/S33-S36-stage.json, video/screens/*.png, video/stage-speakers.webm",
      details: notes,
    })
  } finally {
    for (const u of all) await u.close()
    const raw = readdirSync(rec).find((f) => f.endsWith(".webm"))
    if (raw) renameSync(join(rec, raw), join(rec, "elodie.webm"))
  }
})
