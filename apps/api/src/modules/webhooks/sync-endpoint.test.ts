// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { app } from "~/app"
import { sql } from "~/db/connection"
import { redis } from "~/lib/redis"
import { resetAppRegistries, webhookHandlers } from "~/modules/apps/app-registries"
import { WebhookHandlerRunTestAccess } from "~/modules/webhooks/handler-run"
import {
  SYNC_DEFAULT_TIMEOUT_MS,
  SYNC_MAX_TIMEOUT_MS,
  SyncEndpointTestAccess,
  syncBudgetMs,
  syncEndpointCounts,
} from "~/modules/webhooks/sync-endpoint"
import { parseWebhookVerificationResult } from "~/modules/webhooks/verification"
import { seedAppRow } from "~/seed/factories/org/platform-rows"
import { seedOrgRow } from "~/seed/factories/org/rows"

const TEST_ORG = "00000000-0000-0000-0000-000000000317"
const APP = "sync-test-app"
const ENDPOINT = "rates"
const URL_PATH = `/webhooks/${TEST_ORG}/${APP}/${ENDPOINT}`

type Verify = () => Promise<unknown>
type Handler = (payload: unknown) => Promise<unknown>

function register(verify: Verify, handler: Handler): void {
  webhookHandlers.set([TEST_ORG, APP, ENDPOINT], {
    appName: APP,
    orgId: TEST_ORG,
    verify: verify as never,
    handler,
    mode: "sync",
  })
}

const post = (body = JSON.stringify({ rate: { items: [] } })) =>
  app.request(URL_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  })

