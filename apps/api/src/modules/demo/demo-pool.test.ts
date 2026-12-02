// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The demo WARM POOL (demo-pool.ts), against the real database and Redis and
// through the real signup route: it fills one seed at a time, a signup claims
// an already seeded workspace and becomes its owner, concurrent signups never
// share one, a claim kicks a refill, the reaper leaves pooled orgs alone, and
// a pool of size 0 is the signup exactly as it was.
//
// This file: filling, claiming, refilling, leases and waiting visitors.
// The stub seeder, the signup helpers and the hooks are demo-pool.test-fixtures.ts; the cases
// are split over two files so no one file holds a unit shard for minutes.

import { describe, expect, it } from "bun:test"
import { app } from "~/app"
import { sql } from "~/db"
import { env } from "~/lib/env"
import {
  forgetLoadOrgFlag,
  HARNESS_HEADER_NONCE,
  HARNESS_HEADER_SIGNATURE,
  HARNESS_HEADER_TIMESTAMP,
  isLoadOrg,
  LoadHarnessTestAccess,
  signHarnessRequest,
} from "~/lib/load-harness"
import { redis } from "~/lib/redis"
import { countVisitorOrgs, listExpiredDemoOrgs } from "~/modules/demo/demo-expiry"
import { invalidateDemoMarker } from "~/modules/demo/demo-org"
import {
  DemoPoolTestAccess,
  demoPoolBuildId,
  demoPoolDepth,
  demoPoolWorld,
  pooledMarker,
  refillDemoPool,
} from "~/modules/demo/demo-pool"
import {
  demoApp,
  fitCalls,
  kicks,
  markerOf,
  maxPoolSeedsInFlight,
  maxSeedsInFlight,
  nextPeer,
  poolSeedOwners,
  poolSeedsInFlight,
  readSignup,
  seededOrgIds,
  seedsInFlight,
  signup,
  stub,
  useDemoPool,
  withSeedsHeldUntil,
} from "~/modules/demo/demo-pool.test-fixtures"
import { purgeDemoOrg } from "~/modules/demo/demo-reset"
import {
  DemoSeedGateTestAccess,
  releaseSeedSlot,
  tryAcquireRefillSeedSlot,
} from "~/modules/demo/demo-seed-gate"
import { DEMO_INTERNAL_LOGIN_DOMAIN } from "~/modules/demo/routes"
import { markDemoOrgForTest } from "~/tests/helpers/demo-org"

