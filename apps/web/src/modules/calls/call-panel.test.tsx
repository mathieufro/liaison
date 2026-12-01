// SPDX-License-Identifier: FSL-1.1-ALv2
//
// T2.3 against CH-CALL-PANEL and CH-CALL-MINIBAR: the panel's states
// (connecting, ringing, in call, reconnecting, ended), its tiles (avatar when
// no video, the camera when on, speaking, connection quality), its controls,
// the Transcribing badge and switch (S8) and "Transcribing on your other
// device" (D32); the mini call bar away from the call's thread, and that
// leaving the thread view keeps the room (S29, D27).
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { createSignal, Show } from "solid-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { makeTabId, openTab, resetTabStore, tabStore } from "~/modules/shell/tab-store"
import { addThread, resetThreadStore } from "~/modules/threads/thread-store"
import { CallMiniBar } from "./CallMiniBar"
import { CallPanel } from "./CallPanel"
import {
  type CallsHarness,
  fakeLiveRoom,
  fakeVideoTrack,
  flush,
  installTestCalls,
} from "./calls.fixtures"
import { noteScreenShareFailure, ScreenShareSupportTestAccess } from "./screen-share-support"
import { activeCall, callRoom, callsStore, forwardCallEvent } from "./store"

const desktop = vi.hoisted(() => ({ on: false }))
vi.mock("~/modules/desktop/desktop-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/modules/desktop/desktop-store")>()),
  isDesktop: () => desktop.on,
}))

vi.mock("~/modules/auth/auth-store", () => ({
  hasScope: () => true,
  userFromToken: () => ({ userId: "me", name: "Me", scopes: ["*"] }),
  onAuthCleared: () => () => {},
}))

const me = { id: "me", name: "Me", avatarUrl: null, participantType: "user" as const }
const ana = { id: "ana", name: "Ana Lopez", avatarUrl: null, participantType: "user" as const }
const ben = { id: "ben", name: "Ben Ito", avatarUrl: null, participantType: "user" as const }

let calls: CallsHarness | null = null

beforeEach(() => {
  resetTabStore()
  resetThreadStore()
})

afterEach(() => {
  cleanup()
  calls?.dispose()
  calls = null
  desktop.on = false
  ScreenShareSupportTestAccess.reset()
})

async function start(
  threadId: string,
  opts: Parameters<typeof installTestCalls>[0] = {},
): Promise<CallsHarness> {
  calls = installTestCalls(opts)
  await flush()
  void callsStore()?.startCall(threadId)
  await flush()
  return calls
}

const panel = (threadId = "t-1", participants = [me, ana]) =>
  render(() => <CallPanel threadId={threadId} participants={participants} currentUserId="me" />)

