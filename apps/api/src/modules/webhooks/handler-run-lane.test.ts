// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The sandbox lane a webhook handler run reaches the executor with. A sync
// endpoint's handler (Shopify's checkout rate callback: a few seconds, never
// retried) runs in the interactive lane, so the scheduled jobs that fill the
// background share of the pool at :00 and :30 never make it wait; a delivery
// stays background.
import { afterAll, afterEach, beforeAll, describe, expect, it, mock, spyOn } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as workerPool from "~/modules/apps/sandbox/worker-pool"
import { runWebhookHandler } from "~/modules/webhooks/handler-run"

let tmpDir: string
let bundlePath: string

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "webhook-lane-"))
  bundlePath = join(tmpDir, "bundle.js")
  writeFileSync(bundlePath, "globalThis.rates = async () => ({})\n")
})

afterAll(() => rmSync(tmpDir, { recursive: true, force: true }))

describe("a webhook handler run's sandbox lane", () => {
  afterEach(() => mock.restore())

  const laneOf = async (entryKind?: "webhook-sync") => {
    const execute = mock(async (_: unknown) => ({}))
    spyOn(workerPool, "initWorkerPool").mockResolvedValue(undefined as never)
    spyOn(workerPool, "getWorkerPool").mockReturnValue({ execute } as never)
    await runWebhookHandler({
      registration: {
        appName: "lane-app",
        orgId: "00000000-0000-0000-0000-000000000001",
        handler: { bundlePath, exportName: "rates" },
        verify: { bundlePath, exportName: "verify" },
        _manifest: { name: "lane-app" } as never,
      } as never,
      appName: "lane-app",
      orgId: "00000000-0000-0000-0000-000000000001",
      scopes: [],
      userActorId: null,
      payload: {},
      headers: {},
      ...(entryKind ? { entryKind } : {}),
    })
    return (execute.mock.calls[0]?.[0] as { priority?: string } | undefined)?.priority
  }

  it("runs a sync endpoint's handler in the interactive lane", async () => {
    expect(await laneOf("webhook-sync")).toBe("interactive")
  })

  it("runs a delivery in the background lane", async () => {
    expect(await laneOf()).toBe("background")
  })
})
