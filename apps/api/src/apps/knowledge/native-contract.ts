// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for knowledge (routes.ts, page-routes.ts): home,
// folders and their pages, pages (read, autosave, sharing, verify, move, versions,
// archive, Trash), search, tags, source links, sources and synced sources. The
// request bodies those routes validate live in @liaison/shared or here, so the
// contract and the validation are one definition (lib/native-contract.ts).
// Answers are read off service.ts (KnowledgeDocumentRow, KnowledgeSavedDocument,
// DocumentSharingState), collections.ts (KnowledgeCollectionRow,
// CollectionTreeNode), folder-pages.ts (FolderPageView), versions.ts
// (VersionListItem, VersionDetail), trash.ts (TrashEntry), source-links.ts
// (SourceLinkResult), sources.ts (KnowledgeSourcePolicyRow), synced-sources.ts
// (SyncedSourceRow), source-protocol.ts (KnowledgeSearchHit, KnowledgeSourceStatus).
//
// Timestamps are strings on the wire; `sourceConfig` (jsonb) is open.
import {
  knowledgeCollectionMembershipSchema,
  knowledgeCollectionPatchSchema,
  knowledgeCollectionSchema,
  knowledgeCreateDocumentSchema,
  knowledgeDocumentSharingSchema,
  knowledgeFederatedSearchSchema,
  knowledgeLinkRemoteSchema,
  knowledgeMoveDocumentSchema,
  knowledgeSourceStateSchema,
  knowledgeTagSchema,
  knowledgeUpdateDocumentSchema,
  knowledgeVerifyDocumentSchema,
} from "@liaison/shared"
import { z } from "zod"
import {
  type NativeRouteContract,
  nativeTimestamp,
  registerNativeRoute,
} from "~/lib/native-contract"

const timestamp = nativeTimestamp

/* -------------------------------------------------------------------------- */
/* Request bodies (validated by the routes with these same schemas)           */
/* -------------------------------------------------------------------------- */

/** Ids one resolve answers at most. */
export const MAX_RESOLVE_IDS = 200

export const resolvePagesSchema = z.object({ ids: z.array(z.uuid()).max(MAX_RESOLVE_IDS) })
export const pickPagesQuerySchema = z.object({ q: z.string().max(200).optional() })
export const folderPageStartSchema = z
  .object({ body: z.string().max(1_000_000).optional() })
  .strict()
export const versionRestoreSchema = z.object({ revision: z.number().int().nonnegative() })
/** A text that could not be saved (a conflict left open, another tab's draft). */
export const unappliedVersionSchema = z.object({
  title: z.string().max(240),
  body: z.string().max(1_000_000),
  baseRevision: z.number().int().nonnegative(),
  session: z.uuid().nullable().optional(),
})
const FOLDER_REF_RE = /^[A-Za-z0-9_:./-]{8,512}$/
export const syncedSourceCreateSchema = z
  .object({
    appName: z.string().min(1).max(64),
    folderRef: z
      .string()
      .regex(FOLDER_REF_RE, "folderRef must be 8–512 chars [A-Za-z0-9_:./-]")
      .optional(),
    /** An app-declared knowledge source kind (app-sources.ts) instead of a folder. */
    sourceKind: z
      .string()
      .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/)
      .max(64)
      .optional(),
    sourceConfig: z.record(z.string(), z.unknown()).optional(),
    displayName: z.string().min(1).max(200),
    syncIntervalSeconds: z.number().int().min(60),
    scope: z.enum(["personal", "organization"]),
    defaultSensitivity: z
      .enum(["public", "internal", "confidential", "restricted"])
      .nullable()
      .optional(),
  })
  .refine((v) => Boolean(v.sourceKind) !== Boolean(v.folderRef), {
    message: "give either folderRef (a folder source) or sourceKind (an app source)",
  })
export const syncedSourcePatchSchema = z.object({
  displayName: z.string().min(1).optional(),
  syncIntervalSeconds: z.number().int().min(60).optional(),
})

/* -------------------------------------------------------------------------- */
/* Answers                                                                    */
/* -------------------------------------------------------------------------- */