describe("call panel states", () => {
  it("is absent when this device is in no call on the thread", async () => {
    calls = installTestCalls()
    await flush()
    panel()
    expect(screen.queryByTestId("call-panel")).toBeNull()
  })

  it("connecting, then ringing the other person (1:1), then in call with a duration", async () => {
    const c = await start("t-1", { holdConnect: true, startStatus: "ringing" })
    panel()
    expect(screen.getByTestId("call-panel").dataset.callPhase).toBe("connecting")
    expect(screen.getByTestId("call-panel-status").textContent).toBe("Connecting…")
    c.releaseConnect()
    await waitFor(() =>
      expect(screen.getByTestId("call-panel-status").textContent).toBe("Calling Ana Lopez…"),
    )
    // Ana answered: the server says the call is active.
    forwardCallEvent("updated", {
      callId: "call-1",
      threadId: "t-1",
      status: "active",
      startedBy: "me",
      transcription: true,
      transcriptionOffAt: null,
    })
    await waitFor(() =>
      expect(screen.getByTestId("call-panel-status").textContent).toMatch(/^1:0\d$/),
    )
  })

  it("says Reconnecting… instead of the clock while the room reconnects; quality says lost (S7)", async () => {
    const live = fakeLiveRoom()
    live.addRemote("ana:phone")
    await start("t-1", { room: live.room })
    panel()
    await screen.findByTestId("call-panel")
    await waitFor(() =>
      expect(screen.getByTestId("call-panel-status").textContent).toMatch(/^1:0\d$/),
    )
    // The signal's ping timed out first (no ICE failure yet).
    live.emit("signalReconnecting")
    await waitFor(() =>
      expect(screen.getByTestId("call-panel-status").textContent).toBe("Reconnecting…"),
    )
    expect(screen.getByTestId("call-panel").dataset.callPhase).toBe("reconnecting")
    const qualities = () => screen.getAllByTestId("call-tile-quality").map((q) => q.dataset.quality)
    expect(qualities()).toEqual(["lost", "unknown"])
    live.emit("reconnecting")
    expect(screen.getByTestId("call-panel-status").textContent).toBe("Reconnecting…")
    live.emit("reconnected")
    await waitFor(() =>
      expect(screen.getByTestId("call-panel-status").textContent).toMatch(/^1:0\d$/),
    )
    expect(qualities()).toEqual(["excellent", "excellent"])
  })

  it("is gone the moment the call ended", async () => {
    await start("t-1")
    panel()
    await screen.findByTestId("call-panel")
    forwardCallEvent("ended", {
      callId: "call-1",
      threadId: "t-1",
      status: "ended",
      startedBy: "me",
      transcription: true,
      transcriptionOffAt: null,
    })
    await waitFor(() => expect(screen.queryByTestId("call-panel")).toBeNull())
  })
})

