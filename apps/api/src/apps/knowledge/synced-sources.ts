// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * synced-sources.ts — CRUD service for `app_knowledge.synced_sources`.
 *
 * A synced source mounts an external folder tree (Drive, GitHub, ...) into the
 * Knowledge workspace. Each source owns a root collection (auto-created on
 * INSERT) and a sync cadence. The reconciler in `sync-reconciler.ts` walks
 * the source's `adapter.listFolder()` tree on every tick (or on-demand from
 * the document-open hook) and upserts documents + source_links.
 */
import { randomUUID } from "node:crypto"
import { sql as drizzleSql } from "drizzle-orm"
import { knowledgeRel } from "~/apps/knowledge/schema-refs"
import { type KnowledgeActor, KnowledgeError } from "~/apps/knowledge/service"
import type { KnowledgeSourceAdapter } from "~/apps/knowledge/source-protocol"
import { extractRows, type PrivilegedDb, type RlsClient } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import { boundedBy } from "~/lib/bounded"
import { hasScope } from "~/modules/permissions/permissions"
import { ownerOnlyText } from "~/modules/permissions/refusal"

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SyncedSourceScope = "personal" | "organization"
export type SyncedSourceStatus = "idle" | "running" | "ok" | "error"

export interface SyncedSourceRow {
  id: string
  orgId: string
  appName: string
  folderRef: string
  displayName: string
  rootCollectionId: string
  ownerUserId: string | null
  /** The provider account (connection identifier) the folder syncs from, when recorded. */
  sourceAccount: string | null
  defaultSensitivity: string | null
  syncIntervalSeconds: number
  lastSyncAt: string | null
  lastSyncStatus: SyncedSourceStatus
  lastError: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
  archivedAt: string | null
  /**
   * The app-declared knowledge source kind this source syncs through
   * (manifest `knowledgeSources`, app-sources.ts), or null for a folder source
   * of an in-tree adapter (source-registry.ts).
   */
  sourceKind: string | null
  /** The source's config, valid against its kind's configSchema (app sources only). */
  sourceConfig: Record<string, unknown> | null
}

export interface SyncedSourceDbRow {
  id: string
  org_id: string
  app_name: string
  folder_ref: string
  display_name: string
  root_collection_id: string
  owner_user_id: string | null
  source_account?: string | null
  default_sensitivity: string | null
  sync_interval_seconds: number
  last_sync_at: Date | string | null
  last_sync_status: SyncedSourceStatus
  last_error: string | null
  created_by: string
  created_at: Date | string
  updated_at: Date | string
  archived_at: Date | string | null
  source_kind?: string | null
  source_config?: Record<string, unknown> | null
}

export interface CreateSyncedSourceInput {
  appName: string
  folderRef: string
  /**
   * An app-declared knowledge source kind: the source syncs through the app's
   * handler (app-sources.ts) instead of a folder adapter, with `sourceConfig`
   * as its config. The folder-read precheck is replaced by the kind's checks.
   */
  sourceKind?: string
  sourceConfig?: Record<string, unknown>
  /** The connected account the source reads through, when the app names one. */
  sourceAccount?: string | null
  displayName: string
  syncIntervalSeconds: number
  scope: SyncedSourceScope
  defaultSensitivity?: string | null
}

export interface UpdateSyncedSourceInput {
  displayName?: string
  syncIntervalSeconds?: number
}

export interface CreateSyncedSourceOptions {
  /** Inject an adapter directly (tests, retry paths). */
  adapter?: KnowledgeSourceAdapter
  /**
   * Skip the listFolder precheck. **Test-only seam** — routes must always
   * pass a valid adapter and let `createSyncedSource` exercise the precheck
   * (see I1). Production code paths must never set this; if a callsite
   * thinks it needs to, fix the upstream registration instead.
   */
  skipPrecheck?: boolean
  /**
   * An app source without a `ref`: reuse the one with the same config instead
   * of adding another (a source with a `ref` is always reused, `findAppSource`).
   */
  reuseSameConfig?: boolean
}