const orgAccess = z.enum(["none", "viewer", "editor"])

/** A page as the store reads it (service.ts KnowledgeDocumentRow). */
const documentFields = {
  id: z.string(),
  orgId: z.string(),
  title: z.string(),
  summary: z.string().nullable(),
  body: z.string(),
  documentScope: z.enum(["personal", "organization"]),
  ownerUserId: z.string().nullable(),
  participantIds: z.array(z.string()).nullable(),
  team: z.array(z.string()),
  sensitivity: z.string().nullable(),
  reviewStatus: z.string(),
  verifiedBy: z.string().nullable(),
  verifiedAt: timestamp.nullable(),
  reviewDueAt: timestamp.nullable(),
  reviewReason: z.string().nullable(),
  archivedAt: timestamp.nullable(),
  revision: z.number().int(),
  createdBy: z.string(),
  updatedBy: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  syncedSourceId: z.string().nullable().optional(),
  externalPath: z.string().nullable().optional(),
  externalRev: z.string().nullable().optional(),
  lastSyncedAt: timestamp.nullable().optional(),
  orgAccess,
  editScope: z.string().nullable(),
  /** False on a closed agreement's copy: its author and owner read it only through a grant. */
  authorReads: z.boolean().optional(),
}

export const knowledgeDocumentSchema = z.object(documentFields)

/** A page as a create or update leaves it, with what the save did to the files its text names. */
export const knowledgeSavedDocumentSchema = z.object({
  ...documentFields,
  fileIdMap: z.record(z.string(), z.string()).optional(),
  notCopied: z
    .array(
      z.object({
        id: z.string(),
        reason: z.enum(["unavailable", "quota", "not_allowed", "storage", "too_many"]),
      }),
    )
    .optional(),
})

/** A page as GET /documents/:id answers it: what this reader may do, and its synced source. */
export const knowledgeDocumentViewSchema = z.object({
  ...documentFields,
  canEdit: z.boolean(),
  syncedSourceApp: z.string().optional(),
  syncedSourceName: z.string().optional(),
})

const homeDocument = z.object({ ...documentFields, displayTitle: z.string() })

export const knowledgeHomeSchema = z.object({
  personal: z.array(homeDocument),
  recent: z.array(homeDocument),
  needsReview: z.array(homeDocument),
  unfiledCount: z.number().int(),
  /** Always empty today; kept for older clients. */
  sourceHealth: z.array(z.unknown()).max(0),
})

export const knowledgeCollectionRowSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  parentCollectionId: z.string().nullable(),
  ownerUserId: z.string().nullable(),
  maintainerUserIds: z.array(z.string()),
  archivedAt: timestamp.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  indexDocumentId: z.string().nullable(),
})

export interface CollectionTreeNodeWire {
  id: string
  kind: "folder" | "personal_notes" | "unfiled" | "shared_with_me"
  name: string
  parentId: string | null
  ownerUserId: string | null
  syncedSourceId?: string | null
  indexDocumentId?: string | null
  virtual?: boolean
  children: CollectionTreeNodeWire[]
  documents: Array<{
    id: string
    title: string
    syncedSourceId?: string | null
    canEdit: boolean
  }>
}

export const collectionTreeNodeSchema: z.ZodType<CollectionTreeNodeWire> = z.lazy(() =>
  z.object({
    id: z.string(),
    kind: z.enum(["folder", "personal_notes", "unfiled", "shared_with_me"]),
    name: z.string(),
    parentId: z.string().nullable(),
    ownerUserId: z.string().nullable(),
    syncedSourceId: z.string().nullable().optional(),
    indexDocumentId: z.string().nullable().optional(),
    virtual: z.boolean().optional(),
    children: z.array(collectionTreeNodeSchema),
    documents: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        syncedSourceId: z.string().nullable().optional(),
        canEdit: z.boolean(),
      }),
    ),
  }),
)

const pageRef = z.object({ id: z.string(), title: z.string() })

