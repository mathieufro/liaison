// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for a company's client-access panel and the org's
// portal settings (admin-routes.ts): the member side of the customer portal,
// never the portal itself. The request bodies admin-routes.ts validates with
// live here, so the contract and the validation are one definition
// (lib/native-contract.ts). Answers are read off access.ts (InviteResult,
// ShareResult, EndAccessResult, AccessLogRow, PortalSettings) and the raw rows
// admin-routes.ts selects (people, shares; ISO timestamps, db/iso-timestamps.ts).
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

export const PORTAL_SHARE_KINDS = [
  "project_progress",
  "project_reports",
  "project_hours",
  "invoices",
  "requests",
  "agreement",
  "change_request",
  "file",
  "ticket",
] as const

export const portalInviteSchema = z
  .object({
    contactId: z.string().uuid().optional(),
    email: z.string().email().optional(),
    name: z.string().min(1).max(200).optional(),
    title: z.string().max(200).optional(),
  })
  // One of: an existing contact, or an email with a name.
  .refine((p) => Boolean(p.contactId) || Boolean(p.email && p.name))
export const portalShareSchema = z.object({
  kind: z.enum(PORTAL_SHARE_KINDS),
  objectId: z.string().uuid().optional(),
  open: z.boolean(),
  onlyUserIds: z.array(z.string().uuid()).max(50).optional(),
})
export const portalEndSchema = z.object({ reason: z.string().max(500).optional() })
export const portalSignInSchema = z.object({ requireTotp: z.boolean() })
export const portalSettingsBodySchema = z
  .object({
    notice: z.string().max(4000).nullable().optional(),
    logRetentionMonths: z.number().int().optional(),
    logRetentionReason: z.string().max(500).optional(),
  })
  .strict()

const portalPersonSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  title: z.string().nullable(),
  invitedAt: z.string().nullable(),
  lastSignInAt: z.string().nullable(),
  status: z.string(),
  totpEnabled: z.boolean(),
  /** After a merge the person keeps only what they saw before, until "show whole company". */
  keepsWhatTheySawBefore: z.boolean(),
})

const portalShareRowSchema = z.object({
  id: z.string(),
  kind: z.enum(PORTAL_SHARE_KINDS),
  objectId: z.string().nullable(),
  /** Null: everyone of the company; else only these portal people. */
  onlyUserIds: z.array(z.string()).nullable(),
  sharedBy: z.string().nullable(),
  sharedAt: z.string(),
  /** A shared document's number and title, when the caller can read it. */
  label: z.string().optional(),
})

const requireTotpSchema = z.object({ company: z.string(), required: z.boolean() })

const portalSettingsSchema = z.object({
  notice: z.string().nullable().optional(),
  noticeVersion: z.number().int().optional(),
  logRetentionMonths: z.number().int().optional(),
  logRetentionReason: z.string().optional(),
})

const base = "/api/contacts/companies/:id/portal"

registerNativeRoute({
  method: "GET",
  path: `${base}/people`,
  operationId: "listPortalPeople",
  summary: "The company's portal people (client access admins).",
  auth: "bearer",
  response: z.array(portalPersonSchema),
})

registerNativeRoute({
  method: "POST",
  path: `${base}/invite`,
  operationId: "invitePortalPerson",
  summary: "Invite a contact of the company (or a new one by email and name) to the portal.",
  auth: "bearer",
  requestBody: portalInviteSchema,
  response: z.object({
    userId: z.string(),
    contactId: z.string(),
    email: z.string(),
    name: z.string(),
    company: z.string(),
    mailed: z.boolean(),
  }),
})

registerNativeRoute({
  method: "POST",
  path: `${base}/people/:userId/remove`,
  operationId: "removePortalPerson",
  summary: "Remove a portal person, or cancel their invitation: the account stops at once.",
  auth: "bearer",
  response: z.object({ userId: z.string(), cancelledLinks: z.number().int() }),
})

registerNativeRoute({
  method: "POST",
  path: `${base}/people/:userId/show-whole-company`,
  operationId: "showPortalPersonWholeCompany",
  summary: "Let a person who kept only what they saw before a merge see the whole company.",
  auth: "bearer",
  response: z.object({ userId: z.string(), widened: z.boolean(), message: z.string() }),
})

