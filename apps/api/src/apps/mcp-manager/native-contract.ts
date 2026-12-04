// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for mcp-manager (routes.ts, oauth-routes.ts,
// audit-routes.ts) at its native address `/api/mcp-manager/*` (app-catalog-routes.ts
// MCP_MANAGER_MIRRORED_ROUTES: the same handlers, scopes and audit as
// `/api/apps/mcp-manager`). Connections (org and personal), their tools and
// per-tool decisions, who may use an org server, the audit and usage, testing one,
// and signing in to an OAuth server in the system browser (`oauth/start` with the
// native client's PKCE challenge, then `oauth/handoff`). Secrets and custom header
// values are write-only: no answer carries them (`customHeaderNames` only).
//
// The request bodies are the routes' own validation (routes.ts imports them).
// Several writes answer bare (`{ok: true}`, `{id}`), as the web reads them.
import { z } from "zod"
import {
  type NativeRouteContract,
  nativeTimestamp,
  registerNativeRoute,
} from "~/lib/native-contract"

/**
 * Sentinel toolName used to store connection-wide role overrides on
 * `mcp_tool_policy`. Editing this row from the Policy tab's "Role overrides"
 * subsection grants a role auto/gate/deny treatment across every tool exposed
 * by the connection (review I15). The same column carries per-tool role
 * overrides under the tool's real name, and `getPolicyForCall` consults the
 * per-tool row first, falling back to the connection-wide row.
 */
export const CONNECTION_WIDE_TOOL_NAME = "*"

/* -------------------------------------------------------------------------- */
/* Request bodies (validated by the routes with these same schemas)           */
/* -------------------------------------------------------------------------- */

const decision = z.enum(["auto", "gate", "deny"])
const defaultPolicy = z.enum(["auto", "gate_writes", "gate_all"])

export const connectionCreateSchema = z.object({
  // Spec §3.6: slug is the user-facing connection handle; matches the DB
  // CHECK constraint exactly so a 400 surfaces here (not a 500 from PG).
  slug: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9-]+$/, "slug must be lowercase alphanumeric + hyphens, 1-32 chars"),
  displayName: z.string().min(1).max(200),
  // Remote servers only: Liaison never runs an MCP server as a local command.
  transport: z.enum(["http", "sse"]),
  ownershipScope: z.enum(["org", "personal"]).default("org"),
  httpUrl: z.string().url().optional(),
  authFlavor: z.enum(["none", "bearer", "oauth_dcr", "oauth_static"]).default("none"),
  bearerToken: z.string().optional(),
  oauthClientId: z.string().optional(),
  oauthClientSecret: z.string().optional(),
  // S28: name → value, sent on every request (bearer / no-auth connections).
  // Values are stored encrypted and never returned.
  customHeaders: z.record(z.string(), z.string()).optional(),
  // `oauth_static` issuers have no discovery — admin supplies endpoints upfront.
  // Persisted into `oauth_metadata.authorizationEndpoint`/`.tokenEndpoint` so
  // `/oauth/start` can construct the auth URL without a discovery hop
  // (review I13).
  oauthAuthorizationEndpoint: z.string().url().optional(),
  oauthTokenEndpoint: z.string().url().optional(),
  oauthScopes: z.array(z.string()).max(100).optional(),
  agentVisibility: z.enum(["discoverable", "hidden"]).default("discoverable"),
  exposeViaGateway: z.boolean().default(true),
  connectionDefaultPolicy: defaultPolicy.default("gate_writes"),
  rateCapPerMinute: z.number().int().positive().nullable().optional(),
})

export const connectionPatchSchema = z
  .object({
    displayName: z.string().min(1).max(200).optional(),
    httpUrl: z.string().url().optional(),
    bearerToken: z.string().optional(),
    oauthClientId: z.string().optional(),
    oauthClientSecret: z.string().optional(),
    // A value sets the header, null removes it; headers left out are kept.
    customHeaders: z.record(z.string(), z.string().nullable()).optional(),
    agentVisibility: z.enum(["discoverable", "hidden"]).optional(),
    exposeViaGateway: z.boolean().optional(),
    connectionDefaultPolicy: defaultPolicy.optional(),
    // Accept `null` to explicitly UNSET the cap (return to unlimited). Positive-int
    // validation still applies to any non-null value.
    rateCapPerMinute: z.number().int().positive().nullable().optional(),
    // The add flow's tools review was completed: stamps `toolsReviewedAt`.
    toolsReviewed: z.literal(true).optional(),
  })
  .strict()

