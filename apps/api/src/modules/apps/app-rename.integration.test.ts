// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The app-id rename runner on the test database: a toy app registered for real
// (schema, indexes, policies, the DDL stamp) with rows in its schema and in
// kernel places of each family, renamed `rename-alpha-<tag>` -> `rename-beta-<tag>`.
// The schema state decides each run (never the ledger), the gate refuses an
// unclassified place, a fault rolls everything back, index names are
// recomputed (never string-swapped past the 63-character cut), and a second
// run changes nothing.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { randomUUID } from "node:crypto"
import postgres from "postgres"
import { withSystemDb } from "~/db/privileged"
import { getMeili } from "~/infra/search/client"
import { redisBullMQ } from "~/lib/redis"
import { resetAppRegistries } from "~/modules/apps/app-registries"
import { AppRenameTestAccess, type RenameDeps, runAppRename } from "~/modules/apps/app-rename"
import { appSchemaOf } from "~/modules/apps/app-rename-classes"
import {
  discover,
  meiliSearchCounter,
  processDiscoverDeps,
} from "~/modules/apps/app-rename-discover"
import type { AppRename } from "~/modules/apps/app-renames"
import { appIndexName, partialUniqueIndexName } from "~/modules/apps/ddl"
import { type AppDescriptor, registerApps } from "~/modules/apps/runtime"
import { seedOrgRow, seedUserRow } from "~/seed/factories/org/rows"

const tag = randomUUID().replace(/-/g, "").slice(0, 6)
const FROM = `rename-alpha-${tag}`
const TO = `rename-beta-${tag}`
const SRC = appSchemaOf(FROM)
const DST = appSchemaOf(TO)
const ORG = randomUUID()
const OWNER = randomUUID()
const TMP = `tmp_rename_run_${tag}`
const PREFIX = `t5${tag}:`
const LONG = "delivery_document_reference_links"

const entities = {
  items: {
    fields: { ref: "string", status: "string" },
    constraints: { unique: [{ columns: ["ref"], where: "ref IS NOT NULL" }] },
    indexes: [["status"]],
  },
  [LONG]: {
    fields: { carrier_reference_value: "string" },
    indexes: [["carrier_reference_value"]],
  },
}
const manifestOf = (name: string): AppDescriptor => ({
  name,
  version: "1.0.0",
  _format: "manifest",
  scopes: [`${name}:items:read`, `${name}:items:write`, `${name}:${LONG}:read`],
  schema: entities,
})

const plain: AppRename[] = [{ from: FROM, to: TO, webhookAlias: false, toolAliasDays: 30 }]
const classified: AppRename[] = [
  { ...(plain[0] as AppRename), classes: { [`kernel.${TMP}.extra`]: "scope" } },
]

function privilegedUrl(): string {
  if (process.env.MIGRATION_DATABASE_URL) return process.env.MIGRATION_DATABASE_URL
  const base = process.env.DB_RESET_SUPERUSER_URL ?? "postgres://postgres:postgres@localhost:5432"
  const dbName = new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "")
  return `${base.replace(/\/$/, "")}/${dbName}`
}
const priv = postgres(privilegedUrl(), { max: 1, onnotice: () => {} })

const deps: RenameDeps = {
  withTx: (fn) => withSystemDb("app-rename-test", (db) => fn(db)),
  discoverDeps: (tx, rename) => ({
    ...processDiscoverDeps(tx, rename, "values"),
    redis: redisBullMQ,
    redisPrefix: PREFIX,
    search: meiliSearchCounter(getMeili(), `test_rename_run_${tag}`),
    env: {},
    store: { countPackages: async () => 0 },
  }),
  release: "test",
}

const run = (renames: AppRename[], extra: { dryRun?: boolean } = {}) =>
  runAppRename(
    {
      from: FROM,
      to: TO,
      direction: "forward",
      renames,
      tools: ["ping"],
      target: { schema: entities },
      ...extra,
    },
    deps,
  )

async function schemaExists(name: string): Promise<boolean> {
  const [r] = await priv`SELECT to_regnamespace(${name}) IS NOT NULL AS present`
  return r?.present === true
}
async function ledger(): Promise<{ status: string; direction: string; reason: string | null }[]> {
  return priv`SELECT status, direction, reason FROM kernel.app_rename_runs
               WHERE from_name = ${FROM} ORDER BY started_at, id`
}
async function indexNames(schema: string): Promise<string[]> {
  const rows = await priv`SELECT indexname FROM pg_indexes WHERE schemaname = ${schema}
                           AND (indexname LIKE 'idx\\_%' OR indexname LIKE 'uniq\\_%') ORDER BY 1`
  return rows.map((r) => String(r.indexname))
}
async function seededValues() {
  const [skill] =
    await priv`SELECT required_scopes, auto_attach FROM kernel.skills WHERE org_id = ${ORG}`
  const [routine] =
    await priv`SELECT prompt, event, scopes FROM kernel.routines WHERE org_id = ${ORG}`
  const [dash] = await priv`SELECT spec FROM kernel.dashboards WHERE org_id = ${ORG}`
  const [org] =
    await priv`SELECT settings->'enabledApps' AS enabled FROM kernel.organizations WHERE id = ${ORG}`
  const [tmp] = await priv.unsafe(`SELECT extra FROM kernel.${TMP}`)
  const apps = await priv`SELECT name FROM kernel.apps WHERE org_id = ${ORG} ORDER BY name`
  return { skill, routine, dash, org, tmp, apps: apps.map((a) => a.name) }
}

