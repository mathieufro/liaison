// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The demo door under test for demo-door.test.ts and demo-door-world.test.ts: the door app
// mounted on the real middleware, a stub seed that records what it was asked, request helpers,
// and the hooks that hold the test lock and reset the door between cases.

import { afterAll, afterEach, beforeAll, expect } from "bun:test"
import { Hono } from "hono"
import { type AppEnv, apiBodyLimitMiddleware, apiRequestTimeoutMiddleware } from "~/app"
import { sql } from "~/db"
import { env } from "~/lib/env"
import { redis } from "~/lib/redis"
import { errorHandler } from "~/middleware/error-handler"
import {
  enableDemoDoorForTest,
  passingTurnstileToken,
  restoreDemoDoorEnv,
} from "~/modules/demo/demo-door.test-fixtures"
import { DemoModeTestAccess } from "~/modules/demo/demo-mode"
import { invalidateDemoMarker } from "~/modules/demo/demo-org"
import { DemoSeederTestAccess, setDemoSeeder } from "~/modules/demo/demo-seeder"
import { TURNSTILE_TEST_SECRETS } from "~/modules/demo/demo-turnstile"
import { DemoVerificationTestAccess } from "~/modules/demo/demo-verification"
import { mountDemoRoutes, useDemoRateLimit } from "~/modules/demo/routes"
import { ensureOrg } from "~/modules/provisioning/ensure-org"
import { acquireTestLock, clearRedisPatterns, releaseTestLock } from "~/tests/route-test-setup"

export const demoApp = new Hono<AppEnv>()
demoApp.use("/api/*", apiBodyLimitMiddleware)
useDemoRateLimit(demoApp, redis)
demoApp.use("/api/*", apiRequestTimeoutMiddleware)
demoApp.onError(errorHandler)
mountDemoRoutes(demoApp)

export let n = 0
/** A fresh client address, in a network of its own, per call. */
export function nextIp(): string {
  n += 1
  return `${11 + (n >> 16)}.${(n >> 8) & 255}.${n & 255}.9`
}
/** A unique address on a reserved domain. */
export function addr(local: string, domain = "example.com"): string {
  n += 1
  return `${local}${n}@${domain}`
}

export function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return demoApp.request(`/api/demo${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-bun-socket-ip": nextIp(), ...headers },
    body: JSON.stringify(body),
  })
}

export interface Started {
  orgId: string
  userId: string
  accessToken: string
  needs: string[]
  verification: { sent: boolean; emailMasked: string }
}

export async function start(
  over: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Promise<{ status: number; body: { data?: Started; error?: { code?: string } } }> {
  const res = await post(
    "/orgs",
    {
      name: "Visitor",
      email: addr("visitor"),
      needs: ["support", "sales"],
      turnstileToken: passingTurnstileToken("demo_start"),
      ...over,
    },
    headers,
  )
  return { status: res.status, body: (await res.json()) as { data?: Started } }
}

export async function startOk(
  over: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  const r = await start(over, headers)
  expect(r.status).toBe(201)
  return r.body.data as Started
}

export function authed(token: string, ip = nextIp()) {
  return { Authorization: `Bearer ${token}`, "x-bun-socket-ip": ip }
}

export const savedOrgCap = env.LIAISON_DEMO_MAX_VISITOR_ORGS

/** Every request the live seed was handed, with the org it seeded. */
export const seedRequests: Array<{ orgId: string; req: Record<string, unknown> }> = []

/** The live seed's request for `orgId`, once the seed behind the response has run. */
export async function seedRequestOf(orgId: string): Promise<Record<string, unknown>> {
  for (let i = 0; i < 100; i++) {
    const found = seedRequests.find((r) => r.orgId === orgId)
    if (found) return found.req
    await Bun.sleep(50)
  }
  throw new Error(`no seed ran for ${orgId}`)
}

/** Hold the test lock and the stub seed for the file, and reset the door after each case. */
export function useDemoDoor(): void {
  beforeAll(async () => {
    await acquireTestLock()
    // The namespace database outlives a run; its visitor orgs must not trip the
    // live-workspace cap this file is not about.
    env.LIAISON_DEMO_MAX_VISITOR_ORGS = 100000
    DemoModeTestAccess.set(true)
    enableDemoDoorForTest()
    setDemoSeeder(async (req) => {
      const { orgId } = await ensureOrg({
        slug: req.orgSlug,
        name: req.orgName,
        locale: req.locale,
      })
      seedRequests.push({ orgId, req: JSON.parse(JSON.stringify(req)) })
      return { ok: true, orgId }
    })
  })

  afterAll(async () => {
    env.LIAISON_DEMO_MAX_VISITOR_ORGS = savedOrgCap
    DemoModeTestAccess.set(null)
    restoreDemoDoorEnv()
    DemoSeederTestAccess.reset()
    DemoVerificationTestAccess.reset()
    await releaseTestLock()
  })

  afterEach(async () => {
    await clearRedisPatterns(["ratelimit:*", "bruteforce:*", "demo:*"])
    invalidateDemoMarker()
    DemoVerificationTestAccess.reset()
    env.TURNSTILE_SECRET_KEY = TURNSTILE_TEST_SECRETS.pass
    // Verification caps count verified leads; keep each test's world its own.
    await sql`UPDATE kernel.demo_leads SET verified_at = NULL WHERE verified_at IS NOT NULL`
  })
}