describe("call panel tiles and controls", () => {
  it("one tile per participant: avatar without video, the camera when on, speaking, quality", async () => {
    const live = fakeLiveRoom()
    await start("t-1", { room: live.room })
    panel()
    await screen.findByTestId("call-panel")
    const camera = fakeVideoTrack()
    const remote = live.addRemote("ana:dev-B", { name: "Ana Lopez", connectionQuality: "poor" })
    await waitFor(() => expect(screen.getAllByTestId("call-tile")).toHaveLength(2))
    // Audio first (D9): avatars, no video element.
    expect(screen.getAllByTestId("call-tile-avatar")).toHaveLength(2)
    expect(document.querySelector('[data-testid="call-tiles"] video')).toBeNull()
    const remoteTile = () =>
      screen.getAllByTestId("call-tile").find((t) => t.dataset.identity === "ana:dev-B")
    expect(remoteTile()?.textContent).toContain("Ana Lopez")
    expect(
      remoteTile()?.querySelector('[data-testid="call-tile-quality"]')?.getAttribute("aria-label"),
    ).toBe("Connection poor")
    // Ana turns her camera on and speaks.
    remote.pubs.set("camera", { track: camera })
    remote.isSpeaking = true
    live.emit("trackSubscribed", camera, {}, remote)
    live.emit("activeSpeakersChanged", [remote])
    await waitFor(() => expect(camera.attach).toHaveBeenCalled())
    expect(remoteTile()?.dataset.speaking).toBe("true")
    expect(remoteTile()?.querySelector("video")).not.toBeNull()
  })

  it("M4: a guest's tile is marked as a guest, whatever name they typed (a colleague's here)", async () => {
    const live = fakeLiveRoom()
    await start("t-1", { room: live.room })
    panel()
    await screen.findByTestId("call-panel")
    // An outside guest typed the name of a thread member; the raw LiveKit name, as an older
    // server minted it, carries no mark.
    live.addRemote("guest:link-1", { name: "Ana Lopez" })
    live.addRemote("guest:link-2", { name: "Bo Outside (guest)" })
    await waitFor(() => expect(screen.getAllByTestId("call-tile")).toHaveLength(3))
    const tileOf = (identity: string) =>
      screen.getAllByTestId("call-tile").find((t) => t.dataset.identity === identity)
    const spoof = tileOf("guest:link-1")
    expect(spoof?.dataset.guest).toBe("true")
    expect(spoof?.querySelector('[data-testid="call-tile-guest"]')?.textContent).toBe("Guest")
    expect(spoof?.textContent).toContain("Ana Lopez (guest)")
    // The server's own mark is not doubled.
    const marked = tileOf("guest:link-2")
    expect(marked?.textContent).toContain("Bo Outside (guest)")
    expect(marked?.textContent).not.toContain("(guest) (guest)")
    // A member's tile has no guest badge.
    expect(tileOf("me:dev-A")?.dataset.guest).toBe("false")
    expect(screen.getAllByTestId("call-tile-guest")).toHaveLength(2)
  })

  it("mute, camera and leave drive the room through the store", async () => {
    const c = await start("t-1")
    panel()
    await screen.findByTestId("call-panel")
    fireEvent.click(screen.getByTestId("call-mute"))
    await waitFor(() => expect(c.handle.setMicrophoneEnabled).toHaveBeenCalledWith(false))
    await waitFor(() =>
      expect(screen.getByTestId("call-mute").getAttribute("aria-label")).toBe("Unmute"),
    )
    fireEvent.click(screen.getByTestId("call-camera"))
    await waitFor(() => expect(c.handle.setCameraEnabled).toHaveBeenCalledWith(true))
    fireEvent.click(screen.getByTestId("call-leave"))
    await waitFor(() => expect(screen.queryByTestId("call-panel")).toBeNull())
    expect(c.api.post).toHaveBeenCalledWith(
      "/calls/call-1/leave",
      { deviceId: "dev-A", finalSeq: 1 },
      expect.anything(),
    )
  })

  it("every control has a label", async () => {
    await start("t-1")
    panel()
    await screen.findByTestId("call-panel")
    for (const id of ["call-mute", "call-camera", "call-leave"]) {
      expect(screen.getByTestId(id).getAttribute("aria-label")).toBeTruthy()
    }
  })

  it("Transcribing badge; the switch turns transcription off for the call (S8)", async () => {
    const c = await start("t-1")
    panel()
    await screen.findByTestId("call-transcribing-badge")
    const toggle = screen.getByTestId("call-transcription-switch").querySelector("button,input")
    expect(toggle).not.toBeNull()
    fireEvent.click(toggle as Element)
    await waitFor(() =>
      expect(c.api.patch).toHaveBeenCalledWith(
        "/calls/call-1",
        { transcription: false },
        expect.anything(),
      ),
    )
    await screen.findByTestId("call-transcription-off")
    expect(screen.queryByTestId("call-transcribing-badge")).toBeNull()
  })

  it("D66: says which guests will be emailed the summary and transcript, and follows invites", async () => {
    let guests = [
      {
        id: "g1",
        name: "Bo Outside",
        email: "bo@x.example",
        state: "in_call",
        emailAfterCall: true,
      },
      {
        id: "g2",
        name: "Cy Plain",
        email: "cy@x.example",
        state: "in_call",
        emailAfterCall: false,
      },
    ]
    const c = await start("t-1")
    c.api.get.mockImplementation(async (path: string) =>
      path === "/calls/call-1/guests" ? guests : {},
    )
    forwardCallEvent("updated", {
      callId: "call-1",
      threadId: "t-1",
      status: "active",
      startedBy: "me",
      transcription: true,
      transcriptionOffAt: null,
      guestsChanged: true,
    })
    panel()
    await screen.findByTestId("call-transcribing-badge")
    await waitFor(() =>
      expect(screen.getByTestId("call-emailed-after-call").textContent).toBe(
        "Emails summary to Bo Outside",
      ),
    )
    expect(screen.getByTestId("call-emailed-after-call").getAttribute("title")).toBe(
      "Summary and transcript will be emailed to Bo Outside",
    )
    // Withdrawn: the notice goes when the guests change.
    guests = guests.map((g) => ({ ...g, state: "withdrawn" }))
    forwardCallEvent("updated", {
      callId: "call-1",
      threadId: "t-1",
      status: "active",
      startedBy: "me",
      transcription: true,
      transcriptionOffAt: null,
      guestsChanged: true,
    })
    await waitFor(() => expect(screen.queryByTestId("call-emailed-after-call")).toBeNull())
  })

  it("says Transcribing on your other device when the server took the newer one (D32)", async () => {
    const c = await start("t-1")
    panel()
    await screen.findByTestId("call-transcribing-badge")
    c.stopRecorder("other_device")
    await screen.findByTestId("call-transcribing-other-device")
    expect(screen.getByTestId("call-transcribing-other-device").textContent).toBe(
      "Transcribing on your other device",
    )
  })

  it("a silent older device shows the notice as soon as my other device joins (D32)", async () => {
    await start("t-1")
    panel()
    await screen.findByTestId("call-transcribing-badge")
    // Nothing was said here, so no chunk was ever refused: the join event tells it.
    forwardCallEvent("updated", {
      callId: "call-1",
      threadId: "t-1",
      status: "active",
      startedBy: "me",
      transcription: true,
      transcriptionOffAt: null,
      joinedIdentity: "me:phone",
      joinedAtMs: Date.now() + 1_000,
    })
    await screen.findByTestId("call-transcribing-other-device")
    expect(screen.queryByTestId("call-transcribing-badge")).toBeNull()
  })

  it("group: Ring… in the panel rings members not in the call", async () => {
    const live = fakeLiveRoom()
    const c = await start("t-g", { room: live.room })
    live.addRemote("ana:dev-B", { name: "Ana Lopez" })
    panel("t-g", [me, ana, ben])
    await screen.findByTestId("call-panel")
    fireEvent.click(screen.getByTestId("call-panel-ring-trigger"))
    await screen.findByTestId("call-panel-ring")
    expect(screen.queryByTestId("call-panel-ring-option-ana")).toBeNull()
    fireEvent.click(screen.getByTestId("call-panel-ring-option-ben"))
    fireEvent.click(screen.getByTestId("call-panel-ring-confirm"))
    await waitFor(() =>
      expect(c.api.post).toHaveBeenCalledWith(
        "/calls/call-1/ring",
        { userIds: ["ben"] },
        expect.anything(),
      ),
    )
  })

  it("1:1 has no Ring…", async () => {
    await start("t-1")
    panel()
    await screen.findByTestId("call-panel")
    expect(screen.queryByTestId("call-panel-ring-trigger")).toBeNull()
  })
})

