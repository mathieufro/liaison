// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Discovery for an app-id rename, against the test database, Redis, the job
// queues and search: a toy app `rename-alpha` registered for real (schema,
// indexes, policies, the DDL stamp), kernel rows of each family naming it, a
// pending job on its queue and a legacy kernel retry job naming it, a search
// document, Redis keys under a run-own prefix, and an env app list. Places no
// class covers (a temporary kernel column, a kernel view) must come back
// UNCLASSIFIED; near-miss values must not be hits.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { randomUUID } from "node:crypto"
import postgres from "postgres"
import { withSystemDb } from "~/db/privileged"
import { getPhysicalQueue } from "~/infra/jobs/jobs"
import { getMeili } from "~/infra/search/client"
import { bullPrefix, redisBullMQ } from "~/lib/redis"
import { resetAppRegistries } from "~/modules/apps/app-registries"
import type { RenameClassKind } from "~/modules/apps/app-rename-classes"
import {
  type DiscoveryReport,
  discover,
  type Hit,
  kernelColumnsUnreviewed,
  meiliSearchCounter,
  processDiscoverDeps,
  scopeColumnsUnclassified,
} from "~/modules/apps/app-rename-discover"
import { type AppDescriptor, registerApps } from "~/modules/apps/runtime"
import { seedOrgRow } from "~/seed/factories/org/rows"
import { insertSql, jsonValue, textArray } from "~/seed/factories/org/test-rows"

const APP = "rename-alpha"
const SCHEMA = "app_rename_alpha"
const tag = randomUUID().replace(/-/g, "").slice(0, 8)
const ORG = randomUUID()
const OWNER = randomUUID()
const TMP_TABLE = `tmp_rename_${tag}`
const TMP_CLEAN = `tmp_rename_clean_${tag}`
const TMP_VIEW = `tmp_rename_view_${tag}`
const INDEX = `test_rename_discover_${tag}`
const PREFIX = `t0${tag}:`
const FOREIGN = `other${tag}:`

const manifest: AppDescriptor = {
  name: APP,
  version: "1.0.0",
  _format: "manifest",
  scopes: [`${APP}:items:read`, `${APP}:items:write`],
  schema: {
    items: {
      fields: { ref: "string", status: "string" },
      constraints: { unique: [{ columns: ["ref"], where: "ref IS NOT NULL" }] },
      indexes: [["status"]],
    },
  },
}

function privilegedUrl(): string {
  if (process.env.MIGRATION_DATABASE_URL) return process.env.MIGRATION_DATABASE_URL
  const base = process.env.DB_RESET_SUPERUSER_URL ?? "postgres://postgres:postgres@localhost:5432"
  const dbName = new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "")
  return `${base.replace(/\/$/, "")}/${dbName}`
}

const priv = postgres(privilegedUrl(), { max: 1, onnotice: () => {} })
const meili = getMeili()
const appQueue = getPhysicalQueue(`app-${APP}`)
const legacyKernel = getPhysicalQueue("app-kernel")
const redisKeys = [
  `${PREFIX}fanout:pending:${APP}:sync:${ORG}`,
  `${PREFIX}system:usage:${APP}:${ORG}`,
  `${PREFIX}zz:${APP}`,
  `${FOREIGN}fanout:pending:${APP}:sync:${ORG}`,
]
let legacyJobId: string | undefined
let rebuildJobId: string | undefined
let scopeGuardBefore: string[] = []
let reviewGuardBefore: string[] = []
let values: DiscoveryReport
let redacted: DiscoveryReport

function hit(report: DiscoveryReport, location: string): Hit | undefined {
  return report.hits.find((h) => h.location === location)
}

async function run(samples: "values" | "redacted"): Promise<DiscoveryReport> {
  return withSystemDb("rename-discover-test", (db) =>
    discover(APP, {
      ...processDiscoverDeps(db, { from: APP, to: "rename-beta" }, samples),
      redisPrefix: PREFIX,
      search: meiliSearchCounter(meili, INDEX),
      env: { LIAISON_FRAMED_APPS: `other,${APP}` },
      store: { countPackages: async () => 0 },
    }),
  )
}

