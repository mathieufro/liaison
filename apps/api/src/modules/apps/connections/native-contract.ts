// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for app connections (routes.ts) and the person's MCP
// client connections (mcp/settings-routes.ts): a connection's accounts, saving a
// credential-form connection, disconnecting an account; the MCP clients
// connected as the person and revoking one. A credential is write-only: no
// answer carries it. Answers are read off routes.ts (the accounts listing, the
// saved connection row) and mcp/settings-routes.ts.
import { z } from "zod"
import {
  type NativeRouteContract,
  nativeTimestamp,
  registerNativeRoute,
} from "~/lib/native-contract"

const timestamp = nativeTimestamp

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

route({
  method: "POST",
  path: "/api/connections/:appName/:connectionName/authorize",
  operationId: "authorizeConnection",
  summary:
    "Starts connecting an OAuth account: the provider address to open in the system browser. A native app binds the flow to itself (`client`, PKCE `code_challenge` S256, `state`) and redeems it with oauth-handoff.",
  pathParams: connectionPath,
  requestBody: z.object({
    /** `personal` (the default) or `org` (the connection's admins). */
    mode: z.enum(["personal", "org"]).optional(),
    /** Per-store providers: the shop domain. */
    shop: z.string().optional(),
    /** The address being reconnected. */
    accountHint: z.string().optional(),
    /** Optional scopes a feature asks for the first time it needs them. */
    scopes: z.array(z.string()).optional(),
    client: z.string().optional(),
    code_challenge: z.string().optional(),
    code_challenge_method: z.string().optional(),
    state: z.string().optional(),
  }),
  response: z.object({ redirectUrl: z.string() }),
})

route({
  method: "POST",
  path: "/api/connections/oauth-handoff",
  operationId: "redeemConnectionHandoff",
  summary:
    "A native app redeems the connect flow it started: the one-time code from its `liaison://oauth-complete` link with its PKCE verifier (the same session).",
  requestBody: z.object({ code: z.string(), code_verifier: z.string() }),
  response: z.object({
    appName: z.string(),
    connectionName: z.string(),
    settingsPath: z.string(),
  }),
})

route({
  method: "POST",
  path: "/api/connections/:appName/:connectionName/reconcile",
  operationId: "reconcileConnection",
  summary:
    "Re-runs an org connection's setup after connecting (webhooks, first sync). Safe to repeat; the connection's admins.",
  pathParams: connectionPath,
  response: z.object({
    success: z.literal(true),
    reconciled: z.array(z.object({ id: z.string(), identifier: z.string() })),
  }),
})

route({
  method: "GET",
  path: "/api/connections/:appName/:connectionName/oauth-client",
  operationId: "getConnectionOAuthClient",
  summary:
    "Whether an OAuth connection has a client to sign in with, and where it comes from (never the secret). Apps admins.",
  pathParams: connectionPath,
  response: z.object({
    configured: z.boolean(),
    source: z.enum(["org", "deployment", "app"]).optional(),
    clientId: z.string().optional(),
    clientIdHint: z.string().optional(),
    reason: z.string().optional(),
    appManaged: z.boolean(),
  }),
})

route({
  method: "PUT",
  path: "/api/connections/:appName/:connectionName/oauth-client",
  operationId: "setConnectionOAuthClient",
  summary:
    "Sets the workspace's own OAuth client for a connection (the secret is write-only). Apps admins.",
  pathParams: connectionPath,
  requestBody: z.object({ clientId: z.string(), clientSecret: z.string() }),
  response: z.object({
    configured: z.literal(true),
    created: z.boolean(),
    clientId: z.string(),
    reconnectToMove: z.number().int(),
  }),
})

route({
  method: "GET",
  path: "/api/connections/:id/settings",
  operationId: "getConnectionSettings",
  summary:
    "The non-secret settings a connected account stores (hosts, ports, username), to prefill " +
    "its edit form; a password-type field is never sent back. A personal account only to its " +
    "owner (404 otherwise); an org account only with the connection's admin scope (403).",
  pathParams: z.object({ id: z.string() }),
  response: z.object({ settings: z.record(z.string(), z.string()) }),
})
