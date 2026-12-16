// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Discovery for an app-id rename: every place an app id occurs, each tagged with
 * its class (`app-rename-classes.ts`) or reported UNCLASSIFIED.
 *
 * It looks everywhere rather than at a list, so a table, column, job or key
 * nobody listed still shows up: every text-like column of every non-system
 * schema, database objects (schema, index, constraint, sequence, trigger and
 * policy names, policy predicates, function bodies, views, comments), the
 * app's BullMQ queue and the kernel queues' pending payloads, search
 * documents, Redis keys, env app lists and stored packages. A run refuses
 * while `unclassified` or `collisions` is not empty.
 */
import { createHash } from "node:crypto"
import type { JobType } from "bullmq"
import { sql } from "drizzle-orm"
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js"
import type { Redis } from "ioredis"
import { extractRows } from "~/db"
import { getPhysicalQueue } from "~/infra/jobs/jobs"
import { KERNEL_QUEUE_CLASSES, LEGACY_KERNEL_QUEUE } from "~/infra/jobs/queue-classes"
import { effectiveIndexName, getMeili } from "~/infra/search/client"
import { APP_LIST_ENV_KEYS, env as processEnv } from "~/lib/env"
import { bullPrefix, REDIS_PREFIX, redisBullMQ } from "~/lib/redis"
import {
  appSchemaOf,
  classMatches,
  formRegex,
  formRegexSource,
  isValueClass,
  locationClass,
  NAMED_CLASSES,
  type RenameClass,
  resyncMatches,
  rowFilterColumns,
  withoutRowFilters,
} from "~/modules/apps/app-rename-classes"
import { NO_APP_ID_COLUMNS } from "~/modules/apps/app-rename-reviewed-columns"
import { appIndexName, partialUniqueIndexName } from "~/modules/apps/ddl"
import { countStoredPackages } from "~/modules/apps/package-store"

export interface Hit {
  location: string
  class: RenameClass | null
  count: number
  /** Up to 5 distinct values (redacted outside id-valued places in `redacted` mode). */
  samples: string[]
}

export interface DiscoveryReport {
  hits: Hit[]
  unclassified: Hit[]
  /** Index names that cannot be recomputed uniquely under the other id. */
  collisions: string[]
  durationMs: number
}

export type DiscoverDb = Pick<PostgresJsDatabase, "execute">

/** The slice of a BullMQ queue discovery reads. */
export interface QueueReader {
  readonly name: string
  getJobCounts(...types: JobType[]): Promise<Record<string, number>>
  getJobs(
    types: JobType[],
    start: number,
    end: number,
  ): Promise<({ name: string; data: unknown } | undefined | null)[]>
}

/**
 * An UNPREFIXED Redis client: keys are scanned by their full name, and a
 * queue's state lists and sets are counted by their length.
 */
export type RedisScanner = Pick<Redis, "scan" | "llen" | "zcard">

export interface SearchCounter {
  countByApp(id: string): Promise<{ index: string; count: number }[]>
}

export interface PackageLister {
  /** How many stored package objects the app has. */
  countPackages(id: string): Promise<number>
}

export interface DiscoverDeps {
  db: DiscoverDb
  /**
   * The rename this discovery serves: app-schema columns of either id are
   * classified from it. `tools` (the app's tool names) lets a `tool-tokens`
   * place tell a rewritable token from a mention of another name.
   */
  rename: {
    from: string
    to: string
    classes?: Readonly<Record<string, string>>
    tools?: readonly string[]
  }
  redis: RedisScanner | null
  /** The process's `REDIS_PREFIX` (stripped before grouping keys by family). */
  redisPrefix: string
  /** BullMQ's key prefix (`<REDIS_PREFIX>bull`). */
  bullPrefix: string
  kernelQueues(): QueueReader[]
  cronSchedulerIds(): Promise<string[]>
  /** Null when search is off. */
  search: SearchCounter | null
  env: Readonly<Record<string, string | undefined>>
  store: PackageLister | null
  samples: "values" | "redacted"
}

