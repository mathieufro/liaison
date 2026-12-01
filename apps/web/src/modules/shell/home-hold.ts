// SPDX-License-Identifier: FSL-1.1-ALv2
//
// HOME HOLDS STILL UNDER THE POINTER.
//
// The feed is live: an item that changes (a ticket assigned to the viewer) moves to another
// section, a new one slides in above. A row moving while the person aims at it sends their
// click to the row that took its place (walk 2026-12-01: "Open" on a ticket opened a knowledge
// page, the ticket having just moved into "Needs you"). While the pointer is over Home's list,
// the list keeps the items, their order and their sections as they were; what changed shows when
// the pointer leaves. Nothing flashes or announces it. An item that is gone (the person's own
// dismiss, a decision) leaves at once: only movement and arrivals wait.
//
// Only a list the person has seen is held: a pointer resting where Home opens (the sign-in
// button's place) is over the list before the feed has loaded, and holding then kept Home empty
// under a "Nothing needs you" until the pointer moved away.

import type { AttentionItem } from "@liaison/shared"
import { createSignal } from "solid-js"
import { unwrap } from "solid-js/store"
import { attentionStore } from "~/modules/shell/attention-store"

const [held, setHeld] = createSignal<readonly AttentionItem[] | null>(null)

/** The items Home lists: the live feed, or the one held while the pointer is over the list. */
export function homeItems(): AttentionItem[] {
  const frozen = held()
  if (!frozen) return attentionStore.items
  const live = new Set(attentionStore.items.map((i) => i.id))
  return frozen.filter((i) => live.has(i.id))
}

/** The pointer came over (or moves on) Home's list: hold what it shows (a copy, not the live
 *  rows), once the feed has loaded. */
export function holdHomeItems(): void {
  if (held() !== null) return
  if (attentionStore.loading || attentionStore.lastFetchedAt === null) return
  setHeld(structuredClone(unwrap(attentionStore.items)) as AttentionItem[])
}

/** The pointer left (or Home closed): show the live feed again. */
export function releaseHomeItems(): void {
  setHeld(null)
}

/** Whether Home is holding its list (tests). */
export function homeItemsHeld(): boolean {
  return held() !== null
}
