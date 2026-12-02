// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The demo WARM POOL (demo-pool.ts), against the real database and Redis and
// through the real signup route: it fills one seed at a time, a signup claims
// an already seeded workspace and becomes its owner, concurrent signups never
// share one, a claim kicks a refill, the reaper leaves pooled orgs alone, and
// a pool of size 0 is the signup exactly as it was.
//
// This file: builds and their world fingerprints, worlds and their pool sizes, and pooled orgs
// that grew too old.
// The stub seeder, the signup helpers and the hooks are demo-pool.test-fixtures.ts; the cases
// are split over two files so no one file holds a unit shard for minutes.

import { describe, expect, it } from "bun:test"
import { sql } from "~/db"
import { env } from "~/lib/env"
import { redis } from "~/lib/redis"
import { listExpiredDemoOrgs } from "~/modules/demo/demo-expiry"
import { invalidateDemoMarker } from "~/modules/demo/demo-org"
import {
  claimPooledOrg,
  DemoPoolTestAccess,
  demoPoolDepth,
  demoPoolTargets,
  demoPoolWorld,
  readDemoPoolStatus,
  refillDemoPool,
} from "~/modules/demo/demo-pool"
import {
  backdatePool,
  fitCalls,
  kicks,
  markerOf,
  nextPeer,
  pooledBuilds,
  poolSeedWorlds,
  readSignup,
  seededOrgIds,
  signup,
  stub,
  useDemoPool,
} from "~/modules/demo/demo-pool.test-fixtures"
import { DemoWorldsTestAccess } from "~/modules/demo/demo-worlds"

