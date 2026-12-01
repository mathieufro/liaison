// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Two views note screen shares from their own readings of the room; neither
// may re-run on the other's write (a second share made them ping-pong).
import { createEffect, createRoot, createSignal } from "solid-js"
import { describe, expect, it } from "vitest"
import { makeTabId } from "~/modules/shell/tab-store"
import {
  CallViewTestAccess,
  callStageHidesSidebar,
  callView,
  markCallStageShown,
  noteCallShares,
} from "./call-view"
import type { CallTile } from "./room-view"

const tile = (identity: string, sharing: boolean): CallTile => ({
  identity,
  userId: identity,
  name: identity,
  isLocal: false,
  speaking: false,
  micEnabled: true,
  quality: "good",
  camera: null,
  screen: sharing ? { attach: (e) => e, detach: (e) => e } : null,
})

describe("noteCallShares", () => {
  it("two effects with different readings settle instead of looping", () => {
    CallViewTestAccess.reset()
    const [older, setOlder] = createSignal([tile("a", true), tile("b", false)])
    const [newer, setNewer] = createSignal([tile("a", true), tile("b", false)])
    const runs = { older: 0, newer: 0 }
    const dispose = createRoot((d) => {
      createEffect(() => {
        runs.older++
        noteCallShares(older())
      })
      createEffect(() => {
        runs.newer++
        noteCallShares(newer())
      })
      return d
    })
    expect(callView.shareOrder).toEqual(["a"])
    setNewer([tile("a", true), tile("b", true)])
    expect(callView.shareOrder).toEqual(["a", "b"])
    setOlder([tile("a", true), tile("b", true)])
    expect(callView.shareOrder).toEqual(["a", "b"])
    expect(runs.older).toBeLessThan(5)
    expect(runs.newer).toBeLessThan(5)
    dispose()
  })
})

describe("the conversation list folds while the stage shows (design review B4)", () => {
  it("folds for that conversation's tab only, and comes back when the stage goes", () => {
    // Matched by the tab's own id (stored tab types are qualified: a bare
    // "thread" type comparison never matched on a real shell).
    const tab = { id: makeTabId("thread", "t-9") }
    expect(callStageHidesSidebar(tab)).toBe(false)
    markCallStageShown("t-9", true)
    expect(callStageHidesSidebar(tab)).toBe(true)
    expect(callStageHidesSidebar({ id: makeTabId("thread", "t-1") })).toBe(false)
    expect(callStageHidesSidebar({ id: "mail:t-9" })).toBe(false)
    // Another conversation's stage going away leaves this one folded.
    markCallStageShown("t-1", false)
    expect(callStageHidesSidebar(tab)).toBe(true)
    markCallStageShown("t-9", false)
    expect(callStageHidesSidebar(tab)).toBe(false)
  })
})
