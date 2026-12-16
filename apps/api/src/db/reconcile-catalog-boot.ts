// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Boot-time first-party catalog reconcile.
 *
 * Why this exists: `apps_installed` / `apps_active_version` are DB rows —
 * durable across a container rebuild — while the unpacked `.liaisonapp`
 * bundle under the install root (`/var/lib/liaison/apps/<name>/<version>/`)
 * lives on the CONTAINER FILESYSTEM. A fresh image rebuild (or a
 * non-persisted install-root volume) starts with an EMPTY install root even
 * though the DB still believes every previously-enabled catalog app
 * (boxtal/invoicing/ads/pennylane/shopify/social/...) is installed. The
 * runtime then silently fails to load those apps — they vanish from the Apps
 * UI until an operator manually reinstalls them.
 *
 * `reconcileCatalogApps` (modules/apps/catalog.ts) repairs both the on-disk
 * bundle and the DB row for every catalog app enabled by at least one org, by
 * re-running the same idempotent `installCatalogApp` install path the Apps UI
 * uses. This script is the boot CMD wiring for it: run once, right after
 * migrations apply and before the server starts accepting traffic.
 *
 * FAIL-SOFT ON SERVER START: a reconcile error is logged loudly (stderr + a fatal
 * log line) but must NEVER block server startup — losing a bundled app's
 * on-disk bundle is recoverable (reinstall from Apps UI), while refusing to
 * boot the whole API because of it is not an acceptable trade. This mirrors
 * the existing best-effort boot steps in index.ts (e.g. Google login
 * provider reconcile, MCP-client boot). The deploy's `migrate` one-shot is
 * the exception: it runs with `--strict` (reconcileExitCode below).
 *
 * `installedBy` attribution: reconcileCatalogApps prefers the previously
 * installed app's own `installedBy` when a stale row exists (the common
 * case). NIL_UUID is only the fallback for an enabled-but-never-installed
 * app with no prior row to inherit from — same sentinel already used for
 * "no real human actor" attribution elsewhere (cli/tickets/import.ts,
 * db/rls.ts, db/privileged.ts).
 */

// This one-shot script is not a job host (infra/jobs/jobs.ts,
// hostJobWorkers): app registration records handlers but creates no BullMQ
// worker, so it never consumes the server's queue jobs.
import { withMigrationLease } from "~/db/migrate"
import { withSystemDb } from "~/db/privileged"
import {
  type FilesSelectPolicyRebuildOptions,
  rebuildFilesSelectPolicy,
} from "~/infra/boot-phase10"
import { appsLogger as log } from "~/lib/logger"
import { runAgentBaseCeilingReconcile } from "~/modules/agent/directory/reconcile-base-ceilings"
import {
  type BootRenameResult,
  RenameLedgerUnreadableError,
  runRenamesAtBoot,
  UnknownForwardRenameError,
} from "~/modules/apps/app-rename-gate"
import { activeAppRenames } from "~/modules/apps/app-renames"
import { reconcileCatalogApps } from "~/modules/apps/catalog"
import {
  catalogFileParents,
  catalogVersions,
  currentCatalog,
} from "~/modules/apps/catalog-derivations"
import {
  describeInstallError,
  type InstallFailure,
  type InstallFailureKind,
  reconcileFailureReport,
} from "~/modules/apps/install-failure"
import { materialiseActiveVersions } from "~/modules/apps/package-store"
import type { AppDescriptor } from "~/modules/apps/runtime"
import { backfillWorkerModules } from "~/modules/apps/workers/worker-module-backfill"
import { checkCatalogSearchDrift, registerReindexWorker } from "~/modules/search/drift"

const NIL_UUID = "00000000-0000-0000-0000-000000000000"

/**
 * The reconcile writes instance-wide rows (`apps_installed`,
 * `apps_active_version`) and unpacks into the install root every replica
 * shares, so replicas that start together take turns: it runs under the
 * migration lease when the privileged URL is in the environment (the image
 * entrypoint passes it to this step only). Without it, or when the lease
 * cannot be set up, the reconcile runs unserialised, as before, and says so.
 */
async function underMigrationLease<T>(fn: () => Promise<T>): Promise<T> {
  const url = process.env.MIGRATION_DATABASE_URL
  if (!url) {
    log.warn(
      "Boot catalog reconcile: MIGRATION_DATABASE_URL unset, running without the migration lease",
    )
    return fn()
  }
  let started = false
  try {
    return await withMigrationLease(
      url,
      () => {
        started = true
        return fn()
      },
      {
        log: (line) => log.info(line),
        onLost: (reason) =>
          log.error(
            { reason },
            "Boot catalog reconcile: lost the migration lease; another replica may reconcile too",
          ),
      },
    )
  } catch (err) {
    if (started) throw err
    log.warn(
      { err },
      "Boot catalog reconcile: could not take the migration lease, running without it",
    )
    return fn()
  }
}

