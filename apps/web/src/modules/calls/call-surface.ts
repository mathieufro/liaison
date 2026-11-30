// SPDX-License-Identifier: FSL-1.1-ALv2
//
// WHERE A THREAD'S CALL UI SHOWS (CH-CALL-PANEL, CH-CALL-MINIBAR, D27). One
// call UI per thread: the conversation's tab when it is the active tab, else
// its chat dock window when that window is open, else nowhere, and the shell's
// mini call bar stands in. The mini bar and the dock window's panel both read
// this, so a visible thread never shows the mini bar as well.

import { dockAvailable, visibleTabs } from "~/modules/shell/dock-store"
import { makeTabId, tabStore } from "~/modules/shell/tab-store"

export type CallSurface = "tab" | "dock"

/** The surface that shows `threadId` to the user right now, or null. */
export function visibleCallSurface(threadId: string): CallSurface | null {
  if (tabStore.activeTabId === makeTabId("thread", threadId)) return "tab"
  if (dockAvailable() && visibleTabs().some((t) => t.expanded && t.threadId === threadId)) {
    return "dock"
  }
  return null
}
