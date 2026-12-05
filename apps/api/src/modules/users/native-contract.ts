// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the signed-in user's own profile (routes.ts,
// GET /api/users/me; the fields are getProfile's allowlist in service.ts).
import { agentMailAccessSchema, hiddenSidebarAppsSchema } from "@liaison/shared"
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

export const ownProfileResponse = z.object({
  id: z.guid(),
  name: z.string(),
  email: z.string(),
  avatarUrl: z.string().nullable(),
  timezone: z.string().nullable(),
  locale: z.string().nullable(),
  status: z.enum(["active", "suspended", "deactivated"]),
  totpEnabled: z.boolean(),
  /**
   * The account may confirm its deletion with its password instead of the
   * emailed code (a password set, no two-factor sign-in). Absent from older
   * servers: treat as false.
   */
  passwordConfirmsDeletion: z.boolean().optional(),
  orgId: z.guid(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/users/me",
  operationId: "getOwnProfile",
  summary: "The signed-in user's profile.",
  auth: "bearer",
  response: ownProfileResponse,
})

/**
 * The person's preferences (preferences-routes.ts `GET /`). The phones read one
 * field: `agentMailAccess`, the relayed agent-mail-access switch
 * (apps/web/src/modules/mailbox/agent-mail-access.ts), which a phone applies
 * before its mailbox answers any agent read: an OFF as is, an ON only when its
 * MAC verifies under the unlocked mailbox's D8 key. The other fields are the
 * web's and stay open here.
 */
registerNativeRoute({
  method: "GET",
  path: "/api/user/preferences",
  operationId: "getUserPreferences",
  summary:
    "The signed-in person's preferences. The apps read `agentMailAccess` (the relayed agent-mail-access switch: enabled, at, and the MAC an ON carries).",
  auth: "bearer",
  response: z.looseObject({
    agentMailAccess: agentMailAccessSchema.nullable().optional(),
    /** The apps hidden from the person's own Work list and sidebar (a display preference). */
    hiddenSidebarApps: z.array(z.string()).optional(),
  }),
})

registerNativeRoute({
  method: "PUT",
  path: "/api/user/preferences/hidden-apps",
  operationId: "setOwnHiddenApps",
  summary:
    "Replace the apps hidden from one's own Work list and sidebar (Settings > Sidebar). A " +
    "display preference, never access: a hidden app still opens from search and links. The " +
    "person's other devices get it live. Answers the preferences as GET does.",
  auth: "bearer",
  requestBody: hiddenSidebarAppsSchema,
  response: z.looseObject({ hiddenSidebarApps: z.array(z.string()) }),
})
