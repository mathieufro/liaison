// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * The app-id rename ledger (`kernel.app_rename_runs`, migration 0385).
 *
 * Append-only: a run's row is inserted with its final status (`applied` inside
 * the rename transaction, so the row exists iff the data was renamed; `failed`
 * in a transaction of its own after the rollback; `refused` when the gate
 * stops the run). Afterwards only its post steps change, and `finished_at` is
 * set when the last one is done. Nothing here changes a status or removes a
 * row, and the ledger is never a skip key: the schema state decides a run.
 * It is read by the older-release guard and by `--reverse-since`.
 */
import { and, desc, eq, sql } from "drizzle-orm"
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js"
import { extractRows } from "~/db"
import { type AppRenamePostStep, type AppRenameRunRow, appRenameRuns } from "~/db/schema/kernel"

/** The handle the ledger runs on: a privileged transaction (or a plain drizzle database). */
export type LedgerDb = Pick<
  PostgresJsDatabase,
  "select" | "selectDistinctOn" | "insert" | "update" | "execute"
>

export interface NewRenameRun {
  fromName: string
  toName: string
  direction: AppRenameRunRow["direction"]
  release: string
  status: AppRenameRunRow["status"]
  stats?: Record<string, unknown>
  /** Names of the steps still to run outside Postgres; each starts `pending`. */
  postSteps?: string[]
  reason?: string
  /** Defaults to the transaction's `now()`. */
  startedAt?: Date
}

/** Record a run with its final status; returns the row id. */
export async function insertRun(db: LedgerDb, run: NewRenameRun): Promise<string> {
  const postSteps: AppRenamePostStep[] = (run.postSteps ?? []).map((step) => ({
    step,
    outcome: "pending",
  }))
  const [row] = await db
    .insert(appRenameRuns)
    .values({
      fromName: run.fromName,
      toName: run.toName,
      direction: run.direction,
      release: run.release,
      status: run.status,
      stats: run.stats ?? {},
      postSteps,
      reason: run.reason ?? null,
      ...(run.startedAt ? { startedAt: run.startedAt } : {}),
      finishedAt: postSteps.length === 0 ? sql`now()` : null,
    })
    .returning({ id: appRenameRuns.id })
  if (!row) throw new Error("app_rename_runs: insert returned no row")
  return row.id
}

/**
 * Record a post step's outcome. `finished_at` is set when every step is done.
 * Throws when the run or the step does not exist.
 */
export async function markPostStep(
  db: LedgerDb,
  id: string,
  step: string,
  outcome: Exclude<AppRenamePostStep["outcome"], "pending">,
  detail?: string,
): Promise<void> {
  const [row] = await db
    .select({ postSteps: appRenameRuns.postSteps })
    .from(appRenameRuns)
    .where(eq(appRenameRuns.id, id))
    .for("update")
  if (!row) throw new Error(`app_rename_runs: no run ${id}`)
  if (!row.postSteps.some((s) => s.step === step)) {
    throw new Error(`app_rename_runs: run ${id} has no post step '${step}'`)
  }
  const postSteps = row.postSteps.map((s) =>
    s.step === step ? { step, outcome, ...(detail ? { detail } : {}) } : s,
  )
  const done = postSteps.every((s) => s.outcome === "done")
  await db
    .update(appRenameRuns)
    .set({ postSteps, finishedAt: done ? sql`now()` : null })
    .where(eq(appRenameRuns.id, id))
}

/** The latest `applied` run of a pair in one direction, or null. */
export async function latestApplied(
  db: LedgerDb,
  fromName: string,
  toName: string,
  direction: AppRenameRunRow["direction"],
): Promise<AppRenameRunRow | null> {
  const [row] = await db
    .select()
    .from(appRenameRuns)
    .where(
      and(
        eq(appRenameRuns.fromName, fromName),
        eq(appRenameRuns.toName, toName),
        eq(appRenameRuns.direction, direction),
        eq(appRenameRuns.status, "applied"),
      ),
    )
    .orderBy(desc(appRenameRuns.startedAt))
    .limit(1)
  return row ?? null
}

async function ledgerExists(db: LedgerDb): Promise<boolean> {
  const rows = extractRows<{ present: boolean }>(
    await db.execute(sql`SELECT to_regclass('kernel.app_rename_runs') IS NOT NULL AS present`),
  )
  return rows[0]?.present === true
}

/**
 * The latest `applied` row (by `started_at`) of every `(from_name, to_name)`
 * pair, either direction: where the data of each pair stands. A `failed` or
 * `refused` row changed no data, so it never hides an applied one (it is a
 * diagnostic only). `[]` on a database without the table (migrated by an
 * older release), so a caller there does not throw.
 */
export async function latestAppliedPerPair(db: LedgerDb): Promise<AppRenameRunRow[]> {
  if (!(await ledgerExists(db))) return []
  return db
    .selectDistinctOn([appRenameRuns.fromName, appRenameRuns.toName])
    .from(appRenameRuns)
    .where(eq(appRenameRuns.status, "applied"))
    .orderBy(appRenameRuns.fromName, appRenameRuns.toName, desc(appRenameRuns.startedAt))
}

/** Pairs whose latest `applied` run is a forward one started at or after `since`. */
export async function forwardAppliedSince(
  db: LedgerDb,
  since: Date,
): Promise<{ fromName: string; toName: string; startedAt: Date }[]> {
  return (await latestAppliedPerPair(db))
    .filter((r) => r.direction === "forward" && r.startedAt.getTime() >= since.getTime())
    .map((r) => ({ fromName: r.fromName, toName: r.toName, startedAt: r.startedAt }))
}
