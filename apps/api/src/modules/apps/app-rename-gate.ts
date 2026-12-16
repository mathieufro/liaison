// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Where an app-id rename meets the rest of the boot.
 *
 * - `renamePendingFor`: the registration gate. A registry entry's new id is never
 *   installed, its schema never created and it is never activated while the old
 *   id's schema exists (the rename has not run, or ran and failed, or both
 *   schemas exist). One schema probe, and only for an app that is some entry's
 *   new id: with an empty registry the gate adds no query.
 * - `runRenamesAtBoot`: the setup step (the image's `reconcile-catalog-boot`, under
 *   the migration lease, before the catalog reconcile) runs every entry. A
 *   refused or failed run does not throw: the gate then keeps the new id off and
 *   the reconcile reports it. The one outcome that throws is the older-release
 *   guard (`UnknownForwardRenameError`): the database holds data renamed by a
 *   newer release this release does not know, so its code would read the new id's
 *   data under the old id. The setup step exits 1 on it in every mode.
 */
import { sql } from "drizzle-orm"
import { extractRows } from "~/db"
import { schemaRef } from "~/db/schema-ref"
import { appsLogger as log } from "~/lib/logger"
import type {
  RenameOutcome,
  RenameRunOptions,
  RenameTargetDescriptor,
} from "~/modules/apps/app-rename"
import { appSchemaOf } from "~/modules/apps/app-rename-classes"
import { type LedgerDb, latestAppliedPerPair } from "~/modules/apps/app-rename-ledger"
import type { AppRename } from "~/modules/apps/app-renames"

/** The new id of a registry entry whose old id's schema still exists. */
export class AppRenamePendingError extends Error {
  readonly code = "rename_pending"
  constructor(
    readonly from: string,
    readonly to: string,
  ) {
    super(
      `rename_pending: '${from}' is being renamed to '${to}' and its schema still exists (run the setup step or app:rename)`,
    )
    this.name = "AppRenamePendingError"
  }
}

/** The database holds a rename a newer release applied and this one does not know. */
export class UnknownForwardRenameError extends Error {
  readonly code = "unknown_forward_rename"
  constructor(readonly pairs: { from: string; to: string }[]) {
    super(
      pairs
        .map(
          (p) =>
            `unknown_forward_rename: ${p.from} -> ${p.to} was renamed by a newer release; run that release's app:rename --reverse --offline first`,
        )
        .join("\n"),
    )
    this.name = "UnknownForwardRenameError"
  }
}

/**
 * The ledger could not be read, so the older-release guard cannot tell whether
 * this database was renamed by a newer release: the guard fails closed (the
 * setup step exits 1 like on an unknown rename). A database without the table
 * is not this: it reads as empty.
 */
export class RenameLedgerUnreadableError extends Error {
  readonly code = "rename_ledger_unreadable"
  constructor(readonly cause: unknown) {
    super(
      `rename_ledger_unreadable: the app-id rename ledger could not be read (${cause instanceof Error ? cause.message : String(cause)}); the older-release guard fails closed`,
    )
    this.name = "RenameLedgerUnreadableError"
  }
}

/**
 * The old id when `appName` is a registry entry's new id and the old id's schema
 * exists, else null. No query when no entry renames to `appName`.
 */
export async function renamePendingFor(
  appName: string,
  renames: readonly AppRename[],
  db: Pick<LedgerDb, "execute">,
): Promise<string | null> {
  if (renames.length === 0) return null
  const entry = renames.find((r) => r.to === appName)
  if (!entry) return null
  const schema = schemaRef(appSchemaOf(entry.from))
  const [row] = extractRows<{ present: boolean }>(
    await db.execute(sql`SELECT to_regnamespace(${`"${schema}"`}) IS NOT NULL AS present`),
  )
  return row?.present === true ? entry.from : null
}

