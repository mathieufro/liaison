// SPDX-License-Identifier: FSL-1.1-ALv2
//
// T2.2 entry points against their charters (spec-ui.md): the header's Call
// button (S1, S3, D24), the incoming ring toast (CH-CALL-RING, S2), the
// group's "Call in progress, Join" bar (CH-CALL-GROUP-BAR, D10) and the
// missed / declined lines. The real shell-level store, API and room faked.
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { resetTabStore, tabStore } from "~/modules/shell/tab-store"
import {
  loadMessagesIntoStore,
  type Message,
  resetMessageStore,
} from "~/modules/threads/message-store"
import { addThread, resetThreadStore } from "~/modules/threads/thread-store"
import { CallButton } from "./CallButton"
import { CallJoinBar } from "./CallJoinBar"
import { CallShellLayer } from "./CallShellLayer"
import { type CallsHarness, flush, installTestCalls } from "./calls.fixtures"
import { setToneContextFactory } from "./ring-sound"
import { activeCall, forwardCallRingCancelFrame, forwardCallRingFrame } from "./store"
import { forgetThreadCalls, noteCallEvent, resetSeenCalls } from "./thread-calls"

vi.mock("~/modules/auth/auth-store", () => ({
  hasScope: () => true,
  userFromToken: () => ({ userId: "me", name: "Me", scopes: ["*"] }),
  onAuthCleared: () => () => {},
}))

const me = { id: "me", name: "Me", avatarUrl: null, participantType: "user" as const }
const ana = { id: "ana", name: "Ana Lopez", avatarUrl: null, participantType: "user" as const }
const ben = { id: "ben", name: "Ben Ito", avatarUrl: null, participantType: "user" as const }
const bot = { id: "bot", name: "Support", avatarUrl: null, participantType: "agent" as const }

let calls: CallsHarness | null = null

beforeEach(() => {
  resetTabStore()
  resetThreadStore()
  resetSeenCalls()
  resetMessageStore()
  setToneContextFactory(null)
})

afterEach(() => {
  cleanup()
  calls?.dispose()
  calls = null
  vi.useRealTimers()
})

async function install(opts: Parameters<typeof installTestCalls>[0] = {}) {
  calls = installTestCalls(opts)
  await flush()
  return calls
}