describe("Share screen on the desktop app (S19, D29, A31)", () => {
  const md = navigator.mediaDevices as MediaDevices | undefined
  const withDisplayMedia = (present: boolean) => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: present
        ? { ...(md ?? {}), getDisplayMedia: vi.fn() }
        : { ...(md ?? {}), getDisplayMedia: undefined },
    })
  }
  afterEach(() => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: md })
  })

  it("a desktop webview without getDisplayMedia shows Share screen greyed, pointing to the web app", async () => {
    desktop.on = true
    withDisplayMedia(false)
    await start("t-1")
    panel()
    await screen.findByTestId("call-panel")
    const greyed = screen.getByTestId("call-screen-share-unavailable")
    expect(greyed.getAttribute("aria-disabled")).toBe("true")
    expect(greyed.getAttribute("aria-label")).toBe("Share your screen from the web app")
    expect(screen.queryByTestId("call-screen-share")).toBeNull()
  })

  it("a desktop webview that refuses the share as unsupported turns the button into the hint", async () => {
    desktop.on = true
    withDisplayMedia(true)
    await start("t-1")
    panel()
    await screen.findByTestId("call-panel")
    expect(screen.getByTestId("call-screen-share")).toBeTruthy()
    noteScreenShareFailure(Object.assign(new Error("no"), { name: "NotSupportedError" }))
    await waitFor(() => expect(screen.getByTestId("call-screen-share-unavailable")).toBeTruthy())
    expect(screen.queryByTestId("call-screen-share")).toBeNull()
  })

  it("a person cancelling the picker keeps Share screen live; a browser keeps the live button", async () => {
    desktop.on = true
    withDisplayMedia(true)
    await start("t-1")
    panel()
    await screen.findByTestId("call-panel")
    noteScreenShareFailure(Object.assign(new Error("cancel"), { name: "NotAllowedError" }))
    await flush()
    expect(screen.getByTestId("call-screen-share")).toBeTruthy()
    expect(screen.queryByTestId("call-screen-share-unavailable")).toBeNull()
  })
})

