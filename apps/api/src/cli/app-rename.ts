// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `bun run app:rename [--dry-run] [--reverse] [--offline] [--no-samples] <from>`
// `bun run app:rename --reverse-since <iso time> --offline`
//
// The operator side of an app-id rename (modules/apps/app-rename.ts). `<from>`
// names an entry of the rename registry; its `to` comes from there.
//
//  - `--dry-run` prints what a run would find and change (every place naming
//    the id with its class and count, rewrites per place, free-text mentions
//    left alone, env lists to edit, stored packages left behind, advisory
//    worker counts) and changes nothing: exit 0 when the run would proceed, 2
//    when an unclassified place or an index collision would refuse it.
//  - without it, the rename runs forward (normally the setup step does this).
//  - `--reverse` moves the data back; `--reverse-since` reverses every rename
//    applied at or after the time, the hook a rollback calls before it starts
//    an older release. Both require `--offline`: every process of this release
//    is stopped. Worker counts are read as an advisory check (a non-zero count
//    refuses; zero proves nothing: api processes have no workers).
//
// Runs under the migration lease on MIGRATION_DATABASE_URL, like migrate.ts,
// never the runtime role. It never touches drizzle's migration ledger: after a
// reverse, the previous release starts with LIAISON_ALLOW_OLDER_IMAGE=true.

import type { RenameOutcome, RenameRunOptions, ReverseSinceResult } from "~/modules/apps/app-rename"
import type { DiscoveryReport } from "~/modules/apps/app-rename-discover"
import type { AppRename } from "~/modules/apps/app-renames"

export const APP_RENAME_USAGE =
  "usage: app:rename [--dry-run] [--reverse] [--offline] [--no-samples] <from> | app:rename --reverse-since <iso time> --offline"

export const ROLLBACK_NOTE =
  "Data moved back. Start the previous release with LIAISON_ALLOW_OLDER_IMAGE=true."

export type AppRenameArgs =
  | {
      cmd: "run"
      from: string
      dryRun: boolean
      reverse: boolean
      offline: boolean
      samples: boolean
    }
  | { cmd: "reverse-since"; since: Date; offline: boolean }

export function parseAppRenameArgs(argv: readonly string[]): AppRenameArgs | string {
  const switches = new Set<string>()
  const positional: string[] = []
  let since: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    if (a === "--reverse-since") {
      since = argv[++i]
      if (!since) return APP_RENAME_USAGE
    } else if (["--dry-run", "--reverse", "--offline", "--no-samples"].includes(a)) {
      switches.add(a)
    } else if (a.startsWith("--")) {
      return `unknown option ${a}\n${APP_RENAME_USAGE}`
    } else positional.push(a)
  }
  if (since !== undefined) {
    const at = new Date(since)
    if (Number.isNaN(at.getTime())) return `--reverse-since: not a time: ${since}`
    if (positional.length > 0 || switches.has("--dry-run")) return APP_RENAME_USAGE
    return { cmd: "reverse-since", since: at, offline: switches.has("--offline") }
  }
  if (positional.length !== 1) return APP_RENAME_USAGE
  return {
    cmd: "run",
    from: positional[0] as string,
    dryRun: switches.has("--dry-run"),
    reverse: switches.has("--reverse"),
    offline: switches.has("--offline"),
    samples: !switches.has("--no-samples"),
  }
}

export interface AppRenameCliDeps {
  renames: readonly AppRename[]
  /** Runs `fn` holding the migration lease (the boot's setup step takes the same one). */
  lease<T>(fn: () => Promise<T>): Promise<T>
  /** BullMQ worker count per queue name (advisory). */
  workerCounts(queues: string[]): Promise<Record<string, number>>
  /** The kernel queue names. */
  kernelQueues(): string[]
  /** The `to` app's tool names and index manifest, from this image's catalog. */
  describe(to: string): Promise<Pick<RenameRunOptions, "tools" | "target">>
  run(opts: RenameRunOptions): Promise<RenameOutcome>
  reverseSince(since: Date): Promise<ReverseSinceResult>
  print(line: string): void
}

