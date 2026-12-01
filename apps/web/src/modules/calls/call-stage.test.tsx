// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The call stage (S33-S36) rendered against a fake LiveKit room: the grid with
// a self-view, a share taking the stage with a filmstrip, pinning, the
// speaking highlight (debounced), the presenting bar, the More menu's layout
// switch, minimising to the strip, fullscreen with its auto-hiding controls
// and Esc, and the chat / people side panels.
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { resetTabStore } from "~/modules/shell/tab-store"
import { resetThreadStore } from "~/modules/threads/thread-store"
import { CallStage } from "./CallStage"
import { CallViewTestAccess, callView } from "./call-view"
import {
  type CallsHarness,
  fakeLiveRoom,
  fakeVideoTrack,
  flush,
  installTestCalls,
} from "./calls.fixtures"
import { personKey, screenKey } from "./stage-layout"
import { callsStore, forwardCallEvent } from "./store"

vi.mock("~/modules/auth/auth-store", () => ({
  hasScope: () => true,
  userFromToken: () => ({ userId: "me", name: "Me", scopes: ["*"] }),
  onAuthCleared: () => () => {},
}))

const me = { id: "me", name: "Me", avatarUrl: null, participantType: "user" as const }
const people = ["ana", "ben", "cy", "dee", "eli"].map((id) => ({
  id,
  name: `${id[0].toUpperCase()}${id.slice(1)} Person`,
  avatarUrl: null,
  participantType: "user" as const,
}))

let calls: CallsHarness | null = null

beforeEach(() => {
  resetTabStore()
  resetThreadStore()
})

afterEach(() => {
  cleanup()
  calls?.dispose()
  calls = null
  CallViewTestAccess.reset()
})

async function stage(remotes: number) {
  const live = fakeLiveRoom()
  calls = installTestCalls({ room: live.room })
  await flush()
  void callsStore()?.startCall("t-1")
  await flush()
  CallViewTestAccess.reset()
  const added = []
  for (let i = 0; i < remotes; i++) {
    added.push(live.addRemote(`${people[i].id}:dev`, { name: people[i].name }))
  }
  render(() => (
    <div data-call-immersive="" class="flex">
      <CallStage
        threadId="t-1"
        title="Dealer shipment"
        threadType="group"
        participants={[me, ...people]}
        currentUserId="me"
      />
    </div>
  ))
  await screen.findByTestId("call-stage")
  return { live, added }
}

const tiles = (size: string) => screen.queryAllByTestId(`call-stage-tile-${size}`)