export const folderPageViewSchema = z.object({
  folder: z.object({
    id: z.string(),
    name: z.string(),
    parentId: z.string().nullable(),
    ownerUserId: z.string().nullable(),
    synced: z.boolean(),
  }),
  page: z.object({ ...documentFields, canEdit: z.boolean() }).nullable(),
  canStartPage: z.boolean(),
  folders: z.array(z.object({ id: z.string(), name: z.string() })),
  pages: z.array(pageRef),
  more: z.boolean(),
})

export const documentSharingStateSchema = z.object({
  orgAccess,
  editScope: z.string().nullable(),
  shares: z.array(z.object({ userId: z.string(), role: z.enum(["viewer", "editor"]) })),
  roleShares: z
    .array(z.object({ roleId: z.string(), role: z.enum(["viewer", "editor"]) }))
    .optional(),
})

export const knowledgeSearchResultSchema = z.object({
  hits: z.array(
    z.object({
      source: z.string(),
      sourceEntityId: z.string(),
      title: z.string(),
      url: z.string().optional(),
      type: z.string(),
      scope: z.string().optional(),
      snippet: z.string().optional(),
      modifiedAt: timestamp.optional(),
      sourceRank: z.number().optional(),
      fusedRank: z.number().optional(),
      badges: z.array(z.string()).optional(),
      canFetchContent: z.boolean().optional(),
      status: z.string().optional(),
      duplicateKeys: z.array(z.string()).optional(),
      cursor: z.string().optional(),
      syncedSourceApp: z.string().optional(),
    }),
  ),
  sourceStatuses: z.array(
    z.object({
      source: z.string(),
      state: knowledgeSourceStateSchema,
      retryable: z.boolean(),
      message: z.string().optional(),
      cursor: z.string().optional(),
      durationMs: z.number().optional(),
      hitCount: z.number().int().optional(),
    }),
  ),
  cursors: z.record(z.string(), z.string()),
  duplicates: z.array(z.object({ kept: z.string(), removed: z.string(), key: z.string() })),
  final: z.literal(true),
})

export const knowledgeTagSchemaRow = z.object({
  id: z.string(),
  orgId: z.string(),
  name: z.string(),
  normalizedName: z.string(),
  description: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
})

const versionListItemFields = {
  id: z.string(),
  kind: z.enum(["baseline", "edit", "agent", "import", "restore", "unapplied"]),
  title: z.string(),
  authorType: z.enum(["user", "agent", "system"]),
  authorId: z.string().nullable(),
  authorName: z.string().nullable(),
  agentId: z.string().nullable(),
  revision: z.number().int().nullable(),
  baseRevision: z.number().int().nullable(),
  startedAt: timestamp,
  createdAt: timestamp,
  updatedAt: timestamp,
}

export const trashEntrySchema = z.object({
  id: z.string(),
  title: z.string(),
  archivedAt: timestamp,
  trashedAt: timestamp.nullable(),
  trashedBy: z.string().nullable(),
  trashedByName: z.string().nullable(),
  daysLeft: z.number().int().nullable(),
})

export const sourceLinkSchema = z.object({
  id: z.string(),
  source: z.string(),
  title: z.string(),
  url: z.string().nullable(),
  reviewStatus: z.string(),
  verifiedAt: timestamp.nullable(),
  visibilityStatus: z.string(),
  archivedAt: timestamp.nullable(),
})

export const sourcePolicySchema = z.object({
  source: z.string(),
  orgId: z.string(),
  policy: z.enum(["disabled", "remote_search", "metadata_only", "content_cache"]),
  connectionMode: z.enum(["selected", "org-owned", "shared"]),
  broadSearchEnabled: z.boolean(),
  cacheBytes: z.number().int(),
  retainedChunks: z.number().int(),
  retentionDays: z.number().int(),
  updatedAt: timestamp.nullable(),
})