describe("Call button", () => {
  it("is absent while the org cannot call", async () => {
    await install({
      capability: { available: false, reason: "not_configured", transcription: false },
    })
    render(() => <CallButton threadId="t-1" participants={[me, ana]} currentUserId="me" />)
    expect(screen.queryByTestId("call-button")).toBeNull()
  })

  it("is absent in an agent DM and in a sub-run thread", async () => {
    await install()
    render(() => (
      <>
        <CallButton
          threadId="t-a"
          threadType="agent_chat"
          participants={[me, bot]}
          currentUserId="me"
        />
        <CallButton
          threadId="t-s"
          threadType="subrun"
          participants={[me, ana]}
          currentUserId="me"
        />
      </>
    ))
    expect(screen.queryByTestId("call-button")).toBeNull()
  })

  it("is absent in a hidden anchor thread (a task's or an approval's discussion)", async () => {
    await install()
    render(() => (
      <CallButton
        threadId="t-task"
        threadType="thread"
        threadHidden
        participants={[me, ana]}
        currentUserId="me"
      />
    ))
    expect(screen.queryByTestId("call-button")).toBeNull()
  })

  it("on the phone bar it is an icon-only tap target with its label", async () => {
    await install()
    render(() => <CallButton threadId="t-1" participants={[me, ana]} currentUserId="me" phone />)
    const button = screen.getByTestId("call-button")
    expect(button.getAttribute("aria-label")).toBe("Call Ana Lopez")
    expect(button.textContent).toBe("")
    expect(button.classList.contains("min-h-11")).toBe(true)
  })

  it("Ring… lists people as real checkboxes", async () => {
    await install()
    render(() => <CallButton threadId="t-g" participants={[me, ana, ben]} currentUserId="me" />)
    fireEvent.click(screen.getByTestId("call-ring-picker-trigger"))
    const option = (await screen.findByTestId("call-ring-picker-option-ana")) as HTMLInputElement
    expect(option.type).toBe("checkbox")
    expect(option.checked).toBe(false)
    fireEvent.click(option)
    expect(option.checked).toBe(true)
  })

  it("1:1: one click starts the call that rings the other person (S1)", async () => {
    const c = await install({ startStatus: "ringing" })
    render(() => <CallButton threadId="t-1" participants={[me, ana, bot]} currentUserId="me" />)
    const button = screen.getByTestId("call-button")
    expect(button.dataset.callKind).toBe("direct")
    expect(button.getAttribute("aria-label")).toBe("Call Ana Lopez")
    expect(screen.queryByTestId("call-ring-picker-trigger")).toBeNull()
    fireEvent.click(button)
    await waitFor(() => expect(activeCall()?.threadId).toBe("t-1"))
    expect(c.api.post).toHaveBeenCalledWith(
      "/threads/t-1/calls",
      { deviceId: "dev-A" },
      expect.anything(),
    )
    // In the call on this thread: the panel is the call now, the button goes.
    await waitFor(() => expect(screen.queryByTestId("call-button")).toBeNull())
  })

  it("group: Call rings nobody; Ring… rings the human members picked (S3, D24)", async () => {
    const c = await install()
    render(() => (
      <CallButton threadId="t-g" participants={[me, ana, ben, bot]} currentUserId="me" />
    ))
    expect(screen.getByTestId("call-button").dataset.callKind).toBe("group")
    fireEvent.click(screen.getByTestId("call-ring-picker-trigger"))
    const picker = await screen.findByTestId("call-ring-picker")
    // Human members only, never an agent, never the reader.
    expect(picker.querySelector('[data-testid="call-ring-picker-option-ana"]')).not.toBeNull()
    expect(picker.querySelector('[data-testid="call-ring-picker-option-ben"]')).not.toBeNull()
    expect(picker.querySelector('[data-testid="call-ring-picker-option-bot"]')).toBeNull()
    expect(picker.querySelector('[data-testid="call-ring-picker-option-me"]')).toBeNull()
    fireEvent.click(screen.getByTestId("call-ring-picker-option-ben"))
    fireEvent.click(screen.getByTestId("call-ring-picker-confirm"))
    await waitFor(() =>
      expect(c.api.post).toHaveBeenCalledWith(
        "/threads/t-g/calls",
        { deviceId: "dev-A", ring: ["ben"] },
        expect.anything(),
      ),
    )
  })

  it("group: a plain Call press sends no ring list", async () => {
    const c = await install()
    render(() => <CallButton threadId="t-g" participants={[me, ana, ben]} currentUserId="me" />)
    fireEvent.click(screen.getByTestId("call-button"))
    await waitFor(() =>
      expect(c.api.post).toHaveBeenCalledWith(
        "/threads/t-g/calls",
        { deviceId: "dev-A" },
        expect.anything(),
      ),
    )
  })
})

const ringFrame = (over: Record<string, unknown> = {}) => ({
  type: "call_ring",
  callId: "call-9",
  threadId: "t-1",
  callerId: "ana",
  callerName: "Ana Lopez",
  expiresAt: Date.now() + 45_000,
  inCallId: null,
  ...over,
})

