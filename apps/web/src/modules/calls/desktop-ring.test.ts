// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The desktop ring (S19): a `notify_action` frame becomes the shell's system
// notification with Answer / Decline, its stop takes it down, and a button
// press calls the store's answer or decline. No shell: nothing happens.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DesktopCallAction } from "~/lib/desktop-shell-contract"

const shell = vi.hoisted(() => ({
  current: null as null | {
    raiseCallNotification: ReturnType<typeof vi.fn>
    withdrawCallNotification: ReturnType<typeof vi.fn>
    onNotificationAction: ReturnType<typeof vi.fn>
  },
}))
vi.mock("~/lib/desktop-shell-contract", async (original) => ({
  ...(await original<typeof import("~/lib/desktop-shell-contract")>()),
  getDesktopBridge: () => shell.current,
}))

import {
  DesktopRingTestAccess,
  handleNotifyActionFrame,
  installDesktopRingActions,
  withdrawDesktopRing,
} from "./desktop-ring"

const frame = {
  type: "notify_action",
  notifyId: "n-1",
  title: "Ana Lopez",
  body: "Incoming call",
  route: "/threads/t-9",
  actions: [{ id: "answer" }, { id: "decline" }],
  callId: "c-1",
}

let press: ((action: DesktopCallAction) => void) | null = null

beforeEach(() => {
  press = null
  shell.current = {
    raiseCallNotification: vi.fn(async () => true),
    withdrawCallNotification: vi.fn(async () => undefined),
    onNotificationAction: vi.fn((listener: (action: DesktopCallAction) => void) => {
      press = listener
      return () => {
        press = null
      }
    }),
  }
})

afterEach(() => DesktopRingTestAccess.reset())

describe("the desktop ring", () => {
  it("raises the frame through the shell with translated text and buttons", async () => {
    expect(await handleNotifyActionFrame(frame)).toBe(true)
    expect(shell.current?.raiseCallNotification).toHaveBeenCalledWith({
      title: "Ana Lopez is calling",
      body: "Incoming call",
      callId: "c-1",
      route: "/threads/t-9",
      answerLabel: "Answer",
      declineLabel: "Decline",
    })
  })

  it("ignores another frame, a frame without a call, and a window with no shell", async () => {
    expect(await handleNotifyActionFrame({ ...frame, type: "notify" })).toBe(false)
    expect(await handleNotifyActionFrame({ ...frame, callId: "" })).toBe(false)
    shell.current = null
    expect(await handleNotifyActionFrame(frame)).toBe(false)
  })

  it("takes the ring down when it stops, only when this page raised it", async () => {
    withdrawDesktopRing("c-1")
    expect(shell.current?.withdrawCallNotification).not.toHaveBeenCalled()
    await handleNotifyActionFrame(frame)
    withdrawDesktopRing("c-1")
    expect(shell.current?.withdrawCallNotification).toHaveBeenCalledWith("c-1")
  })

  it("Answer answers with the call's thread, Decline declines", async () => {
    const answer = vi.fn()
    const decline = vi.fn()
    const stop = installDesktopRingActions({ answer, decline })
    await handleNotifyActionFrame(frame)
    press?.({ callId: "c-1", action: "answer" })
    expect(answer).toHaveBeenCalledWith("c-1", "t-9", "Ana Lopez")
    press?.({ callId: "c-2", action: "decline" })
    expect(decline).toHaveBeenCalledWith("c-2")
    stop()
    expect(press).toBeNull()
  })

  it("without a shell, installing listens to nothing", () => {
    shell.current = null
    const stop = installDesktopRingActions({ answer: vi.fn(), decline: vi.fn() })
    expect(typeof stop).toBe("function")
    stop()
  })
})
