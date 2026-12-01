// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE CALL STAGE'S LAYOUT, as pure functions (S33, S35, S36): how many columns
// a grid of N tiles takes in a given box, which item holds the big stage (a
// pin, else the latest screen share, else the current speaker when the layout
// asks for one), who sits in the filmstrip, and the speaking highlight's
// debounce, so the outline neither flickers on a cough nor ping-pongs the
// stage between two people who talk over each other. No DOM, no LiveKit: the
// stage component feeds these from the room.

/** One thing that can be shown: a person (camera or avatar) or a shared screen. */
export interface StageItem {
  key: string
  identity: string
  kind: "person" | "screen"
}

export type LayoutPreference = "auto" | "tiled" | "spotlight"

export interface GridDims {
  cols: number
  rows: number
  /** One cell (every cell of a grid is the same size). */
  tileW: number
  tileH: number
}

/** The narrowest and the widest a tile may be: video is cropped to fill it (cover). */
export const TILE_MIN_ASPECT = 4 / 3
export const TILE_MAX_ASPECT = 16 / 9
/**
 * A grid cell may go down to square: six people at 1440x900 then fill the
 * height (3 x 2 cells of about 448 x 398) instead of leaving a 120 px band,
 * the faces cropped from the sides as Meet does. The big stage keeps 4:3.
 */
export const GRID_MIN_ASPECT = 1

/** A box clamped to the tile aspect range, keeping as much of it as it can. */
export function clampToAspect(
  width: number,
  height: number,
  min = TILE_MIN_ASPECT,
  max = TILE_MAX_ASPECT,
): { w: number; h: number } {
  if (width <= 0 || height <= 0) return { w: 0, h: 0 }
  const aspect = width / height
  if (aspect > max) return { w: height * max, h: height }
  if (aspect < min) return { w: width, h: width / min }
  return { w: width, h: height }
}

/**
 * The grid that FILLS a box with N tiles (S35, design review B1): every
 * column count is tried, each cell takes its share of the box
 * (`(W - gap*(cols-1))/cols` by `(H - gap*(rows-1))/rows`) clamped to the
 * 1:1..16:9 range (GRID_MIN_ASPECT), and the layout with the largest cell area wins. Video is
 * cropped to fill its cell, so there are no bands between the grid and the
 * bar; outside the aspect range the slack goes to one axis only and the grid
 * is centred. Tiles never overlap and never leave the box.
 */
export function gridDims(
  count: number,
  width: number,
  height: number,
  opts: { gap?: number; minAspect?: number; maxAspect?: number } = {},
): GridDims {
  const gap = opts.gap ?? 8
  if (count <= 0 || width <= 0 || height <= 0) return { cols: 0, rows: 0, tileW: 0, tileH: 0 }
  let best: GridDims = { cols: 1, rows: count, tileW: 0, tileH: 0 }
  let bestArea = -1
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols)
    // A column count that leaves a whole row empty is never better.
    if (cols > 1 && (cols - 1) * rows >= count) continue
    const cellW = (width - gap * (cols - 1)) / cols
    const cellH = (height - gap * (rows - 1)) / rows
    if (cellW <= 0 || cellH <= 0) continue
    const cell = clampToAspect(cellW, cellH, opts.minAspect ?? GRID_MIN_ASPECT, opts.maxAspect)
    const area = cell.w * cell.h
    if (area > bestArea + 0.5) {
      bestArea = area
      best = { cols, rows, tileW: Math.floor(cell.w), tileH: Math.floor(cell.h) }
    }
  }
  return best
}

/**
 * The big stage tile's size inside its box (design review B3): a person's
 * camera fills the box within the 4:3..16:9 range (cropped, the outline on
 * the picture); a shared screen fits its own aspect exactly (never cropped,
 * no bands, the name chip and pin on the picture); an avatar is 16:9.
 */
export function stageTileSize(
  width: number,
  height: number,
  content: { kind: "person" | "screen" | "avatar"; aspect?: number | null },
): { w: number; h: number } {
  if (width <= 0 || height <= 0) return { w: 0, h: 0 }
  if (content.kind === "person") {
    const c = clampToAspect(width, height)
    return { w: Math.floor(c.w), h: Math.floor(c.h) }
  }
  const aspect =
    content.kind === "screen" && content.aspect && content.aspect > 0 ? content.aspect : 16 / 9
  const w = Math.min(width, height * aspect)
  return { w: Math.floor(w), h: Math.floor(w / aspect) }
}