async function inboxCount(): Promise<number> {
  const [row] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM kernel.webhook_inbox
    WHERE org_id = ${TEST_ORG} AND app_name = ${APP}`
  return row?.n ?? 0
}

/** Empty this org's per-minute windows. keys() answers full names; del() adds the client's prefix again. */
async function clearRateWindow(): Promise<void> {
  const prefix = redis.options.keyPrefix ?? ""
  const keys = await redis.keys(`${prefix}*webhook:sync:${TEST_ORG}:*`)
  if (keys.length > 0) await redis.del(...keys.map((k) => k.slice(prefix.length)))
}

beforeAll(async () => {
  await seedOrgRow(
    { id: TEST_ORG, name: "Sync Endpoint Org", slug: "sync-endpoint-org" },
    { onConflict: "skip" },
  )
})

beforeEach(async () => {
  resetAppRegistries()
  SyncEndpointTestAccess.resetCounts()
  await clearRateWindow()
  await seedOrgRow(
    { id: TEST_ORG, name: "Sync Endpoint Org", slug: "sync-endpoint-org" },
    { onConflict: "skip" },
  )
  await sql`DELETE FROM kernel.apps WHERE org_id = ${TEST_ORG} AND name = ${APP}`
  await seedAppRow({ orgId: TEST_ORG, name: APP, version: "1.0.0", status: "active" })
})

afterEach(async () => {
  SyncEndpointTestAccess.setLimit(null)
  resetAppRegistries()
  await sql`DELETE FROM kernel.webhook_inbox WHERE org_id = ${TEST_ORG} AND app_name = ${APP}`
  await sql`DELETE FROM kernel.apps WHERE org_id = ${TEST_ORG} AND name = ${APP}`
  await clearRateWindow()
})

afterAll(async () => {
  await sql`DELETE FROM kernel.organizations WHERE id = ${TEST_ORG}`
})

describe("sync webhook endpoints", () => {
  it("answers the handler's own JSON body, unwrapped, with no inbox row", async () => {
    let seen: unknown = null
    register(
      async () => ({ ok: true }),
      async (payload) => {
        seen = payload
        return { status: 200, body: { rates: [{ service_code: "standard", total_price: "500" }] } }
      },
    )
    const res = await post(JSON.stringify({ rate: { currency: "EUR" } }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      rates: [{ service_code: "standard", total_price: "500" }],
    })
    expect(seen).toEqual({ rate: { currency: "EUR" } })
    expect(await inboxCount()).toBe(0)
    expect(syncEndpointCounts()).toEqual({ answered: 1, failed: 0 })
  })

  it("runs again on an identical call: no replay dedup", async () => {
    let runs = 0
    register(
      async () => ({ ok: true, replayKey: "same-key" }),
      async () => {
        runs++
        return { status: 200, body: JSON.stringify({ rates: [] }) }
      },
    )
    expect((await post()).status).toBe(200)
    const second = await post()
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({ rates: [] })
    expect(runs).toBe(2)
  })

  it("refuses an unverified call with 401 and never runs the handler", async () => {
    let ran = false
    register(
      async () => ({ ok: false, reason: "signature_mismatch" }),
      async () => {
        ran = true
        return { status: 200 }
      },
    )
    const res = await post()
    expect(res.status).toBe(401)
    expect(ran).toBe(false)
  })

  it("answers a thrown handler with a 500 carrying the real reason", async () => {
    register(
      async () => ({ ok: true }),
      async () => {
        throw new Error("grid unavailable: profile not found")
      },
    )
    const res = await post()
    expect(res.status).toBe(500)
    const body = (await res.json()) as { error: { message: string } }
    expect(body.error.message).toContain("grid unavailable: profile not found")
    expect(await inboxCount()).toBe(0)
    expect(syncEndpointCounts().failed).toBe(1)
  })

  it("passes a handler's error status through, never retried", async () => {
    register(
      async () => ({ ok: true }),
      async () => ({ status: 503, body: "no grid for this destination" }),
    )
    const res = await post()
    expect(res.status).toBe(503)
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe(
      "no grid for this destination",
    )
    expect(await inboxCount()).toBe(0)
  })

  it("refuses a body that is not JSON with 400", async () => {
    register(
      async () => ({ ok: true }),
      async () => ({ status: 200 }),
    )
    expect((await post("not json")).status).toBe(400)
  })

  it("answers 429 past the per-org budget", async () => {
    SyncEndpointTestAccess.setLimit(1)
    register(
      async () => ({ ok: true }),
      async () => ({ status: 200, body: { rates: [] } }),
    )
    expect((await post()).status).toBe(200)
    expect((await post()).status).toBe(429)
  })
})

describe("a sync endpoint's sandboxed handler", () => {
  let tmpDir: string
  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "sync-endpoint-"))
  })
  afterAll(() => rmSync(tmpDir, { recursive: true, force: true }))
  afterEach(() => WebhookHandlerRunTestAccess.setManifestExecutor())

  // The provider holds its request open (Shopify's checkout rate callback: a few
  // seconds, never retried), so the handler runs as a sync entry: the interactive
  // lane, never queued behind the scheduled jobs' background share of the pool.
  it("runs as a webhook-sync entry", async () => {
    const bundlePath = join(tmpDir, "bundle.js")
    writeFileSync(bundlePath, "globalThis.rates = async () => ({})\n")
    const kinds: unknown[] = []
    WebhookHandlerRunTestAccess.setManifestExecutor(async (opts) => {
      kinds.push(opts.entryKind)
      return { status: 200, body: { rates: [] } }
    })
    webhookHandlers.set([TEST_ORG, APP, ENDPOINT], {
      appName: APP,
      orgId: TEST_ORG,
      verify: (async () => ({ ok: true })) as never,
      handler: { bundlePath, exportName: "rates" },
      _manifest: { name: APP } as never,
      mode: "sync",
    })
    const res = await post()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ rates: [] })
    expect(kinds).toEqual(["webhook-sync"])
  })
})

describe("sync endpoint helpers", () => {
  it("a sync accept needs no replay key; an inbox accept does", () => {
    expect(parseWebhookVerificationResult({ ok: true }, { requireReplayKey: false })).toEqual({
      kind: "accept",
      replayKey: "",
      replayTtlSeconds: undefined,
      scopes: [],
    })
    expect(parseWebhookVerificationResult({ ok: true })).toBeNull()
  })

  it("the budget defaults short and is capped", () => {
    expect(syncBudgetMs(undefined)).toBe(SYNC_DEFAULT_TIMEOUT_MS)
    expect(syncBudgetMs(2_000)).toBe(2_000)
    expect(syncBudgetMs(20_000)).toBe(SYNC_MAX_TIMEOUT_MS)
  })
})