/** Several per-tool decisions at once (the tools review's bulk choices). */
export const toolPolicyBulkSchema = z
  .object({
    decisions: z
      .array(
        z.object({
          toolName: z
            .string()
            .min(1)
            .refine((n) => n !== CONNECTION_WIDE_TOOL_NAME),
          overrideDecision: decision.nullable(),
        }),
      )
      .min(1)
      .max(500),
  })
  .strict()

export const toolPolicyUpsertSchema = z.object({
  toolName: z.string().min(1),
  overrideDecision: decision.nullable().optional(),
  roleOverrides: z
    .array(z.object({ roleId: z.string().uuid(), decision }))
    .max(1000)
    .optional(),
})

export const connectionAccessSchema = z
  .object({
    mode: z.enum(["everyone", "restricted"]),
    roleIds: z.array(z.string().uuid()).max(500).optional(),
    userIds: z.array(z.string().uuid()).max(5000).optional(),
  })
  .strict()

/* -------------------------------------------------------------------------- */
/* Answers                                                                    */
/* -------------------------------------------------------------------------- */

const timestamp = nativeTimestamp

/** A connection as the routes answer it: no secrets, the custom header names only. */
const connectionFields = {
  id: z.string(),
  orgId: z.string(),
  slug: z.string(),
  displayName: z.string(),
  transport: z.string(),
  ownershipScope: z.enum(["org", "personal"]),
  ownerUserId: z.string().nullable(),
  httpUrl: z.string().nullable(),
  authFlavor: z.string(),
  oauthMetadata: z.record(z.string(), z.unknown()).nullable(),
  agentVisibility: z.string(),
  exposeViaGateway: z.boolean(),
  connectionDefaultPolicy: defaultPolicy,
  managedBy: z.string(),
  disabled: z.boolean(),
  rateCapPerMinute: z.number().int().nullable(),
  toolsReviewedAt: timestamp.nullable(),
  accessMode: z.enum(["everyone", "restricted"]),
  createdAt: timestamp,
  updatedAt: timestamp,
  createdBy: z.string(),
  customHeaderNames: z.array(z.string()),
}

const defaultDecisions = z.object({
  auto: z.enum(["auto", "gate"]),
  gate_writes: z.enum(["auto", "gate"]),
  gate_all: z.enum(["auto", "gate"]),
})

/** A tool of the server: registered (with what each default gives it) or unavailable. */
const toolFields = {
  name: z.string(),
  description: z.string().optional(),
  readOnly: z.boolean(),
  defaultDecisions: defaultDecisions.optional(),
  /** Why Liaison could not register it (never in an agent's catalogue). */
  unavailableReason: z.string().optional(),
}

const access = z.object({
  mode: z.enum(["everyone", "restricted"]),
  roleIds: z.array(z.string()),
  userIds: z.array(z.string()),
})

const ok = z.object({ ok: z.literal(true) })

function route(c: Omit<NativeRouteContract, "auth" | "path"> & { path: string }) {
  registerNativeRoute({ ...c, auth: "bearer", path: `/api/mcp-manager${c.path}` })
}

const id = z.object({ id: z.uuid() })

/* -------------------------------------------------------------------------- */
/* Routes                                                                     */
/* -------------------------------------------------------------------------- */

route({
  method: "GET",
  path: "/connections",
  operationId: "listMcpManagerConnections",
  summary:
    "The MCP server connections the caller sees (org servers, their own personal ones), with status, tool count and last call.",
  response: z.array(
    z.object({
      ...connectionFields,
      /** disabled, oauth_pending, idle, or the last dial's state. */
      status: z.string(),
      toolCount: z.number().int(),
      /** Milliseconds since the last call, or null. */
      lastCallAgo: z.number().nullable(),
      lastCheckedAt: timestamp.nullable(),
      lastError: z.string().nullable(),
      secretsUnreadable: z.boolean(),
    }),
  ),
})

