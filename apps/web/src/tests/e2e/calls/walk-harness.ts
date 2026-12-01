// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE CALLS WALK-BOX HARNESS (pipeline P2 T2.7). The calls scenarios drive
// real headless Chromium users against a live box that runs the app and a
// LiveKit media server (`walk:up --calls`), never the local e2e stack: media
// needs a reachable SFU, TURN and a real transcription model.
//
// Each user is its own browser (the fake microphone file is a launch flag),
// signed in from a minted storageState, with Chromium's fake camera and a
// scripted WAV as its microphone. An init script keeps every
// RTCPeerConnection the page opens (`window.__callPcs`) so the scenarios read
// WebRTC stats (audio level, layers, the selected ICE pair) without any
// product hook.
//
// Environment (run: `bunx playwright test -c src/tests/e2e/calls/playwright.calls-walk.config.ts` from apps/web):
//   CALLS_WALK_BASE       the box's https origin
//   CALLS_WALK_STATES     folder of `<box>.<persona>.storage.json`
//   CALLS_WALK_BOX        the box name (prefix of the state files)
//   CALLS_EVIDENCE_DIR    where results JSON and screenshots go
//   CALLS_AUDIO_DIR       the scripted WAVs (en.wav, fr.wav, en2.wav, silence.wav)

import { spawnSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { type Browser, type BrowserContext, chromium, expect, type Page } from "@playwright/test"

export const walk = {
  base: process.env.CALLS_WALK_BASE ?? "",
  states: process.env.CALLS_WALK_STATES ?? "",
  box: process.env.CALLS_WALK_BOX ?? "",
  evidence: process.env.CALLS_EVIDENCE_DIR ?? "",
  audio: process.env.CALLS_AUDIO_DIR ?? "",
}

export const walkConfigured = (): boolean =>
  Boolean(walk.base && walk.states && walk.box && walk.evidence && walk.audio)

export interface WsFrame {
  at: number
  /** Index of the user's page (tab) that received it. */
  page: number
  type: string
  data: Record<string, unknown>
}

export interface CallUser {
  persona: string
  browser: Browser
  context: BrowserContext
  page: Page
  pages: Page[]
  userId: string
  /** Every socket frame the user's pages received, with the Node clock. */
  frames: WsFrame[]
  /** The latest bearer the page sent (the access token rotates). */
  bearer: () => string
  setBearer: (b: string) => void
  /** Call ids this user's start/join answers named, in order. */
  callIds: string[]
  /** Chunk uploads this user's pages sent: Node time + status. */
  chunks: Array<{
    at: number
    status: number
    seq: string | null
    final: boolean
    page: number
    contentType: string | null
  }>
  /** The media server grants this user's start/join answers carried (S26: token reuse). */
  grants: Array<{ at: number; callId: string; token: string; url: string }>
  close: () => Promise<void>
}

export interface LaunchOptions {
  wav?: string
  /** Extra Chromium flags (S6a: `--force-webrtc-ip-handling-policy=...`). */
  args?: string[]
  /** A fake camera clip (`--use-file-for-fake-video-capture`, a .y4m path). */
  video?: string
  /** Share the tab with this title instead of the entire screen (tab capture). */
  shareTabTitle?: string
  /** Viewport (default 1360x860). */
  viewport?: { width: number; height: number }
  /** Record the session as a webm into this folder. */
  recordVideoDir?: string
  /** State file persona name when it differs (a second device: `tobias-2`). */
  stateName?: string
  /** Screen pixel density (S5: a phone or HiDPI screen asks the larger simulcast layer). */
  deviceScaleFactor?: number
  /** Extra script run before the app's own (S9: Safari-like recorder, audio/mp4 only). */
  initScript?: string
}

const PC_COLLECTOR = `(() => {
  const Native = window.RTCPeerConnection
  if (!Native || window.__callPcs) return
  window.__callPcs = []
  const Wrapped = function (...args) {
    const pc = new Native(...args)
    window.__callPcs.push(pc)
    return pc
  }
  Wrapped.prototype = Native.prototype
  Object.setPrototypeOf(Wrapped, Native)
  window.RTCPeerConnection = Wrapped
})()`

function decodeJwtSub(token: string): string {
  const payload = token.split(".")[1] ?? ""
  const json = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
    sub?: string
    userId?: string
  }
  return json.sub ?? json.userId ?? ""
}

/** Frames received per page: a page whose socket spoke is subscribed. */
const socketFrames = new WeakMap<Page, number>()

