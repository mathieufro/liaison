// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for delivery receipts (device-routes.ts), the
// badge and Settings > Notifications (routes.ts). The request schemas live here and the routes validate
// with them, so the contract and the validation are one definition
// (lib/native-contract.ts). Pure: zod only.
import { APPROVAL_REMINDER_FREQUENCIES } from "@liaison/shared"
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

/** How often unread items are mailed (settings.ts). */
export const DIGEST_CADENCES = ["immediate", "hourly", "daily", "off"] as const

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

// Shape only: group and channel names, in_app, days and timezones are checked
// by settings.ts `validatePatch`, so the error names the offending key.
export const notificationSettingsPatchSchema = z
  .object({
    grid: z.record(z.string(), z.record(z.string(), z.boolean())).optional(),
    workHours: z
      .object({
        start: z.string().optional(),
        end: z.string().optional(),
        days: z.array(z.number().int()).max(7).optional(),
        timezone: z.string().optional(),
        explicit: z.boolean().optional(),
      })
      .strict()
      .optional(),
    digestCadence: z.enum(DIGEST_CADENCES).optional(),
    approvalReminder: z.enum(APPROVAL_REMINDER_FREQUENCIES).optional(),
    timezone: z.string().optional(),
    mutedGroups: z.record(z.string(), z.boolean()).optional(),
    detectedTimezone: z.string().optional(),
  })
  .strict()

export const onCallSchema = z.object({ userIds: z.array(z.string().uuid()).max(200) }).strict()

/**
 * Group, section and channel ids are open strings: a server that adds a kind of
 * notification must not break an app built before it (the app shows what it
 * is sent, labelled by the English `label` when its catalog lacks the key).
 */
const grid = z.record(z.string(), z.record(z.string(), z.boolean()))

const notificationSettingsResponse = z.object({
  channels: z.array(z.string()),
  groups: z.array(z.object({ id: z.string(), label: z.string(), labelKey: z.string() })),
  sections: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      labelKey: z.string(),
      groups: z.array(z.string()),
    }),
  ),
  grid,
  defaults: grid,
  workHours: z.object({
    start: z.string(),
    end: z.string(),
    /** 0 = Sunday ... 6 = Saturday. */
    days: z.array(z.number().int()),
    timezone: z.string(),
    explicit: z.boolean(),
    timezoneSource: z.enum(["user", "org", "unknown"]),
    quiet: z.boolean(),
  }),
  digestCadence: z.enum(DIGEST_CADENCES),
  approvalReminder: z.enum(APPROVAL_REMINDER_FREQUENCIES),
  mutedGroups: z.array(z.string()),
  kindModes: z.record(z.string(), z.enum(["interrupt", "inbox", "off"])),
})

registerNativeRoute({
  method: "GET",
  path: "/api/notifications/settings",
  operationId: "getNotificationSettings",
  summary:
    "The signed-in person's notification settings: each kind's mode (interrupt, inbox only, " +
    "off) by section, the channel grid behind it, work hours, the digest cadence and the " +
    "approval reminder.",
  auth: "bearer",
  response: notificationSettingsResponse,
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/notifications/settings",
  operationId: "updateNotificationSettings",
  summary:
    "Change any subset of one's own settings (a grid cell, a kind muted, work hours, the " +
    "cadence, the reminder); answers the whole settings as GET does. 400 `VALIDATION_ERROR`: an " +
    "unknown group or channel, a bad time, day or timezone.",
  auth: "bearer",
  requestBody: notificationSettingsPatchSchema,
  response: notificationSettingsResponse,
  errors: { 400: ["VALIDATION_ERROR"] },
})

const conversationRef = z.object({
  threadId: z.string(),
  title: z.string().nullable(),
  type: z.string(),
})

registerNativeRoute({
  method: "GET",
  path: "/api/notifications/conversations",
  operationId: "getNotificationConversations",
  summary:
    "The conversations one muted and the channels one set to every post, read under one's own " +
    "access (a conversation no longer visible drops out). Changed through " +
    "PATCH /api/threads/:threadId/state.",
  auth: "bearer",
  response: z.object({ muted: z.array(conversationRef), allPosts: z.array(conversationRef) }),
})

const onCallAnswerSchema = z.object({
  /** `list`: the people set here; `admins`: nobody set, the admins are on call; `nobody`: no admin either. */
  source: z.enum(["list", "admins", "nobody"]),
  onCall: z.array(z.object({ id: z.string(), name: z.string() })),
  /** The caller may change who is on call (PUT). */
  canEdit: z.boolean(),
  /** The active members to choose from, for a caller who may edit; empty otherwise. */
  members: z.array(z.object({ id: z.string(), name: z.string() })),
})

registerNativeRoute({
  method: "GET",
  path: "/api/notifications/on-call",
  operationId: "getOnCall",
  summary: "Who is on call for incidents. Every member may read it.",
  auth: "bearer",
  response: onCallAnswerSchema,
})

registerNativeRoute({
  method: "PUT",
  path: "/api/notifications/on-call",
  operationId: "setOnCall",
  summary:
    "Set who is on call (admins only, 403 otherwise); an empty list puts the admins back on " +
    "call. 400: someone is not an active member.",
  auth: "bearer",
  requestBody: onCallSchema,
  response: onCallAnswerSchema,
})
