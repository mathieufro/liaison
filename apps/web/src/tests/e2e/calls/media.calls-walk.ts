// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Calls on a walk box, media (spec S4, S5, S6a, S7, S29). Both microphones
// carry a steady tone under the scripted speech, so a gap in the received
// audio is a gap in the media, not a pause in the script.
//   S4  camera on -> the other side's tile shows video within 1 s; screen share
//   S5  CDP throttle 300 kbit/s down, 150 up on one page: audio keeps flowing
//       (no receive gap > 1 s over 30 s, level above the floor), video layer drops.
//       amina's screen is HiDPI (pixel ratio 2, a Retina Mac): her 128x96 tile is
//       192 device pixels high, so adaptive stream asks the 360p layer; at pixel
//       ratio 1 a tile only ever asks the lowest layer and there is none below it.
//   S6a UDP blocked on one client -> the call connects over ICE/TCP 7881
//   S7  15 s cut (media dropped on the box, browser offline) -> the client rejoins by itself, tracks and recorder resume
//   S29 navigate to another app view: mini bar, audio and recorder keep going;
//       Back to call returns to the panel

import { expect, type Page, test } from "@playwright/test"
import {
  blockOnBox,
  boxShell,
  type CallUser,
  createThread,
  launchUser,
  leaveCall,
  openThread,
  type RtcSample,
  record,
  rtcSample,
  shapeOnBox,
  shot,
  sleep,
  sumBytes,
  unshapeOnBox,
  waitConnected,
  waitFrame,
  walkConfigured,
} from "./walk-harness"

test.skip(!walkConfigured(), "needs a calls walk box (CALLS_WALK_* env)")
test.describe.configure({ mode: "serial" })

let tobias: CallUser
let amina: CallUser
let threadId: string

async function videoCount(page: Page): Promise<number> {
  return page
    .getByTestId("call-tile-video")
    .evaluateAll((els) => els.filter((v) => (v as HTMLVideoElement).videoWidth > 0).length)
}

/** Start a 1:1 call from tobias's thread view; amina answers from her ring toast. */
async function connectPair(): Promise<void> {
  const since = Date.now()
  await tobias.page.getByTestId("call-button").click()
  const ring = await waitFrame(amina, "call_ring", since, 10_000)
  if (!ring) throw new Error("amina's devices got no call_ring frame within 10 s")
  await amina.page.getByTestId("call-ring-answer").click()
  await waitConnected(tobias.page)
  await waitConnected(amina.page)
  await sleep(2000)
}

test.beforeAll(async () => {
  tobias = await launchUser("tobias", { wav: "tone-en.wav" })
  amina = await launchUser("amina", {
    wav: "tone-fr.wav",
    deviceScaleFactor: Number(process.env.CALLS_S5_PIXEL_RATIO ?? 2),
  })
  threadId = await createThread([tobias, amina], null)
  await openThread(tobias.page, threadId)
  await openThread(amina.page, threadId)
  await connectPair()
})

test.afterAll(async () => {
  await leaveCall(tobias.page).catch(() => {})
  await leaveCall(amina.page).catch(() => {})
  await tobias?.close()
  await amina?.close()
})

