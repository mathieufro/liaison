// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The app-id rename runner on the test database: a toy app registered for real
// (schema, indexes, policies, the DDL stamp) with rows in its schema and in
// kernel places of each family, renamed `rename-alpha-<tag>` -> `rename-beta-<tag>`.
// The schema state decides each run (never the ledger), the gate refuses an
// unclassified place, a fault rolls everything back, index names are
// recomputed (never string-swapped past the 63-character cut), and a second
// run changes nothing.
import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test"
import { randomUUID } from "node:crypto"
import { type Job, Worker } from "bullmq"
import postgres from "postgres"
import { withSystemDb } from "~/db/privileged"
import { fanoutSchedulerId } from "~/infra/jobs/fanout"
import { upsertFanoutTemplate } from "~/infra/jobs/fanout-runtime"
import * as jobsModule from "~/infra/jobs/jobs"
import { getPhysicalQueue, isJobWorkerRegistered } from "~/infra/jobs/jobs"
import { KERNEL_QUEUE_CLASSES, resolveJobQueue } from "~/infra/jobs/queue-classes"
import { getMeili } from "~/infra/search/client"
import { bullPrefix, redisBullMQ } from "~/lib/redis"
import { resetAppRegistries } from "~/modules/apps/app-registries"
import {
  AppRenameTestAccess,
  type RenameDeps,
  reverseSince,
  runAppRename,
} from "~/modules/apps/app-rename"
import { appSchemaOf } from "~/modules/apps/app-rename-classes"
import {
  discover,
  meiliSearchCounter,
  processDiscoverDeps,
} from "~/modules/apps/app-rename-discover"
import {
  AppRenamePostStepsTestAccess,
  meiliSearchOps,
  POST_STEPS,
  postStepRunner,
  processPostStepDeps,
} from "~/modules/apps/app-rename-post-steps"
import type { AppRename } from "~/modules/apps/app-renames"
import { appIndexName, partialUniqueIndexName } from "~/modules/apps/ddl"
import { type AppDescriptor, registerApps } from "~/modules/apps/runtime"
import { REBUILD_JOB, REBUILD_JOB_OPTIONS } from "~/modules/search/reindex"
import { seedOrgRow, seedUserRow } from "~/seed/factories/org/rows"
import { insertSql, jsonValue, textArray } from "~/seed/factories/org/test-rows"
import { seedThreadRow } from "~/seed/factories/threads/rows"

const tag = randomUUID().replace(/-/g, "").slice(0, 6)
const FROM = `rename-alpha-${tag}`
const TO = `rename-beta-${tag}`
const SRC = appSchemaOf(FROM)
const DST = appSchemaOf(TO)
const ORG = randomUUID()
const OWNER = randomUUID()
const TMP = `tmp_rename_run_${tag}`
const PREFIX = `t5${tag}:`
const THREAD = randomUUID()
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
  const apps = await priv`SELECT name FROM kernel.apps WHERE org_id = ${ORG}
                           AND name IN (${FROM}, ${TO}) ORDER BY name`
  const approvals = await priv`SELECT handle, status, tool_params, current_payload
                                 FROM kernel.approval_requests WHERE org_id = ${ORG} ORDER BY handle`
  return { skill, routine, dash, org, tmp, apps: apps.map((a) => a.name), approvals }
}

beforeAll(async () => {
  await seedOrgRow({ id: ORG, name: "Rename Run Org", slug: `rename-run-${tag}` })
  await seedUserRow({
    id: OWNER,
    orgId: ORG,
    email: `rename-run-${tag}@example.test`,
    name: "Owner",
  })
  await seedThreadRow({
    id: THREAD,
    orgId: ORG,
    handle: `rename-run-${tag}`,
    type: "agent_chat",
    createdBy: OWNER,
  })
}, 60_000)

