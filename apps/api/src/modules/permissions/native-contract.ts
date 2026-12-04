// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for workspace administration: people
// (users/routes.ts), invitations (users/invites-routes.ts), roles and scope and
// dimension grants (roles-routes.ts), the scope and dimension catalogues, the
// organization's settings read (org/routes.ts) and the version check
// (admin/version-check.ts). The request bodies roles-routes.ts validates live
// here, so the contract and the validation are one definition
// (lib/native-contract.ts). Answers are read off users/service.ts (listUsers,
// getUserDetail), permissions/roles.ts (RoleListItem, getRoleDetail and the
// grant writers), permissions/permissions.ts (resolveEffectivePermissions) and
// admin/version-check.ts (VersionCheckBody).
//
// Timestamps are strings on the wire; the organization's `settings` and
// `businessHours` (jsonb) are open.
import { createInviteSchema, hiddenSidebarAppsSchema, updateOrgSchema } from "@liaison/shared"
import { z } from "zod"
import {
  type NativeRouteContract,
  nativeTimestamp,
  registerNativeRoute,
} from "~/lib/native-contract"

const timestamp = nativeTimestamp

/* -------------------------------------------------------------------------- */
/* Request bodies (validated by roles-routes.ts with these same schemas)      */
/* -------------------------------------------------------------------------- */

const scopeString = z
  .string()
  .min(1)
  .max(200)
  .regex(
    /^[a-z0-9_:*-]+$/i,
    "Scope may only contain letters, digits, underscores, colons, hyphens, and wildcards",
  )

export const roleCreateBody = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
})
export const scopeGrantBody = z.object({ scope: scopeString })
export const roleDimensionGrantBody = z.object({
  dimension: z.string().min(1),
  values: z.array(z.string()).min(1).max(1000),
})
export const userDimensionGrantBody = z.object({
  dimension: z.string(),
  values: z.array(z.string()).min(1).max(1000),
})
export const roleUserBody = z.object({ userId: z.string().uuid() })

/* -------------------------------------------------------------------------- */
/* Answers                                                                    */
/* -------------------------------------------------------------------------- */

const userStatus = z.enum(["active", "suspended", "deactivated"])

export const adminUserListItemSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
  status: userStatus,
  createdAt: timestamp,
  roles: z.array(z.object({ id: z.string(), name: z.string() })),
})

/** PATCH /api/admin/users/:id: an administrator corrects a person's display name. */
export const adminRenameUserBody = z.strictObject({ name: z.string().trim().min(1).max(200) })

/** POST /api/admin/users/:id/merge: link an import placeholder to a person (`dryRun`: the counts only). */
export const adminMergeUserBody = z
  .object({ targetUserId: z.string().uuid(), dryRun: z.boolean().optional() })
  .strict()

export const adminUserDetailSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
  status: userStatus,
  timezone: z.string().nullable(),
  locale: z.string().nullable(),
  createdAt: timestamp,
  lastLoginAt: timestamp.nullable(),
  updatedAt: timestamp,
  roles: z.array(
    z.object({ id: z.string(), name: z.string(), description: z.string().nullable() }),
  ),
  effectiveScopes: z.array(
    z.object({
      scope: z.string(),
      fromRoles: z.array(z.string()),
      direct: z.boolean(),
      /** Held by every active member. */
      everyMember: z.boolean(),
      /** Held through an org MCP server this person may use. */
      mcpAccess: z.boolean(),
    }),
  ),
  /** Restricted apps this person is kept out of. */
  deniedApps: z.array(z.string()),
  dimensions: z.record(
    z.string(),
    z.object({
      direct: z.array(z.string()),
      inherited: z.array(
        z.object({ roleId: z.string(), roleName: z.string(), values: z.array(z.string()) }),
      ),
    }),
  ),
})

const hiddenAppsSchema = z.object({ userId: z.string(), hiddenSidebarApps: z.array(z.string()) })

export const roleListItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  memberCount: z.number().int(),
  scopeCount: z.number().int(),
})

export const roleDetailSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  scopes: z.array(z.object({ scope: z.string(), grantedAt: timestamp })),
  dimensionGrants: z.array(z.object({ dimensionKey: z.string(), values: z.array(z.string()) })),
  members: z.array(
    z.object({ id: z.string(), name: z.string(), email: z.string(), status: userStatus }),
  ),
})

export const orgSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  timezone: z.string(),
  businessHours: z.record(z.string(), z.unknown()).nullable(),
  defaultLocale: z.string(),
  settings: z.record(z.string(), z.unknown()),
  updateChecksEnabled: z.boolean(),
  createdAt: timestamp,
  updatedAt: timestamp,
  /** A demo workspace (its banner follows the org). */
  demo: z.boolean(),
})

