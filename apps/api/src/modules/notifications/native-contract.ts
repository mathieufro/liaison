// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for delivery receipts (device-routes.ts) and the
// badge (routes.ts). The request schemas live here and the routes validate
// with them, so the contract and the validation are one definition
// (lib/native-contract.ts). Pure: zod only.
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

/** The most settle keys one badge sync asks about (badge-count.ts reads this). */
export const SETTLE_KEYS_MAX = 200

export const RECEIPT_OUTCOMES = ["received", "shown", "suppressed"] as const

export const receiptSchema = z.object({
  /** The `notificationId` the push carried. */
  notificationId: z.string().uuid(),
  /** The device the credential is for; another device's id is a 403. */
  deviceId: z.string().trim().min(1).max(128).optional(),
  surface: z.enum(["ios", "android", "desktop", "browser_tab", "browser_push"]).optional(),
  appState: z.string().max(32).optional(),
  outcome: z.enum(RECEIPT_OUTCOMES),
  reason: z.string().max(64).optional(),
})

export const badgeSettleSchema = z
  .object({ settle: z.array(z.string().max(300)).max(SETTLE_KEYS_MAX) })
  .strict()

registerNativeRoute({
  method: "POST",
  path: "/api/notifications/receipts",
  operationId: "postNotificationReceipt",
  summary:
    "Report what became of a push on this device, authorized by its receipt credential " +
    "(`Authorization: Bearer lnr_...`), never a session. The server keeps the strongest outcome " +
    "(received < shown < suppressed) and answers it. 404: no delivery of it to this device.",
  auth: "receipt",
  requestBody: receiptSchema,
  response: z.object({ notificationId: z.string(), outcome: z.enum(RECEIPT_OUTCOMES) }),
  errors: { 401: ["UNAUTHORIZED"], 403: ["FORBIDDEN"], 404: ["NOT_FOUND"] },
})

registerNativeRoute({
  method: "GET",
  path: "/api/notifications/badge",
  operationId: "getBadge",
  summary: "The app icon's count: the same number the web, desktop and Home show.",
  auth: "bearer",
  response: z.object({ count: z.number().int().nonnegative() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/notifications/badge",
  operationId: "syncBadge",
  summary:
    "The badge count plus, of the settle keys the phone's delivered notifications carry, the " +
    "ones now read or resolved: the app withdraws exactly those and keeps the rest.",
  auth: "bearer",
  requestBody: badgeSettleSchema,
  response: z.object({
    count: z.number().int().nonnegative(),
    settled: z.array(z.string()),
  }),
})
