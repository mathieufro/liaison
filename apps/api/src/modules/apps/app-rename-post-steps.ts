// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * The steps of an app-id rename outside Postgres, run after the rename
 * transaction committed (and resumed by the next run when one was cut short):
 *
 *  1. `queue-move`: the source app queue's pending jobs (waiting, delayed,
 *     prioritized, waiting-children) are added to the target app queue with
 *     the same name, data (the id rewritten where a value IS the id), attempts,
 *     backoff, priority and remaining delay, the fan-out job id rewritten; then
 *     removed. With nothing pending left, the old queue is obliterated so its
 *     finished jobs and bookkeeping keys go too. An active job fails the step
 *     (the old release must be stopped).
 *  2. `job-data`: pending kernel-queue jobs whose payload names the id at a
 *     classified path are rewritten in place (same id, delay and attempts);
 *     those of a `job-resync` class (fan-out ticks) are removed with their
 *     scheduler, which the boot's scheduler sync creates again, and the
 *     class's finished ticks naming the id are removed too.
 *  3. `schedulers`: the source app's fan-out schedulers are removed (the
 *     target's come from the catalog at boot).
 *  4. `search`: the source app's documents are deleted and a rebuild is asked
 *     for, so the target app's documents (and documents read with its scopes)
 *     are indexed again under the new id.
 *  5. `redis-flush`: keys of flush-class families naming the id are deleted,
 *     by full name, under this process's prefix only.
 *  6. `verify`: the queues, kernel job payloads, search documents and Redis
 *     keys hold no rewrite-class hit of the source id, and no moved job keeps
 *     a fan-out id or `_fanout.app` of the source.
 * Each step is idempotent and recorded on the run's ledger row as it ends.
 */
import type { Job, JobType, Queue } from "bullmq"
import { eq } from "drizzle-orm"
import type { Redis } from "ioredis"
import { appRenameRuns } from "~/db/schema/kernel"
import { getPhysicalQueue } from "~/infra/jobs/jobs"
import { effectiveIndexName, getMeili } from "~/infra/search/client"
import { appsLogger as log } from "~/lib/logger"
import { REDIS_PREFIX, redisBullMQ } from "~/lib/redis"
import type { PostStepRunner, RenameTx } from "~/modules/apps/app-rename"
import { formRegex, locationClass, resyncMatches, rewrite } from "~/modules/apps/app-rename-classes"
import {
  type DiscoverDeps,
  discover,
  kernelQueueNames,
  processDiscoverDeps,
} from "~/modules/apps/app-rename-discover"
import { markPostStep } from "~/modules/apps/app-rename-ledger"

/** The post steps a run records, in order. */
export const POST_STEPS = [
  "queue-move",
  "job-data",
  "schedulers",
  "search",
  "redis-flush",
  "verify",
] as const
export type PostStep = (typeof POST_STEPS)[number]

/** Jobs that will still run (a paused queue's jobs are its waiting ones). */
const PENDING: JobType[] = ["waiting", "delayed", "prioritized", "waiting-children"]
/** Jobs that ran: kept as history, except the ticks a `job-resync` class re-creates. */
const FINISHED: JobType[] = ["completed", "failed"]
const PAGE = 500

export interface SearchOps {
  /** Delete the documents of app `id`; the orgs they belonged to. */
  deleteByApp(id: string): Promise<{ deleted: number; orgs: string[] }>
  /** Ask for the documents to be indexed again (after registration under the new id). */
  reindex(reason: string, orgs: string[]): Promise<void>
}

export interface PostStepDeps {
  withTx<T>(fn: (tx: RenameTx) => Promise<T>): Promise<T>
  discoverDeps(tx: RenameTx, rename: DiscoverDeps["rename"]): DiscoverDeps
  queue(name: string): Queue
  kernelQueues(): Queue[]
  removeSchedulers(app: string): Promise<number>
  /** Null when search is off: the step is recorded as skipped. */
  search: SearchOps | null
  /** An UNPREFIXED client: keys by full name. */
  redis: Pick<Redis, "scan" | "del">
  redisPrefix: string
}

let failStep: PostStep | null = null

/** Test hook: make one step fail (once per call of the runner) as if it threw. */
export const AppRenamePostStepsTestAccess = {
  failStep(step: PostStep | null): void {
    failStep = step
  },
}

/** Rewrite every string leaf that IS `src` (exact), anywhere in a job payload. */
function rewriteIdLeaves(value: unknown, src: string, dst: string): unknown {
  if (typeof value === "string") return value === src ? dst : value
  if (Array.isArray(value)) return value.map((v) => rewriteIdLeaves(v, src, dst))
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, rewriteIdLeaves(v, src, dst)]),
    )
  }
  return value
}