describe("call stage layouts", () => {
  it("two people: the other fills the grid, my camera floats inside their tile (B2)", async () => {
    await stage(1)
    await waitFor(() => expect(tiles("grid")).toHaveLength(1))
    expect(tiles("self")).toHaveLength(1)
    expect(tiles("self")[0].dataset.identity).toBe("me:dev-A")
    expect(screen.getByTestId("call-stage-self-view")).toBeTruthy()
  })

  it("D66: names the guests who will be emailed the summary and transcript, beside Transcribing", async () => {
    await stage(1)
    calls?.api.get.mockImplementation(async (path: string) =>
      path === "/calls/call-1/guests"
        ? [
            {
              id: "g1",
              name: "Gail Out",
              email: "g@x.example",
              state: "in_call",
              emailAfterCall: true,
            },
            {
              id: "g2",
              name: "Pat Out",
              email: "p@x.example",
              state: "in_call",
              emailAfterCall: false,
            },
          ]
        : {},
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
    await screen.findByTestId("call-stage-transcribing")
    await waitFor(() =>
      expect(screen.getByTestId("call-stage-emailed-after-call").textContent).toBe(
        "Emails summary to Gail Out",
      ),
    )
    const notice = screen.getByTestId("call-stage-emailed-after-call")
    expect(notice.getAttribute("title")).toBe("Summary and transcript will be emailed to Gail Out")
    expect(notice.getAttribute("aria-label")).toBe(
      "Summary and transcript will be emailed to Gail Out",
    )
  })

  it("from three people I am an ordinary grid tile; title, time and controls in one row", async () => {
    await stage(3)
    await waitFor(() => expect(tiles("grid")).toHaveLength(4))
    expect(tiles("self")).toHaveLength(0)
    expect(tiles("grid")[3].dataset.identity).toBe("me:dev-A")
    expect(screen.getByTestId("call-stage").dataset.layout).toBe("grid")
    // One bar holds the title, the call controls and the side controls (S8).
    const bar = screen.getByTestId("call-stage-bar")
    for (const id of ["title", "status", "mute", "camera", "leave", "people", "chat", "minimise"]) {
      expect(bar.querySelector(`[data-testid="call-stage-${id}"]`)).not.toBeNull()
    }
    expect(screen.getByTestId("call-stage-title").textContent).toBe("Dealer shipment")
    for (const id of ["mute", "camera", "more", "leave", "people", "chat", "fullscreen"]) {
      expect(screen.getByTestId(`call-stage-${id}`)).toBeTruthy()
    }
    // Audio-only people: avatar tiles, a muted mic shows on the name chip.
    expect(screen.getAllByTestId("call-stage-avatar").length).toBeGreaterThanOrEqual(3)
  })

  it("alone: my camera and a card to bring people in (S6)", async () => {
    await stage(0)
    await waitFor(() => expect(tiles("grid")).toHaveLength(1))
    expect(tiles("self")).toHaveLength(0)
    const card = screen.getByTestId("call-stage-alone")
    expect(card.textContent).toContain("You're the only one here")
    expect(card.textContent).toContain("Waiting for others to join")
    expect(card.querySelector('[data-testid="call-stage-copy-link"]')).not.toBeNull()
    // Everyone else in the conversation can be rung from the card.
    expect(card.querySelector('[data-testid="call-stage-alone-ring-trigger"]')).not.toBeNull()
  })

  it("a share takes the stage, people in the filmstrip; stopping returns to the grid", async () => {
    const { live, added } = await stage(3)
    const shot = fakeVideoTrack()
    added[1].pubs.set("screen_share", { track: shot })
    live.emit("trackSubscribed", shot, {}, added[1])
    await waitFor(() => expect(screen.getByTestId("call-stage").dataset.layout).toBe("stage"))
    expect(screen.getByTestId("call-stage").dataset.stageReason).toBe("share")
    expect(tiles("stage")[0].dataset.kind).toBe("screen")
    expect(tiles("stage")[0].dataset.identity).toBe("ben:dev")
    expect(tiles("film")).toHaveLength(4)
    expect(screen.getByTestId("call-stage-presenter").textContent).toBe("Ben Person is presenting")
    expect(shot.attach).toHaveBeenCalled()
    added[1].pubs.delete("screen_share")
    live.emit("trackUnsubscribed", shot, {}, added[1])
    await waitFor(() => expect(screen.getByTestId("call-stage").dataset.layout).toBe("grid"))
  })

  it("two sharers: the latest on stage, the other one click away", async () => {
    const { live, added } = await stage(2)
    const a = fakeVideoTrack()
    const b = fakeVideoTrack()
    added[0].pubs.set("screen_share", { track: a })
    live.emit("trackSubscribed", a, {}, added[0])
    await waitFor(() => expect(tiles("stage")[0]?.dataset.identity).toBe("ana:dev"))
    added[1].pubs.set("screen_share", { track: b })
    live.emit("trackSubscribed", b, {}, added[1])
    // A fake track presents no frame: the hand-over waits for the no-frame fallback.
    await waitFor(() => expect(tiles("stage")[0]?.dataset.identity).toBe("ben:dev"), {
      timeout: 2500,
    })
    const other = tiles("film").find((t) => t.dataset.kind === "screen")
    expect(other?.dataset.identity).toBe("ana:dev")
    fireEvent.click(other as HTMLElement)
    await waitFor(() => expect(tiles("stage")[0]?.dataset.identity).toBe("ana:dev"), {
      timeout: 2500,
    })
    expect(callView.pinned).toBe(screenKey("ana:dev"))
  })

  it("pins a person to the stage with the tile's Pin button, and unpins", async () => {
    await stage(3)
    await waitFor(() => expect(tiles("grid")).toHaveLength(4))
    const ben = tiles("grid").find((t) => t.dataset.identity === "ben:dev") as HTMLElement
    fireEvent.click(ben.querySelector('[data-testid="call-stage-pin"]') as HTMLElement)
    await waitFor(() => expect(screen.getByTestId("call-stage").dataset.stageReason).toBe("pinned"))
    expect(callView.pinned).toBe(personKey("ben:dev"))
    const pin = tiles("stage")[0].querySelector('[data-testid="call-stage-pin"]') as HTMLElement
    expect(pin.getAttribute("aria-pressed")).toBe("true")
    fireEvent.click(pin)
    await waitFor(() => expect(screen.getByTestId("call-stage").dataset.layout).toBe("grid"))
  })

  it("Auto puts the speaker on stage from five people; Tiled keeps the grid", async () => {
    const { added } = await stage(4)
    added[2].isSpeaking = true
    added[2].audioLevel = 0.5
    await waitFor(() => expect(tiles("stage")[0]?.dataset.identity).toBe("cy:dev"), {
      timeout: 2000,
    })
    expect(screen.getByTestId("call-stage").dataset.stageReason).toBe("speaker")
    fireEvent.click(screen.getByTestId("call-stage-more"))
    fireEvent.click(screen.getByTestId("call-stage-layout-tiled"))
    expect(callView.layout).toBe("tiled")
    await waitFor(() => expect(screen.getByTestId("call-stage").dataset.layout).toBe("grid"))
    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("call-stage-more-menu")).toBeNull())
  })
})

