// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the owner's own computers (routes.ts): `GET
// /api/nodes/me` says which computers they have, whether each is online, and what
// each offers a new session (folder names and models; never a folder path), read
// off nodeView and capabilityView; `DELETE /api/nodes/:id` revokes one (D15:
// pairing, folder sharing and scans stay on the desktop). Also the address an MCP
// client connects to (mcp/settings-routes.ts).
import { EFFORT_LEVELS, NODE_LEVELS } from "@liaison/shared"
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

const nodeSummarySchema = z.object({
  id: z.string(),
  deviceId: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  os: z.string().nullable(),
  appVersion: z.string().nullable(),
  online: z.boolean(),
  /** A demo org's recorded computer (no machine; its session is a replay). */
  simulated: z.boolean(),
  maxLiveSessions: z.number().int(),
  maxLiveBackground: z.number().int(),
  lastSeenAt: z.string().nullable(),
  createdAt: z.string(),
  queue: z.object({ queued: z.number().int(), running: z.number().int() }),
  /** Absent until the computer published its capabilities. */
  sharedFolderNames: z.array(z.string()).optional(),
  sharedFolderWithin: z.record(z.string(), z.string()).optional(),
  models: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        efforts: z.array(z.enum(EFFORT_LEVELS)).optional(),
      }),
    )
    .optional(),
  levelPins: z.array(z.object({ agentId: z.string(), level: z.enum(NODE_LEVELS) })).optional(),
})

registerNativeRoute({
  method: "GET",
  path: "/api/nodes/me",
  operationId: "listMyNodes",
  summary:
    "The caller's own computers (not revoked): online or not, their queue, and what each offers a new session (folder names and models).",
  auth: "bearer",
  response: z.object({
    nodes: z.array(nodeSummarySchema),
    queuedJobs: z.number().int(),
  }),
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/nodes/:id",
  operationId: "revokeComputer",
  summary: "Forgets one of the person's computers and revokes its credential.",
  auth: "bearer",
  pathParams: z.object({ id: z.uuid() }),
  response: z.object({ id: z.string(), revoked: z.literal(true) }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/mcp/connect-info",
  operationId: "getMcpConnectInfo",
  summary: "The address an MCP client connects to this workspace at.",
  auth: "bearer",
  response: z.object({ baseUrl: z.string() }),
})
