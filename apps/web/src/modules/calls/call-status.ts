// SPDX-License-Identifier: FSL-1.1-ALv2
//
// What the call panel and the mini call bar both say about the live call: its
// duration, and the transcription state of this device (S8, D32). One place,
// so the two surfaces never disagree.

import { createSignal, onCleanup } from "solid-js"
import type { ActiveCall } from "./store"

/** A clock ticking once a second while the calling component lives. */
export function createSecondClock(now: () => number = Date.now): () => number {
  const [time, setTime] = createSignal(now())
  const timer = setInterval(() => setTime(now()), 1000)
  onCleanup(() => clearInterval(timer))
  return time
}

/** "4:07", "1:02:09". */
export function formatCallDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`
}

/** Seconds since the call started, on the server's clock. */
export function callElapsedSeconds(
  call: Pick<ActiveCall, "startedAt">,
  localNow: number,
  clockOffset: number,
): number | null {
  if (!call.startedAt) return null
  const started = Date.parse(call.startedAt)
  if (Number.isNaN(started)) return null
  return (localNow + clockOffset - started) / 1000
}

export type TranscriptionBadge =
  | { kind: "on"; noteKey: string | null }
  | { kind: "off" }
  | { kind: "other_device" }

/**
 * The badge: "Transcribing" while the call is transcribed (with a note when
 * this browser cannot record its part), "Transcribing on your other device"
 * when the server took this person's newer device (D32), else off.
 */
export function transcriptionBadge(call: Pick<ActiveCall, "transcription" | "recorder">) {
  if (call.recorder === "other_device") return { kind: "other_device" } as const
  if (!call.transcription || call.recorder === "transcription_off") return { kind: "off" } as const
  return {
    kind: "on",
    noteKey: call.recorder === "unsupported" ? "calls.ui.transcriptionUnsupported" : null,
  } as const
}
