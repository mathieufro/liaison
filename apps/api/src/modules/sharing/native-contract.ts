// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the sharing pickers (routes.ts): the members
// and roles a resource can be shared with. Answers are read off targets.ts
// (ShareMember, ShareRoleTarget).
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

registerNativeRoute({
  method: "GET",
  path: "/api/sharing/members",
  operationId: "listShareMembers",
  summary: "The organisation's members a resource can be shared with.",
  auth: "bearer",
  response: z.array(z.object({ userId: z.string(), name: z.string(), email: z.string() })),
})

registerNativeRoute({
  method: "GET",
  path: "/api/sharing/roles",
  operationId: "listShareRoles",
  summary: "The organisation's roles a resource can be shared with, with their member counts.",
  auth: "bearer",
  response: z.array(
    z.object({ roleId: z.string(), name: z.string(), memberCount: z.number().int() }),
  ),
})
