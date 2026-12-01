// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The stage's pure layout (S33, S35, S36): grid sizes for N tiles, which item
// holds the stage (pin > latest share > speaker, a new share clearing the
// pin), the filmstrip, and the speaking debounce and stage-follow hysteresis.
import { describe, expect, it } from "vitest"
import {
  chooseLayout,
  clampToAspect,
  filmstripSlots,
  filmstripWidth,
  gridDims,
  itemOfKey,
  type LayoutInput,
  nearestCorner,
  nextPinOnShares,
  nextShareOrder,
  personKey,
  SELF_VIEW_INSET,
  SPEAK_IN_MS,
  SPEAK_OUT_MS,
  type SpeakingState,
  STAGE_HOLD_MS,
  STAGE_SWITCH_MS,
  STAGE_TAKEOVER_MS,
  screenKey,
  selfViewRect,
  shownSpeakers,
  smoothLevel,
  stageTileSize,
  stepMutedTalk,
  stepSpeaking,
  stepStageSpeaker,
} from "./stage-layout"

describe("gridDims", () => {
  const GAP = 8
  /** The grid fills the box on at least one axis, cells within 1:1..16:9, no overflow. */
  const fits = (n: number, w: number, h: number) => {
    const d = gridDims(n, w, h, { gap: GAP })
    expect(d.cols * d.rows).toBeGreaterThanOrEqual(n)
    const usedW = d.cols * d.tileW + (d.cols - 1) * GAP
    const usedH = d.rows * d.tileH + (d.rows - 1) * GAP
    expect(usedW).toBeLessThanOrEqual(w)
    expect(usedH).toBeLessThanOrEqual(h)
    expect(Math.max(w - usedW, h - usedH)).toBeGreaterThanOrEqual(0)
    // One axis is filled (to the pixel): the slack is never on both.
    expect(Math.min(w - usedW, h - usedH)).toBeLessThanOrEqual(d.cols + d.rows)
    const aspect = d.tileW / d.tileH
    expect(aspect).toBeGreaterThanOrEqual(1 - 0.02)
    expect(aspect).toBeLessThanOrEqual(16 / 9 + 0.02)
    return d
  }

  it("lays 2, 4, 6, 9 and 25 cameras in a wide box, filling it", () => {
    expect(fits(2, 1100, 700)).toMatchObject({ cols: 2, rows: 1 })
    expect(fits(4, 1100, 700)).toMatchObject({ cols: 2, rows: 2 })
    expect(fits(6, 1100, 700)).toMatchObject({ cols: 3, rows: 2 })
    expect(fits(9, 1100, 700)).toMatchObject({ cols: 3, rows: 3 })
    expect(fits(25, 1600, 900).cols).toBe(5)
  })

  it("6 people at 1440x900 (the stage beside the rail) fill the height (B1)", () => {
    // The review's numbers: a 1100 x 708 box held 361 x 203 tiles in 2 rows of
    // a 720 px box. Now the cells take the height.
    const d = fits(6, 1100, 708)
    expect(d).toMatchObject({ cols: 3, rows: 2 })
    expect(d.tileH).toBeGreaterThanOrEqual(340)
    expect(2 * d.tileH + GAP).toBeGreaterThanOrEqual(700)
  })

  it("full-height cells at 1920x1080 too, and with the thread list collapsed", () => {
    const d = fits(6, 1800, 900)
    expect(d.rows * d.tileH + (d.rows - 1) * GAP).toBeGreaterThanOrEqual(890)
    expect(fits(4, 1340, 760)).toMatchObject({ cols: 2, rows: 2 })
    expect(fits(9, 1340, 760)).toMatchObject({ cols: 3, rows: 3 })
  })

  it("stacks in a tall narrow box", () => {
    expect(fits(2, 400, 900)).toMatchObject({ cols: 1, rows: 2 })
  })

  it("one tile fills the box within the aspect range", () => {
    expect(fits(1, 1600, 900)).toMatchObject({ tileW: 1600, tileH: 900 })
    // Wider than 16:9: full height, centred, the slack left and right only.
    expect(fits(1, 2000, 900)).toMatchObject({ tileW: 1600, tileH: 900 })
    // Squarer boxes keep their shape (cropped video fills them), down to 1:1.
    expect(fits(1, 1000, 760)).toMatchObject({ tileW: 1000, tileH: 760 })
    expect(fits(1, 700, 900)).toMatchObject({ tileW: 700, tileH: 700 })
  })

  it("clamps a cell to 4:3..16:9", () => {
    expect(clampToAspect(1000, 1000)).toEqual({ w: 1000, h: 750 })
    expect(clampToAspect(2000, 900)).toEqual({ w: 1600, h: 900 })
    expect(clampToAspect(1200, 800)).toEqual({ w: 1200, h: 800 })
  })

  it("nothing for an empty grid or a zero box", () => {
    expect(gridDims(0, 800, 600).cols).toBe(0)
    expect(gridDims(3, 0, 600).cols).toBe(0)
  })
})