describe("demo warm pool", () => {
  useDemoPool()

  it("fills the pool to its size, one seed at a time, and a second run finds the lock", async () => {
    // Three runs at once, as three API processes (or a burst of kicks) would.
    const outcomes = await Promise.all([refillDemoPool(), refillDemoPool(), refillDemoPool()])
    const ran = outcomes.filter((o) => !o.skipped)
    expect(ran).toHaveLength(1)
    expect(outcomes.filter((o) => o.skipped === "locked")).toHaveLength(2)
    expect(ran[0]?.seeded).toBe(3)
    expect(stub.poolSeedCalls).toBe(3)
    expect(maxPoolSeedsInFlight).toBe(1)
    expect(await demoPoolDepth()).toMatchObject({ ready: 3, seeding: 0 })

    // A full pool seeds nothing more.
    const again = await refillDemoPool()
    expect(again.seeded).toBe(0)
    expect(stub.poolSeedCalls).toBe(3)

    // A pooled org is a visitor org with no clock and no owner yet: no lead.
    const pooled = await sql<{ id: string; demo: Record<string, unknown> }[]>`
      SELECT id, settings->'demo' AS demo FROM kernel.organizations
      WHERE settings->'demo'->>'pool' = 'ready'`
    expect(pooled).toHaveLength(3)
    for (const row of pooled) {
      expect(row.demo.variant).toBe("visitor")
      expect(row.demo.expiresAt).toBeNull()
      const [leads] = await sql<{ n: string }[]>`
        SELECT count(*) AS n FROM kernel.demo_leads WHERE demo_org_id = ${row.id}`
      expect(Number(leads?.n)).toBe(0)
    }
  })

  it("seeds in parallel up to every gate slot but one, never past the size", async () => {
    env.LIAISON_DEMO_SEED_CONCURRENCY = 4
    env.LIAISON_DEMO_POOL_SIZE = 5
    const outcome = await withSeedsHeldUntil(3, refillDemoPool)
    expect(outcome.seeded).toBe(5)
    expect(outcome.failed).toBe(0)
    expect(stub.poolSeedCalls).toBe(5)
    // Three at once: the fourth slot stays free for a visitor on an empty pool.
    expect(maxPoolSeedsInFlight).toBe(3)
    expect(await demoPoolDepth()).toMatchObject({ ready: 5, seeding: 0 })
    // Every slot of the gate is back.
    const leases = []
    for (let i = 0; i < 4; i++) leases.push(await tryAcquireRefillSeedSlot())
    expect(leases.every((l) => l !== null)).toBe(true)
    for (const l of leases) if (l) await releaseSeedSlot(l)
  })

  it("a process that is shutting down starts no new seed and lets its running seeds finish", async () => {
    env.LIAISON_DEMO_SEED_CONCURRENCY = 4
    env.LIAISON_DEMO_POOL_SIZE = 5
    try {
      // Already shutting down: no seed at all, and the refill lock is free after.
      DemoPoolTestAccess.setShuttingDown(() => true)
      const idle = await refillDemoPool()
      expect(idle.seeded).toBe(0)
      expect(stub.poolSeedCalls).toBe(0)
      expect(await redis.get(DemoPoolTestAccess.keys.REFILL_LOCK_KEY)).toBeNull()

      // Shutdown begins while three seeds run: they finish, nothing new starts.
      let down = false
      DemoPoolTestAccess.setShuttingDown(() => down)
      const outcome = await withSeedsHeldUntil(3, async () => {
        const run = refillDemoPool()
        for (let i = 0; i < 400 && poolSeedsInFlight < 3; i++) {
          await new Promise((r) => setTimeout(r, 10))
        }
        down = true
        return run
      })
      expect(outcome.seeded).toBe(3)
      expect(stub.poolSeedCalls).toBe(3)
      expect(await demoPoolDepth()).toMatchObject({ ready: 3, seeding: 0 })
      expect(await redis.get(DemoPoolTestAccess.keys.REFILL_LOCK_KEY)).toBeNull()
    } finally {
      DemoPoolTestAccess.setShuttingDown(null)
    }
  })

  it("a failed seed among parallel ones starts no further seed and backs off once", async () => {
    env.LIAISON_DEMO_SEED_CONCURRENCY = 4
    env.LIAISON_DEMO_POOL_SIZE = 5
    stub.failPoolSeeds = true
    const outcome = await withSeedsHeldUntil(3, refillDemoPool)
    // The first three were already running together when the first failed.
    expect(stub.poolSeedCalls).toBe(3)
    expect(outcome.failed).toBe(3)
    expect(outcome.seeded).toBe(0)
    expect(await demoPoolDepth()).toMatchObject({ ready: 0, seeding: 0 })
    const backoff = JSON.parse(
      (await redis.get(DemoPoolTestAccess.keys.backoffKey("products"))) ?? "{}",
    )
    expect(backoff.failures).toBe(1)
    expect((await refillDemoPool()).skipped).toBe("backoff")
  })

  it("a signup claims an already seeded workspace, as its owner, with the lead and the expiry", async () => {
    await refillDemoPool()
    const before = Date.now()
    const response = await signup(
      { name: "Ada Lovelace", email: "Ada@Example.com", needs: ["support", "sales"] },
      nextPeer(),
      "fr-FR,fr;q=0.9",
    )
    expect(response.status).toBe(201)
    const data = await readSignup(response)

    // Already seeded: the visitor never waits on a seed.
    expect(data.state).toBe("ready")
    expect(seededOrgIds.has(data.orgId)).toBe(true)

    // The owner is the account the seed attached the world to, now the visitor's.
    const [owner] = await sql<{ email: string; name: string; role: string }[]>`
      SELECT u.email, u.name, r.name AS role FROM kernel.users u
      JOIN kernel.user_roles ur ON ur.user_id = u.id
      JOIN kernel.roles r ON r.id = ur.role_id
      WHERE u.id = ${data.userId}`
    expect(owner?.email).toBe(poolSeedOwners.get(data.orgId) ?? "missing")
    expect(owner?.email.endsWith(`@${DEMO_INTERNAL_LOGIN_DOMAIN}`)).toBe(true)
    expect(owner?.name).toBe("Ada Lovelace")
    expect(owner?.role).toBe("admin")

    // Its marker is the visitor's: no pool, the needs, an expiry from NOW.
    const marker = await markerOf(data.orgId)
    expect(marker.pool).toBeUndefined()
    expect(marker.variant).toBe("visitor")
    expect(marker.needs).toEqual(["support", "sales"])
    expect(marker.expiresAt).toBe(data.expiresAt)
    const ttlMs = env.LIAISON_DEMO_VISITOR_TTL_HOURS * 3600_000
    expect(Date.parse(data.expiresAt)).toBeGreaterThanOrEqual(before + ttlMs - 1000)
    expect(Date.parse(data.expiresAt)).toBeLessThanOrEqual(Date.now() + ttlMs + 1000)

    // The visitor's OWN agent, under the handle their name gives it, exactly
    // as at signup, and what the seed attached to the placeholder's agent is
    // now attached to it. The placeholder's agent is gone.
    const personal = await sql<{ id: string; handle: string }[]>`
      SELECT id, handle FROM kernel.agents
      WHERE org_id = ${data.orgId} AND kind = 'personal' AND owner_user_id = ${data.userId}`
    expect(personal.map((a) => a.handle)).toEqual(["@adas-agent"])
    const memory = await sql<{ owner_agent_id: string }[]>`
      SELECT owner_agent_id FROM kernel.agent_memory WHERE org_id = ${data.orgId} AND name = 'pool-stub'`
    expect(memory.map((m) => m.owner_agent_id)).toEqual([personal[0]?.id ?? "missing"])
    const placeholders = await sql<{ n: string }[]>`
      SELECT count(*) AS n FROM kernel.agents WHERE org_id = ${data.orgId} AND handle LIKE '@unclaimed%'`
    expect(Number(placeholders[0]?.n)).toBe(0)

    // The visitor's language, and the world fitted to their picks, the owner's attention with it.
    const [org] = await sql<{ locale: string }[]>`
      SELECT default_locale AS locale FROM kernel.organizations WHERE id = ${data.orgId}`
    expect(org?.locale).toBe("fr")
    expect(fitCalls).toEqual([
      { orgId: data.orgId, needs: ["support", "sales"], ownerUserId: data.userId },
    ])

    // The lead, as typed.
    const leads = await sql<{ email: string; name: string }[]>`
      SELECT email, name FROM kernel.demo_leads WHERE demo_org_id = ${data.orgId}`
    expect([...leads]).toEqual([{ email: "ada@example.com", name: "Ada Lovelace" }])

    // The session works on the real app, as the owner.
    const me = await app.request("/api/users/me", {
      headers: { Authorization: `Bearer ${data.accessToken}` },
    })
    expect(me.status).toBe(200)
    expect(((await me.json()) as { data: { id: string } }).data.id).toBe(data.userId)

    // One fewer in the pool, and a refill was asked for.
    expect(await demoPoolDepth()).toMatchObject({ ready: 2, seeding: 0 })
    expect(kicks).toBe(1)
  })

  // Spec A29: a signed load-harness start takes the pool exactly like a visitor
  // (so a stress run measures the pool's hit rate), and the claim makes it a
  // load org in the same statement that hands it over, before anything else
  // can read it.
  it("a signed load-harness start claims a pooled workspace, flagged a load org by the claim itself", async () => {
    const KEY = "p".repeat(48)
    LoadHarnessTestAccess.setKey(KEY)
    try {
      await refillDemoPool()
      const raw = JSON.stringify({
        name: "Load",
        email: `load-${crypto.randomUUID().slice(0, 8)}@load.invalid`,
        needs: ["support"],
        turnstileToken: "-",
      })
      const timestamp = Date.now()
      const nonce = `n${crypto.randomUUID().replaceAll("-", "")}`
      const response = await demoApp.request("/api/demo/orgs", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-bun-socket-ip": nextPeer(),
          [HARNESS_HEADER_TIMESTAMP]: String(timestamp),
          [HARNESS_HEADER_NONCE]: nonce,
          [HARNESS_HEADER_SIGNATURE]: signHarnessRequest(
            { method: "POST", path: "/api/demo/orgs", timestamp, nonce, body: raw },
            KEY,
          ),
        },
        body: raw,
      })
      expect(response.status).toBe(201)
      const data = await readSignup(response)
      expect(data.state).toBe("ready")
      expect(seededOrgIds.has(data.orgId)).toBe(true)
      expect(await demoPoolDepth()).toMatchObject({ ready: 2, seeding: 0 })
      // The flag is on the row (not only in this process's cache), with the marker.
      const [row] = await sql<
        { settings: { loadHarness?: unknown; demo?: { synthetic?: unknown } } }[]
      >`
        SELECT settings FROM kernel.organizations WHERE id = ${data.orgId}`
      expect(row?.settings.loadHarness).toBe(true)
      expect(row?.settings.demo?.synthetic).toBe(true)
      forgetLoadOrgFlag(data.orgId)
      expect(await isLoadOrg(data.orgId)).toBe(true)
      // It counts as synthetic, never as a visitor.
      const { synthetic } = await countVisitorOrgs()
      expect(synthetic).toBeGreaterThanOrEqual(1)
    } finally {
      LoadHarnessTestAccess.setKey(undefined)
    }
  })

  it("concurrent signups never share a workspace, and the overflow falls back to a fresh seed", async () => {
    await refillDemoPool()
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        signup({ name: `Visitor ${i}`, email: `visitor${i}@example.com` }, nextPeer()),
      ),
    )
    expect(responses.map((r) => r.status)).toEqual(Array(10).fill(201))
    const bodies = await Promise.all(responses.map(readSignup))
    const orgIds = bodies.map((b) => b.orgId)
    expect(new Set(orgIds).size).toBe(10)
    expect(new Set(bodies.map((b) => b.userId)).size).toBe(10)

    const claimed = bodies.filter((b) => b.state === "ready")
    const fresh = bodies.filter((b) => b.state === "provisioning")
    expect(claimed).toHaveLength(3)
    expect(fresh).toHaveLength(7)
    expect(await demoPoolDepth()).toMatchObject({ ready: 0, seeding: 0 })

    // Each claimed org went to exactly one visitor, who owns it.
    for (const b of claimed) {
      const [owner] = await sql<
        { name: string }[]
      >`SELECT name FROM kernel.users WHERE id = ${b.userId}`
      expect(owner?.name.startsWith("Visitor ")).toBe(true)
    }
    // The misses are counted for sizing the pool.
    expect(Number(await redis.get(DemoPoolTestAccess.keys.EMPTY_COUNT_KEY))).toBe(7)

    // Let the fallback seeds behind the responses finish before the next test.
    for (let i = 0; i < 100; i++) {
      if (fresh.every((b) => seededOrgIds.has(b.orgId))) break
      await new Promise((r) => setTimeout(r, 50))
    }
  })

  it("a claim triggers a refill that seeds exactly the replacement", async () => {
    await refillDemoPool()
    expect(stub.poolSeedCalls).toBe(3)
    const response = await signup({ name: "Grace Hopper", email: "grace@example.com" }, nextPeer())
    expect((await readSignup(response)).state).toBe("ready")
    expect(kicks).toBe(1)
    expect(await demoPoolDepth()).toMatchObject({ ready: 2, seeding: 0 })

    // What the kick runs on the job worker.
    const outcome = await refillDemoPool()
    expect(outcome.seeded).toBe(1)
    expect(stub.poolSeedCalls).toBe(4)
    expect(await demoPoolDepth()).toMatchObject({ ready: 3, seeding: 0 })
  })

  it("the reaper and the signup cap never count or take a pooled workspace", async () => {
    await refillDemoPool()
    const pooled = await sql<{ id: string }[]>`
      SELECT id FROM kernel.organizations WHERE settings->'demo'->>'pool' = 'ready'`
    expect(pooled).toHaveLength(3)
    const ids = new Set(pooled.map((r) => r.id))

    // Even with a past expiry written onto one, pooled orgs are skipped.
    const first = pooled[0]?.id ?? ""
    await sql`
      UPDATE kernel.organizations
      SET settings = jsonb_set(settings, '{demo,expiresAt}', '"2001-01-01T00:00:00.000Z"')
      WHERE id = ${first}`
    invalidateDemoMarker()
    const farFuture = new Date(Date.now() + 10 * 365 * 24 * 3600_000)
    const expired = await listExpiredDemoOrgs(farFuture, 100_000)
    expect(expired.filter((o) => ids.has(o.orgId))).toEqual([])
    expect(await purgeDemoOrg(first, farFuture)).toEqual({ purged: false, refusal: "pooled" })

    // Real visitors and the load harness's synthetic workspaces are counted apart.
    const { total, synthetic } = await countVisitorOrgs()
    const [visitors] = await sql<{ n: string; synthetic: string }[]>`
      SELECT count(*) FILTER (WHERE settings->'demo'->>'synthetic' IS DISTINCT FROM 'true') AS n,
             count(*) FILTER (WHERE settings->'demo'->>'synthetic' = 'true') AS synthetic
      FROM kernel.organizations
      WHERE settings->'demo'->>'variant' = 'visitor' AND settings->'demo'->'pool' IS NULL`
    expect(total).toBe(Number(visitors?.n))
    expect(synthetic).toBe(Number(visitors?.synthetic))
  })

  it("a failed pool seed backs off, says so, and its org is handed to the reaper", async () => {
    stub.failPoolSeeds = true
    const outcome = await refillDemoPool()
    expect(outcome.failed).toBe(1)
    expect(outcome.seeded).toBe(0)
    expect(stub.poolSeedCalls).toBe(1)
    expect(await demoPoolDepth()).toMatchObject({ ready: 0, seeding: 0 })

    const status = JSON.parse((await redis.get(DemoPoolTestAccess.keys.STATUS_KEY)) ?? "{}")
    expect(status.lastError).toBe("stub failure")

    // Backing off: the next tick seeds nothing.
    expect((await refillDemoPool()).skipped).toBe("backoff")
    expect(stub.poolSeedCalls).toBe(1)

    // The broken org is an ordinary expired visitor org now, the reaper's.
    const expired = await listExpiredDemoOrgs()
    const [broken] = await sql<{ id: string }[]>`
      SELECT id FROM kernel.organizations
      WHERE settings->'demo'->>'variant' = 'visitor' AND settings->'demo'->'pool' IS NULL
      ORDER BY created_at DESC LIMIT 1`
    expect(expired.some((o) => o.orgId === broken?.id)).toBe(true)

    // The backoff lapses and the next run seeds again.
    stub.failPoolSeeds = false
    const later = await refillDemoPool(() => Date.now() + 60 * 60_000)
    expect(later.seeded).toBe(3)
  })

  it("an empty pool queues a burst: at most LIAISON_DEMO_SEED_CONCURRENCY seeds at once, every visitor seeded", async () => {
    // The pool is on but empty, and the refill never runs here. Every seed
    // is held until the whole burst has arrived.
    let release = () => {}
    stub.seedHold = new Promise<void>((r) => {
      release = r
    })
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        signup({ name: `Burst ${i}`, email: `burst${i}@example.com` }, nextPeer()),
      ),
    )
    const bodies = await Promise.all(responses.map(readSignup))
    expect(bodies.map((b) => b.state)).toEqual(Array(10).fill("provisioning"))

    // Two seed, eight wait in line, in "provisioning".
    const queue = DemoSeedGateTestAccess.keys.QUEUE_KEY
    for (let i = 0; i < 400 && (await redis.llen(queue)) < 8; i++) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(await redis.llen(queue)).toBe(8)
    expect(seedsInFlight).toBe(2)

    // While visitors wait, the refill does not take a slot from them.
    const refill = await refillDemoPool()
    expect(refill.skipped).toBe("busy")
    expect(stub.poolSeedCalls).toBe(0)

    stub.seedHold = null
    release()
    for (let i = 0; i < 800; i++) {
      if (bodies.every((b) => seededOrgIds.has(b.orgId))) break
      await new Promise((r) => setTimeout(r, 25))
    }
    expect(bodies.filter((b) => !seededOrgIds.has(b.orgId))).toEqual([])
    expect(maxSeedsInFlight).toBe(2)
    expect(await redis.llen(DemoSeedGateTestAccess.keys.QUEUE_KEY)).toBe(0)

    // Every visitor's workspace reaches "ready".
    for (const b of bodies) {
      let state = "provisioning"
      for (let i = 0; i < 100 && state === "provisioning"; i++) {
        const res = await demoApp.request(`/api/demo/orgs/${b.orgId}/status`, {
          headers: { "x-bun-socket-ip": nextPeer() },
        })
        state = ((await res.json()) as { data: { state: string } }).data.state
        if (state === "provisioning") await new Promise((r) => setTimeout(r, 20))
      }
      expect(state).toBe("ready")
    }
  }, 60_000)

  it("a killed holder's seed slot frees within one short lease, while a live holder keeps it", async () => {
    // Production lease: well under a seed's deadline (a deploy's dead slots
    // used to stay taken for the whole of it).
    const held = await tryAcquireRefillSeedSlot()
    expect(held).not.toBeNull()
    if (!held) return
    const ttl = await redis.pttl(held.key)
    expect(ttl).toBeGreaterThan(0)
    expect(ttl).toBeLessThanOrEqual(30_000)
    await releaseSeedSlot(held)

    DemoSeedGateTestAccess.setSlotLeaseMs(300)
    try {
      const live = await tryAcquireRefillSeedSlot()
      const dead = await tryAcquireRefillSeedSlot()
      expect(live).not.toBeNull()
      expect(dead).not.toBeNull()
      if (!live || !dead) return
      DemoSeedGateTestAccess.abandon(dead)
      await new Promise((r) => setTimeout(r, 900))
      // The live holder renewed past three lease TTLs; the dead one lapsed.
      expect(await redis.get(live.key)).toBe(live.token)
      expect(await redis.get(dead.key)).toBeNull()
      await releaseSeedSlot(live)
      expect(await redis.get(live.key)).toBeNull()
    } finally {
      DemoSeedGateTestAccess.setSlotLeaseMs(30_000)
    }
  })

  it("the refill lock is a short lease its live run renews, so a killed run frees it quickly", async () => {
    const lockKey = DemoPoolTestAccess.keys.REFILL_LOCK_KEY
    const held = async (): Promise<{ run: Promise<unknown>; release: () => void }> => {
      let release = () => {}
      stub.seedHold = new Promise<void>((r) => {
        release = r
      })
      const run = refillDemoPool()
      for (let i = 0; i < 200 && !(await redis.exists(lockKey)); i++) {
        await new Promise((r) => setTimeout(r, 10))
      }
      return { run, release }
    }
    // Production lease: a run killed with its process frees the lock within
    // 30 s (it used to hold for a seed's whole deadline, ~16 min).
    const first = await held()
    const prodTtl = await redis.pttl(lockKey)
    expect(prodTtl).toBeGreaterThan(0)
    expect(prodTtl).toBeLessThanOrEqual(30_000)
    stub.seedHold = null
    first.release()
    await first.run
    await redis.del(lockKey)
    // Room for more pooled seeds (beforeEach puts the size back).
    env.LIAISON_DEMO_POOL_SIZE = 6

    DemoPoolTestAccess.setRefillLockTtlMs(300)
    let release = () => {}
    try {
      const second = await held()
      release = second.release
      const run = second.run
      const ttl = await redis.pttl(lockKey)
      expect(ttl).toBeGreaterThan(0)
      expect(ttl).toBeLessThanOrEqual(300)
      // Past three leases, the live run still holds it.
      await new Promise((r) => setTimeout(r, 900))
      expect(await redis.exists(lockKey)).toBe(1)
      stub.seedHold = null
      release()
      await run
      expect(await redis.exists(lockKey)).toBe(0)
    } finally {
      stub.seedHold = null
      release()
      DemoPoolTestAccess.setRefillLockTtlMs(30_000)
    }
  })

  it("a killed refill run's half seeded shells stop counting at the next run, not after a seed's deadline", async () => {
    // A worker killed mid refill (out of memory, a deploy) a minute ago left
    // two shells in `seeding`, marked with its run; one older shell carries no
    // run at all (written before markers had one) and keeps the old rule.
    const shell = async (run: string | null): Promise<string> => {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO kernel.organizations (id, name, slug)
        VALUES (gen_random_uuid(), 'Half seeded', ${`half-seeded-${crypto.randomUUID().slice(0, 8)}`})
        RETURNING id`
      const orgId = row?.id as string
      await markDemoOrgForTest(
        orgId,
        pooledMarker(
          "seeding",
          new Date(Date.now() - 60_000),
          demoPoolBuildId(),
          demoPoolWorld("products"),
          run,
          "products",
        ),
      )
      return orgId
    }
    const dead = [await shell("killed-run"), await shell("killed-run")]
    const legacy = await shell(null)
    invalidateDemoMarker()
    expect(await demoPoolDepth()).toMatchObject({ ready: 0, seeding: 3 })

    const outcome = await refillDemoPool()
    // The dead run's shells went to the reaper and the pool refilled around
    // them; the legacy one still counts until its deadline.
    expect(outcome.seeded).toBe(2)
    expect(await demoPoolDepth()).toMatchObject({ ready: 2, seeding: 1 })
    for (const orgId of dead) {
      const marker = await markerOf(orgId)
      expect(marker.pool).toBeUndefined()
      expect(Date.parse(String(marker.expiresAt))).toBeLessThan(Date.now())
    }
    expect((await markerOf(legacy)).pool).toBe("seeding")
  })

  it("a waiting visitor goes before the refill even when a slot is free", async () => {
    const { QUEUE_KEY: queue, WAITER_PREFIX } = DemoSeedGateTestAccess.keys
    await redis.set(`${WAITER_PREFIX}someone-waiting`, "1", "PX", 15_000)
    await redis.rpush(queue, "someone-waiting")
    try {
      expect(await tryAcquireRefillSeedSlot()).toBeNull()
      expect((await refillDemoPool()).skipped).toBe("busy")
      expect(stub.poolSeedCalls).toBe(0)
    } finally {
      await redis.del(queue, `${WAITER_PREFIX}someone-waiting`)
    }
    const lease = await tryAcquireRefillSeedSlot()
    expect(lease).not.toBeNull()
    if (lease) await releaseSeedSlot(lease)
  })

  it("while visitors wait, the refill keeps a third of the slots and the visitors get the rest", async () => {
    env.LIAISON_DEMO_SEED_CONCURRENCY = 6
    env.LIAISON_DEMO_POOL_SIZE = 5
    const { QUEUE_KEY: queue, WAITER_PREFIX } = DemoSeedGateTestAccess.keys
    await redis.set(`${WAITER_PREFIX}someone-waiting`, "1", "PX", 15_000)
    await redis.rpush(queue, "someone-waiting")
    try {
      // The gate: two refill leases while someone waits, then no more.
      const held = [await tryAcquireRefillSeedSlot(), await tryAcquireRefillSeedSlot()]
      expect(held.every((l) => l !== null)).toBe(true)
      expect(await tryAcquireRefillSeedSlot()).toBeNull()
      for (const l of held) if (l) await releaseSeedSlot(l)

      // A refill run under a waiting visitor seeds the whole pool, two at once,
      // instead of standing aside until the queue is empty.
      const outcome = await withSeedsHeldUntil(2, refillDemoPool)
      expect(outcome.skipped).toBeUndefined()
      expect(outcome.seeded).toBe(5)
      expect(maxPoolSeedsInFlight).toBe(2)
    } finally {
      await redis.del(queue, `${WAITER_PREFIX}someone-waiting`)
    }
    // Nobody waiting: the refill runs at its full parallelism again.
    const leases = []
    for (let i = 0; i < 5; i++) leases.push(await tryAcquireRefillSeedSlot())
    expect(leases.every((l) => l !== null)).toBe(true)
    for (const l of leases) if (l) await releaseSeedSlot(l)
  })

  it("dead waiters left by killed processes never keep the refill out: the pool refills", async () => {
    // A deploy killed every waiting process: their tickets stay in the list,
    // their heartbeats lapse, and no live waiter is left to prune them.
    const { QUEUE_KEY: queue, WAITER_PREFIX } = DemoSeedGateTestAccess.keys
    await redis.rpush(queue, ...Array.from({ length: 300 }, (_, i) => `dead-${i}`))
    try {
      const lease = await tryAcquireRefillSeedSlot()
      expect(lease).not.toBeNull()
      if (lease) await releaseSeedSlot(lease)
      expect(await redis.llen(queue)).toBe(0)
      const run = await refillDemoPool()
      expect(run.skipped).toBeUndefined()
      expect(stub.poolSeedCalls).toBeGreaterThan(0)

      // A live waiter behind dead ones still goes first, and stays queued.
      await redis.rpush(queue, "dead-a", "dead-b", "live-one")
      await redis.set(`${WAITER_PREFIX}live-one`, "1", "PX", 15_000)
      expect(await tryAcquireRefillSeedSlot()).toBeNull()
      expect(await redis.lrange(queue, 0, -1)).toEqual(["live-one"])
    } finally {
      await redis.del(queue, `${WAITER_PREFIX}live-one`)
    }
  })
})
