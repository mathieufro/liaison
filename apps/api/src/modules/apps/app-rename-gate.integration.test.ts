// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The app-id rename gate and the setup step's rename pass on the test database,
// with toy apps (`rename-alpha-<tag>` -> `rename-beta-<tag>`). While the old id's
// schema exists the new id never registers (no schema, errored `rename_pending`)
// and the catalog reconcile never installs it, while other apps register; after
// the setup step renames, the new id registers with its policies regenerated
// (S8). Both schemas present: the gate still refuses, before any reuse. The
// older-release guard (A23) throws on a forward rename the registry does not
// know, and the setup step then exits 1 whatever the mode.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sql as drizzleSql, eq } from "drizzle-orm"
import postgres from "postgres"
import { extractRows } from "~/db"
import { withSystemDb } from "~/db/privileged"
import { reconcileExitCode, runReconcileCatalogBoot } from "~/db/reconcile-catalog-boot"
import { type UserContext, withRlsContext } from "~/db/rls"
import { appsInstalled } from "~/db/schema/kernel/apps-installed"
import { getMeili } from "~/infra/search/client"
import { redisBullMQ } from "~/lib/redis"
import { resetAppRegistries } from "~/modules/apps/app-registries"
import { AppRenameTestAccess, type RenameDeps, runAppRename } from "~/modules/apps/app-rename"
import { appSchemaOf } from "~/modules/apps/app-rename-classes"
import { meiliSearchCounter, processDiscoverDeps } from "~/modules/apps/app-rename-discover"
import {
  type BootRenameDeps,
  describeRenameTarget,
  renamePendingFor,
  runRenamesAtBoot,
  UnknownForwardRenameError,
} from "~/modules/apps/app-rename-gate"
import { insertRun, latestAppliedPerPair } from "~/modules/apps/app-rename-ledger"
import { type AppRename, AppRenamesTestAccess } from "~/modules/apps/app-renames"
import { reconcileCatalogApps, resetCatalogCache } from "~/modules/apps/catalog"
import { currentCatalog } from "~/modules/apps/catalog-derivations"
import { type AppDescriptor, registerApps } from "~/modules/apps/runtime"
import { seedOrgRow, seedUserRow } from "~/seed/factories/org/rows"
import { insertSql, textArray } from "~/seed/factories/org/test-rows"

const tag = randomUUID().replace(/-/g, "").slice(0, 6)
const FROM = `rename-alpha-${tag}`
const TO = `rename-beta-${tag}`
const OTHER = `rename-other-${tag}`
const FROM2 = `rename-gamma-${tag}`
const TO2 = `rename-delta-${tag}`
const GHOST_FROM = `rename-epsilon-${tag}`
const GHOST_TO = `rename-zeta-${tag}`
const FROM3 = `rename-eta-${tag}`
const TO3 = `rename-theta-${tag}`
const SRC = appSchemaOf(FROM)
const DST = appSchemaOf(TO)
const ORG = randomUUID()
const OWNER = randomUUID()
const NIL_UUID = "00000000-0000-0000-0000-000000000000"

const manifestOf = (name: string): AppDescriptor => ({
  name,
  version: "1.0.0",
  _format: "manifest",
  scopes: [`${name}:items:read`, `${name}:items:write`],
  schema: { items: { fields: { ref: "string" }, indexes: [["ref"]] } },
})
const entry = (from: string, to: string): AppRename => ({
  from,
  to,
  webhookAlias: false,
  toolAliasDays: 30,
})
const TOY: AppRename[] = [entry(FROM, TO), entry(FROM2, TO2)]

function privilegedUrl(): string {
  if (process.env.MIGRATION_DATABASE_URL) return process.env.MIGRATION_DATABASE_URL
  const base = process.env.DB_RESET_SUPERUSER_URL ?? "postgres://postgres:postgres@localhost:5432"
  const dbName = new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "")
  return `${base.replace(/\/$/, "")}/${dbName}`
}
const priv = postgres(privilegedUrl(), { max: 1, onnotice: () => {} })

const renameDeps: RenameDeps = {
  withTx: (fn) => withSystemDb("app-rename-gate-test", (db) => fn(db)),
  discoverDeps: (tx, rename) => ({
    ...processDiscoverDeps(tx, rename, "values"),
    redis: redisBullMQ,
    redisPrefix: `t8${tag}:`,
    search: meiliSearchCounter(getMeili(), `test_rename_gate_${tag}`),
    env: {},
    store: { countPackages: async () => 0 },
  }),
  release: "test",
}
const bootDeps: BootRenameDeps = {
  readLedger: (fn) => withSystemDb("app-rename-gate-test", (db) => fn(db)),
  describe: async (to) => ({ target: { schema: manifestOf(to).schema } }),
  run: (opts) => runAppRename(opts, renameDeps),
}