describe("stage tile and filmstrip", () => {
  it("a person on stage fills the box within 4:3..16:9: no letterbox (B3)", () => {
    // The review's 870 x 725 stage: 870 x 652 (4:3), not 870 x 489 with bands.
    expect(stageTileSize(870, 725, { kind: "person" })).toEqual({ w: 870, h: 652 })
    expect(stageTileSize(1200, 700, { kind: "person" })).toEqual({ w: 1200, h: 700 })
    expect(stageTileSize(1600, 700, { kind: "person" })).toEqual({ w: 1244, h: 700 })
  })

  it("a shared screen fits its own aspect (no grey bands), an avatar is 16:9", () => {
    expect(stageTileSize(1180, 760, { kind: "screen", aspect: 1440 / 900 })).toEqual({
      w: 1180,
      h: 737,
    })
    expect(stageTileSize(1000, 900, { kind: "screen", aspect: 16 / 10 })).toEqual({
      w: 1000,
      h: 625,
    })
    expect(stageTileSize(1000, 900, { kind: "screen", aspect: null })).toEqual({
      w: 1000,
      h: 562,
    })
    expect(stageTileSize(1000, 900, { kind: "avatar" })).toEqual({ w: 1000, h: 562 })
  })

  it("one filmstrip width per breakpoint", () => {
    expect(filmstripWidth(1100)).toBe(176)
    expect(filmstripWidth(1700)).toBe(208)
  })

  it("never a half tile: the last slot becomes +N (S1)", () => {
    // 176 wide -> 99 tall tiles; 700 px fit 6 (6*99 + 5*8 = 634).
    expect(filmstripSlots(5, 700, 99)).toEqual({ shown: 5, overflow: 0 })
    expect(filmstripSlots(6, 700, 99)).toEqual({ shown: 6, overflow: 0 })
    expect(filmstripSlots(9, 700, 99)).toEqual({ shown: 5, overflow: 4 })
    expect(filmstripSlots(3, 50, 99)).toEqual({ shown: 0, overflow: 3 })
    expect(filmstripSlots(0, 700, 99)).toEqual({ shown: 0, overflow: 0 })
  })

  it("the two-person self-view sits fully inside the remote tile, 16 px from its corner (B2)", () => {
    const tile = { x: 100, y: 0, w: 1200, h: 700 }
    const r = selfViewRect(tile, 1340, "bottom-right")
    expect(r.w).toBe(241)
    expect(r.x + r.w).toBe(tile.x + tile.w - SELF_VIEW_INSET)
    expect(r.y + r.h).toBe(tile.y + tile.h - SELF_VIEW_INSET)
    const tl = selfViewRect(tile, 1340, "top-left")
    expect([tl.x, tl.y]).toEqual([tile.x + SELF_VIEW_INSET, tile.y + SELF_VIEW_INSET])
    // A small tile keeps the self-view within 40% of its width.
    expect(selfViewRect({ x: 0, y: 0, w: 400, h: 300 }, 1340, "bottom-left").w).toBe(160)
    expect(nearestCorner(1200, 650, tile)).toBe("bottom-right")
    expect(nearestCorner(150, 20, tile)).toBe("top-left")
  })
})

