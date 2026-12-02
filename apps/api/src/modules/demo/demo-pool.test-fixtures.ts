// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The demo warm pool under test for demo-pool.test.ts and demo-pool-worlds.test.ts: the signup
// app, a stub seeder that measures how many seeds run at once, pool helpers, and the hooks that
// hold the test lock and put the pool and its settings back before each case.

import { afterAll, afterEach, beforeAll, beforeEach, expect } from "bun:test"
import type { DemoNeed } from "@liaison/shared"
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
import { DEMO_POOL_OWNER_NAME, DemoPoolTestAccess } from "~/modules/demo/demo-pool"
import { DemoSeedGateTestAccess } from "~/modules/demo/demo-seed-gate"
import { DemoSeederTestAccess, setDemoSeeder } from "~/modules/demo/demo-seeder"
import { DemoWorldsTestAccess } from "~/modules/demo/demo-worlds"
import { mountDemoRoutes, useDemoRateLimit } from "~/modules/demo/routes"
import { acquireTestLock, clearRedisPatterns, releaseTestLock } from "~/tests/route-test-setup"

export const demoApp = new Hono<AppEnv>()
demoApp.use("/api/*", apiBodyLimitMiddleware)
useDemoRateLimit(demoApp, redis)
demoApp.use("/api/*", apiRequestTimeoutMiddleware)
demoApp.onError(errorHandler)
mountDemoRoutes(demoApp)

export let peer = 0
export function nextPeer(): string {
  peer += 1
  return `203.0.113.${peer % 250}`
}

export function signup(
  body: { name: string; email: string; needs?: DemoNeed[] },
  socketPeer: string,
  acceptLanguage = "en",
) {
  return demoApp.request("/api/demo/orgs", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-bun-socket-ip": socketPeer,
      "Accept-Language": acceptLanguage,
    },
    body: JSON.stringify({ needs: ["support"], turnstileToken: passingTurnstileToken(), ...body }),
  })
}

export interface SignupBody {
  orgId: string
  orgSlug: string
  userId: string
  state: string
  expiresAt: string
  accessToken: string
}

export async function readSignup(response: Response): Promise<SignupBody> {
  return ((await response.json()) as { data: SignupBody }).data
}

// ── The stub seeder ─────────────────────────────────────────────────────────
//
// Stands in for seed/tiers/demo/seed-demo.ts. Records which orgs it seeded and,
// for POOL seeds (the owner carries the pool's placeholder name), how many ran
// at once, so "one at a time" is measured rather than assumed.

export const seededOrgIds = new Set<string>()
export const poolSeedOwners = new Map<string, string>()
export let poolSeedsInFlight = 0
export let maxPoolSeedsInFlight = 0
/** The world each pooled seed was asked for, in order. */
export const poolSeedWorlds: string[] = []
export let seedsInFlight = 0
/**
 * What a case sets on the stub seeder: how many pooled seeds it was asked for, a world whose pooled
 * seeds fail, whether every pooled seed fails, and a hold every seed waits on (a burst that cannot
 * drain on its own).
 */
export const stub: {
  poolSeedCalls: number
  failWorld: string | null
  failPoolSeeds: boolean
  seedHold: Promise<void> | null
} = { poolSeedCalls: 0, failWorld: null, failPoolSeeds: false, seedHold: null }
export let maxSeedsInFlight = 0

export async function orgIdForSlug(slug: string): Promise<string> {
  const [row] = await sql<
    { id: string }[]
  >`SELECT id FROM kernel.organizations WHERE slug = ${slug}`
  if (!row) throw new Error(`no org for slug ${slug}`)
  return row.id
}

export function installStubSeeder(): void {
  setDemoSeeder(async ({ orgSlug, owner, needs, worldId }) => {
    const orgId = await orgIdForSlug(orgSlug)
    const pooled = owner?.name === DEMO_POOL_OWNER_NAME
    if (pooled) {
      stub.poolSeedCalls++
      poolSeedWorlds.push(worldId ?? "products")
      poolSeedsInFlight++
      maxPoolSeedsInFlight = Math.max(maxPoolSeedsInFlight, poolSeedsInFlight)
      // Every need: the pool seeds the Everything world.
      expect(needs?.length).toBe(7)
    }
    seedsInFlight++
    maxSeedsInFlight = Math.max(maxSeedsInFlight, seedsInFlight)
    try {
      await new Promise((r) => setTimeout(r, 40))
      if (stub.seedHold) await stub.seedHold
      if (pooled && stub.failPoolSeeds) return { ok: false, orgId, detail: "stub failure" }
      if (pooled && stub.failWorld !== null && (worldId ?? "products") === stub.failWorld) {
        return { ok: false, orgId, detail: "stub world failure" }
      }
      if (pooled && owner) {
        // What the real seed does to the owner's agent: rows that name it.
        await sql`
          INSERT INTO kernel.agent_memory (org_id, user_id, type, name, description, content, owner_agent_id, required_scopes)
          SELECT a.org_id, a.owner_user_id, 'user', 'pool-stub', 'stub', 'remembered', a.id, '{}'
          FROM kernel.agents a JOIN kernel.users u ON u.id = a.owner_user_id
          WHERE a.org_id = ${orgId} AND a.kind = 'personal' AND u.email = ${owner.email}`
      }
      seededOrgIds.add(orgId)
      if (pooled && owner) poolSeedOwners.set(orgId, owner.email)
      return { ok: true, orgId }
    } finally {
      seedsInFlight--
      if (pooled) poolSeedsInFlight--
    }
  })
}

export const fitCalls: Array<{ orgId: string; needs: readonly DemoNeed[]; ownerUserId?: string }> =
  []
