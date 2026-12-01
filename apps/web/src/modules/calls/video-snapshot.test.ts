// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The still under a fresh <video>: taken from another element the track is
// attached to, else the one kept when it left an element, and only while recent.
import { describe, expect, it } from "vitest"
import { rememberFrame, SNAPSHOT_MAX_AGE_MS, stillFor } from "./video-snapshot"

const video = () => document.createElement("video")
/** A grabber that sees a frame on the listed elements only. */
const grabber = (frames: Map<HTMLVideoElement, string>) => (v: HTMLVideoElement) =>
  frames.get(v) ?? null

describe("video stills", () => {
  it("uses another element the track is still attached to", () => {
    const film = video()
    const stage = video()
    const track = { attachedElements: [film] as HTMLMediaElement[] }
    expect(stillFor(track, stage, 1000, grabber(new Map([[film, "data:film"]])))).toBe("data:film")
  })

  it("never uses the element it is for, nor an element with no frame", () => {
    const fresh = video()
    const blank = video()
    const track = { attachedElements: [fresh, blank] as HTMLMediaElement[] }
    expect(stillFor(track, fresh, 1000, grabber(new Map([[fresh, "data:self"]])))).toBeNull()
  })

  it("falls back to the frame kept when the track left an element, while recent", () => {
    const old = video()
    const track = { attachedElements: [] as HTMLMediaElement[] }
    rememberFrame(track, old, 1000, grabber(new Map([[old, "data:kept"]])))
    const none = grabber(new Map())
    expect(stillFor(track, video(), 1000 + SNAPSHOT_MAX_AGE_MS, none)).toBe("data:kept")
    expect(stillFor(track, video(), 1001 + SNAPSHOT_MAX_AGE_MS, none)).toBeNull()
  })

  it("an element with no frame on detach keeps nothing", () => {
    const track = {}
    rememberFrame(track, video(), 1000, grabber(new Map()))
    expect(stillFor(track, video(), 1000, grabber(new Map()))).toBeNull()
  })
})