/** Wait until the page's realtime socket has received a frame (rings reach it). */
export async function waitSocket(page: Page): Promise<void> {
  await expect
    .poll(() => socketFrames.get(page) ?? 0, { timeout: 30_000, message: "realtime socket up" })
    .toBeGreaterThan(0)
  await new Promise((r) => setTimeout(r, 500))
}

function attachPage(
  user: Omit<CallUser, "close" | "setBearer">,
  page: Page,
  index: number,
  setBearer: (b: string) => void,
): void {
  page.on("request", (req) => {
    const auth = req.headers().authorization
    if (auth?.startsWith("Bearer ")) setBearer(auth.slice(7))
  })
  page.on("response", (res) => {
    const req = res.request()
    const path = new URL(req.url()).pathname
    if (
      req.method() === "POST" &&
      (/\/api\/threads\/[^/]+\/calls$/.test(path) || /\/api\/calls\/[^/]+\/join$/.test(path))
    ) {
      void res
        .json()
        .then((j: { data?: { call?: { id?: string }; token?: string; url?: string } }) => {
          const id = j?.data?.call?.id
          if (id) user.callIds.push(id)
          if (id && j.data?.token && j.data.url)
            user.grants.push({ at: Date.now(), callId: id, token: j.data.token, url: j.data.url })
        })
        .catch(() => {})
    }
    if (
      req.method() === "POST" &&
      /\/api\/calls\/[^/]+\/chunks$/.test(new URL(req.url()).pathname)
    ) {
      const h = req.headers()
      user.chunks.push({
        at: Date.now(),
        status: res.status(),
        seq: h["x-call-seq"] ?? null,
        final: h["x-call-final"] === "1",
        page: index,
        contentType: h["content-type"] ?? null,
      })
    }
  })
  page.on("websocket", (ws) => {
    ws.on("framereceived", (frame) => {
      const at = Date.now()
      socketFrames.set(page, (socketFrames.get(page) ?? 0) + 1)
      const text =
        typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8")
      if (!text.includes("call")) return
      try {
        const parsed = JSON.parse(text) as {
          type?: string
          data?: Record<string, unknown>
        } & Record<string, unknown>
        const type = String(parsed.type ?? "")
        user.frames.push({
          at,
          page: index,
          type,
          data: (parsed.data ?? parsed) as Record<string, unknown>,
        })
      } catch {
        // not JSON: not ours
      }
    })
  })
}

