// SPDX-License-Identifier: FSL-1.1-ALv2
//
// WHETHER THIS WINDOW CAN SHARE ITS SCREEN (S4, S19, D29). A browser shares
// through getDisplayMedia, and so does the desktop app: spike T0.7 measured it
// working in the shipped macOS WKWebView. Should a desktop webview lack it, or
// refuse it as unsupported, the panel does not hide Share screen silently: it
// shows it disabled with "Share your screen from the web app", which is where
// it works. (A native ScreenCaptureKit track for the desktop stays OPEN-6.) A
// browser without the API (most phones) shows no button at all.

import { createSignal } from "solid-js"
import { isDesktop } from "~/modules/desktop/desktop-store"

export type ScreenShareSupport = "ok" | "use_web_app" | "none"

const [refused, setRefused] = createSignal(false)

/** The pure rule, for tests: desktop or not, the API present, a refusal seen. */
export function screenShareSupportOf(input: {
  desktop: boolean
  api: boolean
  refused: boolean
}): ScreenShareSupport {
  if (input.desktop) return input.api && !input.refused ? "ok" : "use_web_app"
  return input.api ? "ok" : "none"
}

/** This window's answer (reactive: a desktop refusal flips it). */
export function screenShareSupport(): ScreenShareSupport {
  const api =
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getDisplayMedia === "function"
  return screenShareSupportOf({ desktop: isDesktop(), api, refused: refused() })
}

/**
 * A share that failed. A desktop webview that answers "not supported" (or a
 * TypeError: no such capture path) cannot share at all, so the button turns
 * into the web app hint. A person cancelling the picker or the OS saying no
 * (NotAllowedError) changes nothing: the next try may work.
 */
export function noteScreenShareFailure(err: unknown): void {
  if (!isDesktop()) return
  const name = (err as { name?: unknown } | null)?.name
  if (name === "NotSupportedError" || name === "TypeError") setRefused(true)
}

/** Test access to the module's private state. Production code never calls it. */
export const ScreenShareSupportTestAccess = {
  reset(): void {
    setRefused(false)
  },
}