test("S4 camera to remote video within 1 s; screen share", async () => {
  await shot(tobias.page, "call-panel-1to1-audio")
  const before = await videoCount(amina.page)
  const t0 = Date.now()
  await tobias.page.getByTestId("call-camera").click()
  await expect
    .poll(() => videoCount(amina.page), { timeout: 10_000, intervals: [50] })
    .toBeGreaterThan(before)
  const cameraMs = Date.now() - t0
  await shot(amina.page, "call-panel-remote-camera")

  let shareMs: number | null = null
  let shareError: string | null = null
  const beforeShare = await videoCount(tobias.page)
  const t1 = Date.now()
  await amina.page.getByTestId("call-screen-share").click()
  try {
    await expect
      .poll(() => videoCount(tobias.page), { timeout: 10_000, intervals: [50] })
      .toBeGreaterThan(beforeShare)
    shareMs = Date.now() - t1
    await shot(tobias.page, "call-panel-remote-screen-share")
  } catch (err) {
    shareError = String(err).slice(0, 300)
  }
  await amina.page.getByTestId("call-screen-share").click()
  const pass = cameraMs <= 1000 && shareMs !== null
  record({
    criterion: "S4",
    result: pass ? "PASS" : "FAIL",
    number: `camera -> remote video ${cameraMs} ms; screen share -> remote ${shareMs ?? "none"} ms`,
    evidence:
      "results/S4.json, screens/call-panel-remote-camera.png, screens/call-panel-remote-screen-share.png",
    details: { cameraMs, shareMs, shareError },
  })
  expect(cameraMs).toBeLessThanOrEqual(1000)
  expect(shareMs).not.toBeNull()
})

/** Sample `page` every `stepMs` for `ms`; the receive gaps and levels of its inbound audio. */
async function audioWatch(page: Page, ms: number, stepMs = 200) {
  const samples: RtcSample[] = []
  const end = Date.now() + ms
  while (Date.now() < end) {
    samples.push(await rtcSample(page))
    await sleep(stepMs)
  }
  let maxGap = 0
  let lastGrowth = samples[0]?.at ?? 0
  let lastBytes = sumBytes(samples[0]?.inboundAudio ?? [])
  const levels: number[] = []
  for (const s of samples.slice(1)) {
    const bytes = sumBytes(s.inboundAudio)
    if (bytes > lastBytes) {
      maxGap = Math.max(maxGap, s.at - lastGrowth)
      lastGrowth = s.at
      lastBytes = bytes
    }
    const level = Math.max(0, ...s.inboundAudio.map((a) => a.level ?? 0))
    levels.push(level)
  }
  maxGap = Math.max(maxGap, (samples.at(-1)?.at ?? 0) - lastGrowth)
  const first = samples[0]?.inboundAudio ?? []
  const last = samples.at(-1)?.inboundAudio ?? []
  const energy = last.reduce((a, r) => a + r.energy, 0) - first.reduce((a, r) => a + r.energy, 0)
  const dur = ((samples.at(-1)?.at ?? 0) - (samples[0]?.at ?? 0)) / 1000
  const rms = dur > 0 ? Math.sqrt(Math.max(0, energy) / dur) : 0
  const minLevel = Math.min(...levels)
  return { samples, maxGap, rms, minLevel, bytes: sumBytes(last) - sumBytes(first) }
}