/** One signed-in user in its own headless Chromium with a scripted microphone. */
export async function launchUser(persona: string, opts: LaunchOptions = {}): Promise<CallUser> {
  const wav = join(walk.audio, opts.wav ?? "silence.wav")
  const browser = await chromium.launch({
    headless: true,
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${wav}`,
      "--autoplay-policy=no-user-gesture-required",
      opts.shareTabTitle
        ? `--auto-select-tab-capture-source-by-title=${opts.shareTabTitle}`
        : "--auto-select-desktop-capture-source=Entire screen",
      ...(opts.video ? [`--use-file-for-fake-video-capture=${opts.video}`] : []),
      ...(opts.args ?? []),
    ],
  })
  const statePath = join(walk.states, `${walk.box}.${opts.stateName ?? persona}.storage.json`)
  const context = await browser.newContext({
    storageState: statePath,
    baseURL: walk.base,
    permissions: ["microphone", "camera"],
    viewport: opts.viewport ?? { width: 1360, height: 860 },
    ...(opts.recordVideoDir
      ? {
          recordVideo: {
            dir: opts.recordVideoDir,
            size: opts.viewport ?? { width: 1360, height: 860 },
          },
        }
      : {}),
    ...(opts.deviceScaleFactor ? { deviceScaleFactor: opts.deviceScaleFactor } : {}),
  })
  await context.addInitScript(PC_COLLECTOR)
  if (opts.initScript) await context.addInitScript(opts.initScript)
  let bearer = ""
  const partial = {
    persona,
    browser,
    context,
    page: null as unknown as Page,
    pages: [] as Page[],
    userId: "",
    frames: [] as WsFrame[],
    bearer: () => bearer,
    chunks: [] as CallUser["chunks"],
    callIds: [] as string[],
    grants: [] as CallUser["grants"],
  }
  const setBearer = (b: string) => {
    bearer = b
  }
  const page = await context.newPage()
  attachPage(partial, page, 0, setBearer)
  partial.page = page
  partial.pages.push(page)
  await page.goto("/")
  await expect.poll(() => bearer, { timeout: 30_000, message: `${persona} signed in` }).not.toBe("")
  partial.userId = decodeJwtSub(bearer)
  return {
    ...partial,
    setBearer,
    close: async () => {
      // the refresh token rotated: keep the state file usable for the next run
      await context.storageState({ path: statePath }).catch(() => {})
      await context.close().catch(() => {})
      await browser.close().catch(() => {})
    },
  }
}

/** A second tab of the same signed-in user (same device id: same localStorage). */
export async function openTab(user: CallUser, path = "/"): Promise<Page> {
  const page = await user.context.newPage()
  attachPage(user, page, user.pages.length, user.setBearer)
  user.pages.push(page)
  await page.goto(path)
  await waitSocket(page)
  return page
}

export async function api<T = unknown>(
  user: CallUser,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: { data?: T; error?: unknown } & Record<string, unknown> }> {
  const res = await fetch(`${walk.base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${user.bearer()}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  try {
    parsed = JSON.parse(text) as Record<string, unknown>
  } catch {
    parsed = { raw: text.slice(0, 300) }
  }
  return { status: res.status, body: parsed as { data?: T } & Record<string, unknown> }
}

/** A fresh thread with exactly these people (the first one creates it). */
export async function createThread(users: CallUser[], title: string | null): Promise<string> {
  const [owner] = users
  if (!owner) throw new Error("no users")
  const res = await api<{ id: string }>(owner, "POST", "/api/threads", {
    forceCreate: true,
    ...(title ? { title } : {}),
    participantIds: users.map((u) => u.userId),
    initialMessage: { content: `calls walk ${new Date().toISOString()}` },
  })
  if (res.status !== 200 && res.status !== 201)
    throw new Error(`createThread ${res.status} ${JSON.stringify(res.body).slice(0, 300)}`)
  return (res.body.data as { id: string }).id
}

export async function openThread(page: Page, threadId: string): Promise<void> {
  await page.goto(`/threads/${threadId}`)
  await expect(page.getByTestId("call-button")).toBeVisible({ timeout: 30_000 })
  await waitSocket(page)
}

/** Wait for a socket frame of `type` after `since` (Node clock); its receive time. */
export async function waitFrame(
  user: CallUser,
  type: string,
  since: number,
  timeoutMs = 10_000,
  match: (f: WsFrame) => boolean = () => true,
): Promise<WsFrame | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const hit = user.frames.find((f) => f.at >= since && f.type === type && match(f))
    if (hit) return hit
    await new Promise((r) => setTimeout(r, 20))
  }
  return null
}

/** The call's surface on this page: the stage (the default, S33) or the compact panel. */
export const callSurface = (page: Page) =>
  page.getByTestId("call-stage").or(page.getByTestId("call-panel"))

export async function waitConnected(page: Page, timeout = 30_000): Promise<void> {
  await expect(callSurface(page)).toBeVisible({ timeout })
  await expect(callSurface(page)).toHaveAttribute("data-call-phase", "connected", {
    timeout,
  })
}

export interface RtcSample {
  at: number
  inboundAudio: Array<{
    bytes: number
    level: number | null
    energy: number
    samples: number
    concealed: number
  }>
  inboundVideo: Array<{
    bytes: number
    width: number
    height: number
    frames: number
    fps: number | null
  }>
  outboundVideo: Array<{
    rid: string | null
    width: number
    height: number
    bytes: number
    active: boolean
    limit: string | null
  }>
  outboundAudioBytes: number
  availableOutgoingBitrate: number | null
  pair: {
    localType: string
    localProtocol: string
    remoteType: string
    remotePort: number
    relayProtocol: string | null
  } | null
  /** The media server's port on each selected candidate pair. */
  serverPorts: number[]
  /** Every UDP port the media server offered as a remote candidate. */
  candidatePorts: number[]
}

/** One WebRTC stats reading over every peer connection the page holds. */
export async function rtcSample(page: Page): Promise<RtcSample> {
  const raw = await page.evaluate(async () => {
    const pcs = ((window as unknown as { __callPcs?: RTCPeerConnection[] }).__callPcs ?? []).filter(
      (pc) => pc.connectionState !== "closed",
    )
    const out: Array<Array<Record<string, unknown>>> = []
    for (const pc of pcs) {
      const report = await pc.getStats()
      const rows: Array<Record<string, unknown>> = []
      report.forEach((s) => {
        rows.push({ ...s })
      })
      out.push(rows)
    }
    return out
  })
  const sample: RtcSample = {
    at: Date.now(),
    inboundAudio: [],
    inboundVideo: [],
    outboundVideo: [],
    outboundAudioBytes: 0,
    availableOutgoingBitrate: null,
    pair: null,
    serverPorts: [],
    candidatePorts: [],
  }
  for (const rows of raw) {
    const byId = new Map(rows.map((r) => [String(r.id), r]))
    for (const r of rows) {
      if (r.type === "inbound-rtp" && r.kind === "audio") {
        sample.inboundAudio.push({
          bytes: Number(r.bytesReceived ?? 0),
          level: typeof r.audioLevel === "number" ? r.audioLevel : null,
          energy: Number(r.totalAudioEnergy ?? 0),
          samples: Number(r.totalSamplesReceived ?? 0),
          concealed: Number(r.concealedSamples ?? 0),
        })
      }
      if (r.type === "inbound-rtp" && r.kind === "video") {
        sample.inboundVideo.push({
          bytes: Number(r.bytesReceived ?? 0),
          width: Number(r.frameWidth ?? 0),
          height: Number(r.frameHeight ?? 0),
          frames: Number(r.framesDecoded ?? 0),
          fps: typeof r.framesPerSecond === "number" ? r.framesPerSecond : null,
        })
      }
      if (r.type === "outbound-rtp" && r.kind === "video") {
        sample.outboundVideo.push({
          rid: (r.rid as string) ?? null,
          width: Number(r.frameWidth ?? 0),
          height: Number(r.frameHeight ?? 0),
          bytes: Number(r.bytesSent ?? 0),
          active: r.active !== false,
          limit: (r.qualityLimitationReason as string) ?? null,
        })
      }
      if (r.type === "remote-candidate" && r.protocol === "udp" && typeof r.port === "number") {
        if (!sample.candidatePorts.includes(r.port)) sample.candidatePorts.push(r.port)
      }
      if (r.type === "transport" && r.selectedCandidatePairId) {
        const sel = byId.get(String(r.selectedCandidatePairId))
        const remote = sel ? byId.get(String(sel.remoteCandidateId)) : undefined
        if (remote) sample.serverPorts.push(Number(remote.port))
      }
      if (r.type === "outbound-rtp" && r.kind === "audio")
        sample.outboundAudioBytes += Number(r.bytesSent ?? 0)
      if (r.type === "candidate-pair" && r.nominated && r.state === "succeeded") {
        if (typeof r.availableOutgoingBitrate === "number") {
          sample.availableOutgoingBitrate = Math.min(
            sample.availableOutgoingBitrate ?? Number.POSITIVE_INFINITY,
            r.availableOutgoingBitrate,
          )
        }
        const local = byId.get(String(r.localCandidateId))
        const remote = byId.get(String(r.remoteCandidateId))
        if (local && remote && !sample.pair) {
          sample.pair = {
            localType: String(local.candidateType),
            localProtocol: String(local.protocol),
            remoteType: String(remote.candidateType),
            remotePort: Number(remote.port),
            relayProtocol: (local.relayProtocol as string) ?? null,
          }
        }
      }
    }
  }
  return sample
}

export const sumBytes = (rows: Array<{ bytes: number }>): number =>
  rows.reduce((a, r) => a + r.bytes, 0)

export async function shot(page: Page, name: string): Promise<string> {
  const dir = join(walk.evidence, "screens")
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${name}.png`)
  await page.screenshot({ path: file }).catch(() => {})
  return `screens/${name}.png`
}

export interface CriterionResult {
  criterion: string
  result: "PASS" | "FAIL" | "PARTIAL" | "NOT RUN"
  number: string
  evidence: string
  details?: unknown
}

/** Results accumulate in one JSON file per criterion (RESULTS.md is built from them). */
export function record(r: CriterionResult): void {
  const dir = join(walk.evidence, "results")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${r.criterion}.json`), `${JSON.stringify(r, null, 2)}\n`)
}