/** One filmstrip width per breakpoint (design review N6, B4): narrow beside a big stage. */
export function filmstripWidth(stageWidth: number): number {
  return stageWidth >= 1600 ? 208 : 176
}

/** A filmstrip tile is never shorter than this (design review S1). */
export const FILM_TILE_MIN_H = 96

/**
 * How many filmstrip tiles fit along its length without a half tile: when
 * they do not all fit, the last slot becomes a "+N" tile (N = the rest), which
 * opens the people list (design review S1).
 */
export function filmstripSlots(
  count: number,
  length: number,
  tileLength: number,
  gap = 8,
): { shown: number; overflow: number } {
  if (count <= 0) return { shown: 0, overflow: 0 }
  if (length <= 0 || tileLength <= 0) return { shown: 0, overflow: count }
  const fit = Math.max(1, Math.floor((length + gap) / (tileLength + gap)))
  if (count <= fit) return { shown: count, overflow: 0 }
  const shown = fit - 1
  return { shown, overflow: count - shown }
}

/** Where the floating self-view may sit (dragged to any corner). */
export type Corner = "bottom-right" | "bottom-left" | "top-right" | "top-left"

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** The self-view inset from the remote tile's edges. */
export const SELF_VIEW_INSET = 16

/**
 * The two-person self-view (design review B2a): fully INSIDE the remote tile,
 * 16 px from the chosen corner, about 18% of the stage's width (240 px at
 * 1440), 16:9, never more than 40% of the tile's width.
 */
export function selfViewRect(tile: Rect, stageWidth: number, corner: Corner): Rect {
  const wanted = Math.min(320, Math.max(140, Math.round(stageWidth * 0.18)))
  const w = Math.max(0, Math.min(wanted, Math.floor(tile.w * 0.4)))
  const h = Math.round((w * 9) / 16)
  const right = corner.endsWith("right")
  const bottom = corner.startsWith("bottom")
  return {
    x: right ? tile.x + tile.w - SELF_VIEW_INSET - w : tile.x + SELF_VIEW_INSET,
    y: bottom ? tile.y + tile.h - SELF_VIEW_INSET - h : tile.y + SELF_VIEW_INSET,
    w,
    h,
  }
}

/** The corner nearest a point inside a box (where a dragged self-view lands). */
export function nearestCorner(x: number, y: number, box: Rect): Corner {
  const right = x > box.x + box.w / 2
  const bottom = y > box.y + box.h / 2
  return `${bottom ? "bottom" : "top"}-${right ? "right" : "left"}` as Corner
}

/** The person item and, while they share, the screen item of each participant. */
export interface LayoutParticipant {
  identity: string
  isLocal: boolean
  sharing: boolean
}

export interface LayoutInput {
  participants: LayoutParticipant[]
  /** Identities in the order their screen shares started (latest last). */
  shareOrder: string[]
  pinned: string | null
  preference: LayoutPreference
  /** The debounced speaker the stage follows (stepStageSpeaker), if any. */
  stageSpeaker: string | null
}

export interface StageLayout {
  mode: "grid" | "stage"
  /** Why the stage holds what it holds. */
  reason: "pinned" | "share" | "speaker" | null
  stage: StageItem | null
  /** The other items beside the stage (empty in spotlight). */
  filmstrip: StageItem[]
  /** Equal tiles (grid mode). From three people on, my own camera is one of them (last). */
  grid: StageItem[]
  /** Two-person call only: my camera floating inside the other person's tile. */
  selfView: StageItem | null
}

/** The item a key names (`<identity>:person` or `<identity>:screen`; identities hold colons). */
export function itemOfKey(key: string): StageItem {
  const at = key.lastIndexOf(":")
  const kind = key.slice(at + 1) === "screen" ? "screen" : "person"
  return { key, identity: key.slice(0, at), kind }
}

export const personKey = (identity: string) => `${identity}:person`
export const screenKey = (identity: string) => `${identity}:screen`

const person = (identity: string): StageItem => ({
  key: personKey(identity),
  identity,
  kind: "person",
})
const screen = (identity: string): StageItem => ({
  key: screenKey(identity),
  identity,
  kind: "screen",
})

/** "Auto" puts the speaker on stage only from this many people on. */
export const AUTO_SPEAKER_MIN_PEOPLE = 5