/**
 * A moved job's id, the same on every attempt so the move is idempotent (an add
 * whose id exists in the new queue is a no-op): a fan-out id names the new id,
 * a BullMQ counter id becomes `rn-<old id>-<n>`, any other custom id is kept.
 * A move cut between the add and the remove then never runs a job twice.
 */
function movedJobId(id: string | undefined, src: string, dst: string): string | undefined {
  if (!id) return undefined
  if (/^\d+$/.test(id)) return `rn-${src}-${id}`
  return id.startsWith(`fo.${src}.`) ? `fo.${dst}.${id.slice(`fo.${src}.`.length)}` : id
}

async function eachPending(queue: Queue, fn: (job: Job) => Promise<void>): Promise<void> {
  // Pages from 0 each time: a moved job leaves the source queue.
  for (;;) {
    const jobs = (await queue.getJobs(PENDING, 0, PAGE - 1)).filter((j): j is Job => !!j)
    for (const job of jobs) await fn(job)
    if (jobs.length < PAGE) return
  }
}

async function queueMove(deps: PostStepDeps, src: string, dst: string): Promise<string> {
  const from = deps.queue(`app-${src}`)
  const to = deps.queue(`app-${dst}`)
  const active = (await from.getJobCounts("active")).active ?? 0
  if (active > 0)
    throw new Error(`${active} active job(s) on app-${src}: stop the old release first`)
  let moved = 0
  let undeduped = 0
  await eachPending(from, async (job) => {
    // A flow's parent or child cannot be re-added alone (removing a parent
    // removes its children): refused, the step fails and says which.
    if (job.parent || job.parentKey || (await job.getState()) === "waiting-children") {
      throw new Error(`job ${job.id} on app-${src} is part of a flow: move it by hand, then rerun`)
    }
    const now = Date.now()
    const remaining = Math.max(0, job.timestamp + (job.delay ?? 0) - now)
    const jobId = movedJobId(job.id, src, dst)
    // A job of the new queue (not this job's own earlier move) already holding
    // the dedup id would turn the add into a no-op and the remove into a drop:
    // that job moves without the dedup id, and the step's result counts it.
    const dedupId = job.opts.deduplication?.id
    const holder = dedupId ? await to.getDeduplicationJobId(dedupId) : null
    const held = holder !== null && holder !== jobId
    if (held) {
      undeduped++
      log.warn(
        { alert: "app_rename_dedup_held", src, dst, jobId: job.id, dedupId, holder },
        "App rename queue move: the dedup id is held in the new queue; moved without it",
      )
    }
    await to.add(job.name, rewriteIdLeaves(job.data, src, dst), {
      ...(jobId ? { jobId } : {}),
      // Later enqueues of the same work keep deduplicating against it.
      ...(dedupId && !held ? { deduplication: { id: dedupId } } : {}),
      ...(job.opts.attempts !== undefined ? { attempts: job.opts.attempts } : {}),
      ...(job.opts.backoff !== undefined ? { backoff: job.opts.backoff } : {}),
      ...(job.opts.priority ? { priority: job.opts.priority } : {}),
      ...(job.opts.removeOnComplete !== undefined
        ? { removeOnComplete: job.opts.removeOnComplete }
        : {}),
      ...(job.opts.removeOnFail !== undefined ? { removeOnFail: job.opts.removeOnFail } : {}),
      ...(remaining > 0 ? { delay: remaining } : {}),
    })
    await job.remove()
    moved++
  })
  const finished = await from.getJobCounts("completed", "failed")
  await from.obliterate({ force: true })
  const held =
    undeduped > 0 ? ` (${undeduped} whose dedup id app-${dst} already held: moved without it)` : ""
  return `moved ${moved}${held}; dropped ${finished.completed ?? 0} completed, ${finished.failed ?? 0} failed`
}