export function script(name: string): string {
  return readFileSync(join(walk.audio, `script-${name}.txt`), "utf8").trim()
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  if (sorted.length === 0) return Number.NaN
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx] as number
}

/** Leave a call from the panel (waits for the panel first) and wait until it is gone. */
export async function leaveCall(page: Page): Promise<void> {
  const leave = page.getByTestId("call-stage-leave").or(page.getByTestId("call-leave"))
  await expect(leave).toBeVisible({ timeout: 15_000 })
  await leave.click()
  await expect(callSurface(page)).toBeHidden({ timeout: 15_000 })
}

/** Leave from wherever this page shows the call: the panel, or the mini bar. */
export async function leaveAnywhere(page: Page): Promise<void> {
  const panelLeave = page.getByTestId("call-stage-leave").or(page.getByTestId("call-leave"))
  const barLeave = page.getByTestId("call-mini-bar-leave")
  await expect(panelLeave.or(barLeave)).toBeVisible({ timeout: 15_000 })
  if (await panelLeave.isVisible()) await panelLeave.click()
  else await barLeave.click()
  await expect(panelLeave.or(barLeave)).toBeHidden({ timeout: 15_000 })
}

/** `CALLS_WALK_SSH`: the ssh command line that reaches the box as root (S5 shaping). */
export function boxShell(command: string): string {
  const ssh = process.env.CALLS_WALK_SSH
  if (!ssh) throw new Error("CALLS_WALK_SSH not set")
  const parts = ssh.split(" ").filter(Boolean)
  const out = spawnSync(parts[0] as string, [...parts.slice(1), command], {
    encoding: "utf8",
    timeout: 60_000,
  })
  if (out.status !== 0) throw new Error(`box: ${command.slice(0, 80)}: ${out.stderr.slice(0, 300)}`)
  return out.stdout
}