beforeAll(async () => {
  await seedOrgRow({ id: ORG, name: "Rename Run Org", slug: `rename-run-${tag}` })
  await seedUserRow({
    id: OWNER,
    orgId: ORG,
    email: `rename-run-${tag}@example.test`,
    name: "Owner",
  })
}, 60_000)

afterAll(async () => {
  AppRenameTestAccess.failAfter(null)
  resetAppRegistries()
  await priv.begin(async (tx) => {
    await tx.unsafe(`DROP TABLE IF EXISTS kernel.${TMP}`)
    await tx.unsafe(`DROP SCHEMA IF EXISTS ${SRC} CASCADE`)
    await tx.unsafe(`DROP SCHEMA IF EXISTS ${DST} CASCADE`)
    for (const t of ["skills", "dashboards", "routines", "apps", "org_app_access", "users"]) {
      await tx.unsafe(`DELETE FROM kernel.${t} WHERE org_id = $1`, [ORG])
    }
    await tx`DELETE FROM kernel.app_rename_runs WHERE from_name = ${FROM}`
  })
  await priv`DELETE FROM kernel.organizations WHERE id = ${ORG}`
  await priv.end()
})

describe("runAppRename (forward)", () => {
  it("neither schema: nothing, and nothing recorded", async () => {
    expect((await run(plain)).action).toBe("nothing")
    expect(await ledger()).toEqual([])
  })

  it("a schema that arrives later (an import or restore) is seen by the next run's gate", async () => {
    await registerApps([manifestOf(FROM)], ORG)
    expect(await schemaExists(SRC)).toBe(true)
    await priv.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`
      await tx.unsafe(
        `INSERT INTO ${SRC}.items (org_id, ref, status) VALUES ($1, 'r1', 'open'), ($1, 'r2', 'done')`,
        [ORG],
      )
      await tx.unsafe(
        `INSERT INTO ${SRC}.${LONG} (org_id, carrier_reference_value) VALUES ($1, 'x')`,
        [ORG],
      )
      await tx`INSERT INTO kernel.skills (org_id, name, description, body, created_by_actor_type, required_scopes, auto_attach)
               VALUES (${ORG}, ${`rename run ${tag}`}, 'd', 'b', 'user', ${[`${FROM}:items:read`, "mail:read"]},
                 ${tx.json({ apps: [FROM, "mail"] })})`
      await tx`INSERT INTO kernel.routines (org_id, name, description, prompt, scopes, owner_user_id, created_by_actor_type, kind, event)
               VALUES (${ORG}, ${`rename run ${tag}`}, 'd', ${`Call ${FROM}__ping and ${FROM}__other each morning`},
                 ${[`${FROM}:items:read`]}, ${OWNER}, 'user', 'event', ${`${FROM}:queue:labels_missing`})`
      await tx`INSERT INTO kernel.dashboards (org_id, title, visibility, spec)
               VALUES (${ORG}, 'Rename run', 'org', ${tx.json({
                 blocks: [
                   {
                     kind: "tool",
                     tool: `${FROM}:ping`,
                     app: FROM,
                     order: `${FROM}_order_id`,
                     host: `api.${FROM}.com`,
                   },
                 ],
               })})`
      await tx`UPDATE kernel.organizations SET settings = settings || ${tx.json({ enabledApps: ["mail", FROM] })}
                WHERE id = ${ORG}`
      await tx.unsafe(`CREATE TABLE kernel.${TMP} (extra text)`)
      await tx.unsafe(`INSERT INTO kernel.${TMP} (extra) VALUES ('${FROM}:x')`)
      await tx.unsafe(`GRANT SELECT, UPDATE ON kernel.${TMP} TO liaison_admin`)
    })
  }, 120_000)

  it("S38: an unclassified place refuses the run; nothing changes", async () => {
    const before = await seededValues()
    const out = await run(plain)
    expect(out.action).toBe("refused")
    expect(out.reason).toContain(`kernel.${TMP}.extra`)
    expect(await schemaExists(SRC)).toBe(true)
    expect(await schemaExists(DST)).toBe(false)
    expect(await seededValues()).toEqual(before)
    expect((await ledger()).map((r) => r.status)).toEqual(["refused"])
  }, 120_000)

  it("dry run counts what it would rewrite and changes nothing", async () => {
    const before = await seededValues()
    const out = await run(classified, { dryRun: true })
    expect(out.action).toBe("dry-run")
    expect(out.stats?.locations["kernel.skills.required_scopes"]).toBe(1)
    expect(out.stats?.locations["kernel.routines.prompt"]).toBe(1)
    expect(await seededValues()).toEqual(before)
    expect((await ledger()).length).toBe(1)
  }, 120_000)

  it("S7: a fault inside the transaction leaves every place and the schema as before", async () => {
    const before = await seededValues()
    const indexesBefore = await indexNames(SRC)
    AppRenameTestAccess.failAfter(3)
    let out: Awaited<ReturnType<typeof run>>
    try {
      out = await run(classified)
    } finally {
      AppRenameTestAccess.failAfter(null)
    }
    expect(out.action).toBe("failed")
    expect(await schemaExists(SRC)).toBe(true)
    expect(await schemaExists(DST)).toBe(false)
    expect(await indexNames(SRC)).toEqual(indexesBefore)
    expect(await seededValues()).toEqual(before)
    expect((await ledger()).map((r) => r.status)).toEqual(["refused", "failed"])
  }, 120_000)

  it("S6/S9: the run moves the schema, every classified place and the index names", async () => {
    const indexesBefore = await indexNames(SRC)
    const out = await run(classified)
    expect(out.action).toBe("renamed")
    expect(out.residualRewriteHits).toBe(0)
    expect(await schemaExists(SRC)).toBe(false)
    expect(await schemaExists(DST)).toBe(true)

    const v = await seededValues()
    expect(v.skill?.required_scopes).toEqual([`${TO}:items:read`, "mail:read"])
    expect(v.skill?.auto_attach).toEqual({ apps: [TO, "mail"] })
    expect(v.routine?.prompt).toBe(`Call ${TO}__ping and ${FROM}__other each morning`)
    expect(v.routine?.event).toBe(`${TO}:queue:labels_missing`)
    expect(v.routine?.scopes).toEqual([`${TO}:items:read`])
    expect(v.dash?.spec).toEqual({
      blocks: [
        {
          kind: "tool",
          tool: `${TO}:ping`,
          app: TO,
          order: `${FROM}_order_id`,
          host: `api.${FROM}.com`,
        },
      ],
    })
    expect(v.org?.enabled).toEqual(["mail", TO])
    expect(v.tmp?.extra).toBe(`${TO}:x`)
    expect(v.apps).toEqual([TO])
    const [count] = await priv.unsafe(`SELECT count(*)::int AS n FROM ${DST}.items`)
    expect(count?.n).toBe(2)

    // S9: recomputed names, one per index, none left under the old schema's prefix.
    const after = await indexNames(DST)
    expect(after.length).toBe(indexesBefore.length)
    expect(after.filter((n) => n.startsWith(`idx_${SRC}`) || n.startsWith(`uniq_${SRC}`))).toEqual(
      [],
    )
    const longOld = appIndexName(SRC, LONG, ["carrier_reference_value"])
    const longNew = appIndexName(DST, LONG, ["carrier_reference_value"])
    expect(longOld.length).toBe(63)
    expect(indexesBefore).toContain(longOld)
    expect(after).toContain(longNew)
    // A string swap of the cut name would differ from the recomputed one.
    expect(longOld.replace(SRC, DST)).not.toBe(longNew)
    expect(after).toContain(partialUniqueIndexName(DST, "items", ["ref"]))
    expect(after).toContain(appIndexName(DST, "items", ["status"]))

    const rows = await ledger()
    expect(rows.map((r) => [r.status, r.direction])).toEqual([
      ["refused", "forward"],
      ["failed", "forward"],
      ["applied", "forward"],
    ])

    // The old id is left only where a class keeps it, registration regenerates it,
    // a tool-tokens place names a tool the app does not have (`other`), or the
    // old queue's keys (moved and removed after the transaction, by the post steps).
    const report = await withSystemDb("app-rename-test", (db) =>
      discover(FROM, deps.discoverDeps(db, { from: FROM, to: TO })),
    )
    const kinds = new Set(report.hits.map((h) => h.class?.kind ?? "unclassified"))
    for (const k of kinds) expect(["keep", "regenerated", "tool-tokens", "queue"]).toContain(k)
  }, 180_000)

  it("S7: a second run finds nothing to do and records nothing", async () => {
    const n = (await ledger()).length
    expect((await run(classified)).action).toBe("nothing")
    expect((await ledger()).length).toBe(n)
  }, 120_000)

  it("both schemas: refused, never merged", async () => {
    await priv.unsafe(`CREATE SCHEMA ${SRC}`)
    await priv.unsafe(`CREATE TABLE ${SRC}.items (id int)`)
    await priv.unsafe(`INSERT INTO ${SRC}.items VALUES (1)`)
    try {
      const out = await run(classified)
      expect(out.action).toBe("refused")
      expect(out.reason).toStartWith("both_schemas")
      const [count] = await priv.unsafe(`SELECT count(*)::int AS n FROM ${DST}.items`)
      expect(count?.n).toBe(2)
      expect((await ledger()).at(-1)?.status).toBe("refused")
    } finally {
      await priv.unsafe(`DROP SCHEMA ${SRC} CASCADE`)
    }
  }, 120_000)
})
