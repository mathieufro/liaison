// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A STALLED NETWORK, TOLD TO THE DESKTOP SHELL (apps/desktop/src-tauri/src/network_recovery.rs).
//
// After the OS paused the desktop app under memory pressure, its webview kept
// sending requests on connections that no longer carried anything: every one
// of them waited out its timeout while the server answered everybody else in
// milliseconds. The page cannot repair that from the inside (it has no say
// over the webview's connections), but the shell can, once it knows.
//
// So the places that already know a request was swallowed (a read that timed
// out or failed for want of a network, the socket's ticket exchange failing
// the same way, a socket whose pong never came, the boot session restore
// running out its bound) note it here. Several in a short window, while the
// browser believes it is online, is a stall: the shell is told once, and it
// checks the server on a fresh connection of its own before it does anything.
//
// A WAKE ONLY ARMS THE DETECTOR. When the page sees its own clock jump (the
// machine slept, or the OS paused or throttled the app), the stale
// connections are most likely, so for RESUME_ARMED_MS a single swallowed
// request is a stall. The wake itself reports nothing: it happens at every
// laptop wake, and a reset cuts live sockets, uploads and calls.
//
// A BROWSER IS NEVER TOLD ANYTHING: no reporter is installed without the
// desktop bridge, and every note is then a no-op.

/** Failures within STALL_WINDOW_MS that make a stall. */
export const STALL_FAILURES = 3
/** How far back the failures are counted. */
export const STALL_WINDOW_MS = 2 * 60_000
/** The fewest milliseconds between two reports. */
export const STALL_REPORT_EVERY_MS = 2 * 60_000
/**
 * After a report, failures are not counted for this long: the shell's reset
 * fails the requests in flight at once, and those are the cure, not a new stall.
 */
export const STALL_GRACE_MS = 30_000
/** After a wake, this long during which one failure is a stall. */
export const RESUME_ARMED_MS = 2 * 60_000
/** How often the page reads its clock to notice a wake. */
export const RESUME_TICK_MS = 5_000
/** A clock jump this much longer than the tick is a sleep or a pause. */
export const RESUME_GAP_MS = 60_000

/** True when the clock moved from `before` to `now` across one tick by more than tick + gap. */
export function resumedBetween(before: number, now: number): boolean {
  return now - before > RESUME_TICK_MS + RESUME_GAP_MS
}

export interface StallDetectorEnv {
  /** Tell the shell. */
  report: () => void
  /** The device has no network at all: nothing to report, the page already says so. */
  isOffline?: () => boolean
  now?: () => number
}

export interface StallDetector {
  /** A request or a socket attempt was swallowed. True when this one made a report. */
  noteFailure: () => boolean
  /** The page woke (a sleep or a pause): one failure is a stall for RESUME_ARMED_MS. */
  noteResume: () => void
}

export function createStallDetector(env: StallDetectorEnv): StallDetector {
  const now = env.now ?? (() => Date.now())
  let failures: number[] = []
  let lastReport = Number.NEGATIVE_INFINITY
  let armedUntil = Number.NEGATIVE_INFINITY
  return {
    noteResume() {
      armedUntil = now() + RESUME_ARMED_MS
    },
    noteFailure() {
      const at = now()
      if (at - lastReport < STALL_GRACE_MS) return false
      failures = failures.filter((t) => at - t < STALL_WINDOW_MS)
      failures.push(at)
      const needed = at < armedUntil ? 1 : STALL_FAILURES
      if (failures.length < needed) return false
      if (env.isOffline?.() === true) return false
      if (at - lastReport < STALL_REPORT_EVERY_MS) return false
      lastReport = at
      failures = []
      env.report()
      return true
    },
  }
}

let detector: StallDetector | null = null
let clock: ReturnType<typeof setInterval> | null = null

/** Installs the page's one reporter (the desktop shell's) and its wake watch. Replaces an earlier one. */
export function installNetworkStallReporter(report: () => void): void {
  const installed = createStallDetector({
    report,
    isOffline: () => typeof navigator !== "undefined" && navigator.onLine === false,
  })
  detector = installed
  if (clock !== null) clearInterval(clock)
  let before = Date.now()
  clock = setInterval(() => {
    const at = Date.now()
    if (resumedBetween(before, at)) installed.noteResume()
    before = at
  }, RESUME_TICK_MS)
}

/** A request or socket attempt was swallowed by the network. A no-op without a reporter. */
export function noteNetworkFailure(): void {
  detector?.noteFailure()
}

/** Test seam. */
export function resetNetworkStallReporter(): void {
  if (clock !== null) clearInterval(clock)
  clock = null
  detector = null
}