test("S5 throttled 300/150 kbit/s: audio kept, video layer drops", async () => {
  // tobias's camera is on since S4: amina receives it.
  await sleep(5000)
  const outRate = async (page: Page, ms: number) => {
    const a = await rtcSample(page)
    await sleep(ms)
    const b = await rtcSample(page)
    const kbit = (x: RtcSample) => x.outboundVideo.reduce((t, v) => t + v.bytes, 0)
    return { kbps: Math.round(((kbit(b) - kbit(a)) * 8) / ms), sample: b }
  }
  const inRate = async (page: Page, ms: number) => {
    const a = await rtcSample(page)
    await sleep(ms)
    const b = await rtcSample(page)
    return Math.round(((sumBytes(b.inboundVideo) - sumBytes(a.inboundVideo)) * 8) / ms)
  }
  const base = await outRate(tobias.page, 3000)
  const baseIn = await inRate(amina.page, 3000)
  const beforeA = await rtcSample(amina.page)

  // 1) CDP, as the spec asks first: does it bite on WebRTC?
  const cdp = await tobias.context.newCDPSession(tobias.page)
  await cdp.send("Network.enable")
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 40,
    downloadThroughput: 300_000 / 8,
    uploadThroughput: 150_000 / 8,
  })
  await sleep(8000)
  const cdpRun = await outRate(tobias.page, 3000)
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  })
  await cdp.detach()
  const cdpBites =
    (cdpRun.sample.availableOutgoingBitrate ?? 0) <
      (base.sample.availableOutgoingBitrate ?? 0) * 0.6 || cdpRun.kbps < base.kbps * 0.6

  // 2) else shape tobias's media ports on the box (tc htb down, police up)
  let shaped = false
  let watch: Awaited<ReturnType<typeof audioWatch>> | null = null
  let during: { kbps: number; sample: RtcSample } | null = null
  let afterA: RtcSample | null = null
  let shapeError: string | null = null
  let duringIn: number | null = null
  const ports = [...new Set(base.sample.serverPorts)]
  if (!cdpBites && process.env.CALLS_WALK_SSH) {
    try {
      shapeOnBox(ports, 300, 150)
      shaped = true
      await sleep(10_000)
      during = await outRate(tobias.page, 3000)
      duringIn = await inRate(amina.page, 3000)
      watch = await audioWatch(amina.page, 30_000)
      afterA = await rtcSample(amina.page)
    } catch (err) {
      shapeError = String(err).slice(0, 300)
    } finally {
      if (shaped) unshapeOnBox()
    }
  }
  const run = cdpBites ? cdpRun : during
  const bites = Boolean(
    run &&
      (run.kbps < base.kbps * 0.6 ||
        (run.sample.availableOutgoingBitrate ?? 1e12) <
          (base.sample.availableOutgoingBitrate ?? 0) * 0.6),
  )
  const audioKept = Boolean(watch && watch.maxGap <= 1000 && watch.rms > 0.01)
  const hBefore = Math.max(0, ...beforeA.inboundVideo.map((v) => v.height))
  const hAfter = afterA ? Math.max(0, ...afterA.inboundVideo.map((v) => v.height)) : 0
  const activeBefore = base.sample.outboundVideo
    .filter((v) => v.active && v.width > 0)
    .map((v) => `${v.rid}:${v.height}`)
  const activeDuring = run
    ? run.sample.outboundVideo
        .filter((v) => v.active && v.width > 0)
        .map((v) => `${v.rid}:${v.height}`)
    : []
  // The layer amina receives falls (360p -> 180p or below), or tobias's
  // encoder stops sending a layer it sent before the throttle.
  const layerDropped = Boolean(
    run &&
      ((hBefore > 0 && hAfter > 0 && hAfter < hBefore) ||
        activeDuring.length < activeBefore.length),
  )
  record({
    criterion: "S5",
    result: bites && audioKept && layerDropped ? "PASS" : bites && audioKept ? "PARTIAL" : "FAIL",
    number: `CDP bites: ${cdpBites} (video out ${base.kbps} -> ${cdpRun.kbps} kbit/s); box tc on tobias's ${ports.length} media ports: video out ${base.kbps} -> ${during?.kbps ?? "-"} kbit/s, availableOutgoingBitrate ${Math.round((base.sample.availableOutgoingBitrate ?? 0) / 1000)} -> ${Math.round((during?.sample.availableOutgoingBitrate ?? 0) / 1000)} kbit/s; audio at amina over 30 s: max gap ${watch?.maxGap ?? "-"} ms, RMS ${watch?.rms.toFixed(3) ?? "-"}; received at amina ${hBefore}p -> ${hAfter}p (pixel ratio ${process.env.CALLS_S5_PIXEL_RATIO ?? 2}); sent by tobias ${activeBefore.join(",")} -> ${activeDuring.join(",")}, limit ${run?.sample.outboundVideo.map((v) => v.limit).join(",")}; video received at amina ${baseIn} -> ${duringIn ?? "-"} kbit/s`,
    evidence: "results/S5.json",
    details: {
      cdpBites,
      shaped,
      shapeError,
      ports,
      base,
      cdpRun,
      during,
      minLevel: watch?.minLevel,
      hBefore,
      hAfter,
    },
  })
  expect(bites, "throttling reaches the media").toBe(true)
  expect(audioKept).toBe(true)
  expect(layerDropped, "video falls to a lower layer").toBe(true)
})

