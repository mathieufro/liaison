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
    expect(await registerCallJobs(async () => {})).toBe(false)
    const calls = listOrglessScheduledJobs().filter((key) =>
      [
        "kernel:calls-stale-sweep",
        "kernel:call-chunks-sweep",
        "kernel:calls-finalise-sweep",
      ].includes(key),
    )
    expect(calls).toEqual([])
  })

  it("remove the minute sweeps' schedulers a boot with calls left in Redis", async () => {
    CallsConfigTestAccess.set(null)
    const removed: string[] = []
    expect(
      await registerCallJobs(async (app, job, schedulerId) => {
        removed.push(`${app}:${job}:${schedulerId}`)
      }),
    ).toBe(false)
    expect(removed).toEqual([
      "kernel:calls-stale-sweep:calls-stale-sweep-scheduler",
      "kernel:call-chunks-sweep:call-chunks-sweep-scheduler",
      "kernel:calls-finalise-sweep:calls-finalise-sweep-scheduler",
    ])
  })

  it("a scheduler that cannot be removed does not stop the boot", async () => {
    CallsConfigTestAccess.set(null)
    let tries = 0
    expect(
      await registerCallJobs(async () => {
        tries += 1
        throw new Error("redis down")
      }),
    ).toBe(false)
    expect(tries).toBe(3)
  })
})
