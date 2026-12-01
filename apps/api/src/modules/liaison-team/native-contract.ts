// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for Settings > System, "Liaison team" (routes.ts): the
// instance-wide switches (register this server, forward bug reports, send them only
// to the Liaison team, share app performance), read by any org admin and changed
// by the instance operator. `instanceId`, `registeredAt` and the outbox counts are
// answered to the operator only (`canManage`). Read off routes.ts `view`.
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

/** PUT /api/admin/liaison-team (routes.ts validates with it). */
export const liaisonTeamUpdateSchema = z
  .object({
    register: z.boolean().optional(),
    forwardBugReports: z.boolean().optional(),
    bugReportsTeamOnly: z.boolean().optional(),
    sharePerformance: z.boolean().optional(),
  })
  .strict()

const enabled = z.object({ enabled: z.boolean() })

const liaisonTeamView = z.object({
  available: z.boolean(),
  canManage: z.boolean(),
  register: z.object({
    enabled: z.boolean(),
    /** off, pending, registered, retiring or error. */
    state: z.string(),
    lastError: z.string().optional(),
    instanceId: z.string().nullable().optional(),
    registeredAt: z.string().nullable().optional(),
  }),
  forwardBugReports: enabled,
  bugReportsTeamOnly: enabled,
  sharePerformance: enabled,
  outbox: z
    .object({
      pending: z.number().int(),
      failed: z.number().int(),
      expired: z.number().int(),
      lastDeliveredAt: z.string().nullable(),
      lastError: z.string().nullable(),
    })
    .optional(),
})

registerNativeRoute({
  method: "GET",
  path: "/api/admin/liaison-team",
  operationId: "getLiaisonTeamSettings",
  summary:
    "The server's Liaison team switches and its registration state (org admins; the server id and outbox for the instance operator only).",
  auth: "bearer",
  response: liaisonTeamView,
})

registerNativeRoute({
  method: "PUT",
  path: "/api/admin/liaison-team",
  operationId: "setLiaisonTeamSettings",
  summary: "Changes the Liaison team switches (the instance operator only).",
  auth: "bearer",
  requestBody: liaisonTeamUpdateSchema,
  response: liaisonTeamView,
})
