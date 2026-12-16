// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The setup step applies the catalog's instance-wide derivations (A4): the
// kernel.files SELECT policy and the search index check. It runs before every
// server start, so a second run with the same catalog must write nothing: no
// policy DDL, no Meilisearch settings write (M4). And a rebuild requested with
// no org registered (an activation in a fresh process) builds every catalog
// parent, not a kernel-only policy (S23).
import { afterAll, describe, expect, it } from "bun:test"
import { sql } from "~/db/connection"
import { applyCatalogDerivations, reconcileExitCode } from "~/db/reconcile-catalog-boot"
import { filesSelectPolicyRebuildStats, rebuildFilesSelectPolicy } from "~/infra/boot-phase10"
import { getJobQueue } from "~/infra/jobs/jobs"
import { effectiveIndexName, getMeili } from "~/infra/search/client"
import { resetAppRegistries } from "~/modules/apps/app-registries"
import { RenameLedgerUnreadableError, runRenamesAtBoot } from "~/modules/apps/app-rename-gate"
import { catalogFileParents, currentCatalog } from "~/modules/apps/catalog-derivations"
import type { AppDescriptor } from "~/modules/apps/runtime"
import { REBUILD_JOB } from "~/modules/search/reindex"

const FIXTURE_APP = "fxcatalogbump"

/** A catalog bump: an app whose entity's files hang off a real table. */
const bumpedApp: AppDescriptor = {
  name: FIXTURE_APP,
  version: "1.0.0",
  _format: "manifest",
  entities: {
    member: {
      labelField: "name",
      handlePrefix: "m",
      fileParent: {
        tableName: "users",
        schemaRef: "kernel",
        joinOn: "id",
        readScope: `${FIXTURE_APP}:members:read`,
        writeScope: `${FIXTURE_APP}:members:write`,
      },
    },
  },
}

async function livePolicy(): Promise<{ oid: number; qual: string } | undefined> {
  const rows = await sql<{ oid: number; qual: string }[]>`
    SELECT p.oid::int AS oid, pg_get_expr(p.polqual, p.polrelid) AS qual
    FROM pg_policy p
    WHERE p.polrelid = 'kernel.files'::regclass AND p.polname = 'files_select'`
  return rows[0]
}

/** Settings writes Meilisearch has recorded for the live index. */
async function settingsWrites(): Promise<number> {
  const tasks = await getMeili().tasks.getTasks({
    indexUids: [effectiveIndexName()],
    types: ["settingsUpdate"],
    limit: 1000,
  })
  return tasks.results.length
}

async function tableExists(schemaRef: string, tableName: string): Promise<boolean> {
  const [row] = await sql<{ present: boolean }[]>`
    SELECT to_regclass(${`"${schemaRef}"."${tableName}"`}) IS NOT NULL AS present`
  return row?.present === true
}

/**
 * The boot pass finds the test index's shape drifted and enqueues the full search rebuild
 * (`search-reindex-full`, retried for minutes when it finds the lock held). A test process
 * hosts the job workers, so the rebuild left behind ran during the next files of a batch and
 * held RLS transactions in their tests (rls-session.test.ts read pool-diag's inFlight at 1
 * between two runs, 2026-12-04 nightly). The file waits for a running rebuild and removes
 * the job, whatever its state, before it ends.
 */
async function settleSearchRebuild(): Promise<void> {
  const queue = getJobQueue("kernel", REBUILD_JOB)
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const job = await queue.getJob(REBUILD_JOB)
    if (!job) return
    if (!(await job.isActive())) {
      // A worker may take it between the read and the remove: then wait for it again.
      const removed = await job.remove().then(
        () => true,
        () => false,
      )
      if (removed) return
    }
    await Bun.sleep(100)
  }
  throw new Error(
    "the search rebuild this file's boot passes enqueued was still running after 60 s",
  )
}

afterAll(async () => {
  await rebuildFilesSelectPolicy()
  await settleSearchRebuild()
}, 90_000)