export const MIN_INTERVAL_SECONDS = 60

const toIso = (v: Date | string | null): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString() : v

const toIsoNonNull = (v: Date | string): string => (v instanceof Date ? v.toISOString() : v)

export function rowFromDb(r: SyncedSourceDbRow): SyncedSourceRow {
  return {
    id: r.id,
    orgId: r.org_id,
    appName: r.app_name,
    folderRef: r.folder_ref,
    displayName: r.display_name,
    rootCollectionId: r.root_collection_id,
    ownerUserId: r.owner_user_id,
    sourceAccount: r.source_account ?? null,
    defaultSensitivity: r.default_sensitivity,
    syncIntervalSeconds: r.sync_interval_seconds,
    lastSyncAt: toIso(r.last_sync_at),
    lastSyncStatus: r.last_sync_status,
    lastError: r.last_error,
    createdBy: r.created_by,
    createdAt: toIsoNonNull(r.created_at),
    updatedAt: toIsoNonNull(r.updated_at),
    archivedAt: toIso(r.archived_at),
    sourceKind: r.source_kind ?? null,
    sourceConfig: r.source_config ?? null,
  }
}

// ---------------------------------------------------------------------------
// Authorization helpers
// ---------------------------------------------------------------------------

function requireSourcesManage(actor: KnowledgeActor): void {
  if (
    !hasScope("knowledge:sources:manage", actor.scopes) &&
    !hasScope("knowledge:documents:admin", actor.scopes)
  ) {
    throw new KnowledgeError("FORBIDDEN", "Missing knowledge:sources:manage")
  }
}

/**
 * Personal-source minimum scope. Mirrors the RLS WITH CHECK policy at
 * `0002_knowledge_synced_sources.sql:117-130` so that the privileged-DB write
 * path inside `createSyncedSource` still enforces an app-layer floor.
 *
 * Without this, an authenticated user holding zero `knowledge:*` scopes could
 * mount a personal synced source — `withPrivilegedDb` bypasses the RLS policy
 * entirely.
 */
/** The knowledge-reader permission adding a source needs; listing the addable kinds needs it too. */
export function requireKnowledgeReader(actor: KnowledgeActor): void {
  if (
    !hasScope("knowledge:documents:read", actor.scopes) &&
    !hasScope("knowledge:documents:admin", actor.scopes)
  ) {
    throw new KnowledgeError("FORBIDDEN", "Missing knowledge:documents:read")
  }
}

/**
 * Authorization check for forcing an immediate sync on a row the caller
 * already loaded (and therefore can see). Personal sources may only be
 * force-synced by their owner; org-shared sources require `sources:manage`.
 *
 * Shared by route + worker paths (defense in depth) — the route uses this to
 * pre-flight before enqueue; the worker re-verifies after job dispatch.
 */