describe("Incoming ring toast", () => {
  it("shows the caller with Answer and Decline, never answers by itself", async () => {
    const c = await install()
    render(() => <CallShellLayer currentUserId="me" />)
    expect(screen.queryByTestId("call-ring-toast")).toBeNull()
    forwardCallRingFrame(ringFrame())
    const toast = await screen.findByTestId("call-ring-toast")
    expect(screen.getByTestId("call-ring-caller").textContent).toBe("Ana Lopez is calling")
    expect(screen.getByTestId("call-ring-answer")).toBeTruthy()
    expect(screen.getByTestId("call-ring-decline")).toBeTruthy()
    expect(toast.dataset.callId).toBe("call-9")
    // 1:1: no thread name; not in another call.
    expect(screen.queryByTestId("call-ring-thread")).toBeNull()
    expect(screen.queryByTestId("call-ring-busy")).toBeNull()
    expect(c.api.post).not.toHaveBeenCalledWith(
      "/calls/call-9/join",
      expect.anything(),
      expect.anything(),
    )
    expect(activeCall()).toBeNull()
  })

  it("Answer joins the call and opens its thread", async () => {
    const c = await install()
    render(() => <CallShellLayer currentUserId="me" />)
    forwardCallRingFrame(ringFrame())
    fireEvent.click(await screen.findByTestId("call-ring-answer"))
    await waitFor(() => expect(activeCall()?.callId).toBe("call-9"))
    expect(c.api.post).toHaveBeenCalledWith(
      "/calls/call-9/join",
      { deviceId: "dev-A" },
      expect.anything(),
    )
    expect(screen.queryByTestId("call-ring-toast")).toBeNull()
    expect(tabStore.tabs.some((t) => t.entityId === "t-1")).toBe(true)
  })

  it("Decline declines and the toast goes", async () => {
    const c = await install()
    render(() => <CallShellLayer currentUserId="me" />)
    forwardCallRingFrame(ringFrame())
    fireEvent.click(await screen.findByTestId("call-ring-decline"))
    await waitFor(() => expect(screen.queryByTestId("call-ring-toast")).toBeNull())
    expect(c.api.post).toHaveBeenCalledWith("/calls/call-9/decline", {}, expect.anything())
    expect(activeCall()).toBeNull()
  })

  it("stops when another device answered (cancel frame)", async () => {
    await install()
    render(() => <CallShellLayer currentUserId="me" />)
    forwardCallRingFrame(ringFrame())
    await screen.findByTestId("call-ring-toast")
    forwardCallRingCancelFrame({ type: "call_ring_cancel", callId: "call-9", reason: "answered" })
    await waitFor(() => expect(screen.queryByTestId("call-ring-toast")).toBeNull())
  })

  it("names the group and says when the callee is in another call", async () => {
    await install()
    addThread({ id: "t-g", type: "thread", title: "Launch room", participants: [me, ana, ben] })
    render(() => <CallShellLayer currentUserId="me" />)
    forwardCallRingFrame(ringFrame({ threadId: "t-g", inCallId: "call-other" }))
    await screen.findByTestId("call-ring-toast")
    expect(screen.getByTestId("call-ring-thread").textContent).toBe("In Launch room")
    expect(screen.getByTestId("call-ring-busy").textContent).toContain("another call")
  })

  it("a group member nobody picked gets no ring, only the Join bar (D24)", async () => {
    await install()
    render(() => (
      <>
        <CallShellLayer currentUserId="me" />
        <CallJoinBar threadId="t-g" participants={[me, ana, ben]} currentUserId="me" />
      </>
    ))
    // Ana started a group call ringing Ben only: this device gets the event, no frame.
    noteCallEvent("started", {
      callId: "call-g",
      threadId: "t-g",
      status: "active",
      startedBy: "ana",
      transcription: true,
      transcriptionOffAt: null,
    })
    await screen.findByTestId("call-join-bar")
    expect(screen.queryByTestId("call-ring-toast")).toBeNull()
  })

  it("rings audibly only once a gesture unlocked audio", async () => {
    const oscillators: number[] = []
    const ctx = {
      currentTime: 0,
      state: "running",
      destination: {},
      resume: vi.fn(async () => {}),
      createOscillator: () => ({
        frequency: { value: 0 },
        connect: () => {},
        start: () => oscillators.push(1),
        stop: () => {},
      }),
      createGain: () => ({
        gain: { value: 0, setValueAtTime: () => {}, linearRampToValueAtTime: () => {} },
        connect: () => {},
      }),
    }
    setToneContextFactory(() => ctx)
    await install()
    render(() => <CallShellLayer currentUserId="me" />)
    forwardCallRingFrame(ringFrame())
    await screen.findByTestId("call-ring-toast")
    expect(oscillators.length).toBe(0)
    fireEvent.pointerDown(document.body)
    await waitFor(() => expect(oscillators.length).toBeGreaterThan(0))
    const played = oscillators.length
    forwardCallRingCancelFrame({ type: "call_ring_cancel", callId: "call-9", reason: "expired" })
    await flush()
    expect(oscillators.length).toBe(played)
  })
})

