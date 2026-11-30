// SPDX-License-Identifier: FSL-1.1-ALv2
//
// One call UI per thread (CH-CALL-MINIBAR, D27): the mini call bar stays away
// while the call's thread is on screen anywhere, its tab or its open chat dock
// window, and comes back once neither shows it.
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { collapse, openConversation, resetDockStore } from "~/modules/shell/dock-store"
import { openTab, resetTabStore } from "~/modules/shell/tab-store"
import { addThread, resetThreadStore } from "~/modules/threads/thread-store"
import { CallMiniBar } from "./CallMiniBar"
import { visibleCallSurface } from "./call-surface"
import { type CallsHarness, flush, installTestCalls } from "./calls.fixtures"
import { callsStore } from "./store"

vi.mock("~/modules/auth/auth-store", () => ({
  hasScope: () => true,
  userFromToken: () => ({ userId: "me", name: "Me", scopes: ["*"] }),
  onAuthCleared: () => () => {},
}))
vi.mock("~/modules/shell/shell-tier", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/modules/shell/shell-tier")>()),
  shellTier: () => "desktop",
}))

const me = { id: "me", name: "Me", avatarUrl: null, participantType: "user" as const }
const ana = { id: "ana", name: "Ana Lopez", avatarUrl: null, participantType: "user" as const }

let calls: CallsHarness | null = null

beforeEach(() => {
  resetTabStore()
  resetThreadStore()
  resetDockStore()
})

afterEach(() => {
  cleanup()
  calls?.dispose()
  calls = null
})

describe("where the call shows", () => {
  it("the active tab, else the open dock window, else nowhere", () => {
    expect(visibleCallSurface("t-1")).toBeNull()
    openConversation("t-1")
    expect(visibleCallSurface("t-1")).toBe("dock")
    openTab({ type: "thread", entityId: "t-1", label: "Q4 pricing" })
    expect(visibleCallSurface("t-1")).toBe("tab")
    openTab({ type: "thread", entityId: "t-2", label: "Other" })
    expect(visibleCallSurface("t-1")).toBe("dock")
    collapse("t-1")
    expect(visibleCallSurface("t-1")).toBeNull()
  })

  it("no mini bar while the call's thread is open in the chat dock", async () => {
    addThread({ id: "t-1", type: "thread", title: "Q4 pricing", participants: [me, ana] })
    calls = installTestCalls()
    await flush()
    openTab({ type: "thread", entityId: "t-2", label: "Other" })
    render(() => <CallMiniBar />)
    void callsStore()?.startCall("t-1")
    await screen.findByTestId("call-mini-bar")
    openConversation("t-1")
    await waitFor(() => expect(screen.queryByTestId("call-mini-bar")).toBeNull())
    collapse("t-1")
    await screen.findByTestId("call-mini-bar")
  })
})