const ppl = (...ids: Array<string | [string, boolean]>) =>
  ids.map((x, i) => {
    const [identity, sharing] = typeof x === "string" ? [x, false] : x
    return { identity, isLocal: i === 0, sharing }
  })

const input = (over: Partial<LayoutInput>): LayoutInput => ({
  participants: ppl("me", "ana", "ben"),
  shareOrder: [],
  pinned: null,
  preference: "auto",
  stageSpeaker: null,
  ...over,
})

describe("chooseLayout", () => {
  it("two people: the other fills the grid, my camera floats inside their tile (B2)", () => {
    const l = chooseLayout(input({ participants: ppl("me", "ana") }))
    expect(l.mode).toBe("grid")
    expect(l.grid.map((i) => i.identity)).toEqual(["ana"])
    expect(l.selfView?.identity).toBe("me")
  })

  it("three people and more: I am an ordinary grid tile, the last one (B2)", () => {
    const three = chooseLayout(input({}))
    expect(three.grid.map((i) => i.identity)).toEqual(["ana", "ben", "me"])
    expect(three.selfView).toBeNull()
    const four = chooseLayout(input({ participants: ppl("me", "a", "b", "c") }))
    expect(four.grid.map((i) => i.identity)).toEqual(["a", "b", "c", "me"])
  })

  it("presenting: my screen never takes the stage, it is a small tile beside the people (S7)", () => {
    const grid = chooseLayout(
      input({ participants: ppl(["me", true], "ana", "ben"), shareOrder: ["me"] }),
    )
    expect(grid.mode).toBe("grid")
    expect(grid.grid.map((i) => i.key)).toEqual([
      personKey("ana"),
      personKey("ben"),
      personKey("me"),
      screenKey("me"),
    ])
    // Someone else's share takes the stage; mine is first in the filmstrip.
    const both = chooseLayout(
      input({ participants: ppl(["me", true], ["ana", true], "ben"), shareOrder: ["me", "ana"] }),
    )
    expect(both.stage?.key).toBe(screenKey("ana"))
    expect(both.filmstrip[0].key).toBe(screenKey("me"))
    // A five-person speaker stage keeps my screen in the filmstrip.
    const speaker = chooseLayout(
      input({ participants: ppl(["me", true], "a", "b", "c", "d"), shareOrder: ["me"] }),
    )
    expect(speaker.reason).toBe("speaker")
    expect(speaker.filmstrip[0].key).toBe(screenKey("me"))
    // Pinning my own screen is allowed.
    const pinned = chooseLayout(
      input({
        participants: ppl(["me", true], "ana"),
        shareOrder: ["me"],
        pinned: screenKey("me"),
      }),
    )
    expect(pinned.stage?.key).toBe(screenKey("me"))
  })

  it("alone: my tile fills the grid, no self-view", () => {
    const l = chooseLayout(input({ participants: ppl("me") }))
    expect(l.grid.map((i) => i.identity)).toEqual(["me"])
    expect(l.selfView).toBeNull()
  })

  it("a share takes the stage, people and other screens in the filmstrip", () => {
    const l = chooseLayout(
      input({ participants: ppl("me", ["ana", true], "ben"), shareOrder: ["ana"] }),
    )
    expect(l.mode).toBe("stage")
    expect(l.reason).toBe("share")
    expect(l.stage?.key).toBe(screenKey("ana"))
    expect(l.filmstrip.map((i) => i.key)).toEqual([
      personKey("me"),
      personKey("ana"),
      personKey("ben"),
    ])
  })

  it("two sharers: the latest is on stage, the other one click away in the filmstrip", () => {
    const l = chooseLayout(
      input({
        participants: ppl("me", ["ana", true], ["ben", true]),
        shareOrder: ["ana", "ben"],
      }),
    )
    expect(l.stage?.key).toBe(screenKey("ben"))
    expect(l.filmstrip[0].key).toBe(screenKey("ana"))
  })

  it("share > pinned > speaker: a pin wins until a new share starts, which clears it", () => {
    const pinned = personKey("ben")
    const withPin = chooseLayout(
      input({ participants: ppl("me", ["ana", true], "ben"), shareOrder: ["ana"], pinned }),
    )
    expect(withPin.stage?.key).toBe(pinned)
    expect(withPin.reason).toBe("pinned")
    // ben starts sharing: the pin is cleared, his share takes the stage.
    const order = nextShareOrder(["ana"], ["ana", "ben"])
    const pin = nextPinOnShares(pinned, ["ana"], order)
    expect(pin).toBeNull()
    const l = chooseLayout(
      input({
        participants: ppl("me", ["ana", true], ["ben", true]),
        shareOrder: order,
        pinned: pin,
      }),
    )
    expect(l.stage?.key).toBe(screenKey("ben"))
    // A share stopping keeps the pin.
    expect(nextPinOnShares(pinned, ["ana", "ben"], ["ana"])).toBe(pinned)
  })

  it("a pin on someone who left falls back", () => {
    const l = chooseLayout(input({ pinned: personKey("zed") }))
    expect(l.mode).toBe("grid")
  })

  it("auto: the speaker takes the stage from five people on, never with four", () => {
    const four = chooseLayout(input({ participants: ppl("me", "a", "b", "c"), stageSpeaker: "b" }))
    expect(four.mode).toBe("grid")
    const five = chooseLayout(
      input({ participants: ppl("me", "a", "b", "c", "d"), stageSpeaker: "c" }),
    )
    expect(five.stage?.key).toBe(personKey("c"))
    expect(five.reason).toBe("speaker")
    expect(five.filmstrip).toHaveLength(4)
  })

  it("tiled never uses a stage without a share or pin; spotlight shows the speaker alone", () => {
    const people = ppl("me", "a", "b", "c", "d")
    expect(chooseLayout(input({ participants: people, preference: "tiled" })).mode).toBe("grid")
    const spot = chooseLayout(
      input({ participants: people, preference: "spotlight", stageSpeaker: "b" }),
    )
    expect(spot.stage?.key).toBe(personKey("b"))
    expect(spot.filmstrip).toEqual([])
    // Spotlight with nobody speaking yet: the first other person, never my own face.
    const quiet = chooseLayout(input({ participants: people, preference: "spotlight" }))
    expect(quiet.stage?.identity).toBe("a")
  })

  it("someone presenting while in spotlight: the share takes the stage, with its filmstrip", () => {
    const l = chooseLayout(
      input({
        participants: ppl("me", ["a", true], "b"),
        shareOrder: ["a"],
        preference: "spotlight",
        stageSpeaker: "b",
      }),
    )
    expect(l.stage?.key).toBe(screenKey("a"))
    expect(l.filmstrip.length).toBeGreaterThan(0)
  })
})