const MAX_SAMPLES = 5
const SAMPLE_CHARS = 200
const JOB_PAGE = 500
/** Jobs that will still run (a paused queue's jobs are its waiting ones). */
const PENDING_STATES: JobType[] = ["waiting", "delayed", "prioritized", "waiting-children"]

/** Classes whose samples are id values (kept in `redacted` mode). */
const ID_VALUED: ReadonlySet<RenameClass["kind"]> = new Set([
  "exact",
  "prefix",
  "words",
  "array",
  "jsonpath",
])

function redact(value: string): string {
  return `<${value.length}, ${createHash("sha256").update(value).digest("hex").slice(0, 8)}>`
}

function sampleOf(value: string): string {
  return value.length > SAMPLE_CHARS ? `${value.slice(0, SAMPLE_CHARS)}…` : value
}

async function rows<T>(db: DiscoverDb, query: ReturnType<typeof sql>): Promise<T[]> {
  return extractRows<T>(await db.execute(query))
}

class Collector {
  readonly hits = new Map<string, Hit>()
  constructor(
    private readonly classify: (location: string) => RenameClass | null,
    private readonly mode: DiscoverDeps["samples"],
  ) {}

  add(location: string, count: number, samples: string[], cls?: RenameClass | null): void {
    const resolved = cls === undefined ? this.classify(location) : cls
    const prev = this.hits.get(location)
    const keepValues = this.mode === "values" || (resolved !== null && ID_VALUED.has(resolved.kind))
    const shown = samples.map((s) => (keepValues ? sampleOf(s) : redact(s)))
    if (prev) {
      prev.count += count
      for (const s of shown) {
        if (prev.samples.length < MAX_SAMPLES && !prev.samples.includes(s)) prev.samples.push(s)
      }
      return
    }
    this.hits.set(location, {
      location,
      class: resolved,
      count,
      samples: [...new Set(shown)].slice(0, MAX_SAMPLES),
    })
  }
}

/** The families of places discovery reads. */
export type DiscoverPart =
  | "columns"
  | "objects"
  | "queues"
  | "jobs"
  | "search"
  | "redis"
  | "env"
  | "store"

const ALL_PARTS: readonly DiscoverPart[] = [
  "columns",
  "objects",
  "queues",
  "jobs",
  "search",
  "redis",
  "env",
  "store",
]

/** Every place `id` occurs (in the given families only, with `only`). */
export async function discover(
  id: string,
  deps: DiscoverDeps,
  only: readonly DiscoverPart[] = ALL_PARTS,
): Promise<DiscoveryReport> {
  const part = new Set(only)
  const started = Date.now()
  const ids = { from: deps.rename.from, to: deps.rename.to }
  const other = id === deps.rename.from ? deps.rename.to : deps.rename.from
  const out = new Collector(
    (location) => locationClass(location, ids, deps.rename.classes),
    deps.samples,
  )
  if (part.has("columns")) await discoverColumns(id, deps, out)
  if (part.has("objects")) await discoverObjects(id, deps.db, out)
  const collisions = part.has("objects") ? await indexCollisions(id, other, deps.db) : []
  if (part.has("queues")) await discoverQueues(id, deps, out)
  if (part.has("jobs")) await discoverJobPayloads(id, deps, out)
  if (part.has("search")) await discoverSearch(id, deps, out)
  if (part.has("redis")) await discoverRedis(id, deps, out)
  if (part.has("env")) discoverEnv(id, deps, out)
  if (deps.store && part.has("store")) {
    const n = await deps.store.countPackages(id)
    if (n > 0) out.add(`store:instance/apps/${id}/`, n, [`instance/apps/${id}/`])
  }
  const hits = [...out.hits.values()].sort((a, b) => a.location.localeCompare(b.location))
  return {
    hits,
    unclassified: hits.filter((h) => h.class === null),
    collisions,
    durationMs: Date.now() - started,
  }
}

// ── Postgres columns ───────────────────────────────────────────────────────

const SYSTEM_SCHEMAS = sql`n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'`

