// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The app-id rename and the kernel files SELECT policy. The policy has one
// branch per registered fileParent, naming its app as `files.app = '<id>'`.
// The boot rebuilds it from the catalog, but a release older than the catalog
// that wrote it leaves it as it is ("superseded"). So a reverse followed by
// the older release's boot used to keep a policy naming the new id while the
// files name the old one again: every file of the app unreadable. The rename
// now rewrites the literals in its own transaction, in both directions, to
// exactly what each release's rebuild writes, and refuses a policy naming the
// id anywhere else.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { randomUUID } from "node:crypto"
import { sql as drizzleSql } from "drizzle-orm"
import postgres from "postgres"
import { extractRows } from "~/db"
import { withSystemDb } from "~/db/privileged"
import { withRlsContext } from "~/db/rls"
import { rebuildFilesSelectPolicy } from "~/infra/boot-phase10"
import { getMeili } from "~/infra/search/client"
import { redisBullMQ } from "~/lib/redis"
import { resetAppRegistries } from "~/modules/apps/app-registries"
import { type RenameDeps, runAppRename } from "~/modules/apps/app-rename"
import { appSchemaOf } from "~/modules/apps/app-rename-classes"
import { meiliSearchCounter, processDiscoverDeps } from "~/modules/apps/app-rename-discover"
import type { AppRename } from "~/modules/apps/app-renames"
import { CatalogDerivationsTestAccess } from "~/modules/apps/catalog-derivations"
import { type AppDescriptor, registerApps } from "~/modules/apps/runtime"
import type { FileParentRegistration } from "~/modules/files/rls-builder"
import { seedOrgRow, seedUserRow } from "~/seed/factories/org/rows"
import { insertSql } from "~/seed/factories/org/test-rows"

const tag = randomUUID().replace(/-/g, "").slice(0, 6)
const FROM = `rename-fpol-a-${tag}`
const TO = `rename-fpol-b-${tag}`
const SRC = appSchemaOf(FROM)
const DST = appSchemaOf(TO)
const ORG = randomUUID()
const OWNER = randomUUID()
const ITEM = randomUUID()
const FILE = randomUUID()
/** An app both catalogs hold: the newer release ships it at 2.0.0, the older at 1.0.0. */
const SHARED = `rename-fpol-shared-${tag}`
const NEWER = { [SHARED]: "2.0.0" }
const OLDER = { [SHARED]: "1.0.0" }

const manifestOf = (name: string): AppDescriptor => ({
  name,
  version: "1.0.0",
  _format: "manifest",
  scopes: [`${name}:items:read`, `${name}:items:write`],
  schema: { items: { fields: { ref: "string" } } },
})
const renames: AppRename[] = [{ from: FROM, to: TO, webhookAlias: false, toolAliasDays: 30 }]

function privilegedUrl(): string {
  if (process.env.MIGRATION_DATABASE_URL) return process.env.MIGRATION_DATABASE_URL
  const base = process.env.DB_RESET_SUPERUSER_URL ?? "postgres://postgres:postgres@localhost:5432"
  const dbName = new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "")
  return `${base.replace(/\/$/, "")}/${dbName}`
}
const priv = postgres(privilegedUrl(), { max: 1, onnotice: () => {} })

const deps: RenameDeps = {
  withTx: (fn) => withSystemDb("app-rename-files-policy-test", (db) => fn(db)),
  discoverDeps: (tx, rename) => ({
    ...processDiscoverDeps(tx, rename, "values"),
    redis: redisBullMQ,
    redisPrefix: `t6${tag}:`,
    search: meiliSearchCounter(getMeili(), `test_rename_fpol_${tag}`),
    env: {},
    store: { countPackages: async () => 0 },
  }),
  release: "test",
}

const run = (direction: "forward" | "reverse") =>
  runAppRename({ from: FROM, to: TO, direction, renames }, deps)

/**
 * The parents a release's catalog gives the policy: every other parent, then
 * the app's under the id that release knows, in the same place each time.
 */
function parentsFor(id: string, extra: Partial<FileParentRegistration> = {}) {
  const others = CatalogDerivationsTestAccess.registryFileParents().filter(
    (p) => p.app !== FROM && p.app !== TO,
  )
  const app: FileParentRegistration = {
    app: id,
    entityType: "items",
    schemaRef: appSchemaOf(id),
    tableName: "items",
    joinOn: "id",
    ...extra,
  }
  return [...others, app]
}

async function liveQual(): Promise<string> {
  const [r] = await priv`SELECT qual FROM pg_policies
                          WHERE schemaname = 'kernel' AND tablename = 'files' AND policyname = 'files_select'`
  return String(r?.qual ?? "")
}

async function schemaExists(name: string): Promise<boolean> {
  const [r] = await priv`SELECT to_regnamespace(${name}) IS NOT NULL AS present`
  return r?.present === true
}

/** The file as a member holding both ids' read scopes sees it (or not). */
async function memberSeesFile(): Promise<boolean> {
  const rows = await withRlsContext(
    {
      actorType: "user",
      userId: OWNER,
      orgId: ORG,
      scopes: [`${FROM}:items:read`, `${TO}:items:read`],
      dimensionGrants: {},
    },
    async (tx) =>
      extractRows<{ id: string }>(
        await tx.execute(drizzleSql`SELECT id FROM kernel.files WHERE id = ${FILE}`),
      ),
  )
  return rows.some((r) => r.id === FILE)
}

const literal = (id: string) => `files.app = '${id}'::text`