afterAll(async () => {
  AppRenameTestAccess.failAfter(null)
  AppRenamePostStepsTestAccess.failStep(null)
  await post.cleanup()
  resetAppRegistries()
  await priv.begin(async (tx) => {
    await tx.unsafe(`DROP TABLE IF EXISTS kernel.${TMP}`)
    await tx.unsafe(`DROP SCHEMA IF EXISTS ${SRC} CASCADE`)
    await tx.unsafe(`DROP SCHEMA IF EXISTS ${DST} CASCADE`)
    for (const t of [
      "skills",
      "dashboards",
      "routines",
      "agents",
      "apps",
      "org_app_access",
      "approval_requests",
      "threads",
      "users",
    ]) {
      await tx.unsafe(`DELETE FROM kernel.${t} WHERE org_id = $1`, [ORG])
    }
    await tx`DELETE FROM kernel.app_rename_runs WHERE from_name IN (${FROM}, ${post.FROM})`
    await tx.unsafe(`DROP SCHEMA IF EXISTS ${appSchemaOf(post.FROM)} CASCADE`)
    await tx.unsafe(`DROP SCHEMA IF EXISTS ${appSchemaOf(post.TO)} CASCADE`)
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
        insertSql(`${SRC}.items`, [
          { org_id: ORG, ref: "r1", status: "open" },
          { org_id: ORG, ref: "r2", status: "done" },
        ]),
      )
      await tx.unsafe(insertSql(`${SRC}.${LONG}`, { org_id: ORG, carrier_reference_value: "x" }))
      await tx.unsafe(
        insertSql("kernel.skills", {
          org_id: ORG,
          name: `rename run ${tag}`,
          description: "d",
          body: "b",
          created_by_actor_type: "user",
          required_scopes: textArray([`${FROM}:items:read`, "mail:read"]),
          auto_attach: jsonValue({ apps: [FROM, "mail"] }),
        }),
      )
      await tx.unsafe(
        insertSql("kernel.routines", {
          org_id: ORG,
          name: `rename run ${tag}`,
          description: "d",
          prompt: `Call ${FROM}__ping and ${FROM}__other each morning`,
          scopes: textArray([`${FROM}:items:read`]),
          owner_user_id: OWNER,
          created_by_actor_type: "user",
          kind: "event",
          event: `${FROM}:queue:labels_missing`,
        }),
      )
      await tx.unsafe(
        insertSql("kernel.dashboards", {
          org_id: ORG,
          title: "Rename run",
          visibility: "org",
          spec: jsonValue({
            blocks: [
              {
                kind: "tool",
                tool: `${FROM}:ping`,
                app: FROM,
                order: `${FROM}_order_id`,
                host: `api.${FROM}.com`,
              },
            ],
          }),
        }),
      )
      // A pending, a decided and a deferred (a bundle step not decided yet)
      // approval of a skill edit whose params carry the app's scopes.
      for (const [handle, status] of [
        ["A-1", "pending"],
        ["A-2", "approved"],
        ["A-3", "deferred"],
      ] as const) {
        const params = jsonValue({
          skillId: "s1",
          requiredScopes: [`${FROM}:items:read`, "mail:read"],
        })
        await tx.unsafe(
          insertSql("kernel.approval_requests", {
            org_id: ORG,
            handle,
            thread_id: THREAD,
            originating_thread_id: THREAD,
            tool_name: "kernel:update_skill",
            tool_params: params,
            current_payload: params,
            expires_at: { raw: "now() + interval '1 day'" },
            requested_by: OWNER,
            status,
          }),
        )
      }
      await tx`UPDATE kernel.organizations SET settings = settings || ${tx.json({ enabledApps: ["mail", FROM] })}
                WHERE id = ${ORG}`
      await tx.unsafe(`CREATE TABLE kernel.${TMP} (extra text)`)
      await tx.unsafe(insertSql(`kernel.${TMP}`, { extra: `${FROM}:x` }))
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

  it("a live row of the new id refuses the run; an errored one is replaced by the old id's row", async () => {
    await priv.unsafe(
      insertSql("kernel.apps", {
        id: { raw: "gen_random_uuid()" },
        org_id: ORG,
        name: TO,
        version: "1.0.0",
        status: "active",
      }),
    )
    const before = await seededValues()
    const out = await run(classified)
    expect(out.action).toBe("refused")
    expect(out.reason).toStartWith("live_rows")
    expect(await schemaExists(SRC)).toBe(true)
    expect(await seededValues()).toEqual(before)
    // An error persisted for the new id before the registration gate ran (not
    // rename_pending): the next test's run replaces it, no unique-key collision.
    await priv`UPDATE kernel.apps SET status = 'error', problem_code = 'manifest_invalid'
               WHERE org_id = ${ORG} AND name = ${TO}`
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
    // The undecided approvals' scopes move (pending and deferred); the decided one stays as decided.
    const moved = { skillId: "s1", requiredScopes: [`${TO}:items:read`, "mail:read"] }
    const kept = { skillId: "s1", requiredScopes: [`${FROM}:items:read`, "mail:read"] }
    expect(v.approvals.map((a) => [a.handle, a.status, a.tool_params, a.current_payload])).toEqual([
      ["A-1", "pending", moved, moved],
      ["A-2", "approved", kept, kept],
      ["A-3", "deferred", moved, moved],
    ])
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
      ["refused", "forward"],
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
    // The decided approval's scopes are reported as kept history, not a residue.
    const settled = report.hits.filter((h) => h.location.startsWith("kernel.approval_requests."))
    expect(settled.map((h) => [h.location, h.class, h.count])).toEqual([
      ["kernel.approval_requests.current_payload#settled", { kind: "keep", why: "history" }, 1],
      ["kernel.approval_requests.tool_params#settled", { kind: "keep", why: "history" }, 1],
    ])
  }, 180_000)

  it("a deferred approval still naming the old id's scopes is a leftover, not settled history", async () => {
    const params = jsonValue({ skillId: "s1", revokeScopes: [`${FROM}:items:write`] })
    await priv.unsafe(
      insertSql("kernel.approval_requests", {
        org_id: ORG,
        handle: "A-9",
        thread_id: THREAD,
        originating_thread_id: THREAD,
        tool_name: "kernel:update_skill",
        tool_params: params,
        current_payload: params,
        expires_at: { raw: "now() + interval '1 day'" },
        requested_by: OWNER,
        status: "deferred",
      }),
    )
    try {
      const report = await withSystemDb("app-rename-test", (db) =>
        discover(FROM, deps.discoverDeps(db, { from: FROM, to: TO })),
      )
      const hits = report.hits.filter((h) => h.location.startsWith("kernel.approval_requests."))
      expect(hits.map((h) => [h.location, h.class?.kind, h.count])).toEqual([
        ["kernel.approval_requests.current_payload", "jsonpath", 1],
        ["kernel.approval_requests.current_payload#settled", "keep", 1],
        ["kernel.approval_requests.tool_params", "jsonpath", 1],
        ["kernel.approval_requests.tool_params#settled", "keep", 1],
      ])
    } finally {
      await priv`DELETE FROM kernel.approval_requests WHERE org_id = ${ORG} AND handle = 'A-9'`
    }
  }, 120_000)

  it("S7: a second run finds nothing to do and records nothing", async () => {
    const n = (await ledger()).length
    expect((await run(classified)).action).toBe("nothing")
    expect((await ledger()).length).toBe(n)
  }, 120_000)

  it("both schemas: refused, never merged", async () => {
    await priv.unsafe(`CREATE SCHEMA ${SRC}`)
    await priv.unsafe(`CREATE TABLE ${SRC}.items (id int)`)
    await priv.unsafe(insertSql(`${SRC}.items`, { id: 1 }))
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

// ── Post steps (S40): queues, kernel job payloads, schedulers, search, Redis ──

const cron = () => getPhysicalQueue(KERNEL_QUEUE_CLASSES.cron.queueName)

const post = (() => {
  const FROM = `rename-gamma-${tag}`
  const TO = `rename-delta-${tag}`
  const PREFIX = `t0${tag}:`
  const FOREIGN = `t1${tag}:`
  const INDEX = `test_rename_post_${tag}`
  const keys = {
    flushed: `${PREFIX}fanout:pending:${FROM}:sync:${ORG}`,
    foreign: `${FOREIGN}fanout:pending:${FROM}:sync:${ORG}`,
    guard: `${PREFIX}app_idem:${ORG}:${FROM}__ping:k1`,
  }
  const reindexed: string[][] = []
  const legacy = getPhysicalQueue("app-kernel")
  const OTHER = `rename-other-${tag}`
  const otherTemplate = (app: string) => ({
    app: OTHER,
    job: "link",
    cron: "0 * * * *",
    attempts: 3,
    backoff: { type: "exponential", delay: 1000 },
    runsFor: { connections: [`${app}:main`] },
  })
  let retryJobId: string | undefined
  const withTx: RenameDeps["withTx"] = (fn) => withSystemDb("app-rename-test", (db) => fn(db))
  const discoverDeps: RenameDeps["discoverDeps"] = (tx, rename) => ({
    ...processDiscoverDeps(tx, rename, "values"),
    redisPrefix: PREFIX,
    search: meiliSearchCounter(getMeili(), INDEX),
    env: {},
    store: { countPackages: async () => 0 },
  })
  const renameDeps: RenameDeps = {
    withTx,
    discoverDeps,
    postSteps: postStepRunner({
      ...processPostStepDeps(withTx),
      discoverDeps,
      search: meiliSearchOps(getMeili(), INDEX, async (_reason, orgs) => {
        reindexed.push(orgs)
      }),
      redisPrefix: PREFIX,
    }),
    release: "test",
  }
  const renames: AppRename[] = [{ from: FROM, to: TO, webhookAlias: false, toolAliasDays: 30 }]
  return {
    FROM,
    TO,
    PREFIX,
    INDEX,
    keys,
    reindexed,
    legacy,
    OTHER,
    otherTemplate,
    renameDeps,
    renames,
    setRetryJob(id: string | undefined) {
      retryJobId = id
    },
    retryJob: () => (retryJobId ? legacy.getJob(retryJobId) : Promise.resolve(undefined)),
    async cleanup() {
      for (const k of Object.values(keys)) await redisBullMQ.del(k)
      for (const q of [`app-${FROM}`, `app-${TO}`])
        await getPhysicalQueue(q).obliterate({ force: true })
      if (retryJobId) await (await legacy.getJob(retryJobId))?.remove()
      await getMeili()
        .deleteIndex(INDEX)
        .catch(() => undefined)
    },
  }
})()

/**
 * A fan-out tick recorded as completed, as the kernel-cron worker leaves it
 * (no worker runs here: the job is moved to the completed set directly; a
 * scheduler's own `repeat:...` ids cannot be given to an add).
 */
async function finishTick(jobId: string, data: object): Promise<void> {
  await cron().add("app-cron-fanout", data, { jobId, delay: 3_600_000 })
  const now = Date.now()
  await redisBullMQ
    .multi()
    .zrem(`${bullPrefix}:${cron().name}:delayed`, jobId)
    .zadd(`${bullPrefix}:${cron().name}:completed`, now, jobId)
    .hset(`${bullPrefix}:${cron().name}:${jobId}`, "finishedOn", String(now), "returnvalue", "null")
    .exec()
}

const runPost = () =>
  runAppRename(
    { from: post.FROM, to: post.TO, direction: "forward", renames: post.renames, tools: ["ping"] },
    post.renameDeps,
  )

async function bullKeys(queue: string): Promise<string[]> {
  const out: string[] = []
  let cursor = "0"
  do {
    const [next, batch] = await redisBullMQ.scan(
      cursor,
      "MATCH",
      `${bullPrefix}:${queue}:*`,
      "COUNT",
      500,
    )
    out.push(...batch)
    cursor = next
  } while (cursor !== "0")
  return out
}

async function postSteps(): Promise<{ step: string; outcome: string; detail?: string }[]> {
  const rows = await priv`SELECT post_steps, finished_at FROM kernel.app_rename_runs
                           WHERE from_name = ${post.FROM} AND status = 'applied'`
  expect(rows.length).toBe(1)
  const steps = (rows[0]?.post_steps ?? []) as { step: string; outcome: string; detail?: string }[]
  return steps.map((s) => ({
    step: s.step,
    outcome: s.outcome,
    ...(s.detail !== undefined ? { detail: s.detail } : {}),
  }))
}

describe("runAppRename post steps (S40)", () => {
  let delayedId: string | undefined

  // The ledger is instance-wide: this pair's rows would be in every later
  // `--reverse-since` of this file (cleanup only; the superuser login).
  afterAll(async () => {
    await priv`DELETE FROM kernel.app_rename_runs WHERE from_name = ${post.FROM}`
    for (const which of ["own", "reads", "other"]) {
      await (await cron().getJob(`done-${which}-${tag}`))?.remove()
    }
  })

  beforeAll(async () => {
    await registerApps([manifestOf(post.FROM)], ORG)
    const from = getPhysicalQueue(`app-${post.FROM}`)
    // One finished and one failed job left on the old queue.
    const worker = new Worker(
      `app-${post.FROM}`,
      async (job: Job) => {
        if (job.name === "boom") throw new Error("boom")
      },
      { connection: redisBullMQ, prefix: bullPrefix, concurrency: 1 },
    )
    const settled = new Promise<void>((resolve) => {
      let n = 0
      const tick = () => {
        n++
        if (n === 2) resolve()
      }
      worker.on("completed", tick)
      worker.on("failed", tick)
    })
    await from.add("ok", { orgId: ORG }, { attempts: 1 })
    await from.add("boom", { orgId: ORG }, { attempts: 1 })
    await settled
    await worker.close()
    const delayed = await from.add(
      "sync",
      { orgId: ORG, app: post.FROM, note: `${post.FROM} stays in free text` },
      { delay: 4_000, attempts: 3 },
    )
    delayedId = delayed.id
    // A move cut between its add and its remove (a killed setup step): the job
    // is already in the new queue under its move id. The rerun must not add it twice.
    await getPhysicalQueue(`app-${post.TO}`).add(
      "sync",
      { orgId: ORG, app: post.TO, note: `${post.FROM} stays in free text` },
      { delay: 4_000, attempts: 3, jobId: `rn-${post.FROM}-${delayed.id}` },
    )
    // A job whose dedup id a live job of the new queue already holds (other
    // work under the same key): moved anyway, never dropped, and reported.
    await from.add(
      "dedup",
      { orgId: ORG, which: "moved" },
      { delay: 3_600_000, deduplication: { id: `dd-${tag}` } },
    )
    await getPhysicalQueue(`app-${post.TO}`).add(
      "dedup",
      { orgId: ORG, which: "holder" },
      { delay: 3_600_000, deduplication: { id: `dd-${tag}` } },
    )
    const retry = await post.legacy.add(
      "retry-webhook",
      { orgId: ORG, appName: post.FROM, endpointName: "push", deliveryId: randomUUID() },
      { delay: 3_600_000 },
    )
    post.setRetryJob(retry.id)
    // Fan-out ticks naming the app: one of another app whose runsFor
    // names a connection of the renamed app (its scheduler fires hourly), and a
    // tick of the app itself left waiting. Dropped with their scheduler, which
    // the boot's scheduler sync creates again from the manifests.
    await cron().upsertJobScheduler(
      fanoutSchedulerId(post.OTHER, "link"),
      { every: 3_600_000 },
      { name: "app-cron-fanout", data: post.otherTemplate(post.FROM) },
    )
    await cron().add("app-cron-fanout", { app: post.FROM, job: "sync" }, { delay: 3_600_000 })
    // Ticks that already ran: one of the app, one of another app reading one of
    // its connections (both re-created by the scheduler sync), one of another
    // app alone (history of another app: kept).
    await finishTick(`done-own-${tag}`, { app: post.FROM, job: "sync" })
    await finishTick(`done-reads-${tag}`, post.otherTemplate(post.FROM))
    await finishTick(`done-other-${tag}`, post.otherTemplate("mail"))

    const meili = getMeili()
    const created = await meili.createIndex(post.INDEX, { primaryKey: "id" })
    await meili.tasks.waitForTask(created.taskUid)
    const settings = await meili.index(post.INDEX).updateFilterableAttributes(["app", "org_id"])
    await meili.tasks.waitForTask(settings.taskUid)
    const added = await meili
      .index(post.INDEX)
      .addDocuments([{ id: `doc_${tag}`, app: post.FROM, org_id: ORG, title: "x" }])
    await meili.tasks.waitForTask(added.taskUid)

    for (const k of Object.values(post.keys)) await redisBullMQ.set(k, "1", "EX", 600)
  }, 120_000)

  it("a step cut short is recorded and the others wait", async () => {
    AppRenamePostStepsTestAccess.failStep("job-data")
    const out = await runPost()
    expect(out.action).toBe("renamed")
    expect(out.postStepsFailed).toEqual(["job-data"])
    const steps = await postSteps()
    expect(steps.map((s) => s.step)).toEqual([...POST_STEPS])
    const move = steps.find((s) => s.step === "queue-move")
    expect(move?.outcome).toBe("done")
    expect(move?.detail).toContain(`1 whose dedup id app-${post.TO} already held`)
    expect(steps.find((s) => s.step === "job-data")?.outcome).toBe("failed")
    expect(steps.filter((s) => s.outcome === "pending").length).toBe(4)
  }, 120_000)

  it("the next run resumes the post steps without a new ledger row", async () => {
    const out = await runPost()
    expect(out.action).toBe("resumed-post-steps")
    expect(out.postStepsFailed).toEqual([])
    expect((await postSteps()).every((s) => s.outcome === "done")).toBe(true)
    const rows =
      await priv`SELECT status, finished_at FROM kernel.app_rename_runs WHERE from_name = ${post.FROM}`
    expect(rows.length).toBe(1)
    expect(rows[0]?.finished_at).not.toBeNull()
    // A third run: nothing left to do.
    expect((await runPost()).action).toBe("nothing")
  }, 120_000)

  it("a job whose dedup id the new queue already held is moved too, not dropped", async () => {
    const to = getPhysicalQueue(`app-${post.TO}`)
    const dedup = (await to.getJobs(["delayed"])).filter((j) => j?.name === "dedup")
    expect(dedup.map((j) => j.data.which).sort()).toEqual(["holder", "moved"])
  })

  it("the delayed job is now a delayed job of the new queue, same data and attempts", async () => {
    const to = getPhysicalQueue(`app-${post.TO}`)
    const delayed = (await to.getJobs(["delayed"])).filter((j) => j?.name === "sync")
    expect(delayed.length).toBe(1)
    const job = delayed[0] as Job
    expect(job.name).toBe("sync")
    expect(job.data).toEqual({ orgId: ORG, app: post.TO, note: `${post.FROM} stays in free text` })
    expect(job.opts.attempts).toBe(3)
    expect(delayedId).not.toBe(undefined)
    expect(job.id).toBe(`rn-${post.FROM}-${delayedId}`)
    // It runs on a worker bound to the new queue.
    const ran = new Promise<unknown>((resolve) => {
      const w = new Worker(
        `app-${post.TO}`,
        async (j: Job) => {
          resolve(j.data)
          await w.close()
        },
        { connection: redisBullMQ, prefix: bullPrefix },
      )
    })
    expect(await ran).toEqual({ orgId: ORG, app: post.TO, note: `${post.FROM} stays in free text` })
  }, 60_000)

  it("the old queue is gone, finished jobs and bookkeeping keys included", async () => {
    expect(await bullKeys(`app-${post.FROM}`)).toEqual([])
  })

  it("a delayed kernel retry job names the new id, same id and still delayed", async () => {
    const job = await post.retryJob()
    expect(job?.data.appName).toBe(post.TO)
    expect(await job?.getState()).toBe("delayed")
  })

  it("fan-out ticks naming the old id are dropped with their scheduler; the boot sync re-creates it", async () => {
    const pending = (await cron().getJobs(["waiting", "delayed", "prioritized"])).filter(
      (j) => j && JSON.stringify(j.data).includes(post.FROM),
    )
    expect(pending).toEqual([])
    const id = fanoutSchedulerId(post.OTHER, "link")
    expect(await cron().getJobScheduler(id)).toBeUndefined()
    // The boot's sync from the new release's manifest (it names the new id).
    await upsertFanoutTemplate(post.otherTemplate(post.TO))
    const back = await cron().getJobScheduler(id)
    expect(back?.template?.data).toEqual(post.otherTemplate(post.TO))
    await cron().removeJobScheduler(id)
  })

  it("finished fan-out ticks naming the old id are removed; another app's stay", async () => {
    expect(await cron().getJob(`done-own-${tag}`)).toBeUndefined()
    expect(await cron().getJob(`done-reads-${tag}`)).toBeUndefined()
    const kept = await cron().getJob(`done-other-${tag}`)
    expect(await kept?.getState()).toBe("completed")
    await kept?.remove()
    const steps = await postSteps()
    expect(steps.find((s) => s.step === "job-data")?.detail).toContain("removed 2 finished tick(s)")
  })

  it("search documents of the old id are gone and a rebuild was asked for its orgs", async () => {
    const r = await getMeili()
      .index(post.INDEX)
      .search("", { filter: `app = ${JSON.stringify(post.FROM)}`, limit: 0 })
    expect(r.estimatedTotalHits ?? 0).toBe(0)
    expect(post.reindexed).toEqual([[ORG]])
  })

  it("flush-class Redis keys under this prefix go; another prefix and idempotency guards stay", async () => {
    expect(await redisBullMQ.exists(post.keys.flushed)).toBe(0)
    expect(await redisBullMQ.exists(post.keys.foreign)).toBe(1)
    expect(await redisBullMQ.exists(post.keys.guard)).toBe(1)
  })
})

// ── The search step's rebuild request, as a boot or the CLI wires it ───────
//
// A rename runs at boot before the job workers register (and from the CLI,
// which hosts none): the request must still be recorded for the worker that
// comes later, and a request that could not be recorded must fail the step so
// a later run asks again, never be reported as done.

describe("runAppRename search step: the rebuild request", () => {
  const rebuildQueue = () => getPhysicalQueue(resolveJobQueue("kernel", REBUILD_JOB).queueName)
  // The rebuild's job id option is a deduplication id: the job is found by name.
  const pendingRebuilds = async () =>
    (await rebuildQueue().getJobs(["waiting", "prioritized", "delayed"])).filter(
      (j): j is Job => j?.name === REBUILD_JOB,
    )
  const removeRebuild = async () => {
    for (const job of await pendingRebuilds()) await job.remove()
  }
  const withTx: RenameDeps["withTx"] = (fn) => withSystemDb("app-rename-test", (db) => fn(db))

  beforeAll(removeRebuild)
  afterAll(removeRebuild)

  it("is queued for the worker even though no rebuild handler is registered yet", async () => {
    expect(isJobWorkerRegistered("kernel", REBUILD_JOB)).toBe(false)
    const reason = `app rename request ${tag}`
    const real = jobsModule.enqueueAppJobForServer
    const adds: unknown[][] = []
    const spy = spyOn(jobsModule, "enqueueAppJobForServer").mockImplementation(
      async (...args: Parameters<typeof real>) => {
        adds.push(args)
        return real(...args)
      },
    )
    try {
      await processPostStepDeps(withTx).search?.reindex(reason, [ORG])
    } finally {
      spy.mockRestore()
    }
    expect(adds).toEqual([["kernel", REBUILD_JOB, { reason }, REBUILD_JOB_OPTIONS]])
    // The add reached Redis: a rebuild is waiting, or one already running in
    // this namespace (another file's) holds the deduplication id and serves it.
    const holder = await rebuildQueue().getDeduplicationJobId(REBUILD_JOB)
    const job = holder ? await rebuildQueue().getJob(holder) : undefined
    expect(job?.name).toBe(REBUILD_JOB)
    const state = job ? await job.getState() : "missing"
    expect(["waiting", "prioritized", "delayed", "active"]).toContain(state)
  })

  it("fails when the request cannot be recorded", async () => {
    await removeRebuild()
    const refused = spyOn(jobsModule, "enqueueAppJobForServer").mockImplementation(async () => {
      throw new Error("redis refused the add")
    })
    try {
      await expect(
        processPostStepDeps(withTx).search?.reindex(`app rename refused ${tag}`, [ORG]),
      ).rejects.toThrow("redis refused the add")
    } finally {
      refused.mockRestore()
    }
    expect(await pendingRebuilds()).toEqual([])
  })
})

// ── Reverse (S7 convergence, A23 --reverse-since) ──────────────────────────

const runPair1 = (direction: "forward" | "reverse", renames: AppRename[] = classified) =>
  runAppRename(
    {
      from: FROM,
      to: TO,
      direction,
      renames,
      tools: ["ping"],
      target: { schema: entities },
    },
    deps,
  )

async function forwardAppliedAt(): Promise<Date> {
  const [r] = await priv`SELECT started_at FROM kernel.app_rename_runs
                          WHERE from_name = ${FROM} AND direction = 'forward' AND status = 'applied'
                          ORDER BY started_at DESC LIMIT 1`
  return new Date(r?.started_at as string)
}

describe("runAppRename reverse", () => {
  it("forward -> reverse -> forward converges, each step decided by the schema state", async () => {
    expect(await schemaExists(DST)).toBe(true)
    // A value at a kept place (free text) that happens to be the new id.
    await priv`UPDATE kernel.skills SET domain = ${TO} WHERE org_id = ${ORG}`
    await priv`UPDATE kernel.routines SET prompt = ${`Call ${TO}__ping and ${TO}__other`} WHERE org_id = ${ORG}`
    // A classified place that held no old id at forward time, so it is not in
    // the forward manifest: an agent allow-list naming the new id's tool only
    // after the deploy. The reverse puts it back too (A26).
    await priv.unsafe(
      insertSql("kernel.agents", {
        org_id: ORG,
        kind: "role",
        handle: `rename-run-${tag}`,
        display_name: "Rename run",
        tool_allowlist: textArray([`${TO}__ping`, "mail__search"]),
      }),
    )

    // A place outside every class holding the new id (prose of another feature,
    // the new id a common word): the reverse reports it and leaves it (A25).
    const prose = `${TMP}_prose`
    await priv.unsafe(`CREATE TABLE kernel.${prose} (note text)`)
    await priv.unsafe(insertSql(`kernel.${prose}`, { note: `${TO}:x` }))
    await priv.unsafe(`GRANT SELECT, UPDATE ON kernel.${prose} TO liaison_admin`)
    let back: Awaited<ReturnType<typeof runPair1>>
    try {
      // A registry without the override that classified `kernel.<tmp>.extra`:
      // the reverse still puts it back, from the forward run's manifest.
      back = await runPair1("reverse", plain)
      const [left] = await priv.unsafe(`SELECT note FROM kernel.${prose}`)
      expect(left?.note).toBe(`${TO}:x`)
    } finally {
      await priv.unsafe(`DROP TABLE kernel.${prose}`)
    }
    expect(back.action).toBe("renamed")
    expect(back.residualRewriteHits).toBe(0)
    expect(back.report?.unclassified.map((h) => h.location)).toContain(`kernel.${prose}.note`)
    // It rewrote back the places the forward run recorded, plus its own
    // classified hits of the new id outside that record (A26).
    const [fwd] = await priv`SELECT stats FROM kernel.app_rename_runs
      WHERE from_name = ${FROM} AND direction = 'forward' AND status = 'applied'
      ORDER BY started_at DESC LIMIT 1`
    const manifest =
      (fwd?.stats as { manifest?: { location: string }[] } | undefined)?.manifest ?? []
    expect(manifest.length).toBeGreaterThan(0)
    const changed = Object.entries(back.stats?.locations ?? {})
      .filter(([, n]) => n > 0)
      .map(([l]) => l)
    expect(manifest.map((m) => m.location)).not.toContain("kernel.agents.tool_allowlist")
    expect(changed.sort()).toEqual(
      [...manifest.map((m) => m.location), "kernel.agents.tool_allowlist"].sort(),
    )
    const [agent] = await priv`SELECT tool_allowlist FROM kernel.agents WHERE org_id = ${ORG}`
    expect(agent?.tool_allowlist).toEqual([`${FROM}__ping`, "mail__search"])
    const [rev] = await priv`SELECT stats FROM kernel.app_rename_runs
      WHERE from_name = ${FROM} AND direction = 'reverse' AND status = 'applied'
      ORDER BY started_at DESC LIMIT 1`
    expect(
      (rev?.stats as { unclassifiedReported?: string[] } | undefined)?.unclassifiedReported,
    ).toContain(`kernel.${prose}.note`)
    expect(await schemaExists(SRC)).toBe(true)
    expect(await schemaExists(DST)).toBe(false)
    let v = await seededValues()
    expect(v.skill?.required_scopes).toEqual([`${FROM}:items:read`, "mail:read"])
    expect(v.org?.enabled).toEqual(["mail", FROM])
    expect(v.tmp?.extra).toBe(`${FROM}:x`)
    expect(v.apps).toEqual([FROM])
    // Reverse: the undecided approvals' scopes move back; the decided one never moved.
    const original = { skillId: "s1", requiredScopes: [`${FROM}:items:read`, "mail:read"] }
    expect(v.approvals.map((a) => [a.handle, a.tool_params, a.current_payload])).toEqual([
      ["A-1", original, original],
      ["A-2", original, original],
      ["A-3", original, original],
    ])
    // Tool set of the app: only its own tool token moves back.
    expect(v.routine?.prompt).toBe(`Call ${FROM}__ping and ${TO}__other`)
    const [skill] = await priv`SELECT domain FROM kernel.skills WHERE org_id = ${ORG}`
    expect(skill?.domain).toBe(TO)
    expect(await indexNames(SRC)).toContain(appIndexName(SRC, LONG, ["carrier_reference_value"]))

    // A second reverse: nothing, no row.
    const n = (await ledger()).length
    expect((await runPair1("reverse")).action).toBe("nothing")
    expect((await ledger()).length).toBe(n)

    const again = await runPair1("forward")
    expect(again.action).toBe("renamed")
    expect(await schemaExists(SRC)).toBe(false)
    v = await seededValues()
    expect(v.apps).toEqual([TO])
    expect(v.skill?.required_scopes).toEqual([`${TO}:items:read`, "mail:read"])
    // Forward again: the undecided approvals (pending and deferred) move once more.
    const movedAgain = { skillId: "s1", requiredScopes: [`${TO}:items:read`, "mail:read"] }
    expect(v.approvals.map((a) => [a.handle, a.tool_params, a.current_payload])).toEqual([
      ["A-1", movedAgain, movedAgain],
      ["A-2", original, original],
      ["A-3", movedAgain, movedAgain],
    ])
    const [count] = await priv.unsafe(`SELECT count(*)::int AS n FROM ${DST}.items`)
    expect(count?.n).toBe(2)
    const rows = (await ledger()).filter((r) => r.status === "applied").map((r) => r.direction)
    expect(rows).toEqual(["forward", "reverse", "forward"])
  }, 240_000)

  it("--reverse-since reverses a forward run applied at or after the time, once", async () => {
    const t = await forwardAppliedAt()
    const later = await reverseSince(new Date(t.getTime() + 1_000), { renames: classified }, deps)
    expect(later).toEqual({ reversed: [], failed: [] })
    expect(await schemaExists(DST)).toBe(true)

    const done = await reverseSince(
      new Date(t.getTime() - 1_000),
      { renames: classified, toolsOf: () => ["ping"] },
      deps,
    )
    expect(done).toEqual({ reversed: [`${FROM} -> ${TO}`], failed: [] })
    expect(await schemaExists(SRC)).toBe(true)
    expect((await ledger()).at(-1)).toMatchObject({ status: "applied", direction: "reverse" })

    // Latest row is the reverse: nothing left to reverse.
    expect(
      await reverseSince(new Date(t.getTime() - 1_000), { renames: classified }, deps),
    ).toEqual({
      reversed: [],
      failed: [],
    })
  }, 240_000)

  it("--reverse-since ignores a failed forward run", async () => {
    const before = new Date(Date.now() - 1_000)
    AppRenameTestAccess.failAfter(1)
    try {
      expect((await runPair1("forward")).action).toBe("failed")
    } finally {
      AppRenameTestAccess.failAfter(null)
    }
    expect(await reverseSince(before, { renames: classified }, deps)).toEqual({
      reversed: [],
      failed: [],
    })
    expect(await schemaExists(SRC)).toBe(true)
  }, 240_000)
})