describe("mini call bar and navigation (S29, D27)", () => {
  it("shows away from the call's thread, keeps the room, and Back to call returns", async () => {
    addThread({ id: "t-1", type: "thread", title: "Q4 pricing", participants: [me, ana] })
    const live = fakeLiveRoom()
    const c = await start("t-1", { room: live.room })
    openTab({ type: "thread", entityId: "t-1", label: "Q4 pricing" })
    const [onThread, setOnThread] = createSignal(true)
    render(() => (
      <>
        <CallMiniBar />
        <Show when={onThread()}>
          <CallPanel threadId="t-1" participants={[me, ana]} currentUserId="me" />
        </Show>
      </>
    ))
    await screen.findByTestId("call-panel")
    // On the call's thread: the panel is the call, no mini bar.
    expect(screen.queryByTestId("call-mini-bar")).toBeNull()

    // Another thread, its view replaced.
    openTab({ type: "thread", entityId: "t-other", label: "Other" })
    setOnThread(false)
    await screen.findByTestId("call-mini-bar")
    expect(screen.queryByTestId("call-panel")).toBeNull()
    expect(screen.getAllByTestId("call-mini-bar")).toHaveLength(1)
    expect(screen.getByTestId("call-mini-bar-thread").textContent).toBe("Q4 pricing")
    expect(screen.getByTestId("call-mini-bar-duration").textContent).toMatch(/^1:0\d$/)
    expect(screen.getByTestId("call-mini-bar-transcribing")).toBeTruthy()
    // The call and its room are untouched by the navigation.
    expect(c.handle.disconnect).not.toHaveBeenCalled()
    expect(activeCall()?.phase).toBe("connected")
    expect(callRoom()?.room).toBe(live.room)

    fireEvent.click(screen.getByTestId("call-mini-bar-mute"))
    await waitFor(() => expect(c.handle.setMicrophoneEnabled).toHaveBeenCalledWith(false))

    fireEvent.click(screen.getByTestId("call-mini-bar-back"))
    expect(tabStore.activeTabId).toBe(makeTabId("thread", "t-1"))
    setOnThread(true)
    await waitFor(() => expect(screen.queryByTestId("call-mini-bar")).toBeNull())
    await screen.findByTestId("call-panel")
  })

  it("the mini bar says Reconnecting… instead of the duration while the room reconnects (S7)", async () => {
    const live = fakeLiveRoom()
    await start("t-1", { room: live.room })
    render(() => <CallMiniBar />)
    await screen.findByTestId("call-mini-bar")
    expect(screen.getByTestId("call-mini-bar-duration").textContent).toMatch(/^1:0\d$/)
    live.emit("reconnecting")
    await waitFor(() =>
      expect(screen.getByTestId("call-mini-bar-duration").textContent).toBe("Reconnecting…"),
    )
    live.emit("reconnected")
    await waitFor(() =>
      expect(screen.getByTestId("call-mini-bar-duration").textContent).toMatch(/^1:0\d$/),
    )
  })

  it("no mini bar without a live call; Leave from it ends this device's call", async () => {
    calls = installTestCalls()
    await flush()
    render(() => <CallMiniBar />)
    expect(screen.queryByTestId("call-mini-bar")).toBeNull()
    void callsStore()?.startCall("t-1")
    await screen.findByTestId("call-mini-bar")
    fireEvent.click(screen.getByTestId("call-mini-bar-leave"))
    await waitFor(() => expect(screen.queryByTestId("call-mini-bar")).toBeNull())
    expect(activeCall()).toBeNull()
  })
})