describe("Call in progress, Join bar", () => {
  const started = (status = "active") => ({
    callId: "call-g",
    threadId: "t-g",
    status,
    startedBy: "ana",
    transcription: true,
    transcriptionOffAt: null,
  })

  it("shows who is in it and joins on Join (S3)", async () => {
    const c = await install()
    render(() => <CallJoinBar threadId="t-g" participants={[me, ana, ben]} currentUserId="me" />)
    expect(screen.queryByTestId("call-join-bar")).toBeNull()
    noteCallEvent("started", started())
    await screen.findByTestId("call-join-bar")
    expect(screen.getByTestId("call-join-bar-people").textContent).toBe("With Ana Lopez")
    fireEvent.click(screen.getByTestId("call-join-bar-join"))
    await waitFor(() =>
      expect(c.api.post).toHaveBeenCalledWith(
        "/threads/t-g/calls",
        { deviceId: "dev-A" },
        expect.anything(),
      ),
    )
    // In the call now: the bar goes.
    await waitFor(() => expect(screen.queryByTestId("call-join-bar")).toBeNull())
  })

  it("is gone once the call ended, and never shows in a 1:1", async () => {
    await install()
    render(() => (
      <>
        <CallJoinBar threadId="t-g" participants={[me, ana, ben]} currentUserId="me" />
        <CallJoinBar threadId="t-1" participants={[me, ana]} currentUserId="me" />
      </>
    ))
    noteCallEvent("started", started())
    noteCallEvent("started", { ...started(), callId: "call-1", threadId: "t-1", status: "ringing" })
    await waitFor(() => expect(screen.getAllByTestId("call-join-bar")).toHaveLength(1))
    noteCallEvent("ended", started("ended"))
    await waitFor(() => expect(screen.queryByTestId("call-join-bar")).toBeNull())
  })
  it("is gone at once for the person removed from the thread, card or event (S26)", async () => {
    await install()
    loadMessagesIntoStore("t-g", [
      {
        id: "m-card",
        threadId: "t-g",
        authorId: "ana",
        authorName: "Ana Lopez",
        authorAvatarUrl: null,
        authorType: "system",
        content: "Ana Lopez started a call",
        mentions: null,
        metadata: { type: "call", callId: "call-g", status: "active", inCallIds: ["ana"] },
        reactions: [],
        attachments: [],
        editedAt: null,
        deletedAt: null,
        createdAt: new Date().toISOString(),
      } as unknown as Message,
    ])
    noteCallEvent("updated", started())
    render(() => <CallJoinBar threadId="t-g" participants={[me, ana, ben]} currentUserId="me" />)
    await screen.findByTestId("call-join-bar")
    // My own participant:remove (bootstrap membership-cleanup): no Join, not even from the card.
    forgetThreadCalls("t-g")
    await waitFor(() => expect(screen.queryByTestId("call-join-bar")).toBeNull())
    // Added back later: the thread's call events reach this page again.
    noteCallEvent("updated", started())
    await screen.findByTestId("call-join-bar")
  })

  it("a call that started before the page loaded shows from its card", async () => {
    await install()
    const card = (status: string, inCallIds?: string[]) =>
      ({
        id: "m-card",
        threadId: "t-g",
        authorId: "ana",
        authorName: "Ana Lopez",
        authorAvatarUrl: null,
        authorType: "system",
        content: "Ana Lopez started a call",
        mentions: null,
        metadata: {
          type: "call",
          callId: "call-old",
          status,
          participantIds: ["ana", "ben"],
          inCallIds,
        },
        reactions: [],
        attachments: [],
        editedAt: null,
        deletedAt: null,
        createdAt: new Date().toISOString(),
      }) as unknown as Message
    loadMessagesIntoStore("t-g", [card("active")])
    render(() => <CallJoinBar threadId="t-g" participants={[me, ana, ben]} currentUserId="me" />)
    await screen.findByTestId("call-join-bar")
    expect(screen.getByTestId("call-join-bar-people").textContent).toBe("With Ana Lopez, Ben Ito")
    // Ben left: the card the server refreshed lists who is in it now.
    loadMessagesIntoStore("t-g", [card("active", ["ana"])])
    await waitFor(() =>
      expect(screen.getByTestId("call-join-bar-people").textContent).toBe("With Ana Lopez"),
    )
    // The event about that call wins over the card it updates.
    noteCallEvent("ended", { ...started("ended"), callId: "call-old" })
    await waitFor(() => expect(screen.queryByTestId("call-join-bar")).toBeNull())
  })
})