describe("video elements", () => {
  it("a camera stays attached to one element while levels and speakers update", async () => {
    const { live, added } = await stage(2)
    const cam = fakeVideoTrack()
    added[0].pubs.set("camera", { track: cam })
    live.emit("trackSubscribed", cam, {}, added[0])
    await waitFor(() => expect(cam.attach).toHaveBeenCalledTimes(1))
    added[1].isSpeaking = true
    added[1].audioLevel = 0.4
    await new Promise((r) => setTimeout(r, 700))
    expect(cam.attach).toHaveBeenCalledTimes(1)
    expect(cam.detach).not.toHaveBeenCalled()
  })
})

describe("stage hand-over", () => {
  /** requestVideoFrameCallback, driven by the test: the frame is presented when it says so. */
  function stubFrames() {
    const pending = new Map<HTMLVideoElement, () => void>()
    const proto = HTMLVideoElement.prototype as unknown as Record<string, unknown>
    proto.requestVideoFrameCallback = function (this: HTMLVideoElement, cb: () => void) {
      pending.set(this, cb)
      return 1
    }
    proto.cancelVideoFrameCallback = function (this: HTMLVideoElement) {
      pending.delete(this)
    }
    return {
      present(el: Element | null | undefined) {
        const v = el?.querySelector("video") as HTMLVideoElement | null
        const cb = v ? pending.get(v) : undefined
        if (v) pending.delete(v)
        cb?.()
      },
      restore() {
        delete proto.requestVideoFrameCallback
        delete proto.cancelVideoFrameCallback
      },
    }
  }

  it("a new speaker's picture replaces the old one only once its first frame is on screen", async () => {
    const frames = stubFrames()
    try {
      const { live, added } = await stage(4)
      for (const p of added) {
        const cam = fakeVideoTrack()
        p.pubs.set("camera", { track: cam })
        live.emit("trackSubscribed", cam, {}, p)
      }
      added[2].isSpeaking = true
      added[2].audioLevel = 0.5
      await waitFor(() => expect(tiles("stage")[0]?.dataset.identity).toBe("cy:dev"), {
        timeout: 2000,
      })
      added[2].isSpeaking = false
      added[2].audioLevel = 0
      added[3].isSpeaking = true
      added[3].audioLevel = 0.5
      // The new speaker is mounted underneath; the old picture stays on screen.
      await waitFor(() => expect(tiles("stage-incoming")[0]?.dataset.identity).toBe("dee:dev"), {
        timeout: 4000,
      })
      expect(tiles("stage")).toHaveLength(1)
      expect(tiles("stage")[0].dataset.identity).toBe("cy:dev")
      const layers = screen.getAllByTestId("call-stage-layer")
      expect(layers.map((l) => l.dataset.layer)).toEqual(["incoming", "shown"])
      // Its first frame is presented: it takes the stage, the old one fades out above it.
      frames.present(tiles("stage-incoming")[0])
      await waitFor(() => expect(tiles("stage")[0]?.dataset.identity).toBe("dee:dev"))
      expect(tiles("stage-leaving")[0]?.dataset.identity).toBe("cy:dev")
      const leaving = screen
        .getAllByTestId("call-stage-layer")
        .find((l) => l.dataset.layer === "leaving") as HTMLElement
      expect(leaving.style.opacity).toBe("0")
      expect(leaving.getAttribute("aria-hidden")).toBe("true")
      await waitFor(() => expect(tiles("stage-leaving")).toHaveLength(0))
      expect(screen.getAllByTestId("call-stage-layer")).toHaveLength(1)
    } finally {
      frames.restore()
    }
  }, 10000)
})