test("S7 15 s network loss -> rejoins by itself, recorder continues", async () => {
  await tobias.page.getByTestId("call-camera").click()
  // a chunk before the cut, so the seq after it proves the recorder carried on
  await expect
    .poll(() => amina.chunks.filter((c) => c.status < 300).length, { timeout: 60_000 })
    .toBeGreaterThan(0)
  const chunksBefore = amina.chunks.filter((c) => c.status < 300).length
  const seqBefore = Math.max(-1, ...amina.chunks.map((c) => Number(c.seq ?? -1)))
  const beforeT = sumBytes((await rtcSample(tobias.page)).inboundAudio)
  const aminaBefore = await rtcSample(amina.page)
  // every port the server offered her: ICE fails over between them, so cut them all
  const ports = [...new Set([...aminaBefore.candidatePorts, ...aminaBefore.serverPorts])]
  const t0 = Date.now()
  // A real loss: her media dropped on the box and her browser offline (HTTP, chunk uploads)
  blockOnBox(ports, 15)
  await amina.context.setOffline(true)
  let sawReconnecting = false
  const statusSeen: string[] = []
  let nftDuring = ""
  while (Date.now() - t0 < 15_000) {
    if (!nftDuring && Date.now() - t0 > 7000) {
      try {
        nftDuring = boxShell(
          "nft list table inet calls_walk_cut 2>&1 | grep -E 'counter' | head -8",
        )
      } catch (err) {
        nftDuring = String(err).slice(0, 200)
      }
    }
    const status =
      (await amina.page
        .getByTestId("call-panel-status")
        .innerText()
        .catch(() => "")) ?? ""
    if (!statusSeen.includes(status)) statusSeen.push(status)
    if (/reconnect/i.test(status)) sawReconnecting = true
    await sleep(250)
  }
  const midT = sumBytes((await rtcSample(tobias.page)).inboundAudio)
  const aminaDuring = await rtcSample(amina.page)
  await amina.context.setOffline(false)
  const back = Date.now()
  let reconnectSeenAfter = false
  for (let i = 0; i < 20; i++) {
    const status =
      (await amina.page
        .getByTestId("call-panel-status")
        .innerText()
        .catch(() => "")) ?? ""
    if (/reconnect/i.test(status)) reconnectSeenAfter = true
    await sleep(250)
  }
  await expect(amina.page.getByTestId("call-panel")).toHaveAttribute(
    "data-call-phase",
    "connected",
    { timeout: 45_000 },
  )
  // audio from amina reaches tobias again
  let recoveredMs: number | null = null
  const ref = sumBytes((await rtcSample(tobias.page)).inboundAudio)
  for (let i = 0; i < 200; i++) {
    const now = sumBytes((await rtcSample(tobias.page)).inboundAudio)
    if (now > ref + 2000) {
      recoveredMs = Date.now() - back
      break
    }
    await sleep(200)
  }
  await sleep(40_000) // one more chunk window
  const newChunks = amina.chunks.filter((c) => c.at > back && c.status < 300)
  const seqAfter = Math.max(-1, ...newChunks.map((c) => Number(c.seq ?? -1)))
  const cut = midT - beforeT < 20_000 || sawReconnecting
  record({
    criterion: "S7",
    result:
      cut && recoveredMs !== null && newChunks.length > 0 && seqAfter > seqBefore
        ? "PASS"
        : cut
          ? "FAIL"
          : "NOT RUN",
    number: `cut 15 s (media dropped on the box + browser offline): reconnecting shown ${sawReconnecting}; media back ${recoveredMs ?? "never"} ms after online; chunks after: ${newChunks.length} (seq ${seqBefore} -> ${seqAfter})`,
    evidence: "results/S7.json, screens/call-panel-after-rejoin.png",
    details: {
      nftDuring,
      pairBefore: aminaBefore.pair,
      pairDuring: aminaDuring.pair,
      portsDuring: aminaDuring.serverPorts,
      reconnectSeenAfter,
      ports,
      statusSeen,
      bytesDuringOffline: midT - beforeT,
      chunksBefore,
      newChunks,
    },
  })
  await shot(amina.page, "call-panel-after-rejoin")
  expect(cut, "the cut reached the media").toBe(true)
  expect(recoveredMs).not.toBeNull()
  expect(newChunks.length).toBeGreaterThan(0)
})