/** The suffix of the place where a value-classed column holds the id in a shape its rule leaves. */
export const RESIDUAL = "#residual"
/**
 * The suffix of the place where a column's row-limited json paths hold the id
 * in rows outside their filter (a decided approval's scopes): kept as history.
 */
export const SETTLED = "#settled"

/** The row's filter columns as one json object (`r`), or `NULL` when the class has none. */
export function rowFilterSelect(cls: RenameClass) {
  const cols = rowFilterColumns(cls)
  if (cols.length === 0) return sql`NULL::jsonb`
  return sql`jsonb_build_object(${sql.join(
    cols.map((c) => sql`${c}::text, ${sql.identifier(c)}`),
    sql`, `,
  )})`
}

/**
 * Every text-like column of every schema, one scan per table (a count per
 * column). A hit at a column whose class rewrites values is decided per
 * value: values the class's own rule changes are `<column>`; any other value
 * holding the id is `<column>#residual`, unclassified unless the registry
 * entry names a class for it (a mention in free text at a `tool-tokens` place
 * is kept). So a hit nothing would rewrite never passes as classified.
 */
async function discoverColumns(id: string, deps: DiscoverDeps, out: Collector): Promise<void> {
  const db = deps.db
  // RLS must never filter rows silently: a role without BYPASSRLS errors instead.
  await db.execute(sql`SET LOCAL row_security = off`)
  const cols = await rows<{ schema: string; tbl: string; col: string; readable: boolean }>(
    db,
    sql`SELECT n.nspname AS schema, c.relname AS tbl, a.attname AS col,
               has_column_privilege(c.oid, a.attnum, 'SELECT') AS readable
          FROM pg_attribute a
          JOIN pg_class c ON c.oid = a.attrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          JOIN pg_type t ON t.oid = a.atttypid
          LEFT JOIN pg_type e ON e.oid = t.typelem AND t.typcategory = 'A'
         WHERE c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
           AND NOT c.relispartition
           AND ${SYSTEM_SCHEMAS}
           -- drizzle's migration bookkeeping (file hashes, the migration lease holder):
           -- never an app id, and not readable by the runtime roles.
           AND n.nspname <> 'drizzle'
           AND (t.typname IN ('text', 'varchar', 'bpchar', 'name', 'citext', 'json', 'jsonb')
                OR t.typtype = 'e'
                OR e.typname IN ('text', 'varchar', 'bpchar', 'name', 'citext')
                OR e.typtype = 'e')
         ORDER BY 1, 2, 3`,
  )
  const re = formRegexSource(id)
  const byTable = new Map<string, { schema: string; tbl: string; cols: string[] }>()
  for (const c of cols) {
    const location = `${c.schema}.${c.tbl}.${c.col}`
    if (!c.readable) {
      out.add(location, 1, ["<column not readable by this role>"], null)
      continue
    }
    const key = `${c.schema}.${c.tbl}`
    const t = byTable.get(key) ?? { schema: c.schema, tbl: c.tbl, cols: [] }
    t.cols.push(c.col)
    byTable.set(key, t)
  }
  for (const t of byTable.values()) {
    const ref = sql`${sql.identifier(t.schema)}.${sql.identifier(t.tbl)}`
    const counts = t.cols.map(
      (col, i) =>
        sql`count(*) FILTER (WHERE ${sql.identifier(col)}::text ~ ${re})::int AS ${sql.identifier(`c${i}`)}`,
    )
    const [r] = await rows<Record<string, number>>(
      db,
      sql`SELECT ${sql.join(counts, sql`, `)} FROM ${ref}`,
    )
    for (const [i, col] of t.cols.entries()) {
      const n = r?.[`c${i}`] ?? 0
      if (n > 0) await columnHit(id, deps, out, t.schema, t.tbl, col, n)
    }
  }
}