describe("demo warm pool", () => {
  useDemoPool()

  it("the running build's world fingerprint is computed from inputs that all exist", () => {
    // A missing input (a renamed fixture folder) would silently drop the
    // fingerprint and with it every deploy's kept pool.
    expect(demoPoolWorld("products")).toMatch(/^[0-9a-f]{32}$/)
  })

  it("a deploy that leaves the seeded world unchanged keeps the older build's ready workspaces claimable", async () => {
    env.LIAISON_VERSION = "build-old"
    await refillDemoPool()
    const old = await pooledBuilds()
    expect(old.map((r) => r.build)).toEqual(["build-old", "build-old", "build-old"])
    await backdatePool()

    // A deploy whose schema and seed fixtures are the old build's: the old
    // worlds are exactly what this build would seed, so they stay its pool.
    env.LIAISON_VERSION = "build-new"
    expect(await demoPoolDepth()).toMatchObject({ ready: 3, seeding: 0 })
    const outcome = await refillDemoPool()
    expect(outcome.seeded).toBe(0)
    expect((await pooledBuilds()).map((r) => r.id)).toEqual(old.map((r) => r.id))
    const expired = await listExpiredDemoOrgs()
    expect(old.some((r) => expired.some((o) => o.orgId === r.id))).toBe(false)

    const response = await signup({ name: "Ada Lovelace", email: "ada@example.com" }, nextPeer())
    const data = await readSignup(response)
    expect(data.state).toBe("ready")
    expect(data.orgId).toBe(old[0]?.id ?? "missing")
  })

  it("an older build's ready workspace with no world fingerprint is retired, as before", async () => {
    env.LIAISON_VERSION = "build-old"
    env.LIAISON_DEMO_POOL_SIZE = 1
    await refillDemoPool()
    const [row] = await pooledBuilds()
    // A marker written before pooled orgs carried their world.
    await sql`
      UPDATE kernel.organizations SET settings = settings #- '{demo,world}'
      WHERE id = ${row?.id ?? ""}`
    invalidateDemoMarker()
    await backdatePool()

    env.LIAISON_VERSION = "build-new"
    expect(await demoPoolDepth()).toMatchObject({ ready: 0, seeding: 0 })
    expect((await refillDemoPool()).seeded).toBe(1)
    expect((await markerOf(row?.id ?? "")).pool).toBeUndefined()
  })

  it("an older build's ready workspaces are of another world are never claimed, and the refill retires them to the reaper", async () => {
    DemoPoolTestAccess.setWorld("world-old")
    env.LIAISON_VERSION = "build-old"
    await refillDemoPool()
    const old = await pooledBuilds()
    expect(old.map((r) => r.build)).toEqual(["build-old", "build-old", "build-old"])
    await backdatePool()

    // A deploy that changes the seeded world: the old worlds are not its pool.
    DemoPoolTestAccess.setWorld("world-new")
    env.LIAISON_VERSION = "build-new"
    expect(await demoPoolDepth()).toMatchObject({ ready: 0, seeding: 0 })
    const miss = await signup({ name: "Early Bird", email: "early@example.com" }, nextPeer())
    expect(miss.status).toBe(201)
    const missed = await readSignup(miss)
    expect(missed.state).toBe("provisioning")
    expect(old.some((r) => r.id === missed.orgId)).toBe(false)

    // The refill hands every old one to the reaper and seeds the new build's.
    const outcome = await refillDemoPool()
    expect(outcome.seeded).toBe(3)
    const expired = await listExpiredDemoOrgs()
    for (const row of old) {
      const marker = await markerOf(row.id)
      expect(marker.pool).toBeUndefined()
      expect(expired.some((o) => o.orgId === row.id)).toBe(true)
    }
    const fresh = await pooledBuilds()
    expect(fresh.map((r) => r.build)).toEqual(["build-new", "build-new", "build-new"])

    // A signup now claims one the running build seeded.
    const response = await signup({ name: "Grace Hopper", email: "grace@example.com" }, nextPeer())
    const data = await readSignup(response)
    expect(data.state).toBe("ready")
    expect(fresh.some((r) => r.id === data.orgId)).toBe(true)
  })

  it("while builds overlap in a deploy, another build's fresh seeds are left alone and not counted", async () => {
    // A newer process seeded these after this process started, from another world.
    DemoPoolTestAccess.setWorld("world-newer")
    env.LIAISON_VERSION = "build-newer"
    await refillDemoPool()
    DemoPoolTestAccess.setWorld("world-current")
    env.LIAISON_VERSION = "build-current"
    expect(await demoPoolDepth()).toMatchObject({ ready: 0, seeding: 0 })
    env.LIAISON_DEMO_POOL_SIZE = 1
    await refillDemoPool()
    const rows = await pooledBuilds()
    expect(rows.filter((r) => r.build === "build-newer")).toHaveLength(3)
    expect(rows.filter((r) => r.build === "build-current")).toHaveLength(1)
  })

  it("without a build id every pooled workspace is claimable, as before", async () => {
    env.LIAISON_VERSION = "dev"
    await refillDemoPool()
    expect((await pooledBuilds()).map((r) => r.build)).toEqual([null, null, null])
    // A marker some build stamped is still the pool's when the runtime has none.
    const [first] = await pooledBuilds()
    await sql`
      UPDATE kernel.organizations
      SET settings = jsonb_set(settings, '{demo,build}', '"some-build"')
      WHERE id = ${first?.id ?? ""}`
    invalidateDemoMarker()
    await backdatePool()
    expect(await demoPoolDepth()).toMatchObject({ ready: 3, seeding: 0 })
    expect((await refillDemoPool()).seeded).toBe(0)
    const response = await signup({ name: "Alan Turing", email: "alan@example.com" }, nextPeer())
    const data = await readSignup(response)
    expect(data.state).toBe("ready")
    expect(data.orgId).toBe(first?.id ?? "missing")
  })

  it("size 0 is the signup exactly as before: a new org seeded behind the response", async () => {
    env.LIAISON_DEMO_POOL_SIZE = 0
    expect((await refillDemoPool()).skipped).toBe("disabled")
    expect(await demoPoolDepth()).toMatchObject({ ready: 0, seeding: 0 })

    const response = await signup({ name: "Acme Supplies", email: "acme@example.com" }, nextPeer())
    expect(response.status).toBe(201)
    const data = await readSignup(response)
    expect(data.state).toBe("provisioning")
    expect(data.orgSlug.startsWith("demo-acme-supplies-")).toBe(true)
    expect(kicks).toBe(0)
    expect(fitCalls).toEqual([])
    expect(await redis.get(DemoPoolTestAccess.keys.EMPTY_COUNT_KEY)).toBeNull()
    const agents = await sql<{ handle: string }[]>`
      SELECT handle FROM kernel.agents WHERE org_id = ${data.orgId} AND kind = 'personal'`
    expect(agents.map((a) => a.handle)).toEqual(["@acmes-agent"])
    for (let i = 0; i < 100 && !seededOrgIds.has(data.orgId); i++) {
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(seededOrgIds.has(data.orgId)).toBe(true)
  })
  // ── Worlds ───────────────────────────────────────────────────────────────

  /** Run three worlds, as a box with every pack would. */
  function runAllWorlds(sizes: string): void {
    DemoWorldsTestAccess.setSeedable(["products", "saas", "studio"])
    env.LIAISON_DEMO_WORLDS = "products,saas,studio"
    env.LIAISON_DEMO_POOL_SIZES = sizes
  }

  /** Pooled orgs with their world, oldest first. */
  async function pooledWorlds(): Promise<Array<{ id: string; world: string; pool: string }>> {
    return [
      ...(await sql<{ id: string; world: string; pool: string }[]>`
        SELECT id, COALESCE(settings->'demo'->>'worldId', 'products') AS world,
          settings->'demo'->>'pool' AS pool
        FROM kernel.organizations WHERE settings->'demo'->>'pool' IS NOT NULL
        ORDER BY created_at ASC`),
    ]
  }

  it("pool sizes split 5 as 2, 2, 1 over three enabled worlds and give 0 to a disabled one", () => {
    env.LIAISON_DEMO_POOL_SIZE = 5
    runAllWorlds("")
    expect(demoPoolTargets()).toEqual({ products: 2, saas: 2, studio: 1 })
    // An explicit split wins, and a world it leaves out keeps none.
    env.LIAISON_DEMO_POOL_SIZES = "products=1,saas=3"
    expect(demoPoolTargets()).toEqual({ products: 1, saas: 3, studio: 0 })
    // A world the box does not run keeps none, whatever the split says.
    env.LIAISON_DEMO_WORLDS = "products,saas"
    env.LIAISON_DEMO_POOL_SIZES = "products=2,saas=2,studio=1"
    expect(demoPoolTargets()).toEqual({ products: 2, saas: 2, studio: 0 })
    env.LIAISON_DEMO_POOL_SIZES = ""
    expect(demoPoolTargets()).toEqual({ products: 3, saas: 2, studio: 0 })
    // From the packs this build ships: the services world has its pack and its door, so it
    // shares the size with the default world.
    DemoWorldsTestAccess.setSeedable(null)
    env.LIAISON_DEMO_WORLDS = "products,studio"
    expect(demoPoolTargets()).toEqual({ products: 3, saas: 0, studio: 2 })
  })

  it("refill seeds the world missing the most first", async () => {
    // products already full: two of two ready.
    runAllWorlds("products=2")
    expect((await refillDemoPool()).seeded).toBe(2)
    runAllWorlds("products=2,saas=2,studio=1")
    poolSeedWorlds.length = 0
    // One seed at a time, so the order is the refill's choice alone.
    env.LIAISON_DEMO_SEED_CONCURRENCY = 2
    const outcome = await refillDemoPool()
    expect(outcome.order).toEqual(["saas", "studio", "saas"])
    expect(poolSeedWorlds).toEqual(["saas", "studio", "saas"])
    const rows = await pooledWorlds()
    expect(rows.map((r) => r.world)).toEqual(["products", "products", "saas", "studio", "saas"])
    // Each pooled org's marker names its world, and its month for a world that follows it.
    for (const row of rows) {
      const marker = await markerOf(row.id)
      expect(marker.worldId).toBe(row.world)
      if (row.world === "products") expect(marker.worldMonth).toBeUndefined()
      else expect(marker.worldMonth).toMatch(/^\d{4}-\d{2}$/)
    }
  })

  it("the pool's depth and status are reported per world and in total", async () => {
    runAllWorlds("products=1,saas=2,studio=1")
    await refillDemoPool()
    expect(await demoPoolDepth()).toEqual({
      ready: 4,
      seeding: 0,
      worlds: {
        products: { ready: 1, seeding: 0 },
        saas: { ready: 2, seeding: 0 },
        studio: { ready: 1, seeding: 0 },
      },
    })
    const status = await readDemoPoolStatus()
    expect(status?.after.ready).toBe(4)
    expect(status?.after.worlds.saas).toEqual({ ready: 2, seeding: 0 })
    expect(["products", "saas", "studio"]).toContain(status?.worldId ?? "")
  })

  it("one world failing to seed backs off alone while the others refill", async () => {
    runAllWorlds("products=2,saas=2")
    stub.failWorld = "saas"
    const outcome = await refillDemoPool()
    expect(outcome.failed).toBe(1)
    expect(outcome.seeded).toBe(2)
    const backoff = JSON.parse(
      (await redis.get(DemoPoolTestAccess.keys.backoffKey("saas"))) ?? "{}",
    )
    expect(backoff).toMatchObject({ worldId: "saas", failures: 1 })
    expect(await redis.get(DemoPoolTestAccess.keys.backoffKey("products"))).toBeNull()
    expect(await demoPoolDepth()).toMatchObject({
      worlds: { products: { ready: 2 }, saas: { ready: 0 } },
    })
    // Every world short is backing off: the run says so and seeds nothing.
    await sql`
      UPDATE kernel.organizations
      SET settings = jsonb_set(settings, '{demo,expiresAt}', '"2000-01-01T01:00:00.000Z"') #- '{demo,pool}'
      WHERE settings->'demo'->>'pool' IS NOT NULL AND settings->'demo'->>'worldId' = 'saas'`
    invalidateDemoMarker()
    stub.poolSeedCalls = 0
    expect((await refillDemoPool()).skipped).toBe("backoff")
    expect(stub.poolSeedCalls).toBe(0)
  })

  it("a pooled software org from last month is refused and retired", async () => {
    runAllWorlds("products=1,saas=2")
    await refillDemoPool()
    const saas = (await pooledWorlds()).filter((r) => r.world === "saas")
    expect(saas).toHaveLength(2)
    // Both seeded at 23:50 on 30 November, Paris time (UTC+1).
    const seededAt = Date.parse("2026-11-30T22:50:00.000Z")
    await sql`
      UPDATE kernel.organizations
      SET settings = jsonb_set(jsonb_set(settings, '{demo,createdAt}', '"2026-11-30T22:50:00.000Z"'),
        '{demo,worldMonth}', '"2026-11"')
      WHERE id IN ${sql(saas.map((r) => r.id))}`
    invalidateDemoMarker()
    const ask = (at: number) =>
      claimPooledOrg({
        worldId: "saas",
        name: "Night Owl",
        locale: "en",
        needs: ["support"],
        now: new Date(at),
      })

    // 23:55 Paris, still November: claimed, and the visitor's marker keeps the month.
    const before = await ask(seededAt + 5 * 60_000)
    expect(saas.map((r) => r.id)).toContain(before?.orgId ?? "none")
    expect(before?.marker.worldId).toBe("saas")
    expect(before?.marker.worldMonth).toBe("2026-11")

    // 00:10 Paris on 1 December: last month's org is refused...
    const after = seededAt + 20 * 60_000
    expect(await ask(after)).toBeNull()
    expect(await demoPoolDepth(after)).toMatchObject({ worlds: { saas: { ready: 0 } } })
    // ...and the next refill retires it to the reaper.
    const left = saas.find((r) => r.id !== before?.orgId)?.id ?? "missing"
    await refillDemoPool(() => after)
    const marker = await markerOf(left)
    expect(marker.pool).toBeUndefined()
    expect(Date.parse(String(marker.expiresAt))).toBeLessThan(Date.now())
  })

  it("a pooled org older than the maximum age is refused and retired, in every world", async () => {
    env.LIAISON_DEMO_POOL_SIZE = 1
    await refillDemoPool()
    const [row] = await pooledWorlds()
    const thirteenHoursAgo = JSON.stringify(new Date(Date.now() - 13 * 3600_000).toISOString())
    await sql`
      UPDATE kernel.organizations
      SET settings = jsonb_set(settings, '{demo,createdAt}', ${thirteenHoursAgo}::jsonb)
      WHERE id = ${row?.id ?? ""}`
    invalidateDemoMarker()
    expect(
      await claimPooledOrg({ worldId: "products", name: "Late", locale: "en", needs: ["support"] }),
    ).toBeNull()
    expect(await demoPoolDepth()).toMatchObject({ ready: 0, seeding: 0 })
    expect((await refillDemoPool()).seeded).toBe(1)
    expect((await markerOf(row?.id ?? "")).pool).toBeUndefined()
  })

  it("an edit to one world's pack retires that world's ready orgs and keeps the others claimable", async () => {
    runAllWorlds("products=1,saas=1")
    env.LIAISON_VERSION = "build-old"
    DemoPoolTestAccess.setWorld("products-world")
    DemoPoolTestAccess.setWorld("saas-world-old", "saas")
    await refillDemoPool()
    const old = await pooledWorlds()
    await backdatePool()
    // The new build changed the saas pack only.
    env.LIAISON_VERSION = "build-new"
    DemoPoolTestAccess.setWorld("saas-world-new", "saas")
    expect(await demoPoolDepth()).toMatchObject({
      worlds: { products: { ready: 1 }, saas: { ready: 0 } },
    })
    const outcome = await refillDemoPool()
    expect(outcome.order).toEqual(["saas"])
    const kept = old.find((r) => r.world === "products")?.id ?? "missing"
    const gone = old.find((r) => r.world === "saas")?.id ?? "missing"
    expect((await markerOf(kept)).pool).toBe("ready")
    expect((await markerOf(gone)).pool).toBeUndefined()
  })

  it("a world the box stops running retires its pooled orgs", async () => {
    runAllWorlds("products=1,saas=1")
    await refillDemoPool()
    const saasOrg = (await pooledWorlds()).find((r) => r.world === "saas")?.id ?? "missing"
    await backdatePool()
    env.LIAISON_DEMO_WORLDS = "products"
    expect(
      await claimPooledOrg({ worldId: "saas", name: "Off", locale: "en", needs: ["support"] }),
    ).toBeNull()
    await refillDemoPool()
    expect((await markerOf(saasOrg)).pool).toBeUndefined()
  })
})