function printReport(report: DiscoveryReport, samples: boolean, print: (l: string) => void): void {
  print(`discovery: ${report.hits.length} place(s) in ${report.durationMs} ms`)
  for (const h of report.hits) {
    const cls = h.class
      ? h.class.kind === "keep"
        ? `keep/${h.class.why}`
        : h.class.kind
      : "UNCLASSIFIED"
    const cols = [h.location, cls, String(h.count)]
    if (samples) cols.push(h.samples.join(" | "))
    print(`  ${cols.join("\t")}`)
  }
  for (const c of report.collisions) print(`  COLLISION ${c}`)
}

async function offlineCheck(
  deps: AppRenameCliDeps,
  queues: string[],
): Promise<{ ok: boolean; counts: Record<string, number> }> {
  const counts = await deps.workerCounts(queues)
  deps.print(
    `workers (advisory; zero proves nothing): ${queues.map((q) => `${q}=${counts[q] ?? 0}`).join(" ")}`,
  )
  return { ok: Object.values(counts).every((n) => n === 0), counts }
}

/** Runs the command; returns the exit code. */
export async function runAppRenameCli(
  args: AppRenameArgs,
  deps: AppRenameCliDeps,
): Promise<number> {
  const { print } = deps
  if (args.cmd === "reverse-since") {
    if (!args.offline) {
      print("refused: --reverse-since needs --offline (stop every process of this release first)")
      return 1
    }
    const queues = [
      ...deps.renames.flatMap((r) => [`app-${r.from}`, `app-${r.to}`]),
      ...deps.kernelQueues(),
    ]
    const check = await offlineCheck(deps, queues)
    if (!check.ok) {
      print("refused: workers are running on these queues")
      return 1
    }
    print("precondition: every process of this release is stopped")
    const out = await deps.lease(() => deps.reverseSince(args.since))
    if (out.reversed.length === 0 && out.failed.length === 0) {
      print("reverse-since: nothing to reverse")
      return 0
    }
    for (const p of out.reversed) print(`reversed: ${p}`)
    for (const f of out.failed) print(`NOT reversed: ${f.pair}: ${f.reason}`)
    if (out.failed.length > 0) return 1
    print(ROLLBACK_NOTE)
    return 0
  }

  const entry = deps.renames.find((r) => r.from === args.from)
  if (!entry) {
    print(`'${args.from}' is not renamed by this release (no registry entry)`)
    return 1
  }
  if (args.reverse && !args.offline) {
    print("refused: --reverse needs --offline (stop every process of this release first)")
    return 1
  }
  const queues = [`app-${entry.from}`, `app-${entry.to}`, ...deps.kernelQueues()]
  if (args.offline || args.dryRun) {
    const check = await offlineCheck(deps, queues)
    if (args.offline && !check.ok) {
      print("refused: workers are running on these queues")
      return 1
    }
  }
  if (args.offline) print("precondition: every process of this release is stopped")
  const described = await deps.describe(entry.to)
  const opts: RenameRunOptions = {
    from: entry.from,
    to: entry.to,
    direction: args.reverse ? "reverse" : "forward",
    renames: deps.renames,
    dryRun: args.dryRun,
    ...described,
  }
  const outcome = args.dryRun ? await deps.run(opts) : await deps.lease(() => deps.run(opts))

  if (outcome.report) printReport(outcome.report, args.samples, print)
  if (args.dryRun) {
    const report = outcome.report
    for (const [loc, n] of Object.entries(outcome.stats?.locations ?? {})) {
      print(`would rewrite: ${loc}\t${n}`)
    }
    if (report) {
      const free = report.hits.filter(
        (h) => h.class?.kind === "keep" && h.class.why === "free-text",
      )
      print(
        `free text naming '${opts.direction === "forward" ? entry.from : entry.to}' (not rewritten): ${free.reduce((s, h) => s + h.count, 0)} in ${free.length} place(s)`,
      )
      for (const h of report.hits.filter((x) => x.class?.kind === "env-list")) {
        print(
          `env ${h.location.slice(4)} names the old id: edit it (it resolves to the new id until then)`,
        )
      }
      for (const h of report.hits.filter((x) => x.location.startsWith("store:"))) {
        print(
          `stored packages left under ${h.location.slice(6)} (${h.count}): remove once the rename is final`,
        )
      }
    }
    if (outcome.action === "refused") {
      print(`would be refused: ${outcome.reason ?? ""}`)
      return 2
    }
    const blocked = !!report && (report.unclassified.length > 0 || report.collisions.length > 0)
    print(
      blocked ? "would be refused: unclassified place(s) or collision(s) above" : "would proceed",
    )
    return blocked ? 2 : 0
  }

  print(`${opts.direction}: ${outcome.action}${outcome.reason ? `: ${outcome.reason}` : ""}`)
  if (outcome.postStepsFailed && outcome.postStepsFailed.length > 0) {
    print(`post steps failed (the next run resumes them): ${outcome.postStepsFailed.join(", ")}`)
  }
  if (outcome.action === "refused") return 2
  if (outcome.action === "failed") return 1
  if (args.reverse && outcome.action === "renamed") print(ROLLBACK_NOTE)
  return outcome.postStepsFailed && outcome.postStepsFailed.length > 0 ? 1 : 0
}

