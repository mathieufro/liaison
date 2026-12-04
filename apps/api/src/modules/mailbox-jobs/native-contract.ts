// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' mailbox client job queue (routes.ts). A phone runs the jobs
// while its mailbox is unlocked and the app is in the foreground, exactly as the
// web drainer does: list, claim (single winner, a lease), then post the result
// sealed to the person's own key, or `failed`. Locked or in the background, it
// only lists them ("finishes on the desktop or web app").
import { z } from "zod"
import { nativeTimestamp, registerNativeRoute } from "~/lib/native-contract"
import { CLIENT_JOB_STATUSES } from "~/modules/mailbox-jobs/service"

const isoTime = nativeTimestamp

/** service.ts ClientJobView. `payload` is envelope only: ids, correspondents, labels, filenames, dates. */
const clientJobView = z.object({
  id: z.guid(),
  kind: z.string(),
  status: z.enum(CLIENT_JOB_STATUSES),
  accountId: z.guid().nullable(),
  payload: z.record(z.string(), z.unknown()),
  attempts: z.number().int().min(0),
  claimedBySession: z.string().nullable(),
  claimedAt: isoTime.nullable(),
  leaseExpiresAt: isoTime.nullable(),
  expiresAt: isoTime.nullable(),
  completedAt: isoTime.nullable(),
  createdAt: isoTime,
  hasResult: z.boolean(),
})

registerNativeRoute({
  method: "GET",
  path: "/api/mailbox/client-jobs",
  operationId: "listMailboxClientJobs",
  summary:
    "The caller's mailbox client jobs, oldest first: pending, claimed, failed and expired by default (status: a comma list to pick others). Envelope only, never a subject or a body.",
  auth: "bearer",
  query: z.object({
    /** Comma-separated statuses. */
    status: z.string().optional(),
    /** 1-500, default 100. */
    limit: z.string().optional(),
  }),
  response: z.array(clientJobView),
})

/** routes.ts `sessionSchema`: an opaque per-device lease holder id, never an identity. */
const sessionBody = z.object({ sessionId: z.string().min(1).max(200) })

const jobParams = z.object({ id: z.guid() })

registerNativeRoute({
  method: "POST",
  path: "/api/mailbox/client-jobs/:id/claim",
  operationId: "claimMailboxClientJob",
  summary:
    "Take a pending job's lease (5 minutes), single winner: 409 when another device holds it or it moved on. The answer's `leaseExpiresAt` is when the result must be posted by.",
  auth: "bearer",
  pathParams: jobParams,
  requestBody: sessionBody,
  response: clientJobView.extend({ leaseExpiresAt: isoTime }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/mailbox/client-jobs/:id",
  operationId: "completeMailboxClientJob",
  summary:
    "Finish a claimed job: `done` with the result sealed to the caller's own mailbox key (base64), or `failed` with no reason. 409 when the lease is no longer this session's.",
  auth: "bearer",
  pathParams: jobParams,
  requestBody: sessionBody.extend({
    status: z.enum(["done", "failed"]),
    resultCiphertext: z
      .string()
      .max(2 * 1024 * 1024)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/, "must be base64")
      .nullish(),
  }),
  response: clientJobView,
})