describe("speaking debounce", () => {
  it("shows after SPEAK_IN_MS of speech, a blip never shows", () => {
    let s: SpeakingState = {}
    s = stepSpeaking(s, { a: true }, 0)
    s = stepSpeaking(s, { a: true }, SPEAK_IN_MS - 50)
    expect(shownSpeakers(s)).toEqual([])
    s = stepSpeaking(s, { a: false }, SPEAK_IN_MS - 10)
    s = stepSpeaking(s, { a: false }, SPEAK_IN_MS + 100)
    expect(shownSpeakers(s)).toEqual([])
    s = stepSpeaking(s, { a: true }, 1000)
    s = stepSpeaking(s, { a: true }, 1000 + SPEAK_IN_MS)
    expect(shownSpeakers(s)).toEqual(["a"])
  })

  it("holds through a pause shorter than SPEAK_OUT_MS, drops after it", () => {
    let s: SpeakingState = {}
    s = stepSpeaking(s, { a: true }, 0)
    s = stepSpeaking(s, { a: true }, SPEAK_IN_MS)
    s = stepSpeaking(s, { a: false }, 400)
    s = stepSpeaking(s, { a: false }, 400 + SPEAK_OUT_MS - 50)
    expect(shownSpeakers(s)).toEqual(["a"])
    s = stepSpeaking(s, { a: false }, 400 + SPEAK_OUT_MS)
    expect(shownSpeakers(s)).toEqual([])
  })

  it("drops people who left", () => {
    const s = stepSpeaking({ a: { raw: true, since: 0, shown: true } }, {}, 10)
    expect(s).toEqual({})
  })
})