test("S29 navigate away: mini bar, audio and recorder keep going", async () => {
  // another app view (Knowledge) from the activity bar: an in-app navigation, no reload
  await tobias.page.getByTestId("activity-knowledge").click()
  await expect(tobias.page.getByTestId("call-mini-bar")).toBeVisible({ timeout: 10_000 })
  await expect(tobias.page.getByTestId("call-panel")).toBeHidden()
  await shot(tobias.page, "call-mini-bar")
  const navAt = Date.now()
  const a0 = sumBytes((await rtcSample(amina.page)).inboundAudio)
  const t0 = sumBytes((await rtcSample(tobias.page)).inboundAudio)
  await sleep(35_000)
  const a1 = sumBytes((await rtcSample(amina.page)).inboundAudio)
  const t1 = sumBytes((await rtcSample(tobias.page)).inboundAudio)
  const chunksAway = tobias.chunks.filter((c) => c.at > navAt && c.status < 300)
  await tobias.page.getByTestId("call-mini-bar-back").click()
  await expect(tobias.page.getByTestId("call-panel")).toBeVisible({ timeout: 10_000 })
  await expect(tobias.page.getByTestId("call-mini-bar")).toBeHidden()
  const pass = a1 - a0 > 20_000 && t1 - t0 > 20_000 && chunksAway.length > 0
  record({
    criterion: "S29",
    result: pass ? "PASS" : "FAIL",
    number: `35 s away: audio tobias->amina ${a1 - a0} B, amina->tobias ${t1 - t0} B, tobias chunks uploaded ${chunksAway.length}; Back to call -> panel`,
    evidence: "results/S29.json, screens/call-mini-bar.png",
    details: { chunksAway },
  })
  expect(pass).toBe(true)
})

test("S6a UDP blocked -> ICE/TCP 7881", async () => {
  await leaveCall(tobias.page).catch(() => {})
  await leaveCall(amina.page).catch(() => {})
  await sleep(2000)
  const lucas = await launchUser("lucas", {
    wav: "tone-en.wav",
    args: ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
  })
  try {
    const thread = await createThread([lucas, tobias], null)
    await openThread(lucas.page, thread)
    const since = Date.now()
    await lucas.page.getByTestId("call-button").click()
    await waitFrame(tobias, "call_ring", since, 10_000)
    await tobias.page.getByTestId("call-ring-answer").click()
    await waitConnected(lucas.page, 45_000)
    const connectMs = Date.now() - since
    await sleep(5000)
    const s1 = await rtcSample(lucas.page)
    await sleep(5000)
    const s2 = await rtcSample(lucas.page)
    const flowed = sumBytes(s2.inboundAudio) - sumBytes(s1.inboundAudio)
    const sent = s2.outboundAudioBytes - s1.outboundAudioBytes
    const pair = s2.pair
    const tcp =
      pair?.localProtocol === "tcp" && (pair.remotePort === 7881 || pair.localType === "relay")
    record({
      criterion: "S6a",
      result: tcp && flowed > 5000 && sent > 5000 ? "PASS" : "FAIL",
      number: `pair local ${pair?.localType}/${pair?.localProtocol} -> remote ${pair?.remoteType}:${pair?.remotePort}; audio 5 s in ${flowed} B, out ${sent} B; connect ${connectMs} ms`,
      evidence: "results/S6a.json",
      details: { pair, flowed, sent },
    })
    await leaveCall(lucas.page).catch(() => {})
    expect(tcp).toBe(true)
    expect(flowed).toBeGreaterThan(5000)
  } finally {
    await lucas.close()
  }
})