export const syncedSourceSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  appName: z.string(),
  folderRef: z.string(),
  displayName: z.string(),
  rootCollectionId: z.string(),
  ownerUserId: z.string().nullable(),
  sourceAccount: z.string().nullable(),
  defaultSensitivity: z.string().nullable(),
  syncIntervalSeconds: z.number().int(),
  lastSyncAt: timestamp.nullable(),
  lastSyncStatus: z.enum(["idle", "running", "ok", "error"]),
  lastError: z.string().nullable(),
  createdBy: z.string(),
  createdAt: timestamp,
  updatedAt: timestamp,
  archivedAt: timestamp.nullable(),
  sourceKind: z.string().nullable(),
  sourceConfig: z.record(z.string(), z.unknown()).nullable(),
})

/* -------------------------------------------------------------------------- */
/* Routes                                                                     */
/* -------------------------------------------------------------------------- */

const id = z.object({ id: z.uuid() })
const notFound = { 404: ["NOT_FOUND"] } as const
const writeErrors = { 404: ["NOT_FOUND"], 409: ["REVISION_CONFLICT"] } as const

function route(c: Omit<NativeRouteContract, "auth" | "path"> & { path: string }) {
  registerNativeRoute({ ...c, auth: "bearer", path: `/api/knowledge${c.path}` })
}

route({
  method: "GET",
  path: "/home",
  operationId: "getKnowledgeHome",
  summary: "Knowledge home: recent pages, the reader's personal pages, pages due for review.",
  response: knowledgeHomeSchema,
})

route({
  method: "GET",
  path: "/documents",
  operationId: "listKnowledgeDocuments",
  summary: "The pages the reader may open; `filter=unfiled` for those in no folder.",
  query: z.object({ filter: z.literal("unfiled").optional() }),
  response: z.array(knowledgeDocumentSchema),
})

route({
  method: "POST",
  path: "/documents",
  operationId: "createKnowledgeDocument",
  summary: "Creates a page.",
  requestBody: knowledgeCreateDocumentSchema,
  status: 201,
  response: knowledgeSavedDocumentSchema,
})

route({
  method: "GET",
  path: "/documents/:id",
  operationId: "getKnowledgeDocument",
  summary:
    "A page, with whether the reader may edit it. `meta.syncDeferred`: a synced page's refresh was put off.",
  pathParams: id,
  response: knowledgeDocumentViewSchema,
  meta: z.object({ syncDeferred: z.literal(true) }).optional(),
  errors: notFound,
})

route({
  method: "PATCH",
  path: "/documents/:id",
  operationId: "updateKnowledgeDocument",
  summary:
    "Saves a page at `revision` (409 REVISION_CONFLICT when it moved on). `autosave=1` (with `session`, `fresh`) coalesces an editing session's saves into one version.",
  pathParams: id,
  query: z.object({
    autosave: z.literal("1").optional(),
    session: z.string().optional(),
    fresh: z.literal("1").optional(),
  }),
  requestBody: knowledgeUpdateDocumentSchema,
  response: knowledgeSavedDocumentSchema,
  errors: writeErrors,
})

for (const [action, op, summary] of [
  ["archive", "archiveKnowledgeDocument", "Archives a page."],
  ["restore", "restoreKnowledgeDocument", "Restores an archived page."],
] as const) {
  route({
    method: "POST",
    path: `/documents/:id/${action}`,
    operationId: op,
    summary,
    pathParams: id,
    response: knowledgeDocumentSchema,
    errors: notFound,
  })
}

route({
  method: "POST",
  path: "/documents/:id/verify",
  operationId: "verifyKnowledgeDocument",
  summary: "Marks a page verified at `revision`.",
  pathParams: id,
  requestBody: knowledgeVerifyDocumentSchema,
  response: knowledgeDocumentSchema,
  errors: writeErrors,
})

route({
  method: "GET",
  path: "/documents/:id/sharing",
  operationId: "getKnowledgeDocumentSharing",
  summary: "Who may read and edit a page: general access, people and roles.",
  pathParams: id,
  response: documentSharingStateSchema,
  errors: notFound,
})

route({
  method: "PUT",
  path: "/documents/:id/sharing",
  operationId: "setKnowledgeDocumentSharing",
  summary: "Replaces a page's sharing (roleShares omitted: role shares unchanged).",
  pathParams: id,
  requestBody: knowledgeDocumentSharingSchema,
  response: documentSharingStateSchema,
  errors: notFound,
})

