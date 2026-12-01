// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE STAGE'S PICTURE HAND-OVER, as a pure reducer. When the big stage moves to
// another item (a new speaker, a pin or unpin, a share starting or stopping),
// the incoming item is mounted underneath the one on screen and the outgoing
// picture stays until the incoming one has presented its first frame. Then the
// outgoing picture fades out above it. Without this, the stage showed an empty
// tile for a frame or more at every switch: a fresh <video> paints nothing
// until its first decoded frame (and the stage's higher simulcast layer is
// only requested once the bigger element is attached).
//
// No DOM: CallStage feeds the layout's stage key, the tiles' "ready" reports
// and two timers (the hold cap and the fade) into it.

/** How long the outgoing picture fades out over the new one. */
export const STAGE_FADE_MS = 150
/**
 * The longest the outgoing picture is held for an incoming one that never
 * reports a frame. The tile itself turns to the avatar after a second without
 * a frame (and reports ready then), so this only guards a lost report.
 */
export const STAGE_HOLD_MAX_MS = 1500

export interface StageSwapState {
  /** The item on screen. */
  shown: string | null
  /** The item the layout asks for, mounted underneath until its first frame. */
  incoming: string | null
  /** The previous item, fading out above the shown one. */
  leaving: string | null
}

export type StageSwapEvent =
  /** The layout's stage item (null: no stage). */
  | { type: "target"; key: string | null }
  /** A stage tile has a picture to show (a presented frame, or its avatar). */
  | { type: "ready"; key: string }
  /** The hold cap ran out for this incoming item. */
  | { type: "expire"; key: string }
  /** The fade of this leaving item is over. */
  | { type: "faded"; key: string }

export type StageLayer = "shown" | "incoming" | "leaving"

export const EMPTY_STAGE_SWAP: StageSwapState = { shown: null, incoming: null, leaving: null }

/** The incoming item takes the stage; the one on screen fades out above it. */
function promote(s: StageSwapState, key: string): StageSwapState {
  return { shown: key, incoming: null, leaving: s.shown === key ? s.leaving : s.shown }
}

export function stageSwapReducer(s: StageSwapState, e: StageSwapEvent): StageSwapState {
  switch (e.type) {
    case "target": {
      const key = e.key
      // No stage: nothing to hand over.
      if (key === null) return EMPTY_STAGE_SWAP
      // Back to what is on screen: drop the pending one.
      if (key === s.shown) return s.incoming === null ? s : { ...s, incoming: null }
      // Nothing on screen to keep: show it at once.
      if (s.shown === null) return { shown: key, incoming: null, leaving: s.leaving }
      // Back to the item still fading out: it has a picture, bring it back.
      if (key === s.leaving) return { shown: key, incoming: null, leaving: s.shown }
      if (key === s.incoming) return s
      return { ...s, incoming: key }
    }
    case "ready":
    case "expire":
      return e.key === s.incoming ? promote(s, e.key) : s
    case "faded":
      return e.key === s.leaving ? { ...s, leaving: null } : s
  }
}

/** The stage's mounted items, bottom to top: the incoming one, the shown one, the leaving one. */
export function stageLayers(s: StageSwapState): Array<{ key: string; layer: StageLayer }> {
  const out: Array<{ key: string; layer: StageLayer }> = []
  if (s.incoming !== null) out.push({ key: s.incoming, layer: "incoming" })
  if (s.shown !== null) out.push({ key: s.shown, layer: "shown" })
  if (s.leaving !== null) out.push({ key: s.leaving, layer: "leaving" })
  return out
}

/** Which layer an item is on (null: not mounted). */
export function layerOf(s: StageSwapState, key: string): StageLayer | null {
  if (key === s.shown) return "shown"
  if (key === s.incoming) return "incoming"
  if (key === s.leaving) return "leaving"
  return null
}