beforeAll(async () => {
  await seedOrgRow({ id: ORG, name: "Rename Files Policy Org", slug: `rename-fpol-${tag}` })
  await seedUserRow({
    id: OWNER,
    orgId: ORG,
    email: `rename-fpol-${tag}@example.test`,
    name: "Owner",
  })
  await registerApps([manifestOf(FROM)], ORG)
  await priv.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`
    await tx.unsafe(insertSql(`${SRC}.items`, { id: ITEM, org_id: ORG, ref: "r1" }))
    await tx.unsafe(
      insertSql("kernel.files", {
        id: FILE,
        org_id: ORG,
        app: FROM,
        entity_type: "items",
        entity_id: ITEM,
        filename: "label.pdf",
        mime_type: "application/pdf",
        size_bytes: 10,
        storage_key: `orgs/${ORG}/${FROM}/items/${ITEM}/label.pdf`,
      }),
    )
  })
}, 120_000)

afterAll(async () => {
  resetAppRegistries()
  await priv.begin(async (tx) => {
    await tx`DELETE FROM kernel.files WHERE id = ${FILE}`
    await tx.unsafe(`DROP SCHEMA IF EXISTS ${SRC} CASCADE`)
    await tx.unsafe(`DROP SCHEMA IF EXISTS ${DST} CASCADE`)
    for (const t of ["apps", "org_app_access", "users"]) {
      await tx.unsafe(`DELETE FROM kernel.${t} WHERE org_id = $1`, [ORG])
    }
    await tx`DELETE FROM kernel.app_rename_runs WHERE from_name = ${FROM}`
  })
  await priv`DELETE FROM kernel.organizations WHERE id = ${ORG}`
  // Back to the catalog's policy (the stored versions name no catalog app).
  await rebuildFilesSelectPolicy()
  await priv.end()
})

describe("app rename: the kernel files SELECT policy", () => {
  it("refuses a policy naming the id outside its files.app literals; nothing changes", async () => {
    // A parent whose read scope sits in the policy: the id in a scope literal.
    expect(
      await rebuildFilesSelectPolicy({
        parents: parentsFor(FROM, { requiredScope: `${FROM}:items:read` }),
        catalogVersions: OLDER,
      }),
    ).toBe("applied")
    const before = await liveQual()
    expect(before).toContain(`'${FROM}:items:read'`)

    const out = await run("forward")
    expect(out.action).toBe("refused")
    expect(out.reason).toContain("files_policy")
    expect(await schemaExists(SRC)).toBe(true)
    expect(await schemaExists(DST)).toBe(false)
    expect(await liveQual()).toBe(before)
    const [file] = await priv`SELECT app FROM kernel.files WHERE id = ${FILE}`
    expect(file?.app).toBe(FROM)
  }, 120_000)

  it("forward: the rename writes the literal the newer release's boot writes", async () => {
    // The older release's boot: the policy names the old id, the file is readable.
    expect(
      await rebuildFilesSelectPolicy({ parents: parentsFor(FROM), catalogVersions: OLDER }),
    ).toBe("applied")
    const olderBoot = await liveQual()
    expect(olderBoot).toContain(literal(FROM))
    expect(await memberSeesFile()).toBe(true)

    const out = await run("forward")
    expect(out.action).toBe("renamed")
    expect(out.stats?.locations["object:policy:kernel.files.files_select"]).toBe(1)
    const renamed = await liveQual()
    expect(renamed).toContain(literal(TO))
    expect(renamed).not.toContain(FROM)
    expect(await memberSeesFile()).toBe(true)

    // The newer release's boot is still entitled to rebuild (the stamp no
    // longer matches), and what it writes is what the rename wrote: no branch
    // added, dropped or changed. (The catalog sorts parents by app id, so in a
    // real catalog the branches may come in another order; OR is order-free.)
    expect(
      await rebuildFilesSelectPolicy({ parents: parentsFor(TO), catalogVersions: NEWER }),
    ).toBe("applied")
    expect(await liveQual()).toBe(renamed)
    expect(renamed).toBe(olderBoot.replaceAll(literal(FROM), literal(TO)).replaceAll(SRC, DST))
  }, 120_000)

  it("reverse, then the older release's boot: the policy names the old id and the file is readable", async () => {
    const newerBoot = await liveQual()
    const out = await run("reverse")
    expect(out.action).toBe("renamed")
    expect(out.stats?.locations["object:policy:kernel.files.files_select"]).toBe(1)
    const [file] = await priv`SELECT app FROM kernel.files WHERE id = ${FILE}`
    expect(file?.app).toBe(FROM)

    // The older release refuses to rebuild a policy the newer catalog wrote,
    // so the policy it runs with is the one the rename left.
    expect(
      await rebuildFilesSelectPolicy({ parents: parentsFor(FROM), catalogVersions: OLDER }),
    ).toBe("superseded")
    const reversed = await liveQual()
    expect(reversed).toContain(literal(FROM))
    expect(reversed).not.toContain(TO)
    expect(reversed).toBe(newerBoot.replaceAll(literal(TO), literal(FROM)).replaceAll(DST, SRC))
    expect(await memberSeesFile()).toBe(true)

    // Exactly the policy the older release's own boot builds for its id.
    await priv`COMMENT ON POLICY files_select ON kernel.files IS NULL`
    expect(
      await rebuildFilesSelectPolicy({ parents: parentsFor(FROM), catalogVersions: OLDER }),
    ).toBe("applied")
    expect(await liveQual()).toBe(reversed)
  }, 120_000)
})