route({
  method: "GET",
  path: "/members",
  operationId: "listKnowledgeShareMembers",
  summary: "The people a page can be shared with.",
  response: z.array(z.object({ userId: z.string(), name: z.string(), email: z.string() })),
})

route({
  method: "GET",
  path: "/roles",
  operationId: "listKnowledgeShareRoles",
  summary: "The roles a page can be shared with.",
  response: z.array(
    z.object({ roleId: z.string(), name: z.string(), memberCount: z.number().int() }),
  ),
})

route({
  method: "POST",
  path: "/search",
  operationId: "searchKnowledge",
  summary: "Searches pages and every enabled knowledge source.",
  requestBody: knowledgeFederatedSearchSchema,
  response: knowledgeSearchResultSchema,
})

route({
  method: "POST",
  path: "/source-links",
  operationId: "createKnowledgeSourceLink",
  summary:
    "Links a document of another app (a source the workspace enabled) into knowledge. Takes an Idempotency-Key.",
  requestBody: knowledgeLinkRemoteSchema,
  status: 201,
  response: z.object({ id: z.string() }),
  errors: { 422: ["SOURCE_NOT_ENABLED", "idempotency_conflict"], 503: ["SOURCE_UNAVAILABLE"] },
})

route({
  method: "GET",
  path: "/source-links/:id",
  operationId: "getKnowledgeSourceLink",
  summary: "A link to a document in another app.",
  pathParams: id,
  response: sourceLinkSchema,
  errors: notFound,
})

route({
  method: "POST",
  path: "/source-links/:id/archive",
  operationId: "archiveKnowledgeSourceLink",
  summary: "Archives a source link.",
  pathParams: id,
  response: sourceLinkSchema,
  errors: notFound,
})

route({
  method: "GET",
  path: "/sources/:source",
  operationId: "getKnowledgeSourcePolicy",
  summary: "How a knowledge source is searched and cached (`knowledge` or an app's source).",
  pathParams: z.object({ source: z.string() }),
  response: sourcePolicySchema,
  errors: notFound,
})

/**
 * A tree node as published: `children` are nodes of this same shape, published open
 * because the generated clients take no recursive schema; a client decodes each child
 * with the node's own decoder. The test checks the whole tree against
 * `collectionTreeNodeSchema`.
 */
export const publishedTreeNodeSchema = z.object({
  id: z.string(),
  kind: z.enum(["folder", "personal_notes", "unfiled", "shared_with_me"]),
  name: z.string(),
  parentId: z.string().nullable(),
  ownerUserId: z.string().nullable(),
  syncedSourceId: z.string().nullable().optional(),
  indexDocumentId: z.string().nullable().optional(),
  virtual: z.boolean().optional(),
  children: z.array(z.record(z.string(), z.unknown())),
  documents: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      syncedSourceId: z.string().nullable().optional(),
      canEdit: z.boolean(),
    }),
  ),
})

route({
  method: "GET",
  path: "/collections/tree",
  operationId: "getKnowledgeTree",
  summary:
    "The folder tree with its pages, and the virtual nodes (personal, unfiled, shared). Each child has its parent's shape.",
  response: z.array(publishedTreeNodeSchema),
})

route({
  method: "GET",
  path: "/collections",
  operationId: "listKnowledgeCollections",
  summary: "The folders the reader sees.",
  response: z.array(knowledgeCollectionRowSchema),
})

route({
  method: "POST",
  path: "/collections",
  operationId: "createKnowledgeCollection",
  summary: "Creates a folder.",
  requestBody: knowledgeCollectionSchema,
  status: 201,
  response: knowledgeCollectionRowSchema,
})

route({
  method: "PATCH",
  path: "/collections/:id",
  operationId: "updateKnowledgeCollection",
  summary: "Renames, describes or moves a folder.",
  pathParams: id,
  requestBody: knowledgeCollectionPatchSchema,
  response: knowledgeCollectionRowSchema,
  errors: notFound,
})

