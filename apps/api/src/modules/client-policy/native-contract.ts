// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for GET /api/client-policy (routes.ts), which the
// apps read before anything else (lib/native-contract.ts).
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

const minimumVersion = z.string().describe("The oldest supported client version, major.minor.patch")

registerNativeRoute({
  method: "GET",
  path: "/api/client-policy",
  operationId: "getClientPolicy",
  summary: "The oldest client version per platform this server supports, and the shell switches.",
  auth: "none",
  response: z.object({
    desktop: minimumVersion,
    ios: minimumVersion,
    android: minimumVersion,
    /** The settings page format this server's manifests use. */
    settingsSchema: z.number().int(),
    servedShell: z.boolean(),
  }),
})
