// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The stage's picture hand-over: the outgoing picture stays until the incoming
// one is ready, then fades out above it; pins, shares and quick back-and-forth
// switches never leave the stage empty.
import { describe, expect, it } from "vitest"
import {
  EMPTY_STAGE_SWAP,
  layerOf,
  type StageSwapEvent,
  type StageSwapState,
  stageLayers,
  stageSwapReducer,
} from "./stage-swap"

const run = (events: StageSwapEvent[], from: StageSwapState = EMPTY_STAGE_SWAP) =>
  events.reduce(stageSwapReducer, from)

describe("stage hand-over", () => {
  it("the first stage item shows at once: there is no picture to keep", () => {
    expect(run([{ type: "target", key: "p:a" }])).toEqual({
      shown: "p:a",
      incoming: null,
      leaving: null,
    })
  })

  it("a new speaker waits underneath until ready; the old picture stays on screen", () => {
    const s = run([
      { type: "target", key: "p:a" },
      { type: "target", key: "p:b" },
    ])
    expect(s).toEqual({ shown: "p:a", incoming: "p:b", leaving: null })
    expect(stageLayers(s)).toEqual([
      { key: "p:b", layer: "incoming" },
      { key: "p:a", layer: "shown" },
    ])
  })

  it("ready promotes the incoming item; the old one fades out above it, then goes", () => {
    const ready = run([
      { type: "target", key: "p:a" },
      { type: "target", key: "p:b" },
      { type: "ready", key: "p:b" },
    ])
    expect(ready).toEqual({ shown: "p:b", incoming: null, leaving: "p:a" })
    expect(stageLayers(ready).map((l) => l.layer)).toEqual(["shown", "leaving"])
    expect(run([{ type: "faded", key: "p:a" }], ready)).toEqual({
      shown: "p:b",
      incoming: null,
      leaving: null,
    })
  })

  it("a ready report from the shown or an unknown tile changes nothing", () => {
    const s = run([
      { type: "target", key: "p:a" },
      { type: "target", key: "p:b" },
    ])
    expect(run([{ type: "ready", key: "p:a" }], s)).toBe(s)
    expect(run([{ type: "ready", key: "p:z" }], s)).toBe(s)
  })

  it("the hold cap promotes an incoming item that never reports a frame", () => {
    const s = run([
      { type: "target", key: "p:a" },
      { type: "target", key: "s:b" },
      { type: "expire", key: "s:b" },
    ])
    expect(s.shown).toBe("s:b")
    expect(s.leaving).toBe("p:a")
  })

  it("a stale expiry for an item no longer incoming is ignored", () => {
    const s = run([
      { type: "target", key: "p:a" },
      { type: "target", key: "p:b" },
      { type: "target", key: "p:c" },
    ])
    expect(s.incoming).toBe("p:c")
    expect(run([{ type: "expire", key: "p:b" }], s)).toBe(s)
  })

  it("the speaker switching back before the new one is ready cancels the hand-over", () => {
    const s = run([
      { type: "target", key: "p:a" },
      { type: "target", key: "p:b" },
      { type: "target", key: "p:a" },
    ])
    expect(s).toEqual({ shown: "p:a", incoming: null, leaving: null })
  })

  it("switching back to the item still fading out brings its picture back", () => {
    const s = run([
      { type: "target", key: "p:a" },
      { type: "target", key: "p:b" },
      { type: "ready", key: "p:b" },
      { type: "target", key: "p:a" },
    ])
    expect(s).toEqual({ shown: "p:a", incoming: null, leaving: "p:b" })
    expect(layerOf(s, "p:a")).toBe("shown")
    expect(layerOf(s, "p:b")).toBe("leaving")
    expect(layerOf(s, "p:c")).toBeNull()
  })

  it("pin, share start and share stop take the same path (any key change)", () => {
    const pinned = run([
      { type: "target", key: "p:a" },
      { type: "target", key: "p:pinned" },
    ])
    expect(pinned.incoming).toBe("p:pinned")
    const share = run([{ type: "target", key: "s:b" }], pinned)
    expect(share).toEqual({ shown: "p:a", incoming: "s:b", leaving: null })
    const stopped = run(
      [
        { type: "ready", key: "s:b" },
        { type: "target", key: "p:a" },
      ],
      share,
    )
    // The speaker comes back from the fading layer, at once.
    expect(stopped).toEqual({ shown: "p:a", incoming: null, leaving: "s:b" })
  })

  it("no stage any more (back to the grid) clears every layer", () => {
    const s = run([
      { type: "target", key: "p:a" },
      { type: "target", key: "p:b" },
      { type: "target", key: null },
    ])
    expect(s).toEqual(EMPTY_STAGE_SWAP)
  })

  it("a new target while one is fading keeps the fading one until its fade ends", () => {
    const s = run([
      { type: "target", key: "p:a" },
      { type: "target", key: "p:b" },
      { type: "ready", key: "p:b" },
      { type: "target", key: "p:c" },
    ])
    expect(s).toEqual({ shown: "p:b", incoming: "p:c", leaving: "p:a" })
    expect(stageLayers(s).map((l) => l.key)).toEqual(["p:c", "p:b", "p:a"])
  })
})