async function columnHit(
  id: string,
  deps: DiscoverDeps,
  out: Collector,
  schema: string,
  tbl: string,
  col: string,
  n: number,
): Promise<void> {
  const location = `${schema}.${tbl}.${col}`
  const ref = sql`${sql.identifier(schema)}.${sql.identifier(tbl)}`
  const c = sql.identifier(col)
  const re = formRegexSource(id)
  const cls = locationClass(location, deps.rename, deps.rename.classes)
  const splits =
    cls !== null && isValueClass(cls) && !(cls.kind === "tool-tokens" && !deps.rename.tools)
  if (!cls || !splits) {
    const [r] = await rows<{ samples: string[] | null }>(
      deps.db,
      sql`SELECT array_agg(v) AS samples FROM (
            SELECT DISTINCT ${c}::text AS v FROM ${ref}
             WHERE ${c}::text ~ ${re} LIMIT ${MAX_SAMPLES}) s`,
    )
    out.add(location, n, r?.samples ?? [], cls)
    return
  }
  const values = await rows<{ v: unknown; r: Record<string, unknown> | null }>(
    deps.db,
    sql`SELECT to_jsonb(${c}) AS v, ${rowFilterSelect(cls)} AS r FROM ${ref} WHERE ${c}::text ~ ${re}`,
  )
  const tools = new Set(deps.rename.tools ?? [])
  const anyRow = withoutRowFilters(cls)
  const rule: string[] = []
  const settled: string[] = []
  const rest: string[] = []
  for (const { v, r } of values) {
    const sample = sampleValue(v, cls, id, deps.samples)
    if (classMatches(cls, v, id, { tools, ...(r ? { row: r } : {}) })) rule.push(sample)
    else if (anyRow !== cls && classMatches(anyRow, v, id, { tools })) settled.push(sample)
    else rest.push(sample)
  }
  if (rule.length > 0) out.add(location, rule.length, [...new Set(rule)].slice(0, MAX_SAMPLES), cls)
  if (settled.length > 0) {
    out.add(`${location}${SETTLED}`, settled.length, [...new Set(settled)].slice(0, MAX_SAMPLES), {
      kind: "keep",
      why: "history",
    })
  }
  if (rest.length > 0) {
    const residual = `${location}${RESIDUAL}`
    const named = deps.rename.classes?.[residual]
    const residualClass: RenameClass | null =
      named !== undefined
        ? (NAMED_CLASSES[named] ?? null)
        : cls.kind === "tool-tokens"
          ? { kind: "keep", why: "free-text" }
          : null
    out.add(residual, rest.length, [...new Set(rest)].slice(0, MAX_SAMPLES), residualClass)
  }
}

/** A value's sample: in `redacted` mode a json value shows only its matching leaves. */
function sampleValue(
  v: unknown,
  cls: RenameClass,
  id: string,
  mode: DiscoverDeps["samples"],
): string {
  if (typeof v === "string") return v
  if (mode === "redacted" && cls.kind === "jsonpath") {
    return matchedPaths(v, formRegex(id))
      .map((m) => `${m.path}=${m.value}`)
      .join(" ")
  }
  return JSON.stringify(v)
}

// ── Database objects ───────────────────────────────────────────────────────

