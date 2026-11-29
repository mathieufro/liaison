// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the signed-in user's own profile (routes.ts,
// GET /api/users/me; the fields are getProfile's allowlist in service.ts).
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