/**
 * Forward renames other test files left applied in the shared ledger: known to
 * the registry a passing case injects, so only this file's pairs decide it.
 */
async function othersApplied(): Promise<AppRename[]> {
  const rows = await withSystemDb("app-rename-gate-test", (db) => latestAppliedPerPair(db))
  return rows
    .filter(
      (r) =>
        r.direction === "forward" &&
        r.status === "applied" &&
        r.fromName !== GHOST_FROM &&
        !TOY.some((e) => e.from === r.fromName),
    )
    .map((r) => entry(r.fromName, r.toName))
}

async function schemaExists(name: string): Promise<boolean> {
  const [r] = await priv`SELECT to_regnamespace(${name}) IS NOT NULL AS present`
  return r?.present === true
}
async function appRow(name: string) {
  const [r] = await priv`SELECT status, problem_code FROM kernel.apps
                          WHERE org_id = ${ORG} AND name = ${name}`
  return r ? { status: String(r.status), problemCode: r.problem_code as string | null } : null
}
async function policyQuals(schema: string): Promise<string[]> {
  const rows = await priv`SELECT coalesce(qual, '') || ' ' || coalesce(with_check, '') AS q
                           FROM pg_policies WHERE schemaname = ${schema}`
  return rows.map((r) => String(r.q))
}
async function readableItems(scopes: string[]): Promise<number> {
  const ctx: UserContext = {
    actorType: "user",
    userId: OWNER,
    orgId: ORG,
    scopes,
    dimensionGrants: {},
  }
  return withRlsContext(ctx, async (tx) => {
    const rows = extractRows<{ n: number }>(
      await tx.execute(drizzleSql.raw(`SELECT count(*)::int AS n FROM ${DST}.items`)),
    )
    return rows[0]?.n ?? 0
  })
}

beforeAll(async () => {
  await seedOrgRow({ id: ORG, name: "Rename Gate Org", slug: `rename-gate-${tag}` })
  await seedUserRow({
    id: OWNER,
    orgId: ORG,
    email: `rename-gate-${tag}@example.test`,
    name: "Owner",
  })
}, 60_000)

afterAll(async () => {
  AppRenameTestAccess.failAfter(null)
  AppRenamesTestAccess.reset()
  resetAppRegistries()
  await priv.begin(async (tx) => {
    for (const id of [FROM, TO, OTHER, FROM2, TO2, FROM3, TO3]) {
      await tx.unsafe(`DROP SCHEMA IF EXISTS ${appSchemaOf(id)} CASCADE`)
    }
    for (const t of ["routines", "apps", "org_app_access", "users"]) {
      await tx.unsafe(`DELETE FROM kernel.${t} WHERE org_id = $1`, [ORG])
    }
    await tx`DELETE FROM kernel.app_rename_runs WHERE from_name IN (${FROM}, ${FROM2}, ${GHOST_FROM}, ${FROM3})`
  })
  await priv`DELETE FROM kernel.organizations WHERE id = ${ORG}`
  await priv.end()
})

