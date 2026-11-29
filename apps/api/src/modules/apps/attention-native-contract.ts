// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the attention feed (attention-routes.ts):
// the shapes of @liaison/shared types/attention.ts (AttentionFeedResponse).
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

/** What opening an item does, by `type`. */
const attentionActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("open_entity"), tabType: z.string(), entityId: z.string() }),
  /** An entity with no in-app view but an external deep link (resolved server side). */
  z.object({ type: z.literal("open_url"), url: z.string(), label: z.string().optional() }),
  z.object({
    type: z.literal("decide_approval"),
    approvalId: z.string(),
    payloadHash: z.string().optional(),
    stepPayloadHashes: z.record(z.string(), z.string()).optional(),
  }),
])

export const attentionItemSchema = z.object({
  id: z.string(),
  app: z.string(),
  entity: z.string(),
  entityId: z.string(),
  /** A kernel kind (ATTENTION_KINDS) or an app's own: an open set, so a reader ignores what it does not know. */
  kind: z.string(),
  summary: z.string(),
  urgency: z.number(),
  occurredAt: z.string(),
  action: attentionActionSchema,
  metadata: z.record(z.string(), z.unknown()).optional(),
  /** Kinds merged into this item (the same entity, lower urgency). */
  alsoKinds: z.array(z.string()).optional(),
  /** A persisted row, clearable with mark-read; rule-computed items omit it. */
  persisted: z.boolean().optional(),
})

/** One item to mark read. The route also takes `{ all: true }` and `{ app, kinds? }`; the apps send this form. */
export const markAttentionReadEntitySchema = z.object({
  app: z.string().min(1),
  entityType: z.string().min(1),
  entityId: z.string().min(1),
})

registerNativeRoute({
  method: "GET",
  path: "/api/attention-items",
  operationId: "listAttentionItems",
  summary:
    "The caller's attention feed, every enabled app's items, with the providers that failed.",
  auth: "bearer",
  response: z.object({
    items: z.array(attentionItemSchema),
    errors: z.array(
      z.object({ app: z.string(), reason: z.enum(["timeout", "error"]), message: z.string() }),
    ),
  }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/attention-items/mark-read",
  operationId: "markAttentionRead",
  summary: "Mark one item read (the caller's own rows); the caller's other devices refetch.",
  auth: "bearer",
  requestBody: markAttentionReadEntitySchema,
  status: 204,
  response: null,
})
