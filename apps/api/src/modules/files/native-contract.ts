// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for files (routes.ts): the two-step upload, the
// composer's upload session, and a file's metadata and download URL. The
// request schemas routes.ts validates with live here. Answers are read off
// service.ts (AuthorizeUploadResult, ConfirmUploadResult,
// CreateUploadSessionResult, GetDownloadUrlResult) and encryption-metadata.ts.
//
// The bytes go to `uploadUrl` with a PUT (a presigned object-store URL when
// `uploadMode` is "direct", the API's `/api/file-relay/<token>` capability URL
// when "relay"; both pin the Content-Type and the byte size), never through
// these routes.
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

export const uploadUrlSchema = z.object({
  app: z.string().min(1),
  entityType: z.string().min(1),
  entityId: z.string().min(1),
  filename: z.string().min(1),
  mimeType: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
})

export const confirmSchema = z.object({
  fileToken: z.string().min(1),
  disposition: z.enum(["inline", "attachment"]).optional(),
  contentId: z.string().nullish(),
  ordinal: z.number().int().nonnegative().optional(),
})

export const uploadSessionSchema = z.object({
  targetApp: z.string().min(1),
  targetEntityType: z.string().min(1),
  targetEntityId: z.string().nullable().optional(),
})

export const moveToParentSchema = z.object({
  sourceSessionId: z.string().min(1),
  target: z.object({
    app: z.string().min(1),
    entityType: z.string().min(1),
    entityId: z.string().min(1),
  }),
  fileIds: z.array(z.string().min(1)).min(1).max(1000),
})

export const listFilesQuerySchema = z.object({
  app: z.string().min(1),
  entityType: z.string().min(1),
  entityId: z.string().min(1),
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
})

const deliverySchema = z.enum(["direct", "relay"])

/** A file row as confirm and download-url answer it. */
const fileRowFields = {
  id: z.string(),
  app: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number(),
  storageKey: z.string(),
  thumbnailKey: z.string().nullable(),
  disposition: z.string(),
  contentId: z.string().nullable(),
  originalContentId: z.string().nullable(),
  ordinal: z.number().int(),
  createdAt: z.string(),
}

registerNativeRoute({
  method: "POST",
  path: "/api/files/upload-url",
  operationId: "requestFileUpload",
  summary:
    "Authorize an upload onto a parent: where to PUT the bytes, and the fileToken confirm takes. 413 FILE_TOO_LARGE, 409 STORAGE_QUOTA_EXCEEDED.",
  auth: "bearer",
  requestBody: uploadUrlSchema,
  response: z.object({
    uploadUrl: z.string(),
    uploadMode: deliverySchema,
    fileToken: z.string(),
    storageKey: z.string(),
  }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/files/confirm",
  operationId: "confirmFileUpload",
  summary:
    "Create the file row once the bytes are stored. 422 FILE_VERIFY_FAILED, 409 ALREADY_CONFIRMED, 410 SESSION_EXPIRED.",
  auth: "bearer",
  requestBody: confirmSchema,
  response: z.object(fileRowFields),
})

registerNativeRoute({
  method: "POST",
  path: "/api/files/upload-sessions",
  operationId: "createUploadSession",
  summary:
    "A composer's staging parent: upload onto it, then post the message with `attachmentSessionId`.",
  auth: "bearer",
  requestBody: uploadSessionSchema,
  response: z.object({
    id: z.string(),
    targetApp: z.string(),
    targetEntityType: z.string(),
    targetEntityId: z.string().nullable(),
  }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/files/:id/metadata",
  operationId: "getFileMetadata",
  summary:
    "A file the caller can read; `encryption` is set on a mailbox-sealed attachment (relay only, decrypted by the client).",
  auth: "bearer",
  response: z.object({
    id: z.string(),
    app: z.string(),
    entityType: z.string(),
    entityId: z.string(),
    filename: z.string(),
    mimeType: z.string(),
    sizeBytes: z.number(),
    disposition: z.string(),
    contentId: z.string().nullable(),
    encryption: z
      .object({
        encVersion: z.number().int(),
        keyId: z.number().int(),
        chunkSize: z.number().int(),
        chunkCount: z.number().int(),
        plaintextLength: z.number().int(),
        noncePrefixBase64: z.string(),
        contentKeyWrappedBase64: z.string(),
        contentKeyEpkBase64: z.string(),
      })
      .nullable(),
  }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/files/:id/download-url",
  operationId: "getFileDownloadUrl",
  summary:
    "A short-lived URL that downloads the file (presigned GET when `delivery` is direct, the API relay otherwise).",
  auth: "bearer",
  response: z.object({
    ...fileRowFields,
    uploadedBy: z.string().nullable(),
    delivery: deliverySchema,
    downloadUrl: z.string(),
    thumbnailUrl: z.string().optional(),
  }),
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/files/:id",
  operationId: "deleteFile",
  summary:
    "Delete a file. Its uploader may always delete a file still staged on an upload session (a composer that drops an attachment before the send). 403 FORBIDDEN, 404 PARENT_NOT_FOUND.",
  auth: "bearer",
  status: 204,
  response: null,
})

registerNativeRoute({
  method: "GET",
  path: "/api/files/:id/inline",
  operationId: "getFileInline",
  summary:
    "A file's bytes, for showing it in the app: images inline, anything else (and every file with download=1) as an attachment. Answers 206 with Content-Range for a Range request. A private mailbox's sealed attachment is served as stored (the client opens it); someone else's personal mail attachment is refused (403 MAILBOX_MANAGED_ACCESS_DENIED).",
  auth: "bearer",
  pathParams: z.object({ id: z.guid() }),
  query: z.object({
    /** `thumb`: the pre-rendered webp thumbnail when the file has one. */
    variant: z.literal("thumb").optional(),
    /** `1`: attachment disposition, streamed without the inline size cap. */
    download: z.literal("1").optional(),
  }),
  headers: z.object({ range: z.string().optional() }),
  status: [200, 206],
  response: null,
  binaryResponse: { contentType: ["*/*"] },
})

registerNativeRoute({
  method: "GET",
  path: "/api/files",
  operationId: "listFiles",
  summary:
    "The files on a parent (an app's entity) the caller can read, in order. A relayed file's thumbnail is the inline route; a download is minted per file (download-url).",
  auth: "bearer",
  query: z.object({
    app: z.string(),
    entityType: z.string(),
    entityId: z.string(),
    limit: z.string().optional(),
    offset: z.string().optional(),
  }),
  response: z.array(
    z.object({
      ...fileRowFields,
      uploadedBy: z.string().nullable(),
      downloadUrl: z.string().optional(),
      thumbnailUrl: z.string().optional(),
    }),
  ),
  meta: z.object({ total: z.number().int(), limit: z.number().int(), offset: z.number().int() }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/files/delivery",
  operationId: "getFileDelivery",
  summary:
    'How this server delivers file bytes: "direct" (presigned object-store URLs) or "relay" (through the API).',
  auth: "bearer",
  response: z.object({ delivery: deliverySchema }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/files/move-to-parent",
  operationId: "moveFilesToParent",
  summary:
    "Moves files staged on an upload session onto the entity they were for (after it was created).",
  auth: "bearer",
  requestBody: moveToParentSchema,
  response: z.object({ moved: z.number().int() }),
})