async function jobData(
  deps: PostStepDeps,
  rename: DiscoverDeps["rename"],
  src: string,
  dst: string,
): Promise<string> {
  const re = formRegex(src)
  let n = 0
  const drops: { queue: Queue; job: Job }[] = []
  for (const queue of deps.kernelQueues()) {
    for (let start = 0; ; start += PAGE) {
      const jobs = (await queue.getJobs(PENDING, start, start + PAGE - 1)).filter(
        (j): j is Job => !!j,
      )
      for (const job of jobs) {
        if (!re.test(JSON.stringify(job.data))) continue
        const cls = locationClass(`job:${queue.name}:${job.name}`, rename)
        if (cls?.kind === "job-resync") {
          if (resyncMatches(cls, job.data, src)) drops.push({ queue, job })
          continue
        }
        if (cls?.kind !== "job-data") continue
        const next = rewrite(cls, job.data, src, dst)
        if (next === job.data) continue
        await job.updateData(next)
        n++
      }
      if (jobs.length < PAGE) break
    }
  }
  // Finished ticks of a `job-resync` class (cron tick records the queue's
  // retention trims soon anyway) still name the id in their keys: removed now.
  const finished: Job[] = []
  for (const queue of deps.kernelQueues()) {
    for (let start = 0; ; start += PAGE) {
      const jobs = (await queue.getJobs(FINISHED, start, start + PAGE - 1)).filter(
        (j): j is Job => !!j,
      )
      for (const job of jobs) {
        const cls = locationClass(`job:${queue.name}:${job.name}`, rename)
        if (cls?.kind === "job-resync" && resyncMatches(cls, job.data, src)) finished.push(job)
      }
      if (jobs.length < PAGE) break
    }
  }
  // Removed after the scan, so the pages it read did not shift under it.
  const schedulers = new Set<string>()
  let dropped = 0
  for (const { queue, job } of drops) {
    const scheduler = schedulerOf(job)
    if (scheduler && !schedulers.has(`${queue.name}\u0000${scheduler}`)) {
      schedulers.add(`${queue.name}\u0000${scheduler}`)
      await queue.removeJobScheduler(scheduler)
    }
    // Removing a scheduler drops its delayed run; a run already waiting stays.
    if (job.id && (await queue.getJob(job.id))) await job.remove()
    dropped++
  }
  for (const job of finished) await job.remove()
  const ended = finished.length > 0 ? `; removed ${finished.length} finished tick(s)` : ""
  return drops.length > 0
    ? `rewrote ${n}; dropped ${dropped} scheduled job(s) and ${schedulers.size} scheduler(s), re-created by the boot's scheduler sync${ended}`
    : `rewrote ${n}${ended}`
}

/** The scheduler a scheduled job came from (`repeat:<scheduler>:<millis>`), if any. */
function schedulerOf(job: Job): string | undefined {
  if (job.repeatJobKey) return job.repeatJobKey
  return /^repeat:(.+):\d+$/.exec(job.id ?? "")?.[1]
}

async function redisFlush(
  deps: PostStepDeps,
  rename: DiscoverDeps["rename"],
  src: string,
): Promise<string> {
  const re = formRegex(src)
  const prefix = deps.redisPrefix
  let cursor = "0"
  let n = 0
  const glob = `${prefix.replace(/[*?[\]\\]/g, "\\$&")}*`
  do {
    const [next, keys] = await deps.redis.scan(cursor, "MATCH", glob, "COUNT", 500)
    cursor = next
    for (const full of keys) {
      if (!full.startsWith(prefix)) continue
      const key = full.slice(prefix.length)
      if (!re.test(key)) continue
      const family = key.split(":")[0] ?? key
      if (locationClass(`redis:${family}`, rename)?.kind !== "redis-flush") continue
      n += await deps.redis.del(full)
    }
  } while (cursor !== "0")
  return `deleted ${n}`
}

/** What still names `src` where a post step acts; [] when the steps are done. */
async function verify(
  deps: PostStepDeps,
  rename: DiscoverDeps["rename"],
  src: string,
  dst: string,
): Promise<string[]> {
  const report = await deps.withTx((tx) =>
    discover(src, deps.discoverDeps(tx, rename), ["queues", "jobs", "search", "redis"]),
  )
  const left = report.hits
    .filter((h) => h.count > 0)
    .filter((h) => {
      const kind = h.class?.kind
      if (kind === "search") return !h.location.endsWith(":scopes") // rebuilt by the requested rebuild
      return (
        kind === "queue" ||
        kind === "job-data" ||
        kind === "job-resync" ||
        kind === "redis-flush" ||
        kind === undefined
      )
    })
    .map((h) => `${h.location} (${h.count})`)
  // Moved jobs are checked by their own fields, not by the token regex.
  await eachPendingRead(deps.queue(`app-${dst}`), (job) => {
    const fanoutApp =
      job.data && typeof job.data === "object" && "_fanout" in job.data
        ? (job.data._fanout as { app?: unknown } | null)?.app
        : undefined
    if (job.id?.startsWith(`fo.${src}.`) || fanoutApp === src) left.push(`app-${dst} job ${job.id}`)
  })
  return left
}

async function eachPendingRead(queue: Queue, fn: (job: Job) => void): Promise<void> {
  for (let start = 0; ; start += PAGE) {
    const jobs = (await queue.getJobs(PENDING, start, start + PAGE - 1)).filter(
      (j): j is Job => !!j,
    )
    for (const job of jobs) fn(job)
    if (jobs.length < PAGE) return
  }
}

