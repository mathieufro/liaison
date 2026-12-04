// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the secret-request card (routes.ts): the card
// as it reads (SecretRequestView), its submit (the typed values, saved where
// the card names and the card settled in one call), its completion once the
// secret was saved elsewhere, the consent start of a connect card, and its
// cancel. Only the submit carries a secret, and no answer ever does.
import { z } from "zod"
import { nativeTimestamp, registerNativeRoute } from "~/lib/native-contract"

const timestamp = nativeTimestamp

/** One field of the card's form; `secret` fields are password inputs, cleared after a save. */
const secretFormFieldSchema = z.object({
  name: z.string(),
  /** The manifest's label, when the app declares one; the card localizes the rest by name. */
  label: z.string().optional(),
  secret: z.boolean(),
  required: z.boolean(),
})

/** A client card's setup steps, by provider; the google and shopify values are the setup guide's own (open). */
const secretRequestGuideSchema = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("google"), values: z.record(z.string(), z.unknown()) }),
  z.object({ provider: z.literal("shopify"), values: z.record(z.string(), z.unknown()) }),
  z.object({
    provider: z.literal("app"),
    summary: z.string().optional(),
    steps: z.array(z.string()),
    docsUrl: z.string().optional(),
  }),
])

/** The card (routes.ts SecretRequestView). */
export const secretRequestViewSchema = z.object({
  id: z.string(),
  /** `byok`, `connection_credentials`, `oauth_client`, `google_integration_client`, `app_secret`, `api_key` or `oauth_connect`. */
  kind: z.string(),
  /** Where the secret goes (app, connection, provider, field, mode, ...), by kind. */
  target: z.record(z.string(), z.unknown()),
  title: z.string(),
  /** `pending`, `saved`, `cancelled` or `expired`. */
  status: z.string(),
  hint: z.string().nullable(),
  requestedBy: z.string(),
  agentId: z.string().nullable(),
  threadId: z.string(),
  createdAt: timestamp,
  expiresAt: timestamp,
  completedAt: timestamp.nullable(),
  canSubmit: z.boolean(),
  canCancel: z.boolean(),
  fields: z.array(secretFormFieldSchema),
  /** Where the secret goes, shown read-only and named. */
  destination: z.array(z.object({ name: z.string(), value: z.string() })),
  /** Credential values the card sends as they are, never asks for. */
  fixed: z.record(z.string(), z.string()),
  agentName: z.string().nullable(),
  requesterName: z.string().nullable(),
  /** A connect card: the provider its Connect button signs in with. */
  connect: z
    .object({ provider: z.enum(["google", "shopify", "microsoft", "meta"]).nullable() })
    .nullable(),
  guide: secretRequestGuideSchema.nullable(),
})

/** The consent start of a connect card. */
export const authorizeSecretRequestSchema = z
  .object({
    /** Shopify: the store's domain, typed on the card. */
    shop: z.string().trim().min(1).max(255).optional(),
    /** How the card opened the consent: its popup, or this tab when the popup was blocked. */
    display: z.enum(["popup", "tab"]).default("popup"),
    // A desktop or mobile shell's own binding (shell-connect.ts), checked there.
    client: z.string().optional(),
    code_challenge: z.string().optional(),
    code_challenge_method: z.string().optional(),
    state: z.string().optional(),
  })
  .strict()

/**
 * A card's typed values, by the names of its `fields` (a field it does not
 * declare is refused). The card's `fixed` values are the server's own, never
 * sent. Bounded: a secret is a key or a password, not a document.
 */
export const submitSecretRequestSchema = z
  .object({
    // `x-liaison-secret`: the generated native request type redacts it when printed.
    values: z.record(z.string().max(64), z.string().max(8192)).meta({ "x-liaison-secret": true }),
    /** Replace a member's personal account of the same identifier (after a 409 connection_held_by_member). */
    takeOver: z.boolean().optional(),
  })
  .strict()

registerNativeRoute({
  method: "GET",
  path: "/api/secret-requests/:id",
  operationId: "getSecretRequest",
  summary: "A secret-request card; 404 when the caller may not see it.",
  auth: "bearer",
  response: secretRequestViewSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/secret-requests/:id/submit",
  operationId: "submitSecretRequest",
  summary:
    "Save a pending card's typed secret where the card names and settle the card, in one call. The card is claimed for the call: a second submit or a cancel meanwhile is 409 secret_request_busy. 404 outside the conversation; 403 unless the caller may submit it; 409 once it is saved, cancelled or expired, before anything is stored. Values are never logged or answered back. 409 connection_held_by_member: a member holds the account personally; resend with `takeOver: true` to replace it. 400 or 422: the value was refused (a key the provider rejects, a server address that is not allowed, a missing or undeclared field); 502: the provider could not be reached. On any refusal nothing is stored and the card stays pending. `reconnectToMove`: accounts still on a previous OAuth client.",
  auth: "bearer",
  requestBody: submitSecretRequestSchema,
  response: z.object({
    request: secretRequestViewSchema,
    reconnectToMove: z.number().int().nonnegative(),
  }),
  errors: { 409: ["connection_held_by_member", "secret_request_busy", "CONFLICT"] },
})

registerNativeRoute({
  method: "POST",
  path: "/api/secret-requests/:id/complete",
  operationId: "completeSecretRequest",
  summary:
    "Settle the card once its secret was saved where it names; the conversation hears it and the agent that asked takes its turn.",
  auth: "bearer",
  response: secretRequestViewSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/secret-requests/:id/authorize",
  operationId: "authorizeSecretRequest",
  summary:
    "Start a connect card's consent: open `redirectUrl` in the system browser. 400 with a `connect_*` code when it cannot start.",
  auth: "bearer",
  requestBody: authorizeSecretRequestSchema,
  response: z.object({ redirectUrl: z.string() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/secret-requests/:id/cancel",
  operationId: "cancelSecretRequest",
  summary: "Cancel the card (its requester or someone who may submit it).",
  auth: "bearer",
  response: secretRequestViewSchema,
})
