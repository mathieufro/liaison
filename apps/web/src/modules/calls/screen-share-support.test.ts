// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Share screen (S4, S19, D29): a browser without getDisplayMedia shows no
// button; a desktop webview without it, or one that refused it as
// unsupported, shows the "Share your screen from the web app" hint instead.
import { afterEach, describe, expect, it, vi } from "vitest"

const desktop = vi.hoisted(() => ({ on: false }))
vi.mock("~/modules/desktop/desktop-store", async (original) => ({
  ...(await original<typeof import("~/modules/desktop/desktop-store")>()),
  isDesktop: () => desktop.on,
}))

import {
  noteScreenShareFailure,
  ScreenShareSupportTestAccess,
  screenShareSupport,
  screenShareSupportOf,
} from "./screen-share-support"

afterEach(() => {
  desktop.on = false
  ScreenShareSupportTestAccess.reset()
})

describe("screen share support", () => {
  it("the rule: browsers share or show nothing, the desktop shares or points to the web app", () => {
    expect(screenShareSupportOf({ desktop: false, api: true, refused: false })).toBe("ok")
    expect(screenShareSupportOf({ desktop: false, api: false, refused: false })).toBe("none")
    expect(screenShareSupportOf({ desktop: true, api: true, refused: false })).toBe("ok")
    expect(screenShareSupportOf({ desktop: true, api: false, refused: false })).toBe("use_web_app")
    expect(screenShareSupportOf({ desktop: true, api: true, refused: true })).toBe("use_web_app")
  })

  it("a desktop 'not supported' turns the button into the hint; a cancelled picker does not", () => {
    desktop.on = true
    const api = { getDisplayMedia: () => Promise.resolve(null) }
    Object.defineProperty(navigator, "mediaDevices", { value: api, configurable: true })
    expect(screenShareSupport()).toBe("ok")
    noteScreenShareFailure(Object.assign(new Error("cancel"), { name: "NotAllowedError" }))
    expect(screenShareSupport()).toBe("ok")
    noteScreenShareFailure(Object.assign(new Error("no"), { name: "NotSupportedError" }))
    expect(screenShareSupport()).toBe("use_web_app")
  })

  it("a browser's failure never hides anything", () => {
    noteScreenShareFailure(Object.assign(new Error("no"), { name: "NotSupportedError" }))
    expect(screenShareSupportOf({ desktop: false, api: true, refused: false })).toBe("ok")
  })
})
