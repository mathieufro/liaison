// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for Settings > System's health card: the admin-session
// view of the detailed health payload (index.ts `systemHealthRoutes`,
// `HealthzDetail`), answered bare as /healthz answers it (no `{data}` envelope).
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

const dep = z.enum(["ok", "error", "timeout", "slow"])

registerNativeRoute({
  method: "GET",
  path: "/api/admin/system-health",
  operationId: "getSystemHealth",
  summary:
    "The server's version, migration head and each dependency's state (database, Redis, search, object storage, sandbox). Org admins.",
  auth: "bearer",
  bareResponse: true,
  response: z.object({
    status: z.literal("ok"),
    version: z.string(),
    migrationHead: z.string(),
    schemaBaseline: z.string(),
    dependencies: z.object({
      db: dep,
      redis: dep,
      meilisearch: dep,
      objectStorage: dep,
      sandbox: z
        .enum(["ok", "release_mismatch", "bridge_unreachable", "network_open", "error", "timeout"])
        .optional(),
    }),
    appsWithoutWorkerModule: z.number().int().optional(),
  }),
})