describe("the setup step's catalog derivations", () => {
  it("applies a new catalog app's file parent", async () => {
    const catalog = await currentCatalog()
    expect(await applyCatalogDerivations([...catalog, bumpedApp])).toBe(true)
    expect((await livePolicy())?.qual).toContain(`'${FIXTURE_APP}'`)

    // The next catalog without it drops it again.
    expect(await applyCatalogDerivations(catalog)).toBe(true)
    expect((await livePolicy())?.qual).not.toContain(`'${FIXTURE_APP}'`)
  }, 60_000)

  it("fails when the policy could not be applied (kernel.files lock never granted)", async () => {
    const catalog = await currentCatalog()
    expect(await applyCatalogDerivations(catalog)).toBe(true)
    const holder = await sql.reserve()
    try {
      await holder`BEGIN`
      await holder`SELECT 1 FROM kernel.files LIMIT 1`
      expect(
        await applyCatalogDerivations([...catalog, bumpedApp], {
          lockTimeoutMs: 100,
          maxAttempts: 2,
          backoffMs: 10,
        }),
      ).toBe(false)
    } finally {
      await holder`ROLLBACK`
      holder.release()
    }
    expect((await livePolicy())?.qual).not.toContain(`'${FIXTURE_APP}'`)
  }, 60_000)

  it("a second run with the same catalog issues no policy DDL and no search settings write", async () => {
    expect(await applyCatalogDerivations()).toBe(true)
    // Meili applies settings asynchronously: let the first run's tasks land.
    await Bun.sleep(500)
    const policyBefore = await livePolicy()
    const appliedBefore = filesSelectPolicyRebuildStats.applied
    const writesBefore = await settingsWrites()

    expect(await applyCatalogDerivations()).toBe(true)
    await Bun.sleep(500)

    expect(filesSelectPolicyRebuildStats.applied).toBe(appliedBefore)
    expect(await livePolicy()).toEqual(policyBefore)
    expect(await settingsWrites()).toBe(writesBefore)
  }, 60_000)

  it("a rebuild with no org registered builds every catalog parent whose table exists", async () => {
    resetAppRegistries()
    await rebuildFilesSelectPolicy()
    const qual = (await livePolicy())?.qual ?? ""
    const parents = catalogFileParents(await currentCatalog())
    const present = []
    for (const p of parents) {
      if (await tableExists(p.schemaRef, p.tableName)) present.push(p)
    }
    // More than the kernel's own three: the app parents are there.
    expect(present.length).toBeGreaterThan(3)
    for (const p of present) {
      expect(qual).toContain(`'${p.app}'`)
      expect(qual).toContain(`'${p.entityType}'`)
    }
  }, 60_000)
})

describe("the setup step's exit code", () => {
  it("a failed app (a pending app-id rename included) stops only a strict step", () => {
    expect(reconcileExitCode(true, false)).toBe(0)
    expect(reconcileExitCode(true, true)).toBe(0)
    expect(reconcileExitCode(false, false)).toBe(0)
    expect(reconcileExitCode(false, true)).toBe(1)
  })

  it("the older-release rename guard stops the step in both modes", () => {
    expect(reconcileExitCode(false, false, true)).toBe(1)
    expect(reconcileExitCode(false, true, true)).toBe(1)
  })

  it("an unreadable rename ledger fails the guard closed, before any rename runs", async () => {
    let ran = false
    const entry = { from: "rename-alpha", to: "rename-beta", webhookAlias: true, toolAliasDays: 60 }
    const out = runRenamesAtBoot([entry], {
      readLedger: async () => {
        throw new Error("connection refused")
      },
      describe: async () => ({}),
      run: async () => {
        ran = true
        return { action: "nothing" }
      },
    })
    await expect(out).rejects.toBeInstanceOf(RenameLedgerUnreadableError)
    await expect(out).rejects.toThrow("rename_ledger_unreadable")
    expect(ran).toBe(false)
  })
})
