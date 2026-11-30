// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE RING AND THE RINGBACK (CH-CALL-RING, S1). Two soft synthesized tones,
// no audio file: an incoming ring (two short beeps every 3 s) and the
// caller's ringback (one long tone every 4 s). Browsers refuse to play sound
// before the person touched the page, so nothing plays until a pointer or key
// gesture unlocked audio (`installAudioUnlock`); the ring toast still shows.
// Calm UI: low volume, no alarm, nothing for a group call nobody rang you to.

import { createSignal } from "solid-js"

export type ToneKind = "ring" | "ringback"

interface AudioContextLike {
  readonly currentTime: number
  readonly state: string
  resume: () => Promise<void>
  createOscillator: () => {
    frequency: { value: number }
    connect: (node: unknown) => void
    start: (when?: number) => void
    stop: (when?: number) => void
  }
  createGain: () => {
    gain: {
      value: number
      setValueAtTime: (v: number, t: number) => void
      linearRampToValueAtTime: (v: number, t: number) => void
    }
    connect: (node: unknown) => void
  }
  readonly destination: unknown
}

type MakeContext = () => AudioContextLike | null

const defaultMakeContext: MakeContext = () => {
  const Ctor =
    (globalThis as { AudioContext?: new () => AudioContextLike }).AudioContext ??
    (globalThis as { webkitAudioContext?: new () => AudioContextLike }).webkitAudioContext
  return Ctor ? new Ctor() : null
}

let makeContext: MakeContext = defaultMakeContext
let ctx: AudioContextLike | null = null
const [unlocked, setUnlocked] = createSignal(false)

/** Whether a gesture unlocked audio on this page. */
export const audioUnlocked = unlocked

/** Tests: inject the audio context and reset the unlock. */
export function setToneContextFactory(factory: MakeContext | null): void {
  makeContext = factory ?? defaultMakeContext
  ctx = null
  setUnlocked(false)
}

function unlock(): void {
  if (unlocked()) return
  ctx ??= makeContext()
  if (!ctx) return
  void ctx.resume().catch(() => {})
  setUnlocked(true)
}

/** Listen for the first gesture that lets this page play sound. Returns the cleanup. */
export function installAudioUnlock(target: EventTarget = globalThis): () => void {
  const onGesture = () => unlock()
  target.addEventListener?.("pointerdown", onGesture, { capture: true })
  target.addEventListener?.("keydown", onGesture, { capture: true })
  return () => {
    target.removeEventListener?.("pointerdown", onGesture, { capture: true })
    target.removeEventListener?.("keydown", onGesture, { capture: true })
  }
}

const PATTERNS: Record<
  ToneKind,
  { every: number; beeps: Array<{ at: number; len: number; hz: number }> }
> = {
  ring: {
    every: 3000,
    beeps: [
      { at: 0, len: 0.35, hz: 660 },
      { at: 0.5, len: 0.35, hz: 660 },
    ],
  },
  ringback: { every: 4000, beeps: [{ at: 0, len: 1.2, hz: 425 }] },
}

const VOLUME: Record<ToneKind, number> = { ring: 0.08, ringback: 0.04 }

function beep(c: AudioContextLike, at: number, len: number, hz: number, volume: number) {
  const osc = c.createOscillator()
  const gain = c.createGain()
  osc.frequency.value = hz
  gain.gain.setValueAtTime(0, at)
  gain.gain.linearRampToValueAtTime(volume, at + 0.03)
  gain.gain.setValueAtTime(volume, at + len - 0.05)
  gain.gain.linearRampToValueAtTime(0, at + len)
  osc.connect(gain)
  gain.connect(c.destination)
  osc.start(at)
  osc.stop(at + len)
}

/**
 * Play a tone on repeat until the returned stop is called. Plays nothing (and
 * returns a no-op) while audio is still locked.
 */
export function startTone(kind: ToneKind): () => void {
  if (!unlocked() || !ctx) return () => {}
  const c = ctx
  const pattern = PATTERNS[kind]
  const play = () => {
    const t0 = c.currentTime + 0.02
    for (const b of pattern.beeps) beep(c, t0 + b.at, b.len, b.hz, VOLUME[kind])
  }
  play()
  const timer = setInterval(play, pattern.every)
  return () => clearInterval(timer)
}