describe("stage follows the speaker with hysteresis", () => {
  const run = (raws: Array<[number, Record<string, boolean>]>) => {
    let s: SpeakingState = {}
    let stage = { current: null as string | null }
    const seen: Array<string | null> = []
    for (const [t, raw] of raws) {
      s = stepSpeaking(s, raw, t)
      stage = stepStageSpeaker(stage, s, Object.keys(raw), t)
      seen.push(stage.current)
    }
    return seen
  }

  it("the first speaker takes it; an interjection under STAGE_SWITCH_MS does not", () => {
    const seen = run([
      [0, { a: true, b: false }],
      [500, { a: true, b: true }],
      [500 + STAGE_SWITCH_MS - 100, { a: true, b: true }],
      [500 + STAGE_SWITCH_MS - 50, { a: true, b: false }],
      [3000, { a: false, b: false }],
    ])
    expect(seen.every((x) => x === "a")).toBe(true)
  })

  it("a turn taken after the stage speaker stops switches within ~1.5 s (S3)", () => {
    const raws: Array<[number, Record<string, boolean>]> = [[0, { a: true, b: false }]]
    for (let t = 100; t <= 1000; t += 100) raws.push([t, { a: true, b: false }])
    // a stops; b starts at 1100 and talks on, with short pauses between words.
    for (let t = 1100; t <= 3000; t += 100) raws.push([t, { a: false, b: t % 700 !== 0 }])
    const seen = run(raws)
    const firstB = raws[seen.indexOf("b")][0]
    expect(firstB - 1100).toBeGreaterThanOrEqual(STAGE_SWITCH_MS)
    expect(firstB - 1100).toBeLessThanOrEqual(1500)
  })

  it("no change while the stage speaker spoke in the last second; a takeover wins", () => {
    const raws: Array<[number, Record<string, boolean>]> = []
    for (let t = 0; t <= 6000; t += 100) raws.push([t, { a: true, b: t >= 500 }])
    const seen = run(raws)
    const at = (ms: number) => seen[raws.findIndex(([t]) => t === ms)]
    expect(at(500 + STAGE_SWITCH_MS + 500)).toBe("a")
    expect(at(500 + STAGE_TAKEOVER_MS)).toBe("b")
    expect(STAGE_HOLD_MS).toBe(1000)
  })

  it("a speaker who keeps talking STAGE_SWITCH_MS takes the stage", () => {
    const seen = run([
      [0, { a: true, b: false }],
      [1000, { a: false, b: true }],
      [1000 + STAGE_SWITCH_MS - 1, { a: false, b: true }],
      [1000 + STAGE_SWITCH_MS, { a: false, b: true }],
    ])
    expect(seen).toEqual(["a", "a", "a", "b"])
  })
})

describe("itemOfKey", () => {
  it("reads identities that hold colons", () => {
    expect(itemOfKey(screenKey("u1:dev-2"))).toEqual({
      key: "u1:dev-2:screen",
      identity: "u1:dev-2",
      kind: "screen",
    })
    expect(itemOfKey(personKey("guest:abc")).identity).toBe("guest:abc")
  })
})

describe("levels and the muted hint", () => {
  it("smoothLevel rises fast and falls slowly, clamped to 0..1", () => {
    const up = smoothLevel(0, 1)
    const down = smoothLevel(1, 0)
    expect(up).toBeGreaterThan(0.5)
    expect(down).toBeGreaterThan(0.7)
    expect(smoothLevel(0, 5)).toBeLessThanOrEqual(1)
  })

  it("talking while muted shows the hint after 600 ms; a cough does not", () => {
    let m = { talkingSince: null as number | null, hint: false }
    m = stepMutedTalk(m, 0.1, 0)
    m = stepMutedTalk(m, 0.1, 300)
    m = stepMutedTalk(m, 0.0, 350)
    expect(m.hint).toBe(false)
    m = stepMutedTalk(m, 0.1, 1000)
    m = stepMutedTalk(m, 0.1, 1600)
    expect(m.hint).toBe(true)
  })
})