export interface BootRenameDeps {
  /** Reads the ledger (one privileged statement). */
  readLedger<T>(fn: (db: LedgerDb) => Promise<T>): Promise<T>
  /** The target app's tool names and schema (`describeRenameTarget`). */
  describe(to: string): Promise<Pick<RenameRunOptions, "tools" | "target">>
  /** `runAppRename` with this process's wiring (kept out of this module: the gate is imported by the registration). */
  run(opts: RenameRunOptions): Promise<RenameOutcome>
}

type RenameTarget = Pick<RenameRunOptions, "tools" | "target">

/** A manifest's tool names and schema, as a rename run takes them. */
export function renameTargetOf(manifest: Readonly<Record<string, unknown>>): RenameTarget {
  const tools =
    manifest.tools && typeof manifest.tools === "object" && !Array.isArray(manifest.tools)
      ? Object.keys(manifest.tools)
      : []
  // The manifest's schema as the package schema validated it at build time.
  const schema = manifest.schema as RenameTargetDescriptor["schema"]
  return { tools, ...(schema ? { target: { schema } } : {}) }
}

/**
 * The target app of a rename, described from this image's bundled manifest
 * (its app catalog), and from the installed catalog only for an id the image
 * does not bake. Renames run before the image's packages are installed, so
 * the installed catalog does not know the new id yet: its tools (the
 * `<old>__<tool>` tokens a prompt names) and schema would come back empty.
 */
export async function describeRenameTarget(to: string): Promise<RenameTarget> {
  const { catalogManifest } = await import("~/modules/apps/catalog")
  const bundled = catalogManifest(to)
  if (bundled) return renameTargetOf(bundled)
  const { currentCatalog } = await import("~/modules/apps/catalog-derivations")
  const installed = (await currentCatalog()).find((d) => d.name === to)
  return installed ? renameTargetOf(installed) : {}
}

export interface BootRenameResult {
  from: string
  to: string
  outcome: RenameOutcome
}

/**
 * The setup step's rename pass. Throws `UnknownForwardRenameError` when a
 * pair's latest `applied` ledger row is a forward run (a failed or refused row
 * after it changed nothing) and `renames` has no such
 * entry (this release is older than that rename: registry entries are
 * permanent, so a newer release always knows it). Otherwise runs each entry
 * forward and returns the outcomes; a refused or failed one is logged, never
 * thrown.
 */
export async function runRenamesAtBoot(
  renames: readonly AppRename[],
  deps: BootRenameDeps,
): Promise<BootRenameResult[]> {
  let latest: Awaited<ReturnType<typeof latestAppliedPerPair>>
  try {
    latest = await deps.readLedger((db) => latestAppliedPerPair(db))
  } catch (err) {
    throw new RenameLedgerUnreadableError(err)
  }
  const unknown = latest
    .filter(
      (r) =>
        r.direction === "forward" &&
        r.status === "applied" &&
        !renames.some((e) => e.from === r.fromName && e.to === r.toName),
    )
    .map((r) => ({ from: r.fromName, to: r.toName }))
  if (unknown.length > 0) throw new UnknownForwardRenameError(unknown)

  const results: BootRenameResult[] = []
  for (const entry of renames) {
    let outcome: RenameOutcome
    try {
      const target = await deps.describe(entry.to)
      outcome = await deps.run({
        from: entry.from,
        to: entry.to,
        direction: "forward",
        renames,
        ...target,
      })
    } catch (err) {
      // The runner records its own failures; anything else (the catalog read)
      // stays fail-soft too: the gate keeps the new id off.
      outcome = { action: "failed", reason: err instanceof Error ? err.message : String(err) }
    }
    const fields = {
      from: entry.from,
      to: entry.to,
      action: outcome.action,
      runId: outcome.runId,
      reason: outcome.reason,
      postStepsFailed: outcome.postStepsFailed,
    }
    if (outcome.action === "refused" || outcome.action === "failed") {
      log.error(
        { ...fields, alert: "app_rename_not_applied" },
        "Setup step: app rename not applied",
      )
    } else if (outcome.action !== "nothing") {
      log.info(fields, "Setup step: app rename")
    }
    results.push({ from: entry.from, to: entry.to, outcome })
  }
  return results
}
