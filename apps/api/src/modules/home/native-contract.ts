// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for Home's "Today's brief" card (brief-route.ts):
// the newest brief of the caller's own morning-brief routine, or null when the
// caller has none (Home then offers to set one up).
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

const homeBriefSchema = z
  .object({
    routineId: z.string(),
    routineName: z.string(),
    /** Null until the routine has written its first brief. */
    message: z
      .object({ id: z.string(), threadId: z.string(), text: z.string(), at: z.string() })
      .nullable(),
  })
  .nullable()

registerNativeRoute({
  method: "GET",
  path: "/api/home/brief",
  operationId: "getHomeBrief",
  summary:
    "Home's \"Today's brief\": the newest agent message of the caller's own morning-brief routine (`message` null until it first wrote), or null when the caller has no such routine.",
  auth: "bearer",
  response: homeBriefSchema,
})
