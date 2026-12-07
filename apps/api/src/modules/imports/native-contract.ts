// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for imports (routes.ts), import uploads
// (uploads/routes.ts) and the organization export (export/org-archive/routes.ts):
// what can be imported, a preview of an upload and its start, the runs and their
// undo, the resumable upload of an export file, and the org archive's start, list
// and download link. The request bodies the upload and start routes validate live
// here (lib/native-contract.ts). Answers are read off db/schema/kernel/import-runs.ts
// (the run row), uploads/service.ts (ImportUploadView, ImportUploadState,
// CreateImportUploadResult), preview.ts and org-archive/store.ts (OrgExportListItem).
//
// A kind's `schema` (JSON Schema), a run's `source`, `errors` and `report`, and a
// preview's `report` and `named` are open objects on the wire.
import { z } from "zod"
import {
  type NativeRouteContract,
  nativeTimestamp,
  registerNativeRoute,
} from "~/lib/native-contract"

const timestamp = nativeTimestamp
const open = z.record(z.string(), z.unknown())

/* -------------------------------------------------------------------------- */
/* Request bodies                                                             */
/* -------------------------------------------------------------------------- */

/** Part URLs signed at once (create returns this many; `sign` takes at most this many). */
export const IMPORT_SIGN_BATCH = 1000

export const importUploadCreateBody = z.object({
  filename: z.string().min(1).max(1024),
  mimeType: z.string().min(1).max(255),
  size: z.number().int().positive(),
})
export const importUploadSignBody = z.object({
  partNumbers: z.array(z.number().int().positive()).min(1).max(IMPORT_SIGN_BATCH),
})
export const importStartBody = z
  .object({
    fileId: z.string().uuid(),
    kinds: z.array(z.string().min(1)).min(1).max(20),
    sourceLabel: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/, "lowercase letters, digits, - and _ (max 32)"),
    placeholders: z.boolean().optional(),
    dryRun: z.boolean().optional(),
    // The file's format: canonical NDJSON (default), or a standard export
    // read into its one kind's records (`ics` → `calendar.event`).
    format: z.enum(["ndjson", "ics"]).optional(),
  })
  .strict()

/**
 * A preview's request as the apps send it: a built-in import (`builtin`, its
 * `params`) or a saved transform (`transform`, `version`), over uploaded files.
 * preview.ts validates each form with its own schema.
 */
const importPreviewBody = z.object({
  builtin: z.string().optional(),
  params: open.optional(),
  transform: z.string().optional(),
  version: z.number().int().optional(),
  fileIds: z.array(z.string()).optional(),
  files: z.array(open).optional(),
  // The route (preview.ts) requires it for a transform: every record's dedup key prefix.
  sourceLabel: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
    .optional(),
  placeholders: z.boolean().optional(),
})

/* -------------------------------------------------------------------------- */
/* Answers                                                                    */
/* -------------------------------------------------------------------------- */

const kindCounts = z.record(
  z.string(),
  z.object({ created: z.number().int(), skipped: z.number().int(), failed: z.number().int() }),
)

export const importRunSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  kindSet: z.array(z.string()),
  sourceLabel: z.string(),
  source: open,
  mode: z.enum(["api", "cli"]),
  status: z.string(),
  dryRun: z.boolean(),
  placeholders: z.boolean(),
  cancelRequested: z.boolean(),
  counts: kindCounts,
  errors: z.array(open),
  report: open,
  startedBy: z.string().nullable(),
  approvalRequestId: z.string().nullable(),
  createdAt: timestamp,
  startedAt: timestamp.nullable(),
  heartbeatAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
})

const uploadViewFields = {
  id: z.string(),
  mode: z.enum(["multipart", "relay"]),
  status: z.enum(["uploading", "complete", "aborted"]),
  filename: z.string(),
  mimeType: z.string(),
  size: z.number().int(),
  partSize: z.number().int(),
  partCount: z.number().int(),
  fileId: z.string().nullable(),
  expiresAt: timestamp,
}
const uploadView = z.object(uploadViewFields)
const partUrl = z.object({ partNumber: z.number().int(), url: z.string() })

/* -------------------------------------------------------------------------- */
/* Routes                                                                     */
/* -------------------------------------------------------------------------- */

function route(c: Omit<NativeRouteContract, "auth">) {
  registerNativeRoute({ ...c, auth: "bearer" })
}

const id = z.object({ id: z.uuid() })

route({
  method: "GET",
  path: "/api/imports/kinds",
  operationId: "listImportKinds",
  summary: "What can be imported: each kind, its app, label and record schema.",
  response: z.array(
    z.object({
      kind: z.string(),
      app: z.string(),
      label: z.string(),
      dedupKey: z.string(),
      writeScopes: z.array(z.string()),
      schema: open,
    }),
  ),
})

route({
  method: "GET",
  path: "/api/imports",
  operationId: "listImports",
  summary: "The workspace's import runs, newest first.",
  query: z.object({
    previews: z.enum(["0", "1"]).optional(),
    approvalRequestId: z.string().optional(),
  }),
  response: z.array(importRunSchema),
})

