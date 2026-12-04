// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the slot list (`GET /api/v1/slots/:slot`, routes.ts):
// the panels apps contribute to a kernel screen (a ticket, a mail conversation, a
// contact, a company, a project, a task, an approval), for this viewer. The native
// apps draw each one as a card that opens the contributing app's frame (S3, D29, D30).
//
// PURE: zod only.
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

const slotPanelSchema = z.object({
  /** The panel's id within its app (a contribution's is its component name). */
  id: z.string(),
  /** The contributing app: its frame draws the panel. */
  app: z.string(),
  label: z.string(),
  labelKey: z.string().optional(),
  /** The export of the app's interface bundle that draws the panel. */
  component: z.string(),
  order: z.number().optional(),
  group: z.string().optional(),
  visibility_scope: z.string().optional(),
  feature: z.string().optional(),
  for_tool: z.string().optional(),
})

registerNativeRoute({
  method: "GET",
  path: "/api/v1/slots/:slot",
  operationId: "listSlotPanels",
  summary:
    "The panels apps contribute to one slot of a kernel screen, for the caller (scopes, features and apps On), sorted by order then app.",
  auth: "bearer",
  pathParams: z.object({ slot: z.string() }),
  query: z.object({
    /** An approval card's `<app>:<tool>`: panels contributed for that tool only. */
    for_tool: z.string().optional(),
  }),
  response: z.object({ panels: z.array(slotPanelSchema) }),
})