/** What the reconcile ended with: `ok` false when anything below failed. */
export interface ReconcileBootOutcome {
  ok: boolean
  failed: InstallFailure[]
  derivationsOk: boolean
  /** The reconcile itself threw, with its cause classified. */
  threw: { kind: InstallFailureKind; error: string } | null
  /**
   * The older-release guard refused (app-rename-gate.ts): the database holds an
   * app-id rename a newer release applied. The step exits 1 in every mode.
   */
  renameGuard: string | null
}

/**
 * The registry's app-id renames, run first (app-rename-gate.ts): a run that is
 * refused or fails is logged and the registration gate keeps the new id off;
 * only the older-release guard throws.
 */
async function runBootRenames(): Promise<BootRenameResult[]> {
  const renames = activeAppRenames()
  return runRenamesAtBoot(renames, {
    readLedger: (fn) => withSystemDb("app-rename-ledger", (db) => fn(db)),
    describe: async (to) => {
      const desc = (await currentCatalog()).find((d) => d.name === to)
      if (!desc) return {}
      return {
        tools: Object.keys((desc.tools ?? {}) as Record<string, unknown>),
        ...(desc.schema ? { target: { schema: desc.schema } } : {}),
      }
    },
    run: async (opts) => {
      const { processRenameDeps, runAppRename } = await import("~/modules/apps/app-rename")
      return runAppRename(opts, processRenameDeps())
    },
  })
}

/**
 * Run the reconcile and say whether every catalog app ended on this image's
 * version (or was left alone because a newer release moved it ahead). Not ok
 * when an app failed or the reconcile itself threw; both are logged here, and
 * the outcome carries each cause for the `--strict` report.
 */
export async function runReconcileCatalogBoot(): Promise<ReconcileBootOutcome> {
  try {
    const { result, derivationsOk } = await underMigrationLease(async () => {
      // App-id renames before anything reads an app's files or rows.
      await runBootRenames()
      // A fresh container's install root is empty: every active version this
      // release runs comes back from the package store first (package-store.ts),
      // uploaded apps and versions ahead of this image's catalog included.
      const stored = await materialiseActiveVersions()
      if (stored.materialised.length > 0) {
        log.info(
          { materialised: stored.materialised },
          "Boot: app versions fetched from the package store",
        )
      }
      if (stored.failed.length > 0) {
        log.error({ failed: stored.failed }, "Boot: app versions missing from the package store")
      }
      const result = await reconcileCatalogApps({ fallbackInstalledBy: NIL_UUID })
      // Every enabled version with no Worker module gets its own package's
      // worker.js when it has one; the rest are listed (their runs are refused
      // on Workers and the sandbox service until reinstalled).
      const modules = await backfillWorkerModules().catch((err) => {
        log.error({ err }, "Boot: the Worker module back-fill failed")
        return null
      })
      if (modules) {
        log.info(
          {
            backfilled: modules.backfilled.length,
            withoutWorkerModule: modules.missing.filter((m) => m.active).length,
          },
          "Boot: app versions and their Worker modules",
        )
      }
      return { result, derivationsOk: await applyCatalogDerivations() }
    })
    if (result.failed.length > 0) {
      const fresh = result.failed.filter((f) => !f.known)
      const known = result.failed.filter((f) => f.known)
      if (fresh.length > 0) {
        log.error(
          { failed: fresh, repaired: result.repaired, ok: result.ok },
          "Boot catalog reconcile: some app install(s) failed and stay on their previous version",
        )
      }
      // Reported when first seen (catalog.ts): a later start only notes them.
      if (known.length > 0) {
        log.info(
          { apps: known.map((f) => `${f.name}@${f.version}`) },
          "Boot catalog reconcile: version conflict(s) already reported stay on the installed files",
        )
      }
      return { ok: false, failed: result.failed, derivationsOk, threw: null, renameGuard: null }
    }
    if (!derivationsOk)
      return { ok: false, failed: [], derivationsOk, threw: null, renameGuard: null }
    if (result.repaired.length > 0) {
      log.warn(
        { repaired: result.repaired, ok: result.ok },
        "Boot catalog reconcile: repaired drifted/missing app install(s)",
      )
    } else {
      log.info({ ok: result.ok }, "Boot catalog reconcile: all enabled catalog apps consistent")
    }
    return { ok: true, failed: [], derivationsOk, threw: null, renameGuard: null }
  } catch (err) {
    if (err instanceof UnknownForwardRenameError) {
      log.fatal(
        { err, pairs: err.pairs, alert: "unknown_forward_rename" },
        "Setup step: the database holds an app rename this release does not know",
      )
      return { ok: false, failed: [], derivationsOk: false, threw: null, renameGuard: err.message }
    }
    if (err instanceof RenameLedgerUnreadableError) {
      log.fatal(
        { err, alert: "rename_ledger_unreadable" },
        "Setup step: the app rename ledger is unreadable; the older-release guard fails closed",
      )
      return { ok: false, failed: [], derivationsOk: false, threw: null, renameGuard: err.message }
    }
    log.error({ err }, "Boot catalog reconcile failed — continuing startup without it")
    return {
      ok: false,
      failed: [],
      derivationsOk: false,
      threw: describeInstallError(err),
      renameGuard: null,
    }
  }
}