async function discoverObjects(id: string, db: DiscoverDb, out: Collector): Promise<void> {
  const re = formRegexSource(id)
  const found = await rows<{ key: string; sample: string }>(
    db,
    sql`SELECT 'object:schema:' || n.nspname AS key, n.nspname AS sample
          FROM pg_namespace n WHERE ${SYSTEM_SCHEMAS} AND n.nspname ~ ${re}
        UNION ALL
        SELECT 'object:' || CASE c.relkind WHEN 'S' THEN 'sequence' ELSE 'index' END || ':'
               || n.nspname || '.' || c.relname, c.relname
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind IN ('i', 'I', 'S') AND ${SYSTEM_SCHEMAS} AND c.relname ~ ${re}
        UNION ALL
        SELECT 'object:constraint:' || n.nspname || '.' || co.conname, co.conname
          FROM pg_constraint co JOIN pg_namespace n ON n.oid = co.connamespace
         WHERE ${SYSTEM_SCHEMAS} AND co.conname ~ ${re}
        UNION ALL
        SELECT 'object:trigger:' || n.nspname || '.' || c.relname || '.' || tg.tgname, tg.tgname
          FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE NOT tg.tgisinternal AND ${SYSTEM_SCHEMAS} AND tg.tgname ~ ${re}
        UNION ALL
        SELECT 'object:policy:' || p.schemaname || '.' || p.tablename || '.' || p.policyname,
               p.policyname
          FROM pg_policies p
         WHERE p.policyname ~ ${re} OR coalesce(p.qual, '') ~ ${re}
            OR coalesce(p.with_check, '') ~ ${re}
        UNION ALL
        SELECT 'object:function:' || n.nspname || '.' || pr.proname, pr.proname
          FROM pg_proc pr JOIN pg_namespace n ON n.oid = pr.pronamespace
         WHERE ${SYSTEM_SCHEMAS} AND (pr.proname ~ ${re} OR coalesce(pr.prosrc, '') ~ ${re})
        UNION ALL
        SELECT 'object:view:' || v.schemaname || '.' || v.viewname, v.viewname
          FROM pg_views v
         WHERE v.schemaname NOT IN ('pg_catalog', 'information_schema')
           AND (v.viewname ~ ${re} OR coalesce(v.definition, '') ~ ${re})
        UNION ALL
        SELECT 'object:comment:' || CASE
                 WHEN d.classoid = 'pg_namespace'::regclass THEN (SELECT nspname FROM pg_namespace WHERE oid = d.objoid)
                 WHEN d.classoid = 'pg_class'::regclass THEN (
                   SELECT n.nspname || '.' || c.relname FROM pg_class c
                     JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = d.objoid)
                 ELSE d.classoid::regclass::text || ':' || d.objoid::text END,
               d.description
          FROM pg_description d WHERE d.description ~ ${re}`,
  )
  for (const f of found) out.add(f.key, 1, [f.sample])
}

/**
 * The `idx_` / `uniq_` indexes of the id's schema, renamed under the other id's
 * schema: recomputed from (table, columns) with the formulas the DDL uses (a
 * 63-character cut can make an old name's prefix swap wrong). Two indexes with
 * one target name, or an index whose columns cannot give its name back, block.
 */
async function indexCollisions(id: string, other: string, db: DiscoverDb): Promise<string[]> {
  const schema = appSchemaOf(id)
  const target = appSchemaOf(other)
  const found = await rows<{ tbl: string; idx: string; cols: string[] | null }>(
    db,
    sql`SELECT t.relname AS tbl, i.relname AS idx,
               (SELECT array_agg(coalesce(a.attname, '<expression>') ORDER BY k.ord)
                  FROM unnest(x.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                  LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum) AS cols
          FROM pg_index x
          JOIN pg_class i ON i.oid = x.indexrelid
          JOIN pg_class t ON t.oid = x.indrelid
          JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = ${schema}
           AND (i.relname LIKE ${`idx\\_${schema.replace(/_/g, "\\_")}\\_%`}
                OR i.relname LIKE ${`uniq\\_${schema.replace(/_/g, "\\_")}\\_%`})`,
  )
  const problems: string[] = []
  const targets = new Map<string, string>()
  for (const f of found) {
    const cols = f.cols ?? []
    const isUniq = f.idx.startsWith("uniq_")
    const rest = cols[0] === "org_id" ? cols.slice(1) : null
    const was =
      rest === null
        ? null
        : isUniq
          ? partialUniqueIndexName(schema, f.tbl, rest)
          : appIndexName(schema, f.tbl, rest)
    if (rest === null || was !== f.idx) {
      problems.push(`${schema}.${f.idx}: its columns do not give its name back`)
      continue
    }
    const next = isUniq
      ? partialUniqueIndexName(target, f.tbl, rest)
      : appIndexName(target, f.tbl, rest)
    const clash = targets.get(next)
    if (clash)
      problems.push(`${schema}.${f.idx} and ${schema}.${clash} both become ${target}.${next}`)
    else targets.set(next, f.idx)
  }
  return problems
}

// ── Queues and jobs ────────────────────────────────────────────────────────