registerNativeRoute({
  method: "POST",
  path: `${base}/people/:userId/totp-reset`,
  operationId: "resetPortalPersonTotp",
  summary: "Clear a portal person's second factor; they set a new one at next sign-in.",
  auth: "bearer",
  response: z.object({ userId: z.string(), reset: z.literal(true) }),
})

registerNativeRoute({
  method: "GET",
  path: `${base}/sign-in`,
  operationId: "getPortalSignIn",
  summary: "Whether the company's portal people must use a second factor.",
  auth: "bearer",
  response: requireTotpSchema,
})

registerNativeRoute({
  method: "POST",
  path: `${base}/sign-in`,
  operationId: "setPortalSignIn",
  summary: "Require (or stop requiring) a second factor for the company's portal people.",
  auth: "bearer",
  requestBody: portalSignInSchema,
  response: requireTotpSchema,
})

registerNativeRoute({
  method: "POST",
  path: `${base}/shares`,
  operationId: "setPortalShare",
  summary:
    "Open or close one thing on the company's portal (a kind, with an object for files, agreements and tickets), optionally for some people only.",
  auth: "bearer",
  requestBody: portalShareSchema,
  response: z.object({
    id: z.string().nullable(),
    kind: z.enum(PORTAL_SHARE_KINDS),
    objectId: z.string().nullable(),
    open: z.boolean(),
    changed: z.boolean(),
    company: z.string(),
  }),
})

registerNativeRoute({
  method: "GET",
  path: `${base}/shares`,
  operationId: "listPortalShares",
  summary: "What the company's portal shows now.",
  auth: "bearer",
  response: z.array(portalShareRowSchema),
})

registerNativeRoute({
  method: "POST",
  path: `${base}/end`,
  operationId: "endPortalAccess",
  summary: "End the company's portal access: people signed out, links cancelled, shares closed.",
  auth: "bearer",
  requestBody: portalEndSchema,
  response: z.object({
    company: z.string(),
    signedOut: z.number().int(),
    cancelledLinks: z.number().int(),
    closedShares: z.number().int(),
    alreadyEnded: z.boolean(),
  }),
})

registerNativeRoute({
  method: "POST",
  path: `${base}/restore`,
  operationId: "restorePortalAccess",
  summary: "Give the company's portal access back.",
  auth: "bearer",
  response: z.object({ company: z.string(), people: z.number().int() }),
})

registerNativeRoute({
  method: "GET",
  path: `${base}/log/readers`,
  operationId: "listPortalLogReaders",
  summary: "Who can read the company's portal access log, by name.",
  auth: "bearer",
  response: z.object({
    company: z.string(),
    readers: z.array(z.object({ userId: z.string(), name: z.string() })),
  }),
})

registerNativeRoute({
  method: "GET",
  path: `${base}/log`,
  operationId: "listPortalAccessLog",
  summary: "The company's portal access log, newest first (`before` for the next page).",
  auth: "bearer",
  response: z.array(
    z.object({
      id: z.string(),
      at: z.string(),
      user_id: z.string().nullable(),
      action: z.string(),
      entity_type: z.string().nullable(),
      entity_id: z.string().nullable(),
      device: z.unknown(),
    }),
  ),
})

registerNativeRoute({
  method: "GET",
  path: `${base}/preview/:userId`,
  operationId: "previewPortalPerson",
  summary:
    "What one portal person sees, through the portal's own reads, kept to what the caller may read: each part is null when the person cannot sign in or the caller lacks the scope named in `hiddenParts`.",
  auth: "bearer",
  response: z.object({
    userId: z.string(),
    signedInWouldSee: z
      .record(z.string(), z.array(z.record(z.string(), z.unknown())).nullable())
      .nullable(),
    /** The read scope the caller lacks, by part. */
    hiddenParts: z.record(z.string(), z.string()).optional(),
  }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/contacts/portal-settings",
  operationId: "getPortalSettings",
  summary: "The org's portal settings: the notice clients read at first sign-in, the log's length.",
  auth: "bearer",
  response: portalSettingsSchema,
})

registerNativeRoute({
  method: "PUT",
  path: "/api/contacts/portal-settings",
  operationId: "setPortalSettings",
  summary: "Change the org's portal settings.",
  auth: "bearer",
  requestBody: portalSettingsBodySchema,
  response: portalSettingsSchema,
})
