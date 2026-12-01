// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for app connections (routes.ts) and the person's MCP
// client connections (mcp/settings-routes.ts): a connection's accounts, saving a
// credential-form connection, disconnecting an account; the MCP clients
// connected as the person and revoking one. A credential is write-only: no
// answer carries it. Answers are read off routes.ts (the accounts listing, the
// saved connection row) and mcp/settings-routes.ts.
import { z } from "zod"
import { type NativeRouteContract, registerNativeRoute } from "~/lib/native-contract"

const timestamp = z.string()

function route(c: Omit<NativeRouteContract, "auth">) {
  registerNativeRoute({ ...c, auth: "bearer" })
}

const connectionPath = z.object({ appName: z.string(), connectionName: z.string() })

route({
  method: "GET",
  path: "/api/connections/:appName/:connectionName/accounts",
  operationId: "listConnectionAccounts",
  summary:
    "The accounts connected for one of an app's connections (an org account's details only to its admins).",
  pathParams: connectionPath,
  response: z.array(
    z.object({
      id: z.string(),
      identifier: z.string(),
      displayName: z.string().nullable(),
      ownerType: z.string(),
      isMine: z.boolean(),
      status: z.string(),
      statusMessage: z.string().nullable(),
      tokenExpiresAt: timestamp.nullable(),
      hasRefreshToken: z.boolean(),
      connectedByName: z.string().nullable(),
      connectedAt: timestamp,
      updatedAt: timestamp,
      label: z.string().nullable(),
    }),
  ),
})

route({
  method: "POST",
  path: "/api/connections/:appName/:connectionName/credentials",
  operationId: "saveConnectionCredentials",
  summary:
    "Connects an account with the connection's credential form (its fields by name); the values are stored encrypted and never returned.",
  pathParams: connectionPath,
  requestBody: z.record(z.string(), z.unknown()),
  status: 201,
  response: z.object({
    id: z.string(),
    orgId: z.string(),
    appName: z.string(),
    connectionName: z.string(),
    ownerType: z.string(),
    ownerId: z.string().nullable(),
    identifier: z.string(),
    displayName: z.string().nullable(),
    providerType: z.string(),
    status: z.string(),
    statusMessage: z.string().nullable(),
    tokenExpiresAt: timestamp.nullable(),
    createdBy: z.string().nullable(),
    createdAt: timestamp,
    updatedAt: timestamp,
  }),
})

route({
  method: "DELETE",
  path: "/api/connections/:id",
  operationId: "disconnectConnectionAccount",
  summary: "Disconnects an account (an org account: its connection's admins only).",
  pathParams: z.object({ id: z.uuid() }),
  response: z.object({ success: z.literal(true) }),
})

route({
  method: "GET",
  path: "/api/mcp/connections",
  operationId: "listMcpClientConnections",
  summary: "The MCP clients (Claude, ChatGPT, ...) connected as the person.",
  response: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      createdAt: timestamp,
      lastUsedAt: timestamp.nullable(),
    }),
  ),
})

route({
  method: "DELETE",
  path: "/api/mcp/connections/:id",
  operationId: "revokeMcpClientConnection",
  summary: "Revokes one MCP client's access.",
  pathParams: z.object({ id: z.string() }),
  response: z.object({ revoked: z.literal(true) }),
})