/** The post-step runner for `runAppRename`, wired to `deps`. */
export function postStepRunner(deps: PostStepDeps): PostStepRunner {
  return async ({ runId, src, dst, rename }) => {
    const row = await deps.withTx(async (tx) => {
      const [r] = await tx
        .select({ postSteps: appRenameRuns.postSteps })
        .from(appRenameRuns)
        .where(eq(appRenameRuns.id, runId))
      return r
    })
    const done = new Set(
      (row?.postSteps ?? []).filter((s) => s.outcome === "done").map((s) => s.step),
    )
    const injected = failStep
    for (const step of POST_STEPS) {
      if (done.has(step)) continue
      let detail: string
      try {
        if (injected === step) {
          failStep = null
          throw new Error(`injected failure of post step ${step}`)
        }
        detail = await runStep(step, deps, rename, src, dst)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        log.error(
          { alert: "app_rename_post_step_failed", runId, step, src, dst, err },
          "App rename post step failed: the next run resumes it",
        )
        await deps.withTx((tx) => markPostStep(tx, runId, step, "failed", message.slice(0, 2000)))
        return { done: false, failed: [step] }
      }
      await deps.withTx((tx) => markPostStep(tx, runId, step, "done", detail))
    }
    return { done: true, failed: [] }
  }
}

async function runStep(
  step: PostStep,
  deps: PostStepDeps,
  rename: DiscoverDeps["rename"],
  src: string,
  dst: string,
): Promise<string> {
  switch (step) {
    case "queue-move":
      return queueMove(deps, src, dst)
    case "job-data":
      return jobData(deps, rename, src, dst)
    case "schedulers":
      return `removed ${await deps.removeSchedulers(src)}`
    case "search": {
      if (!deps.search) return "skipped: search disabled"
      const { deleted, orgs } = await deps.search.deleteByApp(src)
      await deps.search.reindex(`app rename ${src} -> ${dst}`, orgs)
      return `deleted ${deleted} in ${orgs.length} org(s); rebuild requested`
    }
    case "redis-flush":
      return redisFlush(deps, rename, src)
    case "verify": {
      const left = await verify(deps, rename, src, dst)
      if (left.length > 0) throw new Error(`still naming ${src}: ${left.join(", ")}`)
      return "clean"
    }
  }
}

/** Search operations on one Meilisearch index. */
export function meiliSearchOps(
  meili: Pick<ReturnType<typeof getMeili>, "index" | "tasks">,
  indexName: string,
  reindex: SearchOps["reindex"],
): SearchOps {
  return {
    async deleteByApp(id) {
      const index = meili.index(indexName)
      const filter = `app = ${JSON.stringify(id)}`
      let found: {
        estimatedTotalHits?: number
        facetDistribution?: Record<string, Record<string, number>>
      }
      try {
        found = await index.search("", { filter, facets: ["org_id"], limit: 0 })
      } catch (err) {
        if (err instanceof Error && "cause" in err && isIndexNotFound(err.cause)) {
          return { deleted: 0, orgs: [] }
        }
        throw err
      }
      const deleted = found.estimatedTotalHits ?? 0
      if (deleted > 0) {
        const task = await index.deleteDocuments({ filter })
        await meili.tasks.waitForTask(task.taskUid)
      }
      return { deleted, orgs: Object.keys(found.facetDistribution?.org_id ?? {}) }
    },
    reindex,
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

/** The post steps wired to this process's queues, Redis, search and schedulers. */
export function processPostStepDeps(
  withTx: PostStepDeps["withTx"],
  samples: DiscoverDeps["samples"] = "redacted",
): PostStepDeps {
  return {
    withTx,
    discoverDeps: (tx, rename) => processDiscoverDeps(tx, rename, samples),
    queue: (name) => getPhysicalQueue(name),
    kernelQueues: () => kernelQueueNames().map((n) => getPhysicalQueue(n)),
    removeSchedulers: async (app) => {
      const { syncAppCronFanoutForApp } = await import("~/infra/jobs/fanout-runtime")
      return (await syncAppCronFanoutForApp(app, null)).removed
    },
    search: meiliSearchOps(getMeili(), effectiveIndexName(), async (reason) => {
      // Recorded for the worker even before it registers; a refused request
      // throws, so the step stays failed and the next run asks again.
      const { enqueueIndexRebuild } = await import("~/modules/search/reindex")
      await enqueueIndexRebuild(reason)
    }),
    redis: redisBullMQ,
    redisPrefix: REDIS_PREFIX,
  }
}