route({
  method: "POST",
  path: "/connections",
  operationId: "createMcpManagerConnection",
  summary:
    "Adds an MCP server (org, or personal). An OAuth server is signed in to next (oauth/start). Takes an Idempotency-Key.",
  requestBody: connectionCreateSchema,
  bareResponse: true,
  response: z.object({ id: z.string() }),
  errors: { 409: ["slug_conflict", "idempotency_in_flight", "idempotency_permissions_changed"] },
})

route({
  method: "GET",
  path: "/connections/:id",
  operationId: "getMcpManagerConnection",
  summary: "One MCP server connection (no secrets).",
  pathParams: id,
  response: z.object(connectionFields),
})

route({
  method: "PATCH",
  path: "/connections/:id",
  operationId: "updateMcpManagerConnection",
  summary:
    "Changes a connection: name, address, credentials (write-only), custom headers, default decision, rate cap; `toolsReviewed` marks the tools review done.",
  pathParams: id,
  requestBody: connectionPatchSchema,
  bareResponse: true,
  response: ok,
})

route({
  method: "DELETE",
  path: "/connections/:id",
  operationId: "deleteMcpManagerConnection",
  summary: "Removes a connection and retires its tools.",
  pathParams: id,
  bareResponse: true,
  response: ok,
})

route({
  method: "GET",
  path: "/connections/:id/tools",
  operationId: "listMcpManagerConnectionTools",
  summary:
    "The server's tools Liaison holds (from the last dial), each with its effective decision and whether that is an override.",
  pathParams: id,
  response: z.array(
    z.object({
      ...toolFields,
      effectiveDecision: decision.optional(),
      source: z.enum(["override", "default"]).optional(),
    }),
  ),
})

const testedTools = z.array(z.object(toolFields))

route({
  method: "POST",
  path: "/connections/:id/test",
  operationId: "testMcpManagerConnection",
  summary:
    "Dials the server with its current credentials: its tools, or why it failed (`ok: false`, code needs_reauth or dial_failed).",
  pathParams: id,
  bareResponse: true,
  response: z.object({
    ok: z.boolean(),
    durationMs: z.number(),
    toolCount: z.number().int().optional(),
    tools: testedTools.optional(),
    error: z.object({ message: z.string(), code: z.string() }).optional(),
  }),
  errorBodies: {
    503: z.object({
      ok: z.literal(false),
      durationMs: z.number(),
      error: z.object({ message: z.string(), code: z.string() }),
    }),
  },
})

route({
  method: "POST",
  path: "/connections/:id/disable",
  operationId: "disableMcpManagerConnection",
  summary: "Switches a connection off (its tools stop being offered).",
  pathParams: id,
  bareResponse: true,
  response: ok,
})

route({
  method: "POST",
  path: "/connections/:id/enable",
  operationId: "enableMcpManagerConnection",
  summary: "Switches a connection back on.",
  pathParams: id,
  bareResponse: true,
  response: ok,
})

route({
  method: "GET",
  path: "/connections/:id/access",
  operationId: "getMcpManagerConnectionAccess",
  summary: "Who may use an org server: everyone, or the roles and people named (its admins).",
  pathParams: id,
  response: access,
})

route({
  method: "PUT",
  path: "/connections/:id/access",
  operationId: "setMcpManagerConnectionAccess",
  summary: "Sets who may use an org server (its admins).",
  pathParams: id,
  requestBody: connectionAccessSchema,
  response: access,
})

route({
  method: "GET",
  path: "/connections/:id/policy",
  operationId: "listMcpManagerToolPolicies",
  summary: "The per-tool decisions set on a connection (and role overrides).",
  pathParams: id,
  response: z.array(
    z.object({
      id: z.string(),
      connectionId: z.string(),
      toolName: z.string(),
      overrideDecision: decision.nullable(),
      roleOverrides: z.array(z.object({ roleId: z.string(), decision })).nullable(),
      createdAt: timestamp,
      updatedAt: timestamp,
    }),
  ),
})