export let kicks = 0

/** Take every pooled org out of the pool, so each test starts from an empty one. */
export async function drainPool(): Promise<void> {
  await sql`
    UPDATE kernel.organizations
    SET settings = jsonb_set(settings #- '{demo,pool}', '{demo,expiresAt}', '"2000-01-01T00:00:00.000Z"')
    WHERE settings->'demo'->>'pool' IS NOT NULL`
  invalidateDemoMarker()
}

export async function markerOf(orgId: string): Promise<Record<string, unknown>> {
  const [row] = await sql<{ demo: Record<string, unknown> }[]>`
    SELECT settings->'demo' AS demo FROM kernel.organizations WHERE id = ${orgId}`
  return row?.demo ?? {}
}

export const savedPoolSize = env.LIAISON_DEMO_POOL_SIZE
export const savedWorlds = env.LIAISON_DEMO_WORLDS
export const savedPoolSizes = env.LIAISON_DEMO_POOL_SIZES
export const savedMaxAge = env.LIAISON_DEMO_POOL_MAX_AGE_HOURS
export const savedSeedConcurrency = env.LIAISON_DEMO_SEED_CONCURRENCY
export const savedVersion = env.LIAISON_VERSION

/** Pooled orgs' ids and builds, oldest first. */
export async function pooledBuilds(): Promise<
  Array<{ id: string; build: string | null; pool: string }>
> {
  return [
    ...(await sql<{ id: string; build: string | null; pool: string }[]>`
      SELECT id, settings->'demo'->>'build' AS build, settings->'demo'->>'pool' AS pool
      FROM kernel.organizations WHERE settings->'demo'->>'pool' IS NOT NULL
      ORDER BY created_at ASC`),
  ]
}

/**
 * Make pooled orgs look seeded before this process started (an hour ago),
 * still well inside the pool's maximum age.
 */
export async function backdatePool(): Promise<void> {
  const before = JSON.stringify(new Date(Date.now() - 3600_000).toISOString())
  await sql`
    UPDATE kernel.organizations
    SET settings = jsonb_set(settings, '{demo,createdAt}', ${before}::jsonb)
    WHERE settings->'demo'->>'pool' IS NOT NULL`
  invalidateDemoMarker()
}

/**
 * Run `fn` with every seed held until `n` pooled seeds are in flight at once
 * (or 10 s pass), then let them go: proves the refill keeps `n` going together
 * however fast the shells are created.
 */
export async function withSeedsHeldUntil<T>(n: number, fn: () => Promise<T>): Promise<T> {
  let release = () => {}
  stub.seedHold = new Promise<void>((r) => {
    release = r
  })
  const running = fn()
  for (let i = 0; i < 400 && poolSeedsInFlight < n; i++) {
    await new Promise((r) => setTimeout(r, 25))
  }
  // Give a would-be extra seed the time to start before letting them go.
  await new Promise((r) => setTimeout(r, 100))
  stub.seedHold = null
  release()
  return running
}

/** Hold the test lock and the stub seeder for the file, and start each case from an empty pool. */
export function useDemoPool(): void {
  beforeAll(async () => {
    await acquireTestLock()
    DemoModeTestAccess.set(true)
    enableDemoDoorForTest()
    installStubSeeder()
    DemoSeedGateTestAccess.setPollMs(10)
  })

  afterAll(async () => {
    await drainPool()
    env.LIAISON_DEMO_POOL_SIZE = savedPoolSize
    env.LIAISON_DEMO_WORLDS = savedWorlds
    env.LIAISON_DEMO_POOL_SIZES = savedPoolSizes
    env.LIAISON_DEMO_POOL_MAX_AGE_HOURS = savedMaxAge
    DemoWorldsTestAccess.setSeedable(null)
    env.LIAISON_DEMO_SEED_CONCURRENCY = savedSeedConcurrency
    env.LIAISON_VERSION = savedVersion
    DemoPoolTestAccess.setWorld(null)
    DemoSeedGateTestAccess.setPollMs(250)
    DemoPoolTestAccess.setKick(null)
    DemoModeTestAccess.set(null)
    restoreDemoDoorEnv()
    DemoSeederTestAccess.reset()
    await releaseTestLock()
  })

  beforeEach(async () => {
    await drainPool()
    await clearRedisPatterns(["ratelimit:*", "bruteforce:*", "demo:*"])
    env.LIAISON_DEMO_POOL_SIZE = 3
    env.LIAISON_DEMO_WORLDS = "products"
    env.LIAISON_DEMO_POOL_SIZES = ""
    env.LIAISON_DEMO_POOL_MAX_AGE_HOURS = 12
    DemoWorldsTestAccess.setSeedable(null)
    env.LIAISON_VERSION = "dev"
    DemoPoolTestAccess.setWorld(null)
    stub.failPoolSeeds = false
    env.LIAISON_DEMO_SEED_CONCURRENCY = 2
    stub.seedHold = null
    maxSeedsInFlight = 0
    stub.poolSeedCalls = 0
    poolSeedWorlds.length = 0
    stub.failWorld = null
    maxPoolSeedsInFlight = 0
    fitCalls.length = 0
    kicks = 0
    DemoPoolTestAccess.setKick(async () => {
      kicks++
    })
    DemoSeederTestAccess.setFitPooledWorld(async (orgId, needs, _worldId, ownerUserId) => {
      fitCalls.push({ orgId, needs, ownerUserId })
      return { appsOff: [], supportRoutineOff: false }
    })
  })

  afterEach(async () => {
    invalidateDemoMarker()
  })
}
