// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterEach, describe, expect, it, vi } from "vitest"
import { noteNetworkFailure, resetNetworkStallReporter, STALL_FAILURES } from "~/lib/network-stall"
import { startNetworkStallReport } from "./network-stall-report"

describe("network stall report", () => {
  afterEach(() => resetNetworkStallReporter())

  it("a browser (no bridge) and an older shell install nothing", () => {
    expect(startNetworkStallReport(null)).toBe(false)
    expect(startNetworkStallReport({})).toBe(false)
  })

  it("a stall reaches the shell with whether the page holds unsaved work", () => {
    const networkStalled = vi.fn(async (_report: { unsaved: boolean }) => undefined)
    expect(startNetworkStallReport({ networkStalled }, () => true)).toBe(true)
    for (let i = 0; i < STALL_FAILURES; i++) noteNetworkFailure()
    expect(networkStalled).toHaveBeenCalledWith({ unsaved: true })
  })
})