async function scanKeys(redis: RedisScanner, match: string): Promise<string[]> {
  const keys: string[] = []
  let cursor = "0"
  do {
    const [next, batch] = await redis.scan(cursor, "MATCH", match, "COUNT", 500)
    keys.push(...batch)
    cursor = next
  } while (cursor !== "0")
  return keys
}

function escapeGlob(s: string): string {
  return s.replace(/[*?[\]\\]/g, "\\$&")
}

/**
 * The Redis keys holding a queue's pending and active jobs, as BullMQ counts
 * them (`waiting` is the `wait` list plus the legacy `paused` list).
 */
const STATE_KEYS: readonly { state: string; key: string; type: "list" | "zset" }[] = [
  { state: "waiting", key: "wait", type: "list" },
  { state: "waiting", key: "paused", type: "list" },
  { state: "delayed", key: "delayed", type: "zset" },
  { state: "prioritized", key: "prioritized", type: "zset" },
  { state: "waiting-children", key: "waiting-children", type: "zset" },
  { state: "active", key: "active", type: "list" },
]

/**
 * An app queue is read from its Redis keys only: constructing a BullMQ
 * `Queue` writes the queue's `meta` key, so reading the queue of an id that is
 * gone (a rename's verify) would re-create the very key it reports.
 */
async function discoverQueues(id: string, deps: DiscoverDeps, out: Collector): Promise<void> {
  const queueName = `app-${id}`
  if (deps.redis) {
    const redis = deps.redis
    const base = `${deps.bullPrefix}:${queueName}:`
    const counts = new Map<string, number>()
    for (const { state, key, type } of STATE_KEYS) {
      const n =
        type === "list" ? await redis.llen(`${base}${key}`) : await redis.zcard(`${base}${key}`)
      if (n > 0) counts.set(state, (counts.get(state) ?? 0) + n)
    }
    const total = [...counts.values()].reduce((s, n) => s + n, 0)
    if (total > 0) {
      out.add(
        `queue:${queueName}`,
        total,
        [...counts].map(([state, n]) => `${state}: ${n}`),
      )
    }
    const keys = await scanKeys(deps.redis, `${escapeGlob(base)}*`)
    const byState = new Map<string, number>()
    for (const k of keys) {
      const seg = k.slice(base.length).split(":")[0] ?? ""
      const group = /^\d+$/.test(seg) || seg === "" ? "job" : seg
      byState.set(group, (byState.get(group) ?? 0) + 1)
    }
    for (const [state, n] of byState) out.add(`queue:${queueName}:${state}`, n, [`${base}${state}`])
  }
  const schedulers = (await deps.cronSchedulerIds()).filter((s) =>
    s.startsWith(`app-cron-fanout:${id}:`),
  )
  if (schedulers.length > 0) out.add("queue:app-cron-fanout", schedulers.length, schedulers)
}

/** JSON paths (`$.a.b`, `$.a[*]`) of the string leaves of `value` that `re` matches. */
function matchedPaths(value: unknown, re: RegExp, path = "$"): { path: string; value: string }[] {
  if (typeof value === "string") return re.test(value) ? [{ path, value }] : []
  if (Array.isArray(value)) return value.flatMap((v) => matchedPaths(v, re, `${path}[*]`))
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => matchedPaths(v, re, `${path}.${k}`))
  }
  return []
}

async function discoverJobPayloads(id: string, deps: DiscoverDeps, out: Collector): Promise<void> {
  const re = formRegex(id)
  for (const queue of deps.kernelQueues()) {
    for (let start = 0; ; start += JOB_PAGE) {
      const jobs = await queue.getJobs(PENDING_STATES, start, start + JOB_PAGE - 1)
      for (const job of jobs) {
        if (!job) continue
        const matches = matchedPaths(job.data, re)
        if (matches.length === 0) continue
        const location = `job:${queue.name}:${job.name}`
        const cls = locationClass(location, deps.rename)
        // A keep class covers the whole payload (a job whose payload is free text).
        const covered =
          cls?.kind === "keep" ||
          (cls?.kind === "job-data" && matches.every((m) => cls.paths.includes(m.path))) ||
          (cls?.kind === "job-resync" &&
            matches.every((m) => cls.match.some((p) => p.path === m.path)))
        // A tick whose paths hold the id only as another app's connection
        // name (`<other>:<id>`) is not dropped: a backend value, kept.
        const kept = cls?.kind === "job-resync" && covered && !resyncMatches(cls, job.data, id)
        out.add(
          kept ? `${location}#backend-value` : location,
          1,
          matches.map((m) => `${m.path}=${m.value}`),
          kept ? { kind: "keep", why: "backend-value" } : covered ? cls : null,
        )
      }
      if (jobs.length < JOB_PAGE) break
    }
  }
}