describe("speaking highlight", () => {
  it("outlines a speaker only after the debounce, with a level meter on the name chip", async () => {
    const { added } = await stage(2)
    await waitFor(() => expect(tiles("grid")).toHaveLength(3))
    const ana = () => tiles("grid").find((t) => t.dataset.identity === "ana:dev")
    added[0].isSpeaking = true
    added[0].audioLevel = 0.6
    await new Promise((r) => setTimeout(r, 150))
    expect(ana()?.dataset.speaking).toBe("false")
    await waitFor(() => expect(ana()?.dataset.speaking).toBe("true"), { timeout: 1500 })
    expect(ana()?.querySelector('[data-testid="call-stage-level"]')).not.toBeNull()
    added[0].isSpeaking = false
    added[0].audioLevel = 0
    // Held through a short pause, gone after the release time.
    await new Promise((r) => setTimeout(r, 300))
    expect(ana()?.dataset.speaking).toBe("true")
    await waitFor(() => expect(ana()?.dataset.speaking).toBe("false"), { timeout: 2000 })
  })

  it("a muted person never glows and shows the muted mic", async () => {
    const { added } = await stage(1)
    added[0].isMicrophoneEnabled = false
    added[0].isSpeaking = true
    added[0].audioLevel = 0.6
    await new Promise((r) => setTimeout(r, 600))
    const ana = tiles("grid").find((t) => t.dataset.identity === "ana:dev")
    expect(ana?.dataset.speaking).toBe("false")
  })
})

describe("presenting, panels, minimise", () => {
  it("my own share: the people stay, my screen is a small tile, one Stop presenting (S7)", async () => {
    const { live } = await stage(2)
    const mine = fakeVideoTrack()
    live.local.pubs.set("screen_share", { track: mine })
    live.emit("localTrackPublished", { source: "screen_share" })
    await screen.findByTestId("call-stage-presenting-bar")
    expect(screen.getByTestId("call-stage").dataset.layout).toBe("grid")
    const myScreen = tiles("grid").find((t) => t.dataset.kind === "screen")
    expect(myScreen?.dataset.identity).toBe("me:dev-A")
    expect(myScreen?.textContent).toContain("Your screen")
    expect(screen.getAllByText("Stop presenting")).toHaveLength(1)
    fireEvent.click(screen.getByTestId("call-stage-stop-presenting"))
    await waitFor(() => expect(calls?.handle.setScreenShareEnabled).toHaveBeenCalledWith(false))
  })

  it("the people panel lists everyone; chat and people toggle one side panel", async () => {
    await stage(2)
    fireEvent.click(screen.getByTestId("call-stage-people"))
    await screen.findByTestId("call-stage-people-panel")
    expect(screen.getAllByTestId("call-stage-person")).toHaveLength(3)
    fireEvent.click(screen.getByTestId("call-stage-chat"))
    expect(callView.side).toBe("chat")
    expect(screen.queryByTestId("call-stage-people-panel")).toBeNull()
    fireEvent.click(screen.getByTestId("call-stage-chat"))
    expect(callView.side).toBeNull()
  })

  it("minimise hands the call to the compact strip", async () => {
    await stage(1)
    fireEvent.click(screen.getByTestId("call-stage-minimise"))
    expect(callView.minimised).toBe(true)
  })

  it("a share starting while minimised brings the stage back", async () => {
    const { live, added } = await stage(1)
    fireEvent.click(screen.getByTestId("call-stage-minimise"))
    const shot = fakeVideoTrack()
    added[0].pubs.set("screen_share", { track: shot })
    live.emit("trackSubscribed", shot, {}, added[0])
    await waitFor(() => expect(callView.minimised).toBe(false))
  })
})