route({
  method: "GET",
  path: "/api/imports/transforms",
  operationId: "listImportTransforms",
  summary: "The saved import transforms.",
  response: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      version: z.number().int(),
      kinds: z.array(z.string()),
      sourceType: z.string(),
      connection: z.string().nullable(),
      createdAt: timestamp,
    }),
  ),
})

route({
  method: "POST",
  path: "/api/imports/previews",
  operationId: "previewImport",
  summary: "Reads the uploaded files as the import would, writes nothing: counts, losses, samples.",
  requestBody: importPreviewBody,
  response: z.object({
    previewId: z.string(),
    transform: z.string(),
    counts: kindCounts,
    errorRate: z.number(),
    errors: z.array(open),
    report: open,
    samples: z.string().optional(),
    next: z.string(),
    named: open.optional(),
  }),
})

route({
  method: "POST",
  path: "/api/imports/previews/:id/start",
  operationId: "startImportPreview",
  summary: "Starts the run a preview showed.",
  pathParams: id,
  status: 202,
  response: z.object({ runId: z.string(), status: z.string() }),
})

route({
  method: "GET",
  path: "/api/imports/:id",
  operationId: "getImport",
  summary: "One import run: its status and counts.",
  pathParams: id,
  response: importRunSchema,
})

route({
  method: "POST",
  path: "/api/imports",
  operationId: "startImport",
  summary: "Starts an import of an uploaded file of canonical records (or a calendar file).",
  requestBody: importStartBody,
  status: 202,
  response: importRunSchema,
})

route({
  method: "POST",
  path: "/api/imports/:id/undo",
  operationId: "undoImport",
  summary: "Deletes what a run created (what was changed since is refused, listed).",
  pathParams: id,
  response: z.object({
    deleted: z.number().int(),
    records: z.number().int().optional(),
    refused: z.array(open),
  }),
})

route({
  method: "GET",
  path: "/api/imports/uploads/config",
  operationId: "getImportUploadConfig",
  summary: "How export files are uploaded here (multipart or relay) and the size limits.",
  response: z.object({
    mode: z.enum(["multipart", "relay"]),
    importFileSizeLimitMb: z.number().int(),
    fileSizeLimitMb: z.number().int(),
  }),
})

route({
  method: "POST",
  path: "/api/imports/uploads",
  operationId: "createImportUpload",
  summary:
    "Opens an upload: multipart (the first parts' signed URLs) or relay (one PUT target); bytes never go through the API with a bearer.",
  requestBody: importUploadCreateBody,
  response: z.object({
    ...uploadViewFields,
    parts: z.array(partUrl).optional(),
    uploadUrl: z.string().optional(),
  }),
})

route({
  method: "GET",
  path: "/api/imports/uploads/:id",
  operationId: "getImportUpload",
  summary: "An upload, and while open the parts received and those missing (to resume).",
  pathParams: id,
  response: z.object({
    ...uploadViewFields,
    received: z.array(z.object({ partNumber: z.number().int(), size: z.number().int() })),
    missing: z.array(z.number().int()),
  }),
})

route({
  method: "POST",
  path: "/api/imports/uploads/:id/sign",
  operationId: "signImportUploadParts",
  summary: "Signed URLs for more parts of a multipart upload.",
  pathParams: id,
  requestBody: importUploadSignBody,
  response: z.object({ parts: z.array(partUrl) }),
})

route({
  method: "POST",
  path: "/api/imports/uploads/:id/complete",
  operationId: "completeImportUpload",
  summary: "Finishes an upload: the file it made (`fileId`) is what a preview reads.",
  pathParams: id,
  response: uploadView,
})

route({
  method: "POST",
  path: "/api/imports/uploads/:id/abort",
  operationId: "abortImportUpload",
  summary: "Drops an upload.",
  pathParams: id,
  response: uploadView,
})

route({
  method: "POST",
  path: "/api/org/export",
  operationId: "startOrgExport",
  summary: "Starts an export of the whole organization (admins).",
  status: 202,
  response: z.object({ id: z.string(), status: z.string() }),
})

route({
  method: "GET",
  path: "/api/org/export",
  operationId: "listOrgExports",
  summary: "The organization's exports, newest first.",
  response: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      requestedBy: z.string().nullable(),
      requestedByName: z.string().nullable(),
      requestedVia: z.enum(["settings", "cli"]),
      bytes: z.number().int().nullable(),
      error: z.string().nullable(),
      createdAt: timestamp,
      completedAt: timestamp.nullable(),
      expiresAt: timestamp.nullable(),
    }),
  ),
})

route({
  method: "GET",
  path: "/api/org/export/:id/download",
  operationId: "getOrgExportDownload",
  summary: "A short-lived link to an export's archive (open it in the system share sheet).",
  pathParams: id,
  response: z.object({
    url: z.string(),
    delivery: z.string(),
    expiresInSec: z.number().int(),
  }),
})