/**
 * Shape one participant's media on the box (eth0): what the box sends to
 * those ports is held to `downKbit`, what it receives on them policed to
 * `upKbit`. The media server's UDP ports are one per peer connection, so the
 * other participants (same public IP) are untouched.
 */
export function shapeOnBox(ports: number[], downKbit: number, upKbit: number): void {
  const cmds = [
    "tc qdisc del dev eth0 root 2>/dev/null; tc qdisc del dev eth0 ingress 2>/dev/null; true",
    "tc qdisc add dev eth0 root handle 1: htb default 10",
    "tc class add dev eth0 parent 1: classid 1:10 htb rate 1gbit quantum 60000",
    `tc class add dev eth0 parent 1: classid 1:20 htb rate ${downKbit}kbit ceil ${downKbit}kbit`,
    "tc qdisc add dev eth0 parent 1:20 handle 20: fq_codel",
    "tc qdisc add dev eth0 handle ffff: ingress",
  ]
  for (const p of ports) {
    for (const proto of ["ip", "ipv6"]) {
      const m = proto === "ip" ? "ip" : "ip6"
      const prio = proto === "ip" ? 1 : 2
      cmds.push(
        `tc filter add dev eth0 parent 1: protocol ${proto} prio ${prio} u32 match ${m} sport ${p} 0xffff flowid 1:20`,
      )
      cmds.push(
        `tc filter add dev eth0 parent ffff: protocol ${proto} prio ${prio} u32 match ${m} dport ${p} 0xffff police rate ${upKbit}kbit burst 16k drop flowid :1`,
      )
    }
  }
  boxShell(cmds.join(" && "))
}

export function unshapeOnBox(): void {
  boxShell(
    "tc qdisc del dev eth0 root 2>/dev/null; tc qdisc del dev eth0 ingress 2>/dev/null; true",
  )
}

/**
 * Cut one participant's media on the box for `seconds` (nft drop on its media
 * server ports, both directions, plus ICE/TCP 7881 and TURN 3478, which only a
 * participant that lost UDP falls back to), lifted by the box itself even if
 * the test dies.
 */
export function blockOnBox(ports: number[], seconds: number): void {
  const set = ports.join(", ")
  boxShell(
    [
      "nft delete table inet calls_walk_cut 2>/dev/null; true",
      "nft add table inet calls_walk_cut",
      "nft add chain inet calls_walk_cut in '{ type filter hook input priority -10 ; }'",
      "nft add chain inet calls_walk_cut out '{ type filter hook output priority -10 ; }'",
      `nft add rule inet calls_walk_cut in udp dport '{ ${set} }' counter drop`,
      `nft add rule inet calls_walk_cut out udp sport '{ ${set} }' counter drop`,
      // ICE would fail over to the media server's TCP port or TURN: cut those too
      // (the other participants stay on UDP, so only this one loses them)
      "nft add rule inet calls_walk_cut in tcp dport 7881 drop",
      "nft add rule inet calls_walk_cut out tcp sport 7881 drop",
      "nft add rule inet calls_walk_cut in udp dport 3478 drop",
      `(nohup sh -c 'sleep ${seconds}; nft delete table inet calls_walk_cut' >/dev/null 2>&1 &)`,
    ].join(" && "),
  )
}
