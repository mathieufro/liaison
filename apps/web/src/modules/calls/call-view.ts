// SPDX-License-Identifier: FSL-1.1-ALv2
//
// HOW THE LIVE CALL IS SHOWN (S33-S36), shell-level like the calls store so it
// survives the thread view remounting: the immersive stage or the compact
// strip (minimised), the side panel beside the stage (the conversation's chat
// or the people list), the pinned tile, the layout preference, fullscreen, and
// the order screen shares started in. It resets when a new call starts. The
// stage opens by default on joining; a share that starts takes the stage
// (clearing a pin) and brings the stage back if it was minimised.

import { createEffect, createRoot, on, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import { onSessionTeardown } from "~/lib/session-lifecycle"
import { makeTabId } from "~/modules/shell/tab-store"
import type { CallTile } from "./room-view"
import { type Corner, type LayoutPreference, nextPinOnShares, nextShareOrder } from "./stage-layout"
import { activeCall } from "./store"

export type CallSidePanel = "chat" | "people" | null
/** "native": the Fullscreen API; "pseudo": the stage fills the window where the API is missing. */
export type CallFullscreen = "off" | "native" | "pseudo"

interface CallViewState {
  callId: string | null
  minimised: boolean
  side: CallSidePanel
  pinned: string | null
  layout: LayoutPreference
  fullscreen: CallFullscreen
  shareOrder: string[]
  /** The filmstrip folded to one "+N" pill (Hide tiles). */
  tilesHidden: boolean
  /** Where the two-person self-view sits (dragged to a corner). */
  selfCorner: Corner
  /**
   * The conversation whose stage is on screen (not minimised), so the shell
   * folds the conversation list away while it is (design review B4): a
   * layout state of this view only, back as soon as the stage is minimised,
   * left or closed.
   */
  stageTabId: string | null
}

const LAYOUT_KEY = "liaison.calls.layout"

function storedLayout(): LayoutPreference {
  try {
    const v = globalThis.localStorage?.getItem(LAYOUT_KEY)
    return v === "tiled" || v === "spotlight" ? v : "auto"
  } catch {
    return "auto"
  }
}

const initial = (): CallViewState => ({
  callId: null,
  minimised: false,
  side: null,
  pinned: null,
  layout: storedLayout(),
  fullscreen: "off",
  shareOrder: [],
  tilesHidden: false,
  selfCorner: "bottom-right",
  stageTabId: null,
})

const [state, setState] = createStore<CallViewState>(initial())

/** Signing out drops the view state with the call. */
function resetCallView(): void {
  setState({ ...initial(), callId: null })
}
onSessionTeardown(resetCallView)

// A new call opens on the stage with nothing pinned.
createRoot(() => {
  createEffect(
    on(
      () => activeCall()?.callId ?? null,
      (callId) => {
        if (callId === state.callId) return
        setState({ ...initial(), callId, stageTabId: state.stageTabId })
      },
    ),
  )
})

export const callView = state

export function setCallMinimised(minimised: boolean): void {
  setState("minimised", minimised)
  if (minimised) setState("fullscreen", "off")
}

export function toggleCallSide(panel: Exclude<CallSidePanel, null>): void {
  setState("side", state.side === panel ? null : panel)
}

export function closeCallSide(): void {
  setState("side", null)
}

export function setCallPinned(key: string | null): void {
  setState("pinned", key)
}

export function setCallLayout(layout: LayoutPreference): void {
  setState("layout", layout)
  try {
    globalThis.localStorage?.setItem(LAYOUT_KEY, layout)
  } catch {
    // Private mode or blocked storage: the choice lasts this session only.
  }
}

export function setCallTilesHidden(hidden: boolean): void {
  setState("tilesHidden", hidden)
}

export function setCallSelfCorner(corner: Corner): void {
  setState("selfCorner", corner)
}

/** The stage of this conversation is on screen (true) or no longer (false). */
export function markCallStageShown(threadId: string, shown: boolean): void {
  // The tab's own id: stored tab types are qualified, entity ids may be aliased.
  const tabId = makeTabId("thread", threadId)
  if (shown) setState("stageTabId", tabId)
  else if (state.stageTabId === tabId) setState("stageTabId", null)
}

/** Whether the conversation list folds away for this tab (its call stage is on screen). */
export function callStageHidesSidebar(tab: { id: string } | undefined): boolean {
  return Boolean(tab && state.stageTabId !== null && tab.id === state.stageTabId)
}

export function setCallFullscreen(mode: CallFullscreen): void {
  setState("fullscreen", mode)
}

/**
 * Folds the room's current sharers into the share order. A share that just
 * started clears the pin and un-minimises the call (S33: the stage opens
 * automatically when a share starts).
 */
export function noteCallShares(tiles: CallTile[]): void {
  // Untracked: two views note shares (the shell's and the stage's), each from
  // its own reading of the room. Tracking the order here made each effect
  // re-run on the other's write with its own, possibly older reading: an
  // endless ping-pong (stack overflow) when a second share started.
  untrack(() => noteSharesNow(tiles))
}

function noteSharesNow(tiles: CallTile[]): void {
  const sharingNow = tiles.filter((t) => t.screen !== null).map((t) => t.identity)
  const prev = state.shareOrder
  const next = nextShareOrder(prev, sharingNow)
  if (next.length === prev.length && next.every((id, i) => id === prev[i])) return
  const started = next.some((id) => !prev.includes(id))
  setState({
    shareOrder: next,
    pinned: nextPinOnShares(state.pinned, prev, next),
    ...(started ? { minimised: false } : {}),
  })
}

/** Test access: back to the initial state. */
export const CallViewTestAccess = {
  reset: () => setState({ ...initial(), callId: activeCall()?.callId ?? null }),
}
