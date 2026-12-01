// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the workspace's apps (org-app-routes.ts), as
// Settings > Connectors shows them to an apps admin: each app's state, who may use
// it, and turning it on or off, restricting it, or removing it from the workspace
// (its data kept). Adding an app is the store's (P6), not here. Answers are read
// off org-app-admin.ts (OrgAppAdminView) and org-app-routes.ts `view`.
import { setOrgAppAccessSchema } from "@liaison/shared"
import { z } from "zod"
import { type NativeRouteContract, registerNativeRoute } from "~/lib/native-contract"

function route(c: Omit<NativeRouteContract, "auth">) {
  registerNativeRoute({ ...c, auth: "bearer" })
}

const principals = z.object({ roleIds: z.array(z.string()), userIds: z.array(z.string()) })

const orgAppState = z.object({
  name: z.string(),
  status: z.string(),
  accessMode: z.string(),
  principals,
})

const appPath = z.object({ app: z.string() })

route({
  method: "GET",
  path: "/api/org/apps",
  operationId: "listOrgApps",
  summary:
    "The workspace's apps for an apps admin: state, who may use each, whether it can be turned off, and why one did not load.",
  response: z.array(
    z.object({
      name: z.string(),
      displayName: z.string().nullable(),
      version: z.string().nullable(),
      kind: z.string(),
      status: z.string(),
      accessMode: z.string(),
      principals,
      hasOwnScopes: z.boolean(),
      canDisable: z.boolean(),
      dependents: z.array(z.string()),
      installSource: z.enum(["in-tree", "installed"]),
      listing: z.unknown(),
      license: z.string().nullable(),
      settings: z.object({ sections: z.array(z.unknown()) }).nullable(),
      problem: z.object({ code: z.string(), message: z.string() }).nullable(),
      upgradeFailed: z
        .object({
          version: z.string(),
          reasonCode: z.string().nullable(),
          reasonMessage: z.string().nullable(),
        })
        .nullable(),
      retired: z.boolean(),
    }),
  ),
})

for (const [verb, operationId, summary] of [
  ["enable", "enableOrgApp", "Turns an app on for the workspace."],
  ["disable", "disableOrgApp", "Turns an app off for the workspace (its data kept)."],
  ["remove", "removeOrgApp", "Removes an app from the workspace (its data kept)."],
] as const) {
  route({
    method: "POST",
    path: `/api/org/apps/:app/${verb}`,
    operationId,
    summary,
    pathParams: appPath,
    response: orgAppState,
  })
}

route({
  method: "PUT",
  path: "/api/org/apps/:app/access",
  operationId: "setOrgAppAccess",
  summary: "Who may use an app: everyone, or the roles and people named.",
  pathParams: appPath,
  requestBody: setOrgAppAccessSchema,
  response: orgAppState,
})