export function assertCanForceSyncedSource(source: SyncedSourceRow, actor: KnowledgeActor): void {
  if (source.ownerUserId == null) {
    // Org-shared: any reader can force-refresh — matches the GET-document
    // force-on-open behaviour where every reader can trigger a sync of an
    // org-shared synced doc they can see.
    return
  }
  if (source.ownerUserId !== actor.userId) {
    throw new KnowledgeError(
      "FORBIDDEN",
      ownerOnlyText({ refused: "changing this personal source", owner: "its owner" }),
    )
  }
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function loadSyncedSource(
  tx: RlsClient,
  id: string,
  actor: KnowledgeActor,
): Promise<SyncedSourceRow | null> {
  const rows = extractRows<SyncedSourceDbRow>(
    await tx.execute(drizzleSql`
      SELECT * FROM ${knowledgeRel("synced_sources")}
      WHERE id = ${id}::uuid AND org_id = ${actor.orgId}::uuid
      LIMIT 1
    `),
  )
  return rows[0] ? rowFromDb(rows[0]) : null
}

/**
 * List visible synced sources for the actor. Returns:
 *   - all org-shared sources (owner_user_id IS NULL)
 *   - the actor's personal sources (owner_user_id = actor.userId)
 *
 * Archived rows are excluded.
 */
export async function listSyncedSources(
  tx: RlsClient,
  actor: KnowledgeActor,
): Promise<SyncedSourceRow[]> {
  const rows = extractRows<SyncedSourceDbRow>(
    await tx.execute(drizzleSql`
      SELECT * FROM ${knowledgeRel("synced_sources")}
      WHERE org_id = ${actor.orgId}::uuid
        AND archived_at IS NULL
        AND (owner_user_id IS NULL OR owner_user_id = ${actor.userId}::uuid)
      ORDER BY display_name ASC
    `),
  )
  return rows.map(rowFromDb)
}

/**
 * Find a synced source (active OR archived) for a given app + folder ref. Used
 * by the agent `add_folder_source` tool so a repeated one-shot harvest of the
 * SAME folder reuses (and reactivates) the existing source row rather than
 * creating a parallel one — which keeps the reconciler's in-source document
 * dedupe effective (the doc lookup is scoped to `synced_source_id`, so a fresh
 * source id would re-materialize every file as a duplicate). Includes archived
 * rows because one-shot harvest archives the source after import.
 */
export async function findSyncedSourceByFolder(
  tx: RlsClient | PrivilegedDb,
  orgId: string,
  appName: string,
  folderRef: string,
): Promise<SyncedSourceRow | null> {
  const rows = extractRows<SyncedSourceDbRow>(
    await tx.execute(drizzleSql`
      SELECT * FROM ${knowledgeRel("synced_sources")}
      WHERE org_id = ${orgId}::uuid
        AND app_name = ${appName}
        AND folder_ref = ${folderRef}
      ORDER BY created_at DESC
      LIMIT 1
    `),
  )
  return rows[0] ? rowFromDb(rows[0]) : null
}

/**
 * Clear the `archived_at` marker on a synced source (reactivate). Paired with
 * {@link findSyncedSourceByFolder} for the re-ingest path.
 *
 * Runs in its OWN committed privileged transaction (not the caller's request
 * tx) on purpose: the very next step in the re-ingest path is
 * `reconcileSyncedSource`, which opens a separate privileged tx to stamp
 * `last_sync_status='running'` on the SAME row. If this UPDATE were left
 * uncommitted in the caller's still-open RLS tx, the reconcile's privileged tx
 * would block on the row lock while the RLS tx waits for the reconcile to
 * finish — a deadlock. Committing here releases the lock before reconcile runs.
 */
export async function reactivateSyncedSource(orgId: string, id: string): Promise<void> {
  await withPrivilegedDb(orgId, "knowledge-reactivate-synced-source", async (tx) => {
    await tx.execute(drizzleSql`
      UPDATE ${knowledgeRel("synced_sources")}
      SET archived_at = NULL, last_sync_status = 'idle', updated_at = now()
      WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid
    `)
    const rows = extractRows<SyncedSourceDbRow>(
      await tx.execute(drizzleSql`
        SELECT * FROM ${knowledgeRel("synced_sources")}
        WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid
      `),
    )
    if (rows[0]) await restoreFolders(tx, rowFromDb(rows[0]))
  })
}

/**
 * While a source was archived its folders were ordinary ones, which anyone could
 * delete, move or take. Syncing again puts its root back in the tree, and gives
 * its own folders (the root and those it made, wherever they are now) back to
 * where the source belongs: the organization's, or its owner's. A folder a person
 * made among them keeps its owner; when that is not the source's, it goes to the
 * top, since the sync would lock it and its section would change.
 */
async function restoreFolders(
  tx: PrivilegedDb,
  source: Pick<
    SyncedSourceRow,
    "id" | "orgId" | "rootCollectionId" | "ownerUserId" | "displayName"
  >,
): Promise<void> {
  const own = extractRows<{ id: string; owner_user_id: string | null }>(
    await tx.execute(drizzleSql`
      SELECT id::text AS id, owner_user_id::text AS owner_user_id
      FROM ${knowledgeRel("collections")}
      WHERE org_id = ${source.orgId}::uuid
        AND (id = ${source.rootCollectionId}::uuid
             OR starts_with(description, ${`synced:${source.id}:`}))
      FOR UPDATE
    `),
  )
  if (own.length === 0) return
  const ids = drizzleSql.join(
    own.map((f) => drizzleSql`${f.id}::uuid`),
    drizzleSql`, `,
  )
  await tx.execute(drizzleSql`
    UPDATE ${knowledgeRel("collections")}
    SET parent_collection_id = NULL, updated_at = now()
    WHERE org_id = ${source.orgId}::uuid AND parent_collection_id IN (${ids})
      AND id NOT IN (${ids})
      AND owner_user_id IS DISTINCT FROM ${source.ownerUserId}::uuid
  `)
  await tx.execute(drizzleSql`
    UPDATE ${knowledgeRel("collections")}
    SET archived_at = NULL, updated_at = now(),
        name = CASE WHEN name = 'Deleted folder' THEN ${source.displayName} ELSE name END
    WHERE id = ${source.rootCollectionId}::uuid AND archived_at IS NOT NULL
  `)
  // Done as each folder's present owner, the only person whose request shares a
  // personal folder (trigger collections_owner_lost takes any other for a deleted
  // person's).
  const owners = new Set(own.map((f) => f.owner_user_id).filter((o) => o !== source.ownerUserId))
  if (owners.size === 0) return
  const before = extractRows<{ user_id: string | null }>(
    await tx.execute(drizzleSql`
      SELECT current_setting('app.current_user_id', true) AS user_id
    `),
  )[0]?.user_id
  for (const owner of owners) {
    await tx.execute(drizzleSql`
      SELECT set_config('app.current_user_id', ${owner ?? ""}, true)
    `)
    await tx.execute(drizzleSql`
      UPDATE ${knowledgeRel("collections")}
      SET owner_user_id = ${source.ownerUserId}::uuid, updated_at = now()
      WHERE id IN (${ids}) AND owner_user_id IS NOT DISTINCT FROM ${owner}::uuid
    `)
  }
  await tx.execute(drizzleSql`
    SELECT set_config('app.current_user_id', ${before ?? ""}, true)
  `)
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

/**
 * Create a synced source row + its root collection.
 *
 * The `tx` parameter is accepted for call-site symmetry with the other CRUD
 * functions in this module, but is intentionally **discarded** inside: the
 * function opens its own privileged transaction so it can bypass RLS WITH
 * CHECK for the collection insert (collections RLS would otherwise reject
 * the INSERT for callers without `knowledge:collections:manage`). App-layer
 * scope checks (`requireSourcesManage` / `requireKnowledgeReader`, C2) run
 * before that privileged tx opens, so the bypass cannot escalate scopes.
 *
 * Routes still wrap the call in `withRequestRls` so the surrounding
 * registry/adapter lookups share a request tx; the create itself does not
 * participate in that tx.
 */
/**
 * `_tx` is intentionally unused — the body opens its own `withPrivilegedDb`
 * for the permission-checked insert. The parameter remains in the public
 * signature so call sites must hold *some* request-scoped DB handle before
 * invoking the service (a discipline marker, not a runtime dependency).
 * Accepts either branded handle: routes pass the RLS-scoped tx; background
 * workers and integration-test setup paths pass the privileged tx.
 */
export async function createSyncedSource(
  _tx: RlsClient | PrivilegedDb,
  input: CreateSyncedSourceInput,
  actor: KnowledgeActor,
  opts: CreateSyncedSourceOptions = {},
): Promise<SyncedSourceRow> {
  // Validation
  if (input.syncIntervalSeconds < MIN_INTERVAL_SECONDS) {
    throw new KnowledgeError("VALIDATION", `sync interval must be >= ${MIN_INTERVAL_SECONDS}s`)
  }
  if (input.scope === "organization") {
    requireSourcesManage(actor)
    if (!input.defaultSensitivity) {
      throw new KnowledgeError(
        "VALIDATION",
        "defaultSensitivity is required for organization scope",
      )
    }
  } else {
    // C2: personal scope must still hold the base Knowledge reader scope; the
    // privileged-DB write below would otherwise bypass the RLS WITH CHECK that
    // enforces this invariant.
    requireKnowledgeReader(actor)
    if (input.defaultSensitivity != null) {
      throw new KnowledgeError("VALIDATION", "defaultSensitivity must be null for personal sources")
    }
  }

  // H5: folder-read precheck. We refuse to persist a source row pointing at a
  // folder the caller cannot read. Mirrors the source-links create path.
  // M-minor: wrap the network call in a 5-second timeout so a hung Drive
  // call doesn't block the HTTP request indefinitely.
  let checkedInput = input
  if (input.sourceKind) {
    // An app source: the app must declare the kind, the actor must hold its
    // read scope, and the config must match its schema (app-sources.ts).
    const { checkAppSourceKind } = await import("~/apps/knowledge/app-sources")
    checkedInput = {
      ...input,
      sourceConfig: checkAppSourceKind(
        actor,
        input.appName,
        input.sourceKind,
        input.sourceConfig ?? {},
      ),
    }
  } else if (!opts.skipPrecheck) {
    const adapter = opts.adapter
    if (!adapter) {
      throw new KnowledgeError("VALIDATION", `no adapter registered for app ${input.appName}`)
    }
    if (!adapter.listFolder) {
      throw new KnowledgeError("VALIDATION", `${input.appName} is not a folder source`)
    }
    try {
      await boundedBy(
        adapter.listFolder({ folderRef: input.folderRef }, actor),
        5_000,
        () => new Error(`Folder-read precheck timed out after 5s for ${input.appName}`),
      )
    } catch (err) {
      throw new KnowledgeError(
        "FORBIDDEN",
        `Cannot read folder: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }

  const ownerUserId = input.scope === "personal" ? actor.userId : null

  // Both writes (root collection + synced_sources row) happen inside one
  // privileged transaction. We've already enforced the actor-level
  // authorization above; bypassing RLS here lets a personal source create
  // its own personal-owned root collection without granting the actor
  // `knowledge:collections:manage` (collections RLS would otherwise reject
  // the INSERT for ordinary readers).
  return withPrivilegedDb(actor.orgId, "knowledge-create-synced-source", async (tx) => {
    return doCreateSyncedSource(tx, checkedInput, actor, ownerUserId, opts.reuseSameConfig === true)
  })
}

/**
 * An app source's identity: the app, the kind and the owner, then
 * - for a source added with a `ref` (config `{ ref }`, stored as `folder_ref`):
 *   that reference, plus the account when the caller names one. Config keys
 *   beside it (an `account` an adoption copied in, a default the kind's schema
 *   filled) are not part of it, so adding the same folder again finds the
 *   source whichever path created it;
 * - for a source without one: its whole config.
 */
export async function findAppSource(
  tx: RlsClient | PrivilegedDb,
  key: {
    orgId: string
    appName: string
    sourceKind: string
    ownerUserId: string | null
    folderRef: string
    sourceAccount?: string | null
    /** The source's config; compared whole only when it carries no `ref`. */
    config: Record<string, unknown>
  },
): Promise<SyncedSourceRow | null> {
  const account = key.sourceAccount ?? null
  const byRef = typeof key.config.ref === "string"
  const rows = extractRows<SyncedSourceDbRow>(
    await tx.execute(drizzleSql`
      SELECT * FROM ${knowledgeRel("synced_sources")}
      WHERE org_id = ${key.orgId}::uuid AND app_name = ${key.appName}
        AND source_kind = ${key.sourceKind} AND folder_ref = ${key.folderRef}
        AND owner_user_id IS NOT DISTINCT FROM ${key.ownerUserId}::uuid
        AND (${account}::text IS NULL OR lower(source_account) = lower(${account}))
        ${byRef ? drizzleSql`` : drizzleSql`AND COALESCE(source_config, '{}'::jsonb) = ${JSON.stringify(key.config)}::jsonb`}
      ORDER BY archived_at IS NULL DESC, created_at DESC
      LIMIT 1
    `),
  )
  return rows[0] ? rowFromDb(rows[0]) : null
}

async function doCreateSyncedSource(
  tx: PrivilegedDb,
  input: CreateSyncedSourceInput,
  actor: KnowledgeActor,
  ownerUserId: string | null,
  reuseSameConfig: boolean,
): Promise<SyncedSourceRow> {
  if (input.sourceKind && (typeof input.sourceConfig?.ref === "string" || reuseSameConfig)) {
    // One source per identity (findAppSource): concurrent adds of the same one
    // wait on each other here, then the second finds the first.
    const key = {
      orgId: actor.orgId,
      appName: input.appName,
      sourceKind: input.sourceKind,
      ownerUserId,
      folderRef: input.folderRef,
      sourceAccount: input.sourceAccount ?? null,
      config: input.sourceConfig ?? {},
    }
    await tx.execute(drizzleSql`
      SELECT pg_advisory_xact_lock(hashtextextended(${`knowledge-app-source:${actor.orgId}:${input.appName}:${input.sourceKind}:${ownerUserId ?? ""}:${input.folderRef}`}, 0))
    `)
    const existing = await findAppSource(tx, key)
    if (existing) {
      if (!existing.archivedAt) return existing
      const revived = extractRows<SyncedSourceDbRow>(
        await tx.execute(drizzleSql`
          UPDATE ${knowledgeRel("synced_sources")}
          SET archived_at = NULL, last_sync_status = 'idle', updated_at = now()
          WHERE id = ${existing.id}::uuid AND org_id = ${actor.orgId}::uuid
          RETURNING *
        `),
      )
      if (revived[0]) {
        await restoreFolders(tx, existing)
        return rowFromDb(revived[0])
      }
    }
  }
  const collectionId = randomUUID()
  await tx.execute(drizzleSql`
    INSERT INTO ${knowledgeRel("collections")}
      (id, org_id, name, description, parent_collection_id, owner_user_id, maintainer_user_ids)
    VALUES (
      ${collectionId}::uuid,
      ${actor.orgId}::uuid,
      ${input.displayName},
      ${`Synced from ${input.appName}`},
      NULL,
      ${ownerUserId}::uuid,
      '[]'::jsonb
    )
  `)

  const id = randomUUID()
  const rows = extractRows<SyncedSourceDbRow>(
    await tx.execute(drizzleSql`
      INSERT INTO ${knowledgeRel("synced_sources")} (
        id, org_id, app_name, folder_ref, display_name, root_collection_id,
        owner_user_id, default_sensitivity, sync_interval_seconds, created_by, source_account,
        source_kind, source_config
      )
      VALUES (
        ${id}::uuid,
        ${actor.orgId}::uuid,
        ${input.appName},
        ${input.folderRef},
        ${input.displayName},
        ${collectionId}::uuid,
        ${ownerUserId}::uuid,
        ${input.defaultSensitivity ?? null},
        ${input.syncIntervalSeconds},
        ${actor.userId}::uuid,
        ${input.sourceAccount ?? null},
        ${input.sourceKind ?? null},
        ${input.sourceKind ? JSON.stringify(input.sourceConfig ?? {}) : null}::jsonb
      )
      RETURNING *
    `),
  )

  await tx.queueEvent({
    app: "knowledge",
    entity: "synced_source",
    action: "create",
    entityId: id,
    data: {
      id,
      appName: input.appName,
      displayName: input.displayName,
      scope: input.scope,
    },
    actorId: actor.userId,
    actorType: "user",
    orgId: actor.orgId,
  })

  if (!rows[0]) {
    throw new KnowledgeError("NOT_FOUND", "Synced source not found after insert")
  }
  return rowFromDb(rows[0])
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

export async function updateSyncedSource(
  tx: RlsClient,
  id: string,
  patch: UpdateSyncedSourceInput,
  actor: KnowledgeActor,
): Promise<SyncedSourceRow> {
  const existing = await loadSyncedSource(tx, id, actor)
  if (!existing) throw new KnowledgeError("NOT_FOUND", "Synced source not found")
  if (existing.ownerUserId == null) {
    // Org-shared: needs manage scope to edit.
    requireSourcesManage(actor)
  } else if (existing.ownerUserId !== actor.userId) {
    throw new KnowledgeError(
      "FORBIDDEN",
      ownerOnlyText({ refused: "changing this personal source", owner: "its owner" }),
    )
  }

  const sets: ReturnType<typeof drizzleSql>[] = []
  if (patch.displayName !== undefined) {
    const name = patch.displayName.trim()
    if (!name) throw new KnowledgeError("VALIDATION", "displayName cannot be empty")
    sets.push(drizzleSql`display_name = ${name}`)
  }
  if (patch.syncIntervalSeconds !== undefined) {
    if (patch.syncIntervalSeconds < MIN_INTERVAL_SECONDS) {
      throw new KnowledgeError("VALIDATION", `sync interval must be >= ${MIN_INTERVAL_SECONDS}s`)
    }
    sets.push(drizzleSql`sync_interval_seconds = ${patch.syncIntervalSeconds}`)
  }
  if (sets.length === 0) return existing

  sets.push(drizzleSql`updated_at = now()`)

  await tx.execute(drizzleSql`
    UPDATE ${knowledgeRel("synced_sources")}
    SET ${drizzleSql.join(sets, drizzleSql`, `)}
    WHERE id = ${id}::uuid AND org_id = ${actor.orgId}::uuid
  `)

  await tx.queueEvent({
    app: "knowledge",
    entity: "synced_source",
    action: "update",
    entityId: id,
    data: { id },
    actorId: actor.userId,
    actorType: "user",
    orgId: actor.orgId,
  })

  const row = await loadSyncedSource(tx, id, actor)
  if (!row) throw new KnowledgeError("NOT_FOUND", "Synced source not found after update")
  return row
}

// ---------------------------------------------------------------------------
// Archive
// ---------------------------------------------------------------------------

export async function archiveSyncedSource(
  tx: RlsClient,
  id: string,
  actor: KnowledgeActor,
): Promise<void> {
  const existing = await loadSyncedSource(tx, id, actor)
  if (!existing) throw new KnowledgeError("NOT_FOUND", "Synced source not found")
  if (existing.ownerUserId == null) {
    requireSourcesManage(actor)
  } else if (existing.ownerUserId !== actor.userId) {
    throw new KnowledgeError(
      "FORBIDDEN",
      ownerOnlyText({ refused: "changing this personal source", owner: "its owner" }),
    )
  }

  await tx.execute(drizzleSql`
    UPDATE ${knowledgeRel("synced_sources")}
    SET archived_at = now(), updated_at = now()
    WHERE id = ${id}::uuid AND org_id = ${actor.orgId}::uuid
  `)

  await tx.queueEvent({
    app: "knowledge",
    entity: "synced_source",
    action: "archive",
    entityId: id,
    data: { id },
    actorId: actor.userId,
    actorType: "user",
    orgId: actor.orgId,
  })
}

// M7 cleanup: the previous RLS-scoped `fetchDueSyncedSources` lived here and
// was unreachable (the scheduler runs under `withSystemDb`, not under request
// RLS). The privileged variant `fetchDueSyncedSourcesSystem` in
// `knowledge-jobs.ts` is the one actually used. Removing the RLS shadow
// avoids the trap of a future route caller importing it and silently missing
// rows due to RLS.