/* -------------------------------------------------------------------------- */
/* Routes                                                                     */
/* -------------------------------------------------------------------------- */

function route(c: Omit<NativeRouteContract, "auth">) {
  registerNativeRoute({ ...c, auth: "bearer" })
}

const userId = z.object({ id: z.uuid() })
const roleId = z.object({ roleId: z.uuid() })

route({
  method: "GET",
  path: "/api/admin/users",
  operationId: "listAdminUsers",
  summary: "The workspace's people (`kind=imported`: the import placeholders), a page at a time.",
  query: z.object({
    page: z.string().optional(),
    limit: z.string().optional(),
    kind: z.literal("imported").optional(),
  }),
  response: z.array(adminUserListItemSchema),
  meta: z.object({
    page: z.number().int(),
    limit: z.number().int(),
    total: z.number().int(),
  }),
})

route({
  method: "GET",
  path: "/api/admin/users/:id",
  operationId: "getAdminUser",
  summary: "A person: roles, effective scopes and where each comes from, dimension grants.",
  pathParams: userId,
  response: adminUserDetailSchema,
})

route({
  method: "PATCH",
  path: "/api/admin/users/:id",
  operationId: "renameAdminUser",
  summary:
    "Corrects a person's display name (not an account with more authority than the caller's: 403 OUTRANKED).",
  pathParams: userId,
  requestBody: adminRenameUserBody,
  response: adminUserDetailSchema,
  errors: { 403: ["OUTRANKED"] },
})

const mergeUserRef = z.object({ id: z.string(), name: z.string(), email: z.string() })

route({
  method: "POST",
  path: "/api/admin/users/:id/merge",
  operationId: "mergeImportedUser",
  summary:
    "Links an import placeholder (`:id`) to the person it stands for: their history moves, the placeholder goes. `dryRun: true` answers the same counts without writing (the preview).",
  pathParams: userId,
  requestBody: adminMergeUserBody,
  response: z.object({
    dryRun: z.boolean(),
    alreadyMerged: z.boolean(),
    placeholder: mergeUserRef,
    target: mergeUserRef,
    counts: z.object({
      messagesAuthored: z.number().int(),
      messagesMentioning: z.number().int(),
      reactionsMoved: z.number().int(),
      reactionsDropped: z.number().int(),
      filesMoved: z.number().int(),
      threadsCreated: z.number().int(),
      participationsMoved: z.number().int(),
      participationsDropped: z.number().int(),
      threadStatesMoved: z.number().int(),
      threadStatesDropped: z.number().int(),
      followsMoved: z.number().int(),
      followsDropped: z.number().int(),
      attentionDropped: z.number().int(),
      attentionActorMoved: z.number().int(),
      contactsMerged: z.number().int(),
      references: z.record(
        z.string(),
        z.object({ moved: z.number().int(), dropped: z.number().int() }),
      ),
    }),
  }),
  errors: {
    400: ["SAME_USER", "NOT_A_PLACEHOLDER", "TARGET_IS_PLACEHOLDER", "TARGET_NOT_ACTIVE"],
    404: ["PLACEHOLDER_NOT_FOUND", "TARGET_NOT_FOUND"],
    409: ["BLOCKED_BY_REFERENCE"],
  },
})

route({
  method: "POST",
  path: "/api/admin/users/:id/deactivate",
  operationId: "deactivateUser",
  summary:
    "Deactivates a person (refused for the last admin); the companies they managed move to `accountsTo` (409 accounts_to_required when there is no one to take them).",
  pathParams: userId,
  requestBody: z.object({ accountsTo: z.string().nullable().optional() }),
  response: z.object({
    id: z.string(),
    message: z.string(),
    companies: z
      .object({
        movedTo: z.string().nullable(),
        moved: z.array(z.object({ id: z.string(), name: z.string() })),
        withoutManager: z.array(z.object({ id: z.string(), name: z.string() })),
        skipped: z.array(z.object({ id: z.string(), name: z.string(), reason: z.string() })),
      })
      .optional(),
  }),
  errors: { 409: ["accounts_to_required", "last_admin"] },
})

route({
  method: "POST",
  path: "/api/admin/users/:id/reactivate",
  operationId: "reactivateUser",
  summary: "Reactivates a person.",
  pathParams: userId,
  response: z.object({ id: z.string(), status: userStatus }),
})

route({
  method: "GET",
  path: "/api/admin/users/:id/hidden-apps",
  operationId: "getUserHiddenApps",
  summary: "The apps hidden from a person's sidebar.",
  pathParams: userId,
  response: hiddenAppsSchema,
})

