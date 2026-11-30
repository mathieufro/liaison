// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE MIC TEST BEFORE A CALL. A person checks their microphone before joining:
// the mic is opened and its loudness read into a 0..1 level, with the same
// meter the call's recorder uses (lib/audio/segment-recorder.ts). Nothing is
// recorded or sent. Public-safe: the guest join page loads it.

import { levelMeter, releaseStream } from "~/lib/audio/segment-recorder"

/** How often the level is read for the meter. */
export const MIC_CHECK_TICK_MS = 100

/**
 * Opens the microphone and reports its level every MIC_CHECK_TICK_MS. Resolves
 * to `stop`, which closes the meter and releases the mic. Rejects when the mic
 * is refused or missing.
 */
export async function startMicCheck(onLevel: (level: number) => void): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const meter = levelMeter(stream)
  const timer = setInterval(() => onLevel(meter?.read() ?? 0), MIC_CHECK_TICK_MS)
  return () => {
    clearInterval(timer)
    meter?.stop()
    releaseStream(stream)
  }
}
