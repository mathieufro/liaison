// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  createStallDetector,
  installNetworkStallReporter,
  noteNetworkFailure,
  resetNetworkStallReporter,
  STALL_FAILURES,
  STALL_GRACE_MS,
  STALL_REPORT_EVERY_MS,
  STALL_WINDOW_MS,
} from "./network-stall"

function detector(offline = false) {
  let clock = 0
  const report = vi.fn()
  const d = createStallDetector({ report, isOffline: () => offline, now: () => clock })
  return {
    report,
    fail: (atMs: number) => {
      clock = atMs
      return d.noteFailure()
    },
  }
}

describe("network stall detector", () => {
  afterEach(() => resetNetworkStallReporter())

  it("reports once several requests were swallowed in a short window", () => {
    const d = detector()
    for (let i = 0; i < STALL_FAILURES - 1; i++) expect(d.fail(i * 20_000)).toBe(false)
    expect(d.fail(STALL_FAILURES * 20_000)).toBe(true)
    expect(d.report).toHaveBeenCalledTimes(1)
  })

  it("never reports failures spread wider than the window", () => {
    const d = detector()
    for (let i = 0; i < STALL_FAILURES * 3; i++) d.fail(i * STALL_WINDOW_MS)
    expect(d.report).not.toHaveBeenCalled()
  })

  it("never reports while the device says it is offline", () => {
    const d = detector(true)
    for (let i = 0; i < STALL_FAILURES * 2; i++) d.fail(i * 1_000)
    expect(d.report).not.toHaveBeenCalled()
  })

  it("ignores the failures right after a report and reports again only after the cool-down", () => {
    const d = detector()
    for (let i = 0; i < STALL_FAILURES; i++) d.fail(i * 1_000)
    expect(d.report).toHaveBeenCalledTimes(1)
    const reportedAt = (STALL_FAILURES - 1) * 1_000
    // The requests the shell's reset fails at once: not a new stall.
    for (let i = 0; i < STALL_FAILURES * 2; i++) d.fail(reportedAt + 1 + i)
    expect(d.report).toHaveBeenCalledTimes(1)
    // Still stalled long after: reported again.
    const later = reportedAt + Math.max(STALL_GRACE_MS, STALL_REPORT_EVERY_MS)
    for (let i = 0; i < STALL_FAILURES; i++) d.fail(later + i)
    expect(d.report).toHaveBeenCalledTimes(2)
  })

  it("is a no-op without a reporter (a browser), and reports through the installed one", () => {
    for (let i = 0; i < STALL_FAILURES * 2; i++) noteNetworkFailure()
    const report = vi.fn()
    installNetworkStallReporter(report)
    for (let i = 0; i < STALL_FAILURES; i++) noteNetworkFailure()
    expect(report).toHaveBeenCalledTimes(1)
  })
})