route({
  method: "PUT",
  path: "/connections/:id/policy",
  operationId: "setMcpManagerToolPolicy",
  summary: "Sets one tool's decision (null: back to the default) and its role overrides.",
  pathParams: id,
  requestBody: toolPolicyUpsertSchema,
  bareResponse: true,
  response: ok,
})

route({
  method: "PUT",
  path: "/connections/:id/policy/bulk",
  operationId: "setMcpManagerToolPolicies",
  summary: "Sets several tools' decisions at once (role overrides kept).",
  pathParams: id,
  requestBody: toolPolicyBulkSchema,
  bareResponse: true,
  response: z.object({ ok: z.literal(true), count: z.number().int() }),
})

route({
  method: "GET",
  path: "/connections/:id/audit",
  operationId: "listMcpManagerConnectionAudit",
  summary:
    "The connection's tool calls, newest first (`?from`, `?to`, `?decision`, `?limit`); `meta.truncated` when more exist.",
  pathParams: id,
  query: z.object({
    from: z.string().optional(),
    to: z.string().optional(),
    decision: z.string().optional(),
    limit: z.string().optional(),
  }),
  response: z.array(
    z.object({
      id: z.string(),
      orgId: z.string(),
      timestamp,
      actorId: z.string().nullable(),
      actorType: z.string(),
      app: z.string().nullable(),
      entityType: z.string().nullable(),
      entityId: z.string().nullable(),
      action: z.string(),
      changes: z.unknown(),
      metadata: z.unknown(),
      eventId: z.string().nullable(),
      agentId: z.string().nullable(),
      requesterUserId: z.string().nullable(),
      roomMemberSnapshot: z.array(z.string()).nullable(),
      effectiveScope: z.array(z.string()).nullable(),
      disclosureList: z.array(z.string()).nullable(),
    }),
  ),
  meta: z.object({ truncated: z.boolean() }),
})

route({
  method: "GET",
  path: "/connections/:id/usage",
  operationId: "getMcpManagerConnectionUsage",
  summary: "Calls, errors, p95 latency, bytes and top tools over a window (`?window`).",
  pathParams: id,
  query: z.object({ window: z.string().optional() }),
  response: z.object({
    calls: z.number().int(),
    errors: z.number().int(),
    p95LatencyMs: z.number(),
    bytesIn: z.number(),
    bytesOut: z.number(),
    topTools: z.array(z.object({ toolName: z.string(), calls: z.number().int() })),
    windowMs: z.number(),
  }),
})

route({
  method: "POST",
  path: "/connections/:id/oauth/start",
  operationId: "startMcpManagerOAuth",
  summary:
    "Starts signing in to an OAuth server: the address to open in the system browser. A native app binds it to itself (`client`, PKCE `code_challenge` S256, `state`) and redeems it with oauth/handoff.",
  pathParams: id,
  requestBody: z.object({
    client: z.string().optional(),
    code_challenge: z.string().optional(),
    code_challenge_method: z.string().optional(),
    state: z.string().optional(),
  }),
  bareResponse: true,
  response: z.object({ authorizationUrl: z.string() }),
})

route({
  method: "POST",
  path: "/probe",
  operationId: "probeMcpServer",
  summary:
    "Asks a server address how a person will sign in (open, a token, or OAuth and how its client is registered) before adding it.",
  requestBody: z.object({ url: z.string() }),
  response: z.object({
    mode: z.enum(["none", "bearer", "dcr", "cimd", "preregistered"]),
    callbackUrl: z.string(),
    resource: z.string(),
    scopes: z.array(z.string()),
    requiresClientSecret: z.boolean(),
    issuer: z.string().nullable(),
  }),
})

route({
  method: "POST",
  path: "/oauth/handoff",
  operationId: "redeemMcpManagerOAuthHandoff",
  summary:
    "A native app redeems the sign-in it started: the one-time code from its `liaison://oauth-complete` link with its PKCE verifier (the same session).",
  requestBody: z.object({ code: z.string(), code_verifier: z.string() }),
  response: z.object({ connectionId: z.string() }),
})