describe("polish", () => {
  it("a share's filmstrip folds to one pill (Hide tiles) and comes back", async () => {
    const { live, added } = await stage(2)
    const shot = fakeVideoTrack()
    added[0].pubs.set("screen_share", { track: shot })
    live.emit("trackSubscribed", shot, {}, added[0])
    await screen.findByTestId("call-stage-filmstrip")
    fireEvent.click(screen.getByTestId("call-stage-hide-tiles"))
    expect(callView.tilesHidden).toBe(true)
    expect(screen.queryByTestId("call-stage-filmstrip")).toBeNull()
    expect(screen.getByTestId("call-stage-show-tiles").textContent).toBe("+3")
    fireEvent.click(screen.getByTestId("call-stage-show-tiles"))
    await screen.findByTestId("call-stage-filmstrip")
  })

  it("a side panel opening beside a share folds the filmstrip first (B4)", async () => {
    const { live, added } = await stage(2)
    const shot = fakeVideoTrack()
    added[0].pubs.set("screen_share", { track: shot })
    live.emit("trackSubscribed", shot, {}, added[0])
    await screen.findByTestId("call-stage-filmstrip")
    fireEvent.click(screen.getByTestId("call-stage-chat"))
    await waitFor(() => expect(screen.queryByTestId("call-stage-filmstrip")).toBeNull())
    expect(screen.getByTestId("call-stage-show-tiles")).toBeTruthy()
  })

  it("a camera with no decoded frame after a second shows the avatar, never black (S2)", async () => {
    const { live, added } = await stage(1)
    const cam = fakeVideoTrack()
    added[0].pubs.set("camera", { track: cam })
    live.emit("trackSubscribed", cam, {}, added[0])
    const ana = () => tiles("grid").find((t) => t.dataset.identity === "ana:dev")
    await waitFor(() => expect(cam.attach).toHaveBeenCalled())
    expect(ana()?.dataset.picture).toBe("video")
    await waitFor(() => expect(ana()?.dataset.picture).toBe("none"), { timeout: 2000 })
    expect(ana()?.querySelector('[data-testid="call-stage-avatar"]')).not.toBeNull()
  })

  it("camera off is red like mic off (N1)", async () => {
    await stage(1)
    const cam = screen.getByTestId("call-stage-camera")
    expect(cam.className).toContain("stage-danger")
  })
})

describe("fullscreen", () => {
  it("uses the Fullscreen API on the immersive wrapper when available", async () => {
    await stage(1)
    const wrapper = document.querySelector("[data-call-immersive]") as HTMLElement
    const request = vi.fn(async () => {})
    wrapper.requestFullscreen = request as never
    Object.defineProperty(document, "fullscreenEnabled", { value: true, configurable: true })
    fireEvent.click(screen.getByTestId("call-stage-fullscreen"))
    await waitFor(() => expect(request).toHaveBeenCalled())
    expect(callView.fullscreen).toBe("native")
    // Esc in native fullscreen: the browser leaves it and says so.
    fireEvent(document, new Event("fullscreenchange"))
    expect(callView.fullscreen).toBe("off")
    Object.defineProperty(document, "fullscreenEnabled", { value: false, configurable: true })
  })

  it("fills the window where the API is missing; Esc leaves; controls hide when idle", async () => {
    await stage(1)
    fireEvent.click(screen.getByTestId("call-stage-fullscreen"))
    await waitFor(() => expect(callView.fullscreen).toBe("pseudo"))
    const stageEl = screen.getByTestId("call-stage")
    fireEvent.pointerMove(stageEl)
    expect(stageEl.dataset.controls).toBe("shown")
    await waitFor(() => expect(stageEl.dataset.controls).toBe("hidden"), { timeout: 4500 })
    fireEvent.pointerMove(stageEl)
    expect(stageEl.dataset.controls).toBe("shown")
    fireEvent.keyDown(window, { key: "Escape" })
    expect(callView.fullscreen).toBe("off")
  }, 10000)
})
