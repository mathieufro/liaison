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
}

export function createStallDetector(env: StallDetectorEnv): StallDetector {
  const now = env.now ?? (() => Date.now())
  let failures: number[] = []
  let lastReport = Number.NEGATIVE_INFINITY
  return {
    noteFailure() {
      const at = now()
      if (at - lastReport < STALL_GRACE_MS) return false
      failures = failures.filter((t) => at - t < STALL_WINDOW_MS)
      failures.push(at)
      if (failures.length < STALL_FAILURES) return false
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

/** Installs the page's one reporter (the desktop shell's). Replaces an earlier one. */
export function installNetworkStallReporter(report: () => void): void {
  detector = createStallDetector({
    report,
    isOffline: () => typeof navigator !== "undefined" && navigator.onLine === false,
  })
}

/** A request or socket attempt was swallowed by the network. A no-op without a reporter. */
export function noteNetworkFailure(): void {
  detector?.noteFailure()
}

/** Test seam. */
export function resetNetworkStallReporter(): void {
  detector = null
}
