// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Calls stay dark without LIVEKIT_* (SK6): a deployment with no media server
// registers none of the calls' workers or minute sweeps.
import { afterEach, describe, expect, it } from "bun:test"
import { listOrglessScheduledJobs } from "~/infra/jobs/jobs"
import { CallsConfigTestAccess } from "~/modules/calls/config"
import { registerCallJobs } from "~/modules/calls/jobs"

describe("calls jobs", () => {
  afterEach(() => CallsConfigTestAccess.set(undefined))

  it("register nothing when calls are not configured", async () => {
    CallsConfigTestAccess.set(null)
    expect(await registerCallJobs()).toBe(false)
    const calls = listOrglessScheduledJobs().filter((key) =>
      [
        "kernel:calls-stale-sweep",
        "kernel:call-chunks-sweep",
        "kernel:calls-finalise-sweep",
      ].includes(key),
    )
    expect(calls).toEqual([])
  })
})