route({
  method: "POST",
  path: "/collections/:id/archive",
  operationId: "archiveKnowledgeCollection",
  summary: "Deletes a folder (its pages move up or to Trash).",
  pathParams: id,
  response: knowledgeCollectionRowSchema,
  errors: notFound,
})

route({
  method: "POST",
  path: "/collections/:id/members",
  operationId: "addToKnowledgeCollection",
  summary: "Files a page or source link in a folder.",
  pathParams: id,
  requestBody: knowledgeCollectionMembershipSchema,
  status: 201,
  response: z.object({ id: z.string() }),
  errors: notFound,
})

route({
  method: "DELETE",
  path: "/collections/:id/members",
  operationId: "removeFromKnowledgeCollection",
  summary: "Takes a page or source link out of a folder.",
  pathParams: id,
  requestBody: knowledgeCollectionMembershipSchema,
  response: z.object({ ok: z.boolean() }),
  errors: notFound,
})

route({
  method: "GET",
  path: "/tags",
  operationId: "listKnowledgeTags",
  summary: "The workspace's knowledge tags.",
  response: z.array(knowledgeTagSchemaRow),
})

route({
  method: "POST",
  path: "/tags",
  operationId: "createKnowledgeTag",
  summary: "Creates a tag.",
  requestBody: knowledgeTagSchema,
  status: 201,
  response: knowledgeTagSchemaRow,
})

route({
  method: "GET",
  path: "/synced-sources",
  operationId: "listKnowledgeSyncedSources",
  summary: "The synced folders and app sources the reader sees.",
  response: z.array(syncedSourceSchema),
})