route({
  method: "PUT",
  path: "/api/admin/users/:id/hidden-apps",
  operationId: "setUserHiddenApps",
  summary: "Replaces the apps hidden from a person's sidebar.",
  pathParams: userId,
  requestBody: hiddenSidebarAppsSchema,
  response: hiddenAppsSchema,
})

route({
  method: "POST",
  path: "/api/admin/invites",
  operationId: "createInvite",
  summary: "Invites someone by email into a role; the link is also emailed.",
  requestBody: createInviteSchema,
  status: 201,
  response: z.object({ inviteToken: z.string(), inviteUrl: z.string() }),
})

route({
  method: "GET",
  path: "/api/admin/scope-catalog",
  operationId: "getScopeCatalog",
  summary: "Every scope a role or person can be granted, by app.",
  response: z.array(
    z.object({ scope: z.string(), app: z.string(), description: z.string().optional() }),
  ),
})

route({
  method: "GET",
  path: "/api/admin/dimension-catalog",
  operationId: "getDimensionCatalog",
  summary: "Every dimension a role or person can be granted values of.",
  response: z.array(
    z.object({
      key: z.string(),
      app: z.string(),
      type: z.string(),
      label: z.string(),
      description: z.string(),
      manageHref: z.string().optional(),
      values: z.array(z.string()).optional(),
      order: z.array(z.string()).optional(),
    }),
  ),
})

route({
  method: "GET",
  path: "/api/admin/roles",
  operationId: "listRoles",
  summary: "The workspace's roles with their member and scope counts.",
  response: z.array(roleListItemSchema),
})

route({
  method: "POST",
  path: "/api/admin/roles",
  operationId: "createRole",
  summary: "Creates a role.",
  requestBody: roleCreateBody,
  status: 201,
  response: z.object({
    id: z.string(),
    orgId: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    systemManaged: z.boolean(),
    createdAt: timestamp,
    updatedAt: timestamp,
  }),
})

route({
  method: "GET",
  path: "/api/admin/roles/:roleId",
  operationId: "getRole",
  summary: "A role: its scopes, dimension grants and members.",
  pathParams: roleId,
  response: roleDetailSchema,
})

route({
  method: "DELETE",
  path: "/api/admin/roles/:roleId",
  operationId: "deleteRole",
  summary: "Deletes a role.",
  pathParams: roleId,
  response: z.object({ deleted: z.literal(true) }),
})

route({
  method: "POST",
  path: "/api/admin/roles/:roleId/scopes",
  operationId: "grantRoleScope",
  summary: "Grants a role a scope (only one the caller holds).",
  pathParams: roleId,
  requestBody: scopeGrantBody,
  status: 201,
  response: z.object({ id: z.string(), roleId: z.string(), scope: z.string() }),
})

route({
  method: "DELETE",
  path: "/api/admin/roles/:roleId/scopes/:scope",
  operationId: "revokeRoleScope",
  summary: "Takes a scope from a role.",
  pathParams: z.object({ roleId: z.uuid(), scope: z.string() }),
  response: z.object({ deleted: z.literal(true) }),
})

route({
  method: "POST",
  path: "/api/admin/roles/:roleId/dimensions",
  operationId: "grantRoleDimension",
  summary: "Grants a role values of a dimension.",
  pathParams: roleId,
  requestBody: roleDimensionGrantBody,
  status: 201,
  response: z.object({
    id: z.string(),
    roleId: z.string(),
    dimensionKey: z.string(),
    dimensionValues: z.array(z.string()),
  }),
})

route({
  method: "DELETE",
  path: "/api/admin/roles/:roleId/dimensions/:dimension",
  operationId: "revokeRoleDimension",
  summary: "Takes a dimension grant from a role.",
  pathParams: z.object({ roleId: z.uuid(), dimension: z.string() }),
  response: z.object({ id: z.string() }),
})

route({
  method: "POST",
  path: "/api/admin/roles/:roleId/users",
  operationId: "assignRole",
  summary: "Gives a person a role (refused when it holds scopes or values the caller does not).",
  pathParams: roleId,
  requestBody: roleUserBody,
  status: 201,
  response: z.object({ assigned: z.boolean() }),
})

route({
  method: "DELETE",
  path: "/api/admin/roles/:roleId/users/:userId",
  operationId: "removeRoleMember",
  summary: "Takes a role from a person.",
  pathParams: z.object({ roleId: z.uuid(), userId: z.uuid() }),
  response: z.object({
    deleted: z.literal(true),
    /** Present when the person now holds no role at all: they sign in to an empty workspace. */
    noRoleLeft: z.literal(true).optional(),
  }),
})