beforeAll(async () => {
  await seedOrgRow({ id: ORG, name: "Rename Discover Org", slug: `rename-discover-${tag}` })
  await registerApps([manifest], ORG)
  scopeGuardBefore = await withSystemDb("rename-discover-test", (db) =>
    scopeColumnsUnclassified(db),
  )
  reviewGuardBefore = await withSystemDb("rename-discover-test", (db) =>
    kernelColumnsUnreviewed(db),
  )

  // Kernel rows of each family, written past foreign keys (no owner user exists).
  await priv.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`
    await tx.unsafe(
      insertSql("kernel.skills", {
        org_id: ORG,
        name: `rename skill ${tag}`,
        description: "d",
        body: "b",
        created_by_actor_type: "user",
        required_scopes: textArray([`${APP}:items:read`]),
        auto_attach: jsonValue({ apps: [APP] }),
      }),
    )
    await tx.unsafe(
      insertSql("kernel.agents", {
        org_id: ORG,
        handle: `rename-${tag}`,
        display_name: "Rename",
        kind: "role",
        scope_ceiling: jsonValue([`${APP}:*`]),
      }),
    )
    await tx.unsafe(
      insertSql("kernel.dashboards", {
        org_id: ORG,
        title: "Rename",
        visibility: "org",
        spec: jsonValue({ blocks: [{ kind: "tool", tool: `${APP}:search` }] }),
      }),
    )
    // A link template naming the app's route: a hit in a classified column that
    // the column's rule would not rewrite.
    await tx.unsafe(
      insertSql("kernel.dashboards", {
        org_id: ORG,
        title: "Rename link",
        visibility: "org",
        spec: jsonValue({ blocks: [{ kind: "list", link: `/${APP}/items/{{id}}` }] }),
      }),
    )
    await tx.unsafe(
      insertSql("kernel.routines", {
        org_id: ORG,
        name: `rename routine ${tag}`,
        description: "d",
        prompt: `Call ${APP}__ping each morning`,
        scopes: textArray([`${APP}:items:read`]),
        owner_user_id: OWNER,
        created_by_actor_type: "user",
        kind: "event",
        event: `${APP}:queue:labels_missing`,
      }),
    )
    await tx`UPDATE kernel.organizations
                SET settings = settings || ${tx.json({ enabledApps: ["mail", APP] })}
              WHERE id = ${ORG}`
    // A kernel column no class covers, and one whose values only look like the id.
    await tx.unsafe(`CREATE TABLE kernel.${TMP_TABLE} (extra text, extra_scopes text[])`)
    await tx.unsafe(insertSql(`kernel.${TMP_TABLE}`, { extra: `${APP}:x` }))
    await tx.unsafe(`CREATE TABLE kernel.${TMP_CLEAN} (note text)`)
    await tx.unsafe(
      insertSql(
        `kernel.${TMP_CLEAN}`,
        [`${APP}x`, `x-${APP}`, `${APP}_order_id`, `https://api.${APP}.com/v1`].map((note) => ({
          note,
        })),
      ),
    )
    await tx.unsafe(`CREATE VIEW kernel.${TMP_VIEW} AS SELECT '${APP}:x'::text AS v`)
    for (const t of [TMP_TABLE, TMP_CLEAN, TMP_VIEW]) {
      await tx.unsafe(`GRANT SELECT ON kernel.${t} TO liaison_admin`)
    }
  })

  await appQueue.add("sync", { orgId: ORG }, { delay: 3_600_000 })
  const legacy = await legacyKernel.add(
    "retry-webhook",
    { orgId: ORG, appName: APP, endpointName: "push", deliveryId: randomUUID() },
    { delay: 3_600_000 },
  )
  legacyJobId = legacy.id
  // A search rebuild the rename's own search step asked for: its payload is
  // only a free-text reason naming the ids (delayed, so no worker runs it).
  const rebuild = await legacyKernel.add(
    "search-reindex-full",
    { reason: `app rename ${APP} -> ${APP}-next` },
    { delay: 3_600_000 },
  )
  rebuildJobId = rebuild.id

  const created = await meili.createIndex(INDEX, { primaryKey: "id" })
  await meili.tasks.waitForTask(created.taskUid)
  const settings = await meili.index(INDEX).updateFilterableAttributes(["app", "read_scope"])
  await meili.tasks.waitForTask(settings.taskUid)
  const added = await meili.index(INDEX).addDocuments([
    { id: `doc_${tag}`, app: APP, title: "x", read_scope: "kernel:threads:read" },
    // Another app's document readable with one of this app's scopes.
    { id: `doc2_${tag}`, app: "other", title: "y", read_scope: `${APP}:items:read` },
  ])
  await meili.tasks.waitForTask(added.taskUid)

  for (const k of redisKeys) await redisBullMQ.set(k, "1", "EX", 600)

  values = await run("values")
  redacted = await run("redacted")
}, 120_000)