/**
 * The instance-wide derivations of the installed catalog (A4), applied once per
 * catalog by this locked setup step, never by a server process from the orgs it
 * registered (catalog-derivations.ts):
 *
 * - the `kernel.files` SELECT policy from the catalog's file parents. Its stamp
 *   makes a run with the same catalog issue no DDL (boot-phase10.ts);
 * - the search index check on the catalog's settings and shape fingerprint. The
 *   stored fingerprint is compared before any settings call, so a run with the
 *   same catalog writes nothing; a difference schedules a background rebuild.
 *   Meilisearch unreachable is logged, and the leader repeats the check.
 *
 * Both derivations record the catalog's app versions. A process whose catalog
 * holds an app at an OLDER version than the recorded one (an old release
 * restarting during a rolling deploy) leaves them as they are ("superseded"),
 * so it cannot revert the new release's parents and search fields. Left open:
 * a search rebuild job the new leader scheduled may still run on an old
 * worker; the new leader's next check schedules it again.
 *
 * Returns false when the policy could not be applied ("skipped": the
 * `kernel.files` lock never granted, or a throw; logged). The leader re-checks
 * the policy on each lease acquire, so a server start does not wait for the
 * next deploy. `apps` defaults to the catalog on disk.
 */
export async function applyCatalogDerivations(
  apps?: readonly AppDescriptor[],
  policyLockOpts: Pick<
    FilesSelectPolicyRebuildOptions,
    "lockTimeoutMs" | "maxAttempts" | "backoffMs"
  > = {},
): Promise<boolean> {
  let catalog: readonly AppDescriptor[]
  try {
    catalog = apps ?? (await currentCatalog())
  } catch (err) {
    log.error({ err }, "Setup step: reading the installed catalog failed")
    return false
  }
  let ok = true
  try {
    const outcome = await rebuildFilesSelectPolicy({
      ...policyLockOpts,
      parents: catalogFileParents(catalog),
      catalogVersions: catalogVersions(catalog),
    })
    if (outcome === "skipped") {
      // Not applied: the policy stays as it was, so a new app's files stay
      // unreadable until it is. Fail the step (a `--strict` deploy stops here);
      // a server start goes on, and its leader retries on lease acquire.
      log.error(
        { outcome, alert: "files_select_policy_not_applied" },
        "Setup step: the files SELECT policy could not be applied",
      )
      ok = false
    } else {
      log.info({ outcome }, "Setup step: files SELECT policy from the catalog")
    }
  } catch (err) {
    log.error({ err }, "Setup step: applying the files SELECT policy from the catalog failed")
    ok = false
  }
  // The check may schedule the rebuild job: its handler must be known here
  // (this process hosts no worker; the server's worker runs it).
  registerReindexWorker()
  await checkCatalogSearchDrift(catalog)
  return ok
}

/**
 * The exit code of this step. A server start (`serve`) is fail-soft: it exits 0
 * whatever happened, so one broken app never keeps the API down. The `migrate`
 * one-shot of a deploy passes `--strict` and exits 1 when an app failed: the
 * deploy stops there, before any new process starts, instead of rolling out an
 * image whose apps stay on files the new kernel may refuse. What it prints names
 * each cause (install-failure.ts): only a bundled app rebuilt with other files
 * under a version already installed is fixed by raising the app's version.
 *
 * The older-release guard (`renameGuard`) exits 1 in both modes: this release
 * would run on data a newer release renamed, so the server must not start.
 */
export function reconcileExitCode(ok: boolean, strict: boolean, renameGuard = false): number {
  if (renameGuard) return 1
  return ok || !strict ? 0 : 1
}

// Guard the executable body so importing this module for unit tests does not
// run the reconcile. Mirrors db/migrate.ts's import.meta.main pattern.
if (import.meta.main) {
  const strict = process.argv.includes("--strict")
  const outcome = await runReconcileCatalogBoot()
  if (outcome.renameGuard) {
    console.error(`[reconcile-catalog-boot] ${outcome.renameGuard}`)
    process.exit(reconcileExitCode(false, strict, true))
  }
  // Stored copies of the common agent base catch up with the constant on every
  // start (reconcile-base-ceilings.ts). Fail-soft in both modes: a stale
  // ceiling narrows an agent, it breaks nothing, so it never stops a deploy.
  await runAgentBaseCeilingReconcile()
  if (!outcome.ok && strict) {
    for (const line of reconcileFailureReport(outcome)) console.error(line)
  }
  process.exit(reconcileExitCode(outcome.ok, strict))
}
