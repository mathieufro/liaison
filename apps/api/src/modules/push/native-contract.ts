// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for push registration (routes.ts). The request
// schemas live here and routes.ts validates with them, so the contract and
// the validation are one definition (lib/native-contract.ts).
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

export const pushTokenSchema = z.object({
  platform: z.enum(["ios", "android"]),
  // APNs tokens are 64 hex characters, FCM tokens are long opaque strings, and
  // both change shape between platform versions, so the bound is a sanity
  // ceiling rather than a format claim.
  token: z.string().min(1).max(4096),
})

export const pushRegisterSchema = pushTokenSchema.extend({
  environment: z.enum(["sandbox", "production"]).optional(),
  // The app knows several servers: its pushes name their organisation. Sent
  // on every registration and again when a server is added or removed; a
  // client from before the field sends none and is single server.
  multiServer: z.boolean().optional(),
})

registerNativeRoute({
  method: "POST",
  path: "/api/push/tokens",
  operationId: "registerPushToken",
  summary: "Register this device's APNs or FCM token. Every call rotates the receipt credential.",
  auth: "bearer",
  requestBody: pushRegisterSchema,
  status: 201,
  response: z.object({
    /** The token row's id, which is also the device id receipts name. */
    id: z.guid(),
    /** The receipt-only bearer for POST /api/notifications/receipts. */
    receiptCredential: z.string().min(1),
  }),
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/push/tokens",
  operationId: "deletePushToken",
  summary: "Stop pushes to this device token (the caller's own rows only).",
  auth: "bearer",
  requestBody: pushTokenSchema,
  status: 204,
  response: null,
})
