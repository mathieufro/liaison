// SPDX-License-Identifier: FSL-1.1-ALv2
//
// kernel.app_rename_runs: the append-only record of app-id rename runs. A row's
// status is fixed at insert; only its post steps (and the finish time they set)
// change. No runtime role may delete a row. Readers on a database without the
// table (migrated by an older release) get nothing instead of an error.
import { afterAll, describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { withSystemDb } from "~/db/privileged"
import * as ledger from "~/modules/apps/app-rename-ledger"
import {
  forwardAppliedSince,
  insertRun,
  latestApplied,
  latestAppliedPerPair,
  markPostStep,
} from "~/modules/apps/app-rename-ledger"

const MIGRATION = join(import.meta.dir, "../../db/migrations/0385_app_rename_runs.sql")

function privilegedUrl(): string {
  if (process.env.MIGRATION_DATABASE_URL) return process.env.MIGRATION_DATABASE_URL
  const base = process.env.DB_RESET_SUPERUSER_URL ?? "postgres://postgres:postgres@localhost:5432"
  const dbName = new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "")
  return `${base.replace(/\/$/, "")}/${dbName}`
}

const priv = postgres(privilegedUrl(), { max: 1, onnotice: () => {} })
type Tx = postgres.TransactionSql
class Rollback extends Error {}

async function rolledBack(fn: (tx: Tx) => Promise<void>): Promise<void> {
  await priv
    .begin(async (tx) => {
      await fn(tx)
      throw new Rollback()
    })
    .catch((err) => {
      if (!(err instanceof Rollback)) throw err
    })
}

// Pairs of this run only: the table is instance-wide and outlives a test.
const tag = crypto.randomUUID().slice(0, 8)
const pair = (n: number) => ({
  fromName: `rename-alpha-${tag}-${n}`,
  toName: `rename-beta-${tag}-${n}`,
})

afterAll(async () => {
  // The superuser login is the only one that may remove rows (cleanup only).
  await priv`DELETE FROM kernel.app_rename_runs WHERE from_name LIKE ${`rename-alpha-${tag}-%`}`
  await priv.end()
})

