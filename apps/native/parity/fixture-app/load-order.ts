// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The order a fixture view runs its on-load calls in. A call that opens another screen
// (`leavesView` in expectations.json: navigate, openTab, openRecord, openApprovals) can
// end the calling view's frame: a phone pushes the new screen over it and closes the frame
// under it, so an answer still on its way is lost. Those calls go last, together, once
// every other call of the view has its answer.

export type LoadCall = { method: string; view: string; onLoad?: boolean; leavesView?: boolean }

/** The view's on-load methods in phases: everything that stays first, then what leaves. */
export function loadPhases(calls: readonly LoadCall[], view: string): string[][] {
  const onLoad = calls.filter((c) => c.view === view && c.onLoad !== false)
  const stays = onLoad.filter((c) => !c.leavesView).map((c) => c.method)
  const leaves = onLoad.filter((c) => c.leavesView).map((c) => c.method)
  return [stays, leaves].filter((phase) => phase.length > 0)
}