// ── Search, Redis, env ─────────────────────────────────────────────────────

async function discoverSearch(id: string, deps: DiscoverDeps, out: Collector): Promise<void> {
  if (!deps.search) {
    out.add("search:disabled", 0, [], { kind: "search" })
    return
  }
  for (const { index, count } of await deps.search.countByApp(id)) {
    if (count > 0) out.add(`search:${index}`, count, [])
  }
}

async function discoverRedis(id: string, deps: DiscoverDeps, out: Collector): Promise<void> {
  if (!deps.redis) return
  const re = formRegex(id)
  const prefix = deps.redisPrefix
  const keys = await scanKeys(deps.redis, `${escapeGlob(prefix)}*`)
  for (const full of keys) {
    if (!full.startsWith(prefix)) continue
    const key = full.slice(prefix.length)
    if (!re.test(key)) continue
    const family = key.split(":")[0] ?? key
    out.add(`redis:${family}`, 1, [key])
  }
}

function discoverEnv(id: string, deps: DiscoverDeps, out: Collector): void {
  for (const key of APP_LIST_ENV_KEYS) {
    const value = deps.env[key]
    if (!value) continue
    if (value.split(",").some((v) => v.trim() === id)) out.add(`env:${key}`, 1, [value])
  }
}

// ── Guard ──────────────────────────────────────────────────────────────────

/**
 * Every column of schema `kernel` named like a scope (`scope`, `scopes`, in any
 * position) that has no class: those columns gate visibility and authority, so
 * none may be missed by a rename.
 */
export async function scopeColumnsUnclassified(db: DiscoverDb): Promise<string[]> {
  const cols = await rows<{ tbl: string; col: string }>(
    db,
    sql`SELECT c.relname AS tbl, a.attname AS col
          FROM pg_attribute a
          JOIN pg_class c ON c.oid = a.attrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'kernel' AND c.relkind IN ('r', 'p') AND a.attnum > 0
           AND NOT a.attisdropped AND a.attname ~ 'scope'
         ORDER BY 1, 2`,
  )
  return cols
    .map((c) => `kernel.${c.tbl}.${c.col}`)
    .filter((key) => locationClass(key, { from: "", to: "" }) === null)
}

/**
 * Every text-like kernel column that is neither classified nor listed in
 * `NO_APP_ID_COLUMNS` (reviewed: it never holds an app id), and every listed
 * column that is classified too or no longer exists. Empty on a schema whose
 * every column was looked at. A listed column still refuses a run when a value
 * there turns out to hold the id (it has no class), so a wrong entry fails
 * closed; this guard makes a new column a test failure instead of a refusal
 * found on a customer's database.
 */
export async function kernelColumnsUnreviewed(db: DiscoverDb): Promise<string[]> {
  const cols = await rows<{ tbl: string; col: string }>(
    db,
    sql`SELECT c.relname AS tbl, a.attname AS col
          FROM pg_attribute a
          JOIN pg_class c ON c.oid = a.attrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          JOIN pg_type t ON t.oid = a.atttypid
          LEFT JOIN pg_type e ON e.oid = t.typelem AND t.typcategory = 'A'
         WHERE n.nspname = 'kernel' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
           AND a.attnum > 0 AND NOT a.attisdropped
           AND (t.typname IN ('text', 'varchar', 'bpchar', 'name', 'citext', 'json', 'jsonb')
                OR t.typtype = 'e'
                OR e.typname IN ('text', 'varchar', 'bpchar', 'name', 'citext')
                OR e.typtype = 'e')
         ORDER BY 1, 2`,
  )
  const live = new Set(cols.map((c) => `${c.tbl}.${c.col}`))
  const listed = new Set(
    Object.entries(NO_APP_ID_COLUMNS).flatMap(([tbl, list]) => list.map((col) => `${tbl}.${col}`)),
  )
  const problems: string[] = []
  for (const key of live) {
    const classified = locationClass(`kernel.${key}`, { from: "", to: "" }) !== null
    if (classified && listed.has(key)) problems.push(`kernel.${key}: classified and listed`)
    if (!classified && !listed.has(key))
      problems.push(`kernel.${key}: neither classified nor listed`)
  }
  for (const key of listed) {
    if (!live.has(key)) problems.push(`kernel.${key}: listed but not in the schema`)
  }
  return problems
}