/**
 * Which item holds the stage: a pin the person chose (still present), else the
 * latest screen share of SOMEONE ELSE, else (spotlight, or auto with more
 * than four people) the current speaker. A new share clears the pin before
 * this runs (`nextPinOnShares`), so a share starting always takes the stage.
 *
 * My own screen never takes the stage by itself (design review S7): while I
 * present I keep seeing the people, with my screen as one small "Your
 * screen" tile (in the grid, or first in the filmstrip). In a grid my camera
 * floats inside the other person's tile in a two-person call, and is an
 * ordinary tile (the last) from three people on (design review B2).
 */
export function chooseLayout(input: LayoutInput): StageLayout {
  const all: StageItem[] = []
  for (const p of input.participants) {
    all.push(person(p.identity))
    if (p.sharing) all.push(screen(p.identity))
  }
  const has = (key: string) => all.some((i) => i.key === key)
  const local = input.participants.find((p) => p.isLocal)
  const remotes = input.participants.filter((p) => !p.isLocal)
  const sharing = input.shareOrder.filter((id) =>
    remotes.some((p) => p.identity === id && p.sharing),
  )
  const latestShare = sharing.length > 0 ? sharing[sharing.length - 1] : null
  const myScreen = local?.sharing ? screen(local.identity) : null

  let stage: StageItem | null = null
  let reason: StageLayout["reason"] = null
  if (input.pinned && has(input.pinned)) {
    stage = all.find((i) => i.key === input.pinned) ?? null
    reason = "pinned"
  } else if (latestShare) {
    stage = screen(latestShare)
    reason = "share"
  } else if (input.preference !== "tiled") {
    const wantsSpeaker =
      input.preference === "spotlight" || input.participants.length >= AUTO_SPEAKER_MIN_PEOPLE
    if (wantsSpeaker && remotes.length > 0) {
      const speaker =
        input.stageSpeaker && remotes.some((p) => p.identity === input.stageSpeaker)
          ? input.stageSpeaker
          : remotes[0].identity
      stage = person(speaker)
      reason = "speaker"
    }
  }

  if (stage) {
    const filmstrip =
      input.preference === "spotlight" && reason !== "share"
        ? myScreen && stage.key !== myScreen.key
          ? [myScreen]
          : []
        : // Screens first (one click from the stage; mine first of all), then people in call order.
          [
            ...(myScreen ? [myScreen] : []),
            ...all.filter((i) => i.kind === "screen" && i.key !== myScreen?.key),
            ...all.filter((i) => i.kind === "person"),
          ].filter((i) => i.key !== stage?.key)
    return { mode: "stage", reason, stage, filmstrip, grid: [], selfView: null }
  }

  const grid: StageItem[] = remotes.map((p) => person(p.identity))
  let selfView: StageItem | null = null
  if (local) {
    if (remotes.length === 1) selfView = person(local.identity)
    else grid.push(person(local.identity))
  }
  if (myScreen) grid.push(myScreen)
  return { mode: "grid", reason: null, stage: null, filmstrip: [], grid, selfView }
}

/** The share order after a new reading: new sharers appended, stopped ones dropped. */
export function nextShareOrder(prev: string[], sharingNow: string[]): string[] {
  const kept = prev.filter((id) => sharingNow.includes(id))
  for (const id of sharingNow) if (!kept.includes(id)) kept.push(id)
  return kept
}

/** A share that just started clears the pin, so it takes the stage (S36). */
export function nextPinOnShares(
  pinned: string | null,
  prevOrder: string[],
  nextOrder: string[],
): string | null {
  const started = nextOrder.some((id) => !prevOrder.includes(id))
  return started ? null : pinned
}

// ── Speaking highlight ──────────────────────────────────────────────────────

/** A raw "speaking" must hold this long before the outline shows. */
export const SPEAK_IN_MS = 300
/** The outline stays this long after the voice stops (no flicker between words). */
export const SPEAK_OUT_MS = 800
/**
 * A new speaker takes the stage after this much continuous speech (D62:
 * "about 1.5 s" from the first word, the voice's own detection adding the
 * rest; design review S3).
 */
export const STAGE_SWITCH_MS = 1200
/** ...but not while the person on stage spoke in the last second... */
export const STAGE_HOLD_MS = 1000
/** ...unless the newcomer has been talking over them this long (they took the floor). */
export const STAGE_TAKEOVER_MS = 3000
/** A pause this short between words does not end a speech run. */
export const RUN_GAP_MS = 400