route({
  method: "GET",
  path: "/synced-sources/kinds",
  operationId: "listKnowledgeSourceKinds",
  summary: "The app source kinds the caller may add.",
  response: z.array(
    z.object({
      appName: z.string(),
      kind: z.string(),
      title: z.string(),
      description: z.string().optional(),
      configSchema: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
})

route({
  method: "POST",
  path: "/synced-sources",
  operationId: "createKnowledgeSyncedSource",
  summary:
    "Starts syncing a folder of a connected app (or an app's source kind) into a new folder. Takes an Idempotency-Key.",
  requestBody: syncedSourceCreateSchema,
  status: 201,
  response: syncedSourceSchema,
  errors: { 503: ["SOURCE_UNAVAILABLE"] },
})

route({
  method: "POST",
  path: "/synced-sources/:id/run-now",
  operationId: "runKnowledgeSyncedSourceNow",
  summary:
    "Syncs a source now (its owner, or knowledge:sources:manage for a shared one). Takes an Idempotency-Key.",
  pathParams: id,
  response: z.object({ enqueued: z.literal(true) }),
  errors: notFound,
})

route({
  method: "PATCH",
  path: "/synced-sources/:id",
  operationId: "updateKnowledgeSyncedSource",
  summary: "Renames a synced source or changes how often it syncs.",
  pathParams: id,
  requestBody: syncedSourcePatchSchema,
  response: syncedSourceSchema,
  errors: notFound,
})

route({
  method: "DELETE",
  path: "/synced-sources/:id",
  operationId: "deleteKnowledgeSyncedSource",
  summary: "Stops syncing a source.",
  pathParams: id,
  response: z.object({ ok: z.literal(true) }),
  errors: notFound,
})

route({
  method: "GET",
  path: "/collections/:id/page",
  operationId: "getKnowledgeFolderPage",
  summary: "A folder as a page: its page (when the reader may open it), its folders and pages.",
  pathParams: id,
  response: folderPageViewSchema,
  errors: notFound,
})

route({
  method: "POST",
  path: "/collections/:id/page",
  operationId: "startKnowledgeFolderPage",
  summary:
    "Writes the first text of a folder's page (201 when it made the page, 200 when one was there).",
  pathParams: id,
  requestBody: folderPageStartSchema,
  status: [200, 201],
  response: z.object({
    ...documentFields,
    created: z.boolean(),
    /** Set when the page was already there (200): whether this reader may edit it. */
    canEdit: z.boolean().optional(),
  }),
  errors: notFound,
})

route({
  method: "POST",
  path: "/documents/resolve",
  operationId: "resolveKnowledgePages",
  summary: "The titles of the pages a text links to, for those the reader may open.",
  requestBody: resolvePagesSchema,
  response: z.array(pageRef),
})

route({
  method: "GET",
  path: "/documents/pick",
  operationId: "pickKnowledgePages",
  summary: "Pages to link to, by title.",
  query: pickPagesQuerySchema,
  response: z.array(pageRef),
})

route({
  method: "GET",
  path: "/documents/:id/backlinks",
  operationId: "getKnowledgeBacklinks",
  summary: "The pages and conversations that link to a page.",
  pathParams: id,
  response: z.object({
    backlinks: z.array(
      z.object({
        kind: z.enum(["page", "thread"]),
        app: z.string(),
        entityType: z.string(),
        entityId: z.string(),
        title: z.string(),
      }),
    ),
  }),
  errors: notFound,
})

route({
  method: "POST",
  path: "/documents/:id/move",
  operationId: "moveKnowledgeDocument",
  summary: "Moves a page between folders (null: in no folder).",
  pathParams: id,
  requestBody: knowledgeMoveDocumentSchema,
  response: z.object({ id: z.string() }),
  errors: notFound,
})

route({
  method: "GET",
  path: "/documents/:id/versions",
  operationId: "listKnowledgeVersions",
  summary: "A page's versions, newest first.",
  pathParams: id,
  response: z.array(z.object(versionListItemFields)),
  errors: notFound,
})

route({
  method: "GET",
  path: "/documents/:id/versions/:vid",
  operationId: "getKnowledgeVersion",
  summary: "One version of a page, with its text.",
  pathParams: z.object({ id: z.uuid(), vid: z.uuid() }),
  response: z.object({ ...versionListItemFields, body: z.string() }),
  errors: notFound,
})

route({
  method: "POST",
  path: "/documents/:id/versions/:vid/restore",
  operationId: "restoreKnowledgeVersion",
  summary: "Makes a version the page's text again, at `revision`.",
  pathParams: z.object({ id: z.uuid(), vid: z.uuid() }),
  requestBody: versionRestoreSchema,
  response: knowledgeSavedDocumentSchema,
  errors: writeErrors,
})

route({
  method: "POST",
  path: "/documents/:id/versions",
  operationId: "saveUnappliedKnowledgeVersion",
  summary: "Keeps a text that could not be saved (a conflict left open) as a version.",
  pathParams: id,
  requestBody: unappliedVersionSchema,
  status: 201,
  response: z.object({ id: z.string() }),
  errors: notFound,
})

route({
  method: "GET",
  path: "/trash",
  operationId: "listKnowledgeTrash",
  summary: "The pages in Trash the reader may restore or delete.",
  response: z.array(trashEntrySchema),
})

route({
  method: "GET",
  path: "/trash/:id",
  operationId: "getKnowledgeTrashEntry",
  summary: "One page in Trash.",
  pathParams: id,
  response: trashEntrySchema,
  errors: notFound,
})

route({
  method: "POST",
  path: "/documents/:id/trash",
  operationId: "trashKnowledgeDocument",
  summary: "Moves a page to Trash.",
  pathParams: id,
  response: knowledgeDocumentSchema,
  errors: notFound,
})

route({
  method: "POST",
  path: "/documents/:id/discard-untouched",
  operationId: "discardUntouchedKnowledgeDocument",
  summary:
    "Deletes a page nobody wrote in (an abandoned new page); `deleted: false` when it has text.",
  pathParams: id,
  response: z.object({ id: z.string(), deleted: z.boolean() }),
  errors: notFound,
})

route({
  method: "DELETE",
  path: "/documents/:id",
  operationId: "deleteKnowledgeDocument",
  summary: "Deletes a page in Trash for good.",
  pathParams: id,
  response: z.object({ id: z.string(), deleted: z.literal(true) }),
  errors: notFound,
})
