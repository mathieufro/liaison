// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import * as workerPool from "~/modules/apps/sandbox/worker-pool"
import { executeManifestWebhook } from "~/modules/webhooks/manifest-execution"

describe("a manifest webhook's budget", () => {
  afterEach(() => mock.restore())
  const run = async (timeoutMs?: number) => {
    const execute = mock(async (_: unknown) => ({ ok: true }))
    spyOn(workerPool, "initWorkerPool").mockResolvedValue(undefined as never)
    spyOn(workerPool, "getWorkerPool").mockReturnValue({ execute } as never)
    await executeManifestWebhook({
      appName: "x",
      orgId: "00000000-0000-0000-0000-000000000001",
      holdsTx: false,
      handlerRef: { bundlePath: "b", exportName: "h", core: false } as never,
      bundleSource: "",
      params: {},
      bridge: {},
      ...(timeoutMs ? { timeoutMs } : {}),
    })
    return execute.mock.calls[0]?.[0] as { timeoutMs?: number }
  }
  it("reaches the sandbox when the manifest sets one", async () => {
    expect((await run(18000)).timeoutMs).toBe(18000)
  })
  it("stays the sandbox default otherwise", async () => {
    expect((await run()).timeoutMs).toBeUndefined()
  })
})

// A provider waits on the verifier inside its own request (Shopify's carrier
// callback gives a few seconds and never retries): it runs in the interactive
// lane, never queued behind the scheduled jobs' background share of the pool.
describe("a manifest webhook's sandbox lane", () => {
  afterEach(() => mock.restore())
  const laneOf = async (extra: {
    entryKind?: "webhook" | "webhook-verify" | "webhook-sync"
    priority?: "interactive" | "background"
  }) => {
    const execute = mock(async (_: unknown) => ({ ok: true }))
    spyOn(workerPool, "initWorkerPool").mockResolvedValue(undefined as never)
    spyOn(workerPool, "getWorkerPool").mockReturnValue({ execute } as never)
    await executeManifestWebhook({
      appName: "x",
      orgId: "00000000-0000-0000-0000-000000000001",
      holdsTx: false,
      handlerRef: { bundlePath: "b", exportName: "h", core: false } as never,
      bundleSource: "",
      params: {},
      bridge: {},
      ...extra,
    })
    return (execute.mock.calls[0]?.[0] as { priority?: string } | undefined)?.priority
  }
  it("runs a verifier in the interactive lane", async () => {
    expect(await laneOf({ entryKind: "webhook-verify" })).toBe("interactive")
  })
  it("runs a sync endpoint's handler in the interactive lane", async () => {
    expect(await laneOf({ entryKind: "webhook-sync" })).toBe("interactive")
  })
  it("runs a delivery in the background lane", async () => {
    expect(await laneOf({})).toBe("background")
    expect(await laneOf({ entryKind: "webhook" })).toBe("background")
  })
  it("lets a caller demote a verifier to the background lane", async () => {
    expect(await laneOf({ entryKind: "webhook-verify", priority: "background" })).toBe("background")
  })
})