describe("the app-id rename gate", () => {
  it("an app no entry renames to costs no query; the new id of an entry is pending only while the old schema exists", async () => {
    const noDb = {
      execute: (): never => {
        throw new Error("queried")
      },
    }
    expect(await renamePendingFor(TO, [], noDb)).toBeNull()
    expect(await renamePendingFor(OTHER, TOY, noDb)).toBeNull()
    expect(
      await withSystemDb("app-rename-gate-test", (db) => renamePendingFor(TO, TOY, db)),
    ).toBeNull()
  })

  it("a failed rename keeps the new id off (no schema, errored rename_pending) while another app registers", async () => {
    await registerApps([manifestOf(FROM)], ORG)
    expect(await schemaExists(SRC)).toBe(true)
    await priv.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`
      await tx.unsafe(
        insertSql(`${SRC}.items`, [
          { org_id: ORG, ref: "r1" },
          { org_id: ORG, ref: "r2" },
        ]),
      )
    })
    AppRenamesTestAccess.set([...TOY, ...(await othersApplied())])
    AppRenameTestAccess.failAfter(1)
    const [first] = await runRenamesAtBoot([entry(FROM, TO)], bootDeps)
    AppRenameTestAccess.failAfter(null)
    expect(first?.outcome.action).toBe("failed")

    const { failedApps } = await registerApps([manifestOf(TO), manifestOf(OTHER)], ORG)
    expect(failedApps).toEqual([TO])
    expect(await schemaExists(DST)).toBe(false)
    expect(await appRow(TO)).toEqual({ status: "error", problemCode: "rename_pending" })
    expect(await schemaExists(appSchemaOf(OTHER))).toBe(true)
    expect((await appRow(OTHER))?.status).toBe("active")
  }, 120_000)

  it("the catalog reconcile does not install a pending new id and reports it failed", async () => {
    const catalogDir = mkdtempSync(join(tmpdir(), "rename-gate-catalog-"))
    const installRoot = mkdtempSync(join(tmpdir(), "rename-gate-install-"))
    process.env.LIAISON_APP_CATALOG_DIR = catalogDir
    process.env.LIAISON_APPS_DIR = installRoot
    try {
      writeFileSync(
        join(catalogDir, "catalog.json"),
        JSON.stringify([
          {
            name: TO,
            description: "toy",
            version: "1.0.0",
            file: `${TO}-1.0.0.liaisonapp`,
            scopes: [`${TO}:items:read`],
            connections: [],
          },
        ]),
      )
      resetCatalogCache()
      await priv`UPDATE kernel.organizations
                 SET settings = coalesce(settings, '{}'::jsonb) || ${priv.json({ enabledApps: [TO] })}
                 WHERE id = ${ORG}`
      const result = await reconcileCatalogApps({ fallbackInstalledBy: NIL_UUID })
      const failure = result.failed.find((f) => f.name === TO)
      expect(failure?.kind).toBe("rename_pending")
      expect(failure?.error).toContain(FROM)
      expect(result.repaired).not.toContain(TO)
      const installed = await withSystemDb("app-rename-gate-test", (db) =>
        db.select().from(appsInstalled).where(eq(appsInstalled.name, TO)),
      )
      expect(installed).toEqual([])
    } finally {
      delete process.env.LIAISON_APP_CATALOG_DIR
      delete process.env.LIAISON_APPS_DIR
      resetCatalogCache()
      rmSync(catalogDir, { recursive: true, force: true })
      rmSync(installRoot, { recursive: true, force: true })
    }
  }, 120_000)

  it("S8: the next setup step renames, and the new id registers with its policies regenerated", async () => {
    const [res] = await runRenamesAtBoot([entry(FROM, TO)], bootDeps)
    expect(res?.outcome.action).toBe("renamed")
    expect(await schemaExists(SRC)).toBe(false)
    // A bare schema rename: the policies still name the old id, and a member
    // holding only the new scope reads nothing (the discriminator).
    expect((await policyQuals(DST)).some((q) => q.includes(FROM))).toBe(true)
    expect(await readableItems([`${TO}:items:read`])).toBe(0)

    const { failedApps } = await registerApps([manifestOf(TO)], ORG)
    expect(failedApps).toEqual([])
    expect(await appRow(TO)).toEqual({ status: "active", problemCode: null })
    const quals = await policyQuals(DST)
    expect(quals.length).toBeGreaterThan(0)
    expect(quals.some((q) => q.includes(FROM))).toBe(false)
    expect(await readableItems([`${TO}:items:read`])).toBe(2)
  }, 120_000)

  it("both schemas: the gate refuses the new id before any reuse; another app registers", async () => {
    AppRenamesTestAccess.reset()
    await registerApps([manifestOf(FROM2), manifestOf(TO2)], ORG)
    expect(await schemaExists(appSchemaOf(FROM2))).toBe(true)
    expect(await schemaExists(appSchemaOf(TO2))).toBe(true)
    AppRenamesTestAccess.set([...TOY, ...(await othersApplied())])
    resetAppRegistries()
    const { failedApps } = await registerApps([manifestOf(TO2), manifestOf(OTHER)], ORG, {
      skipOrgRows: true,
    })
    expect(failedApps).toEqual([TO2])
    expect(await appRow(TO2)).toEqual({ status: "error", problemCode: "rename_pending" })
    expect((await appRow(OTHER))?.status).toBe("active")
  }, 120_000)
})

describe("the older-release guard (A23)", () => {
  it("a forward rename the registry does not know throws, and the setup step exits 1 in both modes", async () => {
    await withSystemDb("app-rename-gate-test", (db) =>
      insertRun(db, {
        fromName: GHOST_FROM,
        toName: GHOST_TO,
        direction: "forward",
        release: "newer",
        status: "applied",
      }),
    )
    // A failed reverse and a refused forward after it changed no data: the pair stays renamed.
    await withSystemDb("app-rename-gate-test", async (db) => {
      await insertRun(db, {
        fromName: GHOST_FROM,
        toName: GHOST_TO,
        direction: "reverse",
        release: "newer",
        status: "failed",
        reason: "boom",
        startedAt: new Date(Date.now() + 100),
      })
      await insertRun(db, {
        fromName: GHOST_FROM,
        toName: GHOST_TO,
        direction: "forward",
        release: "newer",
        status: "refused",
        reason: "both_schemas",
        startedAt: new Date(Date.now() + 200),
      })
    })
    const others = await othersApplied()
    const known = [...TOY, ...others]
    await expect(runRenamesAtBoot(known, bootDeps)).rejects.toBeInstanceOf(
      UnknownForwardRenameError,
    )
    await expect(runRenamesAtBoot([], bootDeps)).rejects.toThrow(
      `unknown_forward_rename: ${GHOST_FROM} -> ${GHOST_TO} was renamed by a newer release`,
    )

    AppRenamesTestAccess.set([])
    const outcome = await runReconcileCatalogBoot()
    expect(outcome.renameGuard).toContain(GHOST_FROM)
    expect(reconcileExitCode(outcome.ok, false, outcome.renameGuard !== null)).toBe(1)
    expect(reconcileExitCode(outcome.ok, true, outcome.renameGuard !== null)).toBe(1)

    // The registry that knows the pair (a newer release) passes.
    const passed = await runRenamesAtBoot([...known, entry(GHOST_FROM, GHOST_TO)], bootDeps)
    expect(passed.find((r) => r.from === GHOST_FROM)?.outcome.action).toBe("nothing")

    // A later reverse row: the pair is no longer renamed, an older release passes.
    await withSystemDb("app-rename-gate-test", (db) =>
      insertRun(db, {
        fromName: GHOST_FROM,
        toName: GHOST_TO,
        direction: "reverse",
        release: "newer",
        status: "applied",
        startedAt: new Date(Date.now() + 1000),
      }),
    )
    const after = await runRenamesAtBoot(known, bootDeps)
    expect(after.map((r) => r.from)).toEqual(known.map((r) => r.from))
  }, 120_000)
})

describe("the setup step describes a rename's target from the image's catalog", () => {
  it("a prompt naming an old tool is rewritten although the new id is not installed yet", async () => {
    await registerApps([manifestOf(FROM3)], ORG)
    await priv.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`
      await tx.unsafe(
        insertSql("kernel.routines", {
          org_id: ORG,
          name: `rename gate routine ${tag}`,
          description: "d",
          prompt: `Call ${FROM3}__ping each morning`,
          scopes: textArray([`${FROM3}:items:read`]),
          owner_user_id: OWNER,
          created_by_actor_type: "user",
          kind: "event",
          event: `${FROM3}:items:changed`,
        }),
      )
    })
    // The image bakes the new id's package, as the release that renames does.
    const packaged: AppDescriptor = { ...manifestOf(TO3), tools: { ping: { description: "Ping" } } }
    const catalogDir = mkdtempSync(join(tmpdir(), "rename-gate-describe-"))
    const stage = join(catalogDir, "stage")
    mkdirSync(stage)
    writeFileSync(join(stage, "app.manifest.json"), JSON.stringify(packaged))
    const file = `${TO3}-1.0.0.liaisonapp`
    const tar = spawnSync("tar", ["-czf", join(catalogDir, file), "-C", stage, "app.manifest.json"])
    expect(tar.status).toBe(0)
    writeFileSync(
      join(catalogDir, "catalog.json"),
      JSON.stringify([
        {
          name: TO3,
          description: "toy",
          version: "1.0.0",
          file,
          scopes: [`${TO3}:items:read`],
          connections: [],
        },
      ]),
    )
    process.env.LIAISON_APP_CATALOG_DIR = catalogDir
    resetCatalogCache()
    try {
      // The installed catalog does not know the new id before the rename.
      expect((await currentCatalog()).some((d) => d.name === TO3)).toBe(false)
      const target = await describeRenameTarget(TO3)
      expect(target.tools).toEqual(Object.keys(packaged.tools))
      expect(target.target?.schema).toEqual(packaged.schema)

      const known = [entry(FROM3, TO3), entry(FROM, TO), ...(await othersApplied())]
      const results = await runRenamesAtBoot(known, {
        ...bootDeps,
        describe: describeRenameTarget,
      })
      expect(results.find((r) => r.from === FROM3)?.outcome.action).toBe("renamed")
      const [routine] = await priv`SELECT prompt, event FROM kernel.routines
                                    WHERE org_id = ${ORG} AND name = ${`rename gate routine ${tag}`}`
      expect(routine?.prompt).toBe(`Call ${TO3}__ping each morning`)
      expect(routine?.event).toBe(`${TO3}:items:changed`)
    } finally {
      delete process.env.LIAISON_APP_CATALOG_DIR
      resetCatalogCache()
      rmSync(catalogDir, { recursive: true, force: true })
    }
  }, 120_000)
})