describe("app_rename_runs", () => {
  it("an applied run with two post steps finishes when both are done", async () => {
    const id = await withSystemDb("t", (db) =>
      insertRun(db, {
        ...pair(1),
        direction: "forward",
        release: "test",
        status: "applied",
        postSteps: ["queue-move", "search-reindex"],
      }),
    )
    await withSystemDb("t", (db) => markPostStep(db, id, "queue-move", "done"))
    let row = await withSystemDb("t", (db) =>
      latestApplied(db, pair(1).fromName, pair(1).toName, "forward"),
    )
    expect(row?.finishedAt).toBeNull()
    expect(row?.postSteps.map((s) => [s.step, s.outcome])).toEqual([
      ["queue-move", "done"],
      ["search-reindex", "pending"],
    ])
    await withSystemDb("t", (db) => markPostStep(db, id, "search-reindex", "done"))
    row = await withSystemDb("t", (db) =>
      latestApplied(db, pair(1).fromName, pair(1).toName, "forward"),
    )
    expect(row?.finishedAt).toBeInstanceOf(Date)
    expect(row?.status).toBe("applied")
  })

  it("exposes no function that changes a status or deletes a row", () => {
    expect(Object.keys(ledger).sort()).toEqual([
      "forwardAppliedSince",
      "insertRun",
      "latestApplied",
      "latestAppliedPerPair",
      "markPostStep",
    ])
  })

  it("its migration runs again as a no-op", async () => {
    const statements = readFileSync(MIGRATION, "utf8")
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter((s) => s.replace(/--.*$/gm, "").trim() !== "")
    await rolledBack(async (tx) => {
      const [before] = await tx<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM kernel.app_rename_runs`
      for (const s of statements) await tx.unsafe(s)
      for (const s of statements) await tx.unsafe(s)
      const [after] = await tx<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM kernel.app_rename_runs`
      expect(after?.n).toBe(before?.n)
    })
  })

  it("no runtime role may delete or truncate a row", async () => {
    const rows = await priv<{ role: string; del: boolean }[]>`
      SELECT r AS role,
             has_table_privilege(r, 'kernel.app_rename_runs', 'DELETE')
               OR has_table_privilege(r, 'kernel.app_rename_runs', 'TRUNCATE') AS del
        FROM unnest(ARRAY['liaison_admin', 'liaison_app', 'liaison_rls', 'liaison_request']) AS r
       WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)`
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.filter((r) => r.del).map((r) => r.role)).toEqual([])
    const id = await withSystemDb("t", (db) =>
      insertRun(db, {
        ...pair(2),
        direction: "forward",
        release: "test",
        status: "refused",
        reason: "x",
      }),
    )
    const refused = await withSystemDb("t", (db) =>
      db.execute(`DELETE FROM kernel.app_rename_runs WHERE id = '${id}'`),
    ).then(
      () => "deleted",
      (err: unknown) =>
        err instanceof Error && err.cause instanceof Error ? err.cause.message : String(err),
    )
    expect(refused).toMatch(/permission denied/)
  })

  it("latestAppliedPerPair returns nothing on a database without the table", async () => {
    // One connection, so the rename and the read share the transaction.
    const one = postgres(privilegedUrl(), { max: 1, onnotice: () => {} })
    try {
      await one.unsafe("BEGIN")
      await one.unsafe("ALTER TABLE kernel.app_rename_runs RENAME TO app_rename_runs_gone")
      expect(await latestAppliedPerPair(drizzle(one))).toEqual([])
    } finally {
      await one.unsafe("ROLLBACK")
      await one.end()
    }
  })

  it("forwardAppliedSince names a pair whose latest applied run is a forward one since t", async () => {
    const t = new Date("2026-06-01T00:00:00Z")
    const at = (iso: string) => new Date(iso)
    await withSystemDb("t", async (db) => {
      // 3: forward applied after t -> named.
      await insertRun(db, {
        ...pair(3),
        direction: "forward",
        release: "test",
        status: "applied",
        startedAt: at("2026-06-02T00:00:00Z"),
      })
      // 4: forward applied after t, then reversed -> not named.
      await insertRun(db, {
        ...pair(4),
        direction: "forward",
        release: "test",
        status: "applied",
        startedAt: at("2026-06-02T00:00:00Z"),
      })
      await insertRun(db, {
        ...pair(4),
        direction: "reverse",
        release: "test",
        status: "applied",
        startedAt: at("2026-06-03T00:00:00Z"),
      })
      // 5: the latest row is a failed run -> not named.
      await insertRun(db, {
        ...pair(5),
        direction: "forward",
        release: "test",
        status: "failed",
        startedAt: at("2026-06-02T00:00:00Z"),
        reason: "boom",
      })
      // 7: forward applied after t, then a failed reverse (changed nothing) -> named.
      await insertRun(db, {
        ...pair(7),
        direction: "forward",
        release: "test",
        status: "applied",
        startedAt: at("2026-06-02T00:00:00Z"),
      })
      await insertRun(db, {
        ...pair(7),
        direction: "reverse",
        release: "test",
        status: "failed",
        startedAt: at("2026-06-03T00:00:00Z"),
        reason: "boom",
      })
      // 8: forward applied after t, then a refused forward (both schemas) -> named.
      await insertRun(db, {
        ...pair(8),
        direction: "forward",
        release: "test",
        status: "applied",
        startedAt: at("2026-06-02T00:00:00Z"),
      })
      await insertRun(db, {
        ...pair(8),
        direction: "forward",
        release: "test",
        status: "refused",
        startedAt: at("2026-06-04T00:00:00Z"),
        reason: "both_schemas",
      })
      // 6: forward applied before t -> not named.
      await insertRun(db, {
        ...pair(6),
        direction: "forward",
        release: "test",
        status: "applied",
        startedAt: at("2026-05-01T00:00:00Z"),
      })
    })
    const named = await withSystemDb("t", (db) => forwardAppliedSince(db, t))
    const candidates = [3, 4, 5, 6, 7, 8].map((n) => pair(n).fromName)
    const mine = named.filter((p) => candidates.includes(p.fromName)).map((p) => p.fromName)
    expect(mine.sort()).toEqual([pair(3).fromName, pair(7).fromName, pair(8).fromName].sort())
    const latest = await withSystemDb("t", (db) => latestAppliedPerPair(db))
    const four = latest.find((r) => r.fromName === pair(4).fromName)
    expect(four?.direction).toBe("reverse")
  })
})