if (import.meta.main) {
  const parsed = parseAppRenameArgs(process.argv.slice(2))
  if (typeof parsed === "string") {
    console.error(parsed)
    process.exit(1)
  }
  // What `~/cli/cli-env` sets, before any import below reads it: a CLI process
  // never hosts job workers and logs synchronously before its exit.
  process.env.LIAISON_CLI = "1"
  const { preflightMigrationUrl, withMigrationLease } = await import("~/db/migrate")
  const url = process.env.MIGRATION_DATABASE_URL
  const preflight = preflightMigrationUrl(url, process.env.NODE_ENV)
  if (!preflight.ok || !url) {
    console.error(preflight.ok ? "MIGRATION_DATABASE_URL is not set" : preflight.error)
    process.exit(1)
  }
  const { sql } = await import("drizzle-orm")
  const { createPool } = await import("~/db/connection")
  const { getPhysicalQueue } = await import("~/infra/jobs/jobs")
  const { processDiscoverDeps, kernelQueueNames } = await import(
    "~/modules/apps/app-rename-discover"
  )
  const { postStepRunner, processPostStepDeps } = await import(
    "~/modules/apps/app-rename-post-steps"
  )
  const { runAppRename, reverseSince } = await import("~/modules/apps/app-rename")
  const { activeAppRenames } = await import("~/modules/apps/app-renames")
  const { currentCatalog } = await import("~/modules/apps/catalog-derivations")
  const { catalogManifest } = await import("~/modules/apps/catalog")
  const { describeRenameTarget, renameTargetOf } = await import("~/modules/apps/app-rename-gate")
  const { env } = await import("~/lib/env")
  const pool = createPool(2, url)
  type Tx = Parameters<Parameters<typeof pool.db.transaction>[0]>[0]
  const withTx = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    pool.db.transaction(async (tx) => {
      // The app schemas belong to liaison_admin: act as it when this login may.
      await tx.execute(
        sql`SELECT CASE WHEN pg_has_role(session_user, 'liaison_admin', 'MEMBER')
                        THEN set_config('role', 'liaison_admin', true) END`,
      )
      return fn(tx)
    })
  const catalog = await currentCatalog()
  // The image's bundled manifest first: a rename runs before its package is installed.
  const toolsOf = (to: string): readonly string[] | undefined => {
    const desc = catalogManifest(to) ?? catalog.find((d) => d.name === to)
    return desc ? renameTargetOf(desc).tools : undefined
  }
  // Samples are redacted outside id-valued places; `--no-samples` prints none.
  const renameDeps = {
    withTx,
    discoverDeps: (tx: Tx, rename: Parameters<typeof processDiscoverDeps>[1]) =>
      processDiscoverDeps(tx, rename, "redacted"),
    postSteps: postStepRunner(processPostStepDeps(withTx)),
    release: env.LIAISON_VERSION,
  }
  let code = 1
  try {
    code = await runAppRenameCli(parsed, {
      renames: activeAppRenames(),
      lease: (fn) => withMigrationLease(url, fn, { log: (line) => console.error(line) }),
      workerCounts: async (queues) =>
        Object.fromEntries(
          await Promise.all(
            queues.map(async (q) => [q, await getPhysicalQueue(q).getWorkersCount()] as const),
          ),
        ),
      kernelQueues: kernelQueueNames,
      describe: describeRenameTarget,
      run: (opts) => runAppRename(opts, renameDeps),
      reverseSince: (since) => reverseSince(since, { toolsOf }, renameDeps),
      print: (line) => console.log(line),
    })
  } catch (err) {
    console.error(err instanceof Error ? (err.stack ?? err.message) : String(err))
    code = 1
  } finally {
    await pool.client.end({ timeout: 5 })
  }
  process.exit(code)
}
