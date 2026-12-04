// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for access requests (routes.ts): the inbox of
// requests a scope admin decides, one request as its card reads it, and the
// decision. Shapes are read off service.ts (listScopeRequests,
// getScopeRequest, decideScopeRequest). Timestamps are ISO strings.
import { z } from "zod"
import { nativeTimestamp, registerNativeRoute } from "~/lib/native-contract"

const timestamp = nativeTimestamp

/** The card's own words for what the access unlocks. */
const summarySchema = z.object({ title: z.string(), lines: z.array(z.string()) }).nullable()

/** The fields every read of a request carries. */
const requestCore = {
  id: z.string(),
  orgId: z.string(),
  requestedBy: z.string(),
  /** `user`, or `agent` when an agent turn filed it (`agentId` names it). */
  requestedByType: z.string(),
  agentId: z.string().nullable(),
  targetUserId: z.string(),
  requestedScopes: z.array(z.string()),
  grantedScopes: z.array(z.string()).nullable(),
  reason: z.string().nullable(),
  /** `pending`, `approved`, `denied`, `expired` or `cancelled`. */
  status: z.string(),
  summary: summarySchema,
  decidedBy: z.string().nullable(),
  decidedAt: timestamp.nullable(),
  decisionReason: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
}

/** A request in the inbox, with who asked by name. */
const scopeRequestListItemSchema = z.object({
  ...requestCore,
  requestedByName: z.string().nullable(),
  agentName: z.string().nullable(),
})

/** One request as stored. */
const scopeRequestSchema = z.object({
  ...requestCore,
  /** The conversation the request was filed from, which hears the decision. */
  originatingThreadId: z.string().nullable(),
})

/** Approve grants what was asked (only what the person or agent lacked); deny may say why. */
export const decideScopeRequestSchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("approve") }),
  z.object({ decision: z.literal("deny"), reason: z.string().max(2000).optional() }),
])

registerNativeRoute({
  method: "GET",
  path: "/api/scope-requests",
  operationId: "listScopeRequests",
  summary:
    "The access requests the caller may see (their own; every one for a scope admin), newest first; `?status=pending` for the inbox.",
  auth: "bearer",
  response: z.array(scopeRequestListItemSchema),
})

registerNativeRoute({
  method: "GET",
  path: "/api/scope-requests/:id",
  operationId: "getScopeRequest",
  summary: "One access request; 404 when the caller may not see it.",
  auth: "bearer",
  response: scopeRequestSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/scope-requests/:id/decide",
  operationId: "decideScopeRequest",
  summary:
    "Approve or deny an access request (kernel:scope_requests:admin); 409 when it was already decided. The conversation that asked hears the decision.",
  auth: "bearer",
  requestBody: decideScopeRequestSchema,
  response: z.object({
    id: z.string(),
    status: z.enum(["approved", "denied"]),
    decidedBy: z.string(),
    grantedScopes: z.array(z.string()),
    /** What the approval added to the person's own grants. */
    userGrantedScopes: z.array(z.string()),
    /** What it added to the asking agent's ceiling. */
    agentGrantedScopes: z.array(z.string()),
    requestedScopes: z.array(z.string()),
    targetUserId: z.string(),
    agentId: z.string().nullable(),
    agentName: z.string().nullable(),
    originatingThreadId: z.string().nullable(),
    requestedByType: z.string(),
    decisionReason: z.string().nullable(),
  }),
})