// ── This process's infrastructure ─────────────────────────────────────────

/** The env this process runs with, as discovery reads it. */
function processAppListEnv(): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  for (const key of APP_LIST_ENV_KEYS) out[key] = processEnv[key]
  return out
}

/** The kernel queues whose pending payloads discovery reads: every class queue and the legacy one. */
export function kernelQueueNames(): string[] {
  return [...Object.values(KERNEL_QUEUE_CLASSES).map((c) => c.queueName), LEGACY_KERNEL_QUEUE]
}

/** Search document fields holding the scopes a reader needs. */
const SCOPE_FIELDS = ["read_scope", "required_scopes"]

/**
 * Counts the documents of an app in one search index (`app` is a filterable
 * attribute), and the documents whose scope fields name it (`<index>:scopes`).
 */
export function meiliSearchCounter(
  meili: Pick<ReturnType<typeof getMeili>, "index">,
  indexName: string,
): SearchCounter {
  return {
    async countByApp(id) {
      try {
        const index = meili.index(indexName)
        const r = await index.search("", { filter: `app = ${JSON.stringify(id)}`, limit: 0 })
        const out = [{ index: indexName, count: r.estimatedTotalHits ?? 0 }]
        // Documents of any app (and messages) carry the scopes that read them.
        const filterable = new Set(await index.getFilterableAttributes())
        const facets = SCOPE_FIELDS.filter((f) => filterable.has(f))
        if (facets.length > 0) {
          const f = await index.search("", { facets, limit: 0 })
          let n = 0
          for (const field of facets) {
            for (const [value, count] of Object.entries(f.facetDistribution?.[field] ?? {})) {
              if (value === id || value.startsWith(`${id}:`)) n += count
            }
          }
          out.push({ index: `${indexName}:scopes`, count: n })
        }
        return out
      } catch (err) {
        // No index yet: nothing was ever indexed, so nothing names the app.
        if (err instanceof Error && "cause" in err && isIndexNotFound(err.cause)) {
          return [{ index: indexName, count: 0 }]
        }
        throw err
      }
    },
  }
}

function isIndexNotFound(cause: unknown): boolean {
  return (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    cause.code === "index_not_found"
  )
}

/**
 * Discovery wired to this process: the given database handle, the unprefixed
 * BullMQ Redis connection (never the main client, whose key prefix would be
 * applied twice), the kernel and app queues, the search index, the env and the
 * package store.
 */
export function processDiscoverDeps(
  db: DiscoverDb,
  rename: DiscoverDeps["rename"],
  samples: DiscoverDeps["samples"],
): DiscoverDeps {
  return {
    db,
    rename,
    redis: redisBullMQ,
    redisPrefix: REDIS_PREFIX,
    bullPrefix,
    kernelQueues: () => kernelQueueNames().map((n) => getPhysicalQueue(n)),
    cronSchedulerIds: async () =>
      (await getPhysicalQueue(KERNEL_QUEUE_CLASSES.cron.queueName).getJobSchedulers(0, -1)).map(
        (s) => s.key ?? s.id ?? "",
      ),
    search: meiliSearchCounter(getMeili(), effectiveIndexName()),
    env: processAppListEnv(),
    store: { countPackages: countStoredPackages },
    samples,
  }
}