route({
  method: "GET",
  path: "/api/admin/roles/users/:userId/dimensions",
  operationId: "getUserDimensionGrants",
  summary: "A person's dimension values: granted directly, and through each role.",
  pathParams: z.object({ userId: z.uuid() }),
  response: z.object({
    direct: z.record(z.string(), z.array(z.string())),
    derived: z.record(
      z.string(),
      z.array(z.object({ roleId: z.string(), values: z.array(z.string()) })),
    ),
  }),
})

route({
  method: "POST",
  path: "/api/admin/roles/users/:userId/scopes",
  operationId: "grantUserScope",
  summary: "Grants a person a scope directly.",
  pathParams: z.object({ userId: z.uuid() }),
  requestBody: scopeGrantBody,
  status: 201,
  response: z.object({ id: z.string(), userId: z.string(), orgId: z.string(), scope: z.string() }),
})

route({
  method: "DELETE",
  path: "/api/admin/roles/users/:userId/scopes/:scope",
  operationId: "revokeUserScope",
  summary: "Takes a direct scope from a person.",
  pathParams: z.object({ userId: z.uuid(), scope: z.string() }),
  response: z.object({ id: z.string() }),
})

route({
  method: "POST",
  path: "/api/admin/roles/users/:userId/dimensions",
  operationId: "grantUserDimension",
  summary: "Grants a person values of a dimension directly.",
  pathParams: z.object({ userId: z.uuid() }),
  requestBody: userDimensionGrantBody,
  status: 201,
  response: z.object({
    id: z.string(),
    userId: z.string(),
    orgId: z.string(),
    dimensionKey: z.string(),
    dimensionValues: z.array(z.string()),
  }),
})

route({
  method: "DELETE",
  path: "/api/admin/roles/users/:userId/dimensions/:dimension",
  operationId: "revokeUserDimension",
  summary: "Takes a direct dimension grant from a person.",
  pathParams: z.object({ userId: z.uuid(), dimension: z.string() }),
  response: z.object({ id: z.string() }),
})

route({
  method: "GET",
  path: "/api/org",
  operationId: "getOrg",
  summary:
    "The organization: name, time zone, business hours, locale, settings (sensitive ones only for org admins).",
  response: orgSchema,
})

route({
  method: "PATCH",
  path: "/api/org",
  operationId: "updateOrg",
  summary:
    "Changes the organization (name, time zone, locale, business hours, update checks, settings such as web content protection); answers it as GET does. Org admins.",
  requestBody: updateOrgSchema,
  response: orgSchema,
})

route({
  method: "GET",
  path: "/api/export/apps",
  operationId: "listExportableApps",
  summary: "The apps whose data an admin can export (each has an export handler).",
  response: z.object({ apps: z.array(z.string()) }),
})

route({
  method: "GET",
  path: "/api/org/settings/media-analysis",
  operationId: "getMediaAnalysisSettings",
  summary: "Whether agents look at images and videos in tickets and mail.",
  response: z.object({
    tickets: z.object({ image: z.boolean(), video: z.boolean() }),
    mail: z.object({ image: z.boolean(), video: z.boolean() }),
  }),
})

route({
  method: "GET",
  path: "/api/admin/version-check",
  operationId: "getVersionCheck",
  summary: "The running version, the latest release of its channel, and whether to update.",
  response: z.object({
    running: z.string(),
    channel: z.string(),
    latest: z.string().optional(),
    latestUrl: z.string().optional(),
    updateAvailable: z.boolean(),
    securityUpdate: z.boolean(),
    stale: z.boolean().optional(),
    enabled: z.boolean(),
  }),
})

const capUse = z.object({ used: z.number(), limit: z.number().nullable() })

route({
  method: "GET",
  path: "/api/org/usage",
  operationId: "getOrgUsage",
  summary: "The organization's caps and what it uses of them (read only).",
  response: z.object({
    seats: capUse,
    mailboxes: capUse,
    storageGb: capUse,
    jobsThisHour: capUse,
    appRunsToday: capUse,
    appBridgeCallsToday: capUse,
    appCpuMsToday: capUse,
    storageEstimate: z
      .object({
        usedGb: z.number(),
        limitGb: z.number().nullable(),
        measuredAt: timestamp,
        partial: z.boolean(),
        overCap: z.boolean(),
      })
      .nullable(),
  }),
})

const mediaAnalysis = z.object({
  tickets: z.object({ image: z.boolean(), video: z.boolean() }),
  mail: z.object({ image: z.boolean(), video: z.boolean() }),
})

route({
  method: "PUT",
  path: "/api/org/settings/media-analysis",
  operationId: "setMediaAnalysisSettings",
  summary: "Turns image and video analysis on or off for tickets and mail.",
  requestBody: z.strictObject({
    tickets: z.strictObject({ image: z.boolean(), video: z.boolean() }),
    mail: z.strictObject({ image: z.boolean(), video: z.boolean() }),
  }),
  response: mediaAnalysis,
})