interface SpeakerTrack {
  raw: boolean
  /** When `raw` last changed. */
  since: number
  shown: boolean
  /** Start of the current speech run (pauses under RUN_GAP_MS do not end it); null when silent. */
  runStart?: number | null
  /** The last reading that heard this person. */
  lastHeard?: number | null
}

export type SpeakingState = Record<string, SpeakerTrack>

/**
 * One reading of who is speaking (raw, per identity) folded into the debounced
 * state: shown after SPEAK_IN_MS of speech, hidden after SPEAK_OUT_MS of
 * silence. Identities missing from the reading are dropped.
 */
export function stepSpeaking(
  prev: SpeakingState,
  raw: Record<string, boolean>,
  now: number,
): SpeakingState {
  const next: SpeakingState = {}
  for (const [id, speaking] of Object.entries(raw)) {
    const was = prev[id]
    const since = was && was.raw === speaking ? was.since : now
    let shown = was?.shown ?? false
    if (speaking && !shown && now - since >= SPEAK_IN_MS) shown = true
    if (!speaking && shown && now - since >= SPEAK_OUT_MS) shown = false
    const lastHeard = speaking ? now : (was?.lastHeard ?? null)
    let runStart = was?.runStart ?? null
    if (speaking) {
      // Still talking, or back after a short pause: the same run.
      const gap = was?.lastHeard != null ? now - was.lastHeard : Number.POSITIVE_INFINITY
      if (runStart === null || (!was?.raw && gap > RUN_GAP_MS)) runStart = now
    } else if (lastHeard === null || now - lastHeard > RUN_GAP_MS) {
      runStart = null
    }
    next[id] = { raw: speaking, since, shown, runStart, lastHeard }
  }
  return next
}

export const shownSpeakers = (state: SpeakingState): string[] =>
  Object.entries(state)
    .filter(([, t]) => t.shown)
    .map(([id]) => id)

export interface StageSpeakerState {
  current: string | null
}

/**
 * The speaker the stage follows ("auto" with many people, spotlight): the
 * first person who speaks takes it. Afterwards someone else takes it after
 * STAGE_SWITCH_MS of continuous speech once the person on stage has been
 * quiet for STAGE_HOLD_MS, or after STAGE_TAKEOVER_MS of talking over them, so
 * two people talking over each other do not swap the stage back and forth.
 * Candidates are ordered loudest first. A current speaker who left is dropped.
 */
export function stepStageSpeaker(
  prev: StageSpeakerState,
  speaking: SpeakingState,
  candidates: string[],
  now: number,
): StageSpeakerState {
  const current = prev.current && speaking[prev.current] ? prev.current : null
  const cur = current ? speaking[current] : undefined
  const currentQuiet = !cur?.lastHeard || now - cur.lastHeard >= STAGE_HOLD_MS
  for (const id of candidates) {
    if (id === current) continue
    const t = speaking[id]
    if (!t?.raw) continue
    if (current === null) return { current: id }
    const run = t.runStart != null ? now - t.runStart : 0
    if (run >= STAGE_TAKEOVER_MS) return { current: id }
    if (currentQuiet && run >= STAGE_SWITCH_MS) return { current: id }
  }
  return { current }
}

/** Level smoothing for the outline: quick to rise, slow to fall (no jitter). */
export function smoothLevel(prev: number, next: number): number {
  const target = Math.max(0, Math.min(1, next))
  return target > prev ? prev + (target - prev) * 0.6 : prev + (target - prev) * 0.2
}

// ── "You are muted" ─────────────────────────────────────────────────────────

/** Mic level (RMS) that counts as talking for the muted hint. */
export const MUTED_TALK_RMS = 0.03
/** Talking this long while muted shows the hint. */
export const MUTED_TALK_MS = 600

export interface MutedTalkState {
  talkingSince: number | null
  hint: boolean
}

/** One reading of the muted mic's level: the hint shows after MUTED_TALK_MS of talking. */
export function stepMutedTalk(prev: MutedTalkState, rms: number, now: number): MutedTalkState {
  if (rms < MUTED_TALK_RMS) return { talkingSince: null, hint: prev.hint }
  const since = prev.talkingSince ?? now
  return { talkingSince: since, hint: prev.hint || now - since >= MUTED_TALK_MS }
}