afterAll(async () => {
  for (const k of redisKeys) await redisBullMQ.del(k)
  await appQueue.obliterate({ force: true })
  if (legacyJobId) await (await legacyKernel.getJob(legacyJobId))?.remove()
  if (rebuildJobId) await (await legacyKernel.getJob(rebuildJobId))?.remove()
  await meili.deleteIndex(INDEX).catch(() => undefined)
  resetAppRegistries()
  await priv.begin(async (tx) => {
    await tx.unsafe(`DROP VIEW IF EXISTS kernel.${TMP_VIEW}`)
    await tx.unsafe(`DROP TABLE IF EXISTS kernel.${TMP_TABLE}, kernel.${TMP_CLEAN}`)
    await tx.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
    for (const t of ["skills", "agents", "dashboards", "routines", "apps", "org_app_access"]) {
      await tx.unsafe(`DELETE FROM kernel.${t} WHERE org_id = $1`, [ORG])
    }
  })
  await priv`DELETE FROM kernel.organizations WHERE id = ${ORG}`
  await priv.end()
})

describe("discover", () => {
  it("reports each seeded kernel family with its class", () => {
    const expected: Record<string, RenameClassKind> = {
      "kernel.skills.required_scopes": "array",
      "kernel.agents.scope_ceiling": "jsonpath",
      "kernel.dashboards.spec": "jsonpath",
      "kernel.skills.auto_attach": "jsonpath",
      "kernel.routines.event": "prefix",
      "kernel.routines.prompt": "tool-tokens",
      "kernel.organizations.settings": "jsonpath",
    }
    for (const [location, kind] of Object.entries(expected)) {
      expect({ location, kind: hit(values, location)?.class?.kind }).toEqual({ location, kind })
    }
  })

  it("reports a column no class covers as unclassified (a fixed list would not see it)", () => {
    const h = hit(values, `kernel.${TMP_TABLE}.extra`)
    expect(h?.class).toBeNull()
    expect(values.unclassified.map((u) => u.location)).toContain(`kernel.${TMP_TABLE}.extra`)
  })

  it("does not take near-miss values for the id", () => {
    expect(values.hits.filter((h) => h.location.startsWith(`kernel.${TMP_CLEAN}.`))).toEqual([])
  })

  it("reports a kernel view naming the id as unclassified", () => {
    expect(hit(values, `object:view:kernel.${TMP_VIEW}`)?.class).toBeNull()
  })

  it("classifies every object of the registered app: a real-shaped app passes the gate", () => {
    const objects = values.hits.filter((h) => h.location.startsWith("object:"))
    expect(objects.map((o) => o.location)).toContain(`object:schema:${SCHEMA}`)
    expect(objects.some((o) => o.class?.kind === "index-recompute")).toBe(true)
    expect(objects.some((o) => o.class?.kind === "regenerated")).toBe(true)
    // Everything unclassified is one of this test's own deliberate places.
    const own = [
      `kernel.${TMP_TABLE}.extra`,
      `object:view:kernel.${TMP_VIEW}`,
      "redis:zz",
      "kernel.dashboards.spec#residual",
    ]
    expect(values.unclassified.map((u) => u.location).filter((l) => !own.includes(l))).toEqual([])
    expect(values.collisions).toEqual([])
  })

  it("reports the app queue's pending job and the legacy kernel retry job naming the app", () => {
    expect(hit(values, `queue:app-${APP}`)?.class).toEqual({ kind: "queue" })
    expect(hit(values, "job:app-kernel:retry-webhook")?.class?.kind).toBe("job-data")
  })

  it("keeps a pending search rebuild whose free-text reason names the app", () => {
    expect(hit(values, "job:app-kernel:search-reindex-full")?.class).toEqual({
      kind: "keep",
      why: "free-text",
    })
  })

  it("reports the search document, and a document read with one of the app's scopes", () => {
    expect(hit(values, `search:${INDEX}`)).toMatchObject({ count: 1, class: { kind: "search" } })
    expect(hit(values, `search:${INDEX}:scopes`)).toMatchObject({
      count: 1,
      class: { kind: "search" },
    })
  })

  it("decides a classified column per value: a hit its rule leaves is unclassified", () => {
    expect(hit(values, "kernel.dashboards.spec")).toMatchObject({ count: 1 })
    const residual = hit(values, "kernel.dashboards.spec#residual")
    expect(residual?.class).toBeNull()
    expect(residual?.count).toBe(1)
  })

  it("groups Redis keys by family after the prefix, and leaves another prefix alone", () => {
    expect(hit(values, "redis:fanout")?.class).toEqual({ kind: "redis-flush" })
    expect(hit(values, "redis:system")?.class).toEqual({ kind: "redis-flush" })
    expect(hit(values, "redis:zz")?.class).toBeNull()
    const samples = values.hits.flatMap((h) => h.samples)
    expect(samples.some((s) => s.startsWith(PREFIX) || s.includes(FOREIGN))).toBe(false)
  })

  it("reads the queue of an id that is gone without writing a key of it", async () => {
    const gone = `rename-gone-${tag}`
    const keysOf = async () => {
      const out: string[] = []
      let cursor = "0"
      do {
        const [next, batch] = await redisBullMQ.scan(cursor, "MATCH", `${bullPrefix}:app-${gone}:*`)
        out.push(...batch)
        cursor = next
      } while (cursor !== "0")
      return out
    }
    expect(await keysOf()).toEqual([])
    const report = await withSystemDb("rename-discover-test", (db) =>
      discover(
        gone,
        {
          ...processDiscoverDeps(db, { from: gone, to: `${gone}-next` }, "values"),
          redisPrefix: PREFIX,
          search: null,
          env: {},
          store: null,
        },
        ["queues"],
      ),
    )
    expect(report.hits.filter((h) => h.count > 0)).toEqual([])
    // A queue handle writes its bookkeeping asynchronously: give it the time to.
    await new Promise((r) => setTimeout(r, 300))
    expect(await keysOf()).toEqual([])
  })

  it("reports an env app list naming the id", () => {
    expect(hit(values, "env:LIAISON_FRAMED_APPS")?.class).toEqual({ kind: "env-list" })
  })

  it("redacted mode keeps id values and hides free text", () => {
    const prompt = hit(redacted, "kernel.routines.prompt")
    expect(prompt?.samples.length).toBeGreaterThan(0)
    for (const s of prompt?.samples ?? []) expect(s).toMatch(/^<\d+, [0-9a-f]{8}>$/)
    expect(hit(values, "kernel.routines.prompt")?.samples.join(" ")).toContain("each morning")
    expect(hit(redacted, "kernel.routines.event")?.samples).toContain(`${APP}:queue:labels_missing`)
    // A json value shows only its matching leaves, never the whole document.
    expect(hit(redacted, "kernel.dashboards.spec")?.samples).toEqual([
      `$.blocks[*].tool=${APP}:search`,
    ])
  })
})

describe("scopeColumnsUnclassified", () => {
  it("is empty on the real kernel schema", () => {
    expect(scopeGuardBefore).toEqual([])
  })

  it("every text-like kernel column is classified or reviewed as never holding an app id", () => {
    expect(reviewGuardBefore).toEqual([])
  })

  it("names a new kernel column named like a scope", async () => {
    const now = await withSystemDb("rename-discover-test", (db) => scopeColumnsUnclassified(db))
    expect(now).toEqual([`kernel.${TMP_TABLE}.extra_scopes`])
  })
})
