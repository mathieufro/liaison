// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for contacts, contact groups, addresses, companies
// and trusted senders (routes.ts, company-routes.ts, trusted-senders-routes.ts).
// The request bodies those routes validate with live here (or in
// @liaison/shared), so the contract and the validation are one definition
// (lib/native-contract.ts). Answers are read off service.ts (the contact row),
// groups.ts (ContactGroup, GroupMembershipChange), addresses.ts (the address
// row), sharing.ts and companies.ts (CompanySharing), activity.ts
// (ActivityResult), discussion.ts, companies.ts (CompanyRow, SimilarCompany)
// and trusted-senders.ts (TrustedSender).
//
// Timestamps are strings on the wire; jsonb columns (`metadata`) are open.
import {
  mergeContactsSchema,
  resolveContactSchema,
  resourceSharingSchema,
  trustedSenderCreateSchema,
  updateContactSchema,
} from "@liaison/shared"
import { z } from "zod"
import { nativeTimestamp, registerNativeRoute } from "~/lib/native-contract"

const timestamp = nativeTimestamp

/* -------------------------------------------------------------------------- */
/* Request bodies                                                             */
/* -------------------------------------------------------------------------- */

/** Longest contact group name, in characters. */
export const GROUP_NAME_MAX = 80
/** Most contacts one add or remove call names. */
export const GROUP_MEMBERS_BATCH_MAX = 500

export const groupNameSchema = z.object({ name: z.string().trim().min(1).max(GROUP_NAME_MAX) })
export const groupMembersSchema = z.object({
  contactIds: z.array(z.string().uuid()).min(1).max(GROUP_MEMBERS_BATCH_MAX),
})

export const ADDRESS_ROLES = ["billing", "delivery", "other"] as const
export const ADDRESS_SOURCES = ["purchase_order", "email", "phone_call", "other"] as const
/** Longest text accepted in one address field, in characters. */
export const ADDRESS_FIELD_MAX = 200
/** Longest verification note, in characters. */
export const ADDRESS_NOTE_MAX = 1000

const addressField = z.string().trim().max(ADDRESS_FIELD_MAX)

/** The editable fields of an address (all optional: a patch sets only what it names). */
export const addressFieldsSchema = z.object({
  role: z.enum(ADDRESS_ROLES).optional(),
  label: addressField.nullable().optional(),
  name: addressField.nullable().optional(),
  company: addressField.nullable().optional(),
  street1: addressField.nullable().optional(),
  street2: addressField.nullable().optional(),
  city: addressField.nullable().optional(),
  postalCode: addressField.nullable().optional(),
  region: addressField.nullable().optional(),
  countryIso2: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/, "a two-letter country code (ISO 3166-1 alpha-2)")
    .nullable()
    .optional(),
  phone: addressField.nullable().optional(),
  email: addressField.nullable().optional(),
})

export const verifyAddressSchema = z.object({
  source: z.enum(ADDRESS_SOURCES),
  note: z.string().trim().max(ADDRESS_NOTE_MAX).optional(),
  fileId: z.string().uuid().optional(),
})

export const addressStaleSchema = z.object({ stale: z.boolean() })

/** Longest company name, in characters. */
export const COMPANY_NAME_MAX = 200
/** Most contacts one link or unlink call names. */
export const COMPANY_LINK_BATCH_MAX = 200

const companyTagsSchema = z.array(z.string().max(100)).max(50)

export const createCompanySchema = z.object({
  name: z.string().min(1).max(COMPANY_NAME_MAX),
  domain: z.string().max(300).nullish(),
  description: z.string().max(2000).nullish(),
  tags: companyTagsSchema.optional(),
})

export const patchCompanySchema = z
  .object({
    name: z.string().min(1).max(COMPANY_NAME_MAX).optional(),
    domain: z.string().max(300).nullable().optional(),
    description: z.string().max(2000).nullable().optional(),
    tags: companyTagsSchema.optional(),
    // True ends the relationship (closed_at now), false reopens it.
    closed: z.boolean().optional(),
  })
  .strict()

export const companyPeopleSchema = z.object({
  contactIds: z.array(z.string().uuid()).min(1).max(COMPANY_LINK_BATCH_MAX),
})

/* -------------------------------------------------------------------------- */
/* Answers                                                                    */
/* -------------------------------------------------------------------------- */

const orgAccessSchema = z.enum(["none", "viewer", "editor"])
const lawfulBasisSchema = z.enum([
  "consent",
  "customer",
  "professional_interest",
  "generic_address",
])

/** One contact row (kernel.contacts) as the single-contact routes answer it. */
export const contactSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  handle: z.string(),
  name: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  company: z.string().nullable(),
  externalIds: z.record(z.string(), z.string()).nullable(),
  metadata: z.unknown(),
  tags: z.array(z.string()),
  createdBy: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  ownerUserId: z.string().nullable(),
  orgAccess: orgAccessSchema,
  aclUserIds: z.array(z.string()),
  aclRoleIds: z.array(z.string()),
  audienceKey: z.string().nullable(),
  orgWide: z.boolean().nullable(),
  companyId: z.string().nullable(),
  lawfulBasis: lawfulBasisSchema.nullable(),
  lawfulBasisSource: z.string().nullable(),
  lawfulBasisAt: timestamp.nullable(),
  isConsumer: z.boolean().nullable(),
  recipientCountry: z.string().nullable(),
  dataSource: z.enum(["direct", "third_party", "enrichment"]).nullable(),
  art14NoticeAt: timestamp.nullable(),
})

/** One row of the contact list (listContacts). */
const contactListRowSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  handle: z.string(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  phone: z.string().nullable(),
  company: z.string().nullable(),
  companyId: z.string().nullable(),
  externalIds: z.record(z.string(), z.string()).nullable(),
  metadata: z.unknown(),
  tags: z.array(z.string()),
  createdBy: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  /** A no-reply or bulk sender: the "people" mode leaves those out. */
  isAutomated: z.boolean(),
  lastContactedAt: timestamp.nullable(),
})

/** The page meta of a numbered list (`paginated()`). */
const pageMetaSchema = z.object({
  page: z.number().int(),
  limit: z.number().int(),
  total: z.number().int(),
})

const grantRoleSchema = z.enum(["viewer", "editor"])
const grantsSchema = {
  users: z.array(z.object({ userId: z.string(), role: grantRoleSchema })),
  roles: z.array(z.object({ roleId: z.string(), role: grantRoleSchema })),
  dimensions: z.array(z.object({ key: z.string(), value: z.string(), role: grantRoleSchema })),
}

const contactSharingSchema = z.object({
  orgAccess: orgAccessSchema,
  ownerUserId: z.string().nullable(),
  canManage: z.boolean(),
  ...grantsSchema,
})

const companySharingSchema = z.object({
  orgAccess: orgAccessSchema,
  createdBy: z.string().nullable(),
  canManage: z.boolean(),
  ...grantsSchema,
})

const contactGroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Members the caller can see. */
  memberCount: z.number().int(),
  createdBy: z.string().nullable(),
  createdAt: timestamp,
})

const groupMembershipChangeSchema = z.object({
  groupId: z.string(),
  groupName: z.string(),
  /** Contacts this call changed. */
  changed: z.number().int(),
  /** Contacts already in (add) or already out of (remove) the group. */
  unchanged: z.number().int(),
  /** Ids the caller cannot see, or that do not exist: nothing was done for them. */
  notFound: z.array(z.string()),
})

/** One address of a contact's address book (kernel.contact_addresses). */
const addressSchema = z.object({
  id: z.string(),
  contactId: z.string(),
  role: z.enum(ADDRESS_ROLES),
  label: z.string().nullable(),
  name: z.string().nullable(),
  company: z.string().nullable(),
  street1: z.string().nullable(),
  street2: z.string().nullable(),
  city: z.string().nullable(),
  postalCode: z.string().nullable(),
  region: z.string().nullable(),
  countryIso2: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  origin: z.enum(["manual", "import", "order_sync", "legacy_metadata"]),
  verified: z.boolean(),
  verifiedAt: timestamp.nullable(),
  verifiedBy: z.string().nullable(),
  verifiedByName: z.string().nullable(),
  source: z.enum(ADDRESS_SOURCES).nullable(),
  sourceNote: z.string().nullable(),
  sourceFileId: z.string().nullable(),
  staleAt: timestamp.nullable(),
  createdBy: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  archivedAt: timestamp.nullable(),
})

const discussionSchema = z.object({
  threadId: z.string(),
  /** True when this call created the discussion thread. */
  created: z.boolean(),
})

/** One timeline page (activity.ts ActivityResult). */
const activitySchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      at: z.string(),
      source: z.string(),
      title: z.string(),
      who: z.string().nullable(),
      contactId: z.string().nullable(),
      href: z.object({ app: z.string(), entityType: z.string(), entityId: z.string() }).nullable(),
    }),
  ),
  /** Sources that could not answer this time. */
  unavailable: z.array(
    z.object({ source: z.string(), label: z.string(), reason: z.enum(["error", "timeout"]) }),
  ),
  /** Pass back as `before` for the next page; null at the end. */
  nextBefore: z.string().nullable(),
  truncatedContacts: z.number().int().optional(),
  truncatedDeals: z.number().int().optional(),
})

/** One company row (kernel.companies). */
const companyFields = {
  id: z.string(),
  orgId: z.string(),
  handle: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  domain: z.string().nullable(),
  tags: z.array(z.string()),
  metadata: z.unknown(),
  mainContactId: z.string().nullable(),
  notSameAs: z.array(z.string()),
  closedAt: timestamp.nullable(),
  createdBy: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  ownerUserId: z.string().nullable(),
  orgAccess: orgAccessSchema,
  aclUserIds: z.array(z.string()),
  aclRoleIds: z.array(z.string()),
  orgWide: z.boolean().nullable(),
  portalRequireTotp: z.boolean(),
  portalEndedAt: timestamp.nullable(),
  portalEndedBy: z.string().nullable(),
}
const companySchema = z.object(companyFields)

/** A company with its people count and newest open deal (companies.ts CompanyRow). */
const companyRowSchema = z.object({
  ...companyFields,
  peopleCount: z.number().int(),
  /** The newest open deal, for a reader who may see deals; null otherwise. */
  openDeal: z
    .object({
      taskId: z.string(),
      title: z.string(),
      projectId: z.string(),
      stage: z.string().nullable(),
      /** Null for a reader without deal access, or when the deal has no amount. */
      amountMinor: z.number().int().nullable(),
      currency: z.string().nullable(),
    })
    .nullable(),
})

/** `notice`: the typed domain was a personal mail domain and was not saved. */
const companyWriteMetaSchema = z.object({ notice: z.string() })

const trustedSenderSchema = z.object({
  id: z.string(),
  kind: z.enum(["address", "domain"]),
  value: z.string(),
  createdBy: z.string().nullable(),
  createdAt: timestamp,
})

/* -------------------------------------------------------------------------- */
/* Contacts                                                                   */
/* -------------------------------------------------------------------------- */

registerNativeRoute({
  method: "GET",
  path: "/api/contacts",
  operationId: "listContacts",
  summary:
    "Contacts the caller sees, a page at a time (`page`, `limit` up to 100), filtered by `query`, `mode` (`people` default, or `all` with automated senders) and `groupId`.",
  auth: "bearer",
  response: z.array(contactListRowSchema),
  meta: pageMetaSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/contacts/resolve",
  operationId: "resolveContact",
  summary:
    "Find the contact by email or create it (shared with the organisation unless `audience` is `owner`).",
  auth: "bearer",
  requestBody: resolveContactSchema,
  response: contactSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/contacts/merge",
  operationId: "mergeContacts",
  summary: "Merge the source contact into the target, keeping the chosen fields.",
  auth: "bearer",
  requestBody: mergeContactsSchema,
  response: z.object({ contact: contactSchema, mergedConversationCount: z.number().int() }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/contacts/:id",
  operationId: "getContact",
  summary: "One contact the caller sees (404 otherwise).",
  auth: "bearer",
  response: contactSchema,
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/contacts/:id",
  operationId: "updateContact",
  summary: "Change a contact's fields.",
  auth: "bearer",
  requestBody: updateContactSchema,
  response: contactSchema,
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/contacts/:id",
  operationId: "deleteContact",
  summary: "Delete a contact.",
  auth: "bearer",
  response: z.object({ id: z.string() }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/contacts/:id/sharing",
  operationId: "getContactSharing",
  summary: "Who sees the contact beyond its owner, and whether the caller may change it.",
  auth: "bearer",
  response: contactSharingSchema,
})

registerNativeRoute({
  method: "PUT",
  path: "/api/contacts/:id/sharing",
  operationId: "setContactSharing",
  summary:
    "Set the contact's general access and grants (each kind given replaces that kind, one left out is unchanged).",
  auth: "bearer",
  requestBody: resourceSharingSchema,
  response: contactSharingSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/contacts/:id/discussion",
  operationId: "openContactDiscussion",
  summary: "The contact's discussion thread, created the first time with the caller enrolled.",
  auth: "bearer",
  response: discussionSchema,
})

registerNativeRoute({
  method: "GET",
  path: "/api/contacts/:id/activity",
  operationId: "getContactActivity",
  summary:
    "A page of the contact's timeline (`before`, `limit`, `source`), read from each app; sources that did not answer are listed in `unavailable`.",
  auth: "bearer",
  response: activitySchema,
})

/* Groups ------------------------------------------------------------------- */

registerNativeRoute({
  method: "GET",
  path: "/api/contacts/groups",
  operationId: "listContactGroups",
  summary: "The organisation's contact groups, with the members the caller sees.",
  auth: "bearer",
  response: z.array(contactGroupSchema),
})

registerNativeRoute({
  method: "POST",
  path: "/api/contacts/groups",
  operationId: "createContactGroup",
  summary: "Create a contact group (409 when the name is taken).",
  auth: "bearer",
  requestBody: groupNameSchema,
  status: 201,
  response: contactGroupSchema,
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/contacts/groups/:id",
  operationId: "renameContactGroup",
  summary: "Rename a contact group.",
  auth: "bearer",
  requestBody: groupNameSchema,
  response: contactGroupSchema,
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/contacts/groups/:id",
  operationId: "deleteContactGroup",
  summary: "Delete a contact group (its contacts stay).",
  auth: "bearer",
  response: z.object({ id: z.string(), name: z.string() }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/contacts/groups/:id/members",
  operationId: "listContactGroupMembers",
  summary: "The group's members the caller sees, a page at a time (`page`, `limit` up to 100).",
  auth: "bearer",
  response: z.array(contactSchema),
  meta: pageMetaSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/contacts/groups/:id/members",
  operationId: "addContactGroupMembers",
  summary: "Add contacts to the group.",
  auth: "bearer",
  requestBody: groupMembersSchema,
  response: groupMembershipChangeSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/contacts/groups/:id/members/remove",
  operationId: "removeContactGroupMembers",
  summary: "Remove contacts from the group.",
  auth: "bearer",
  requestBody: groupMembersSchema,
  response: groupMembershipChangeSchema,
})

registerNativeRoute({
  method: "GET",
  path: "/api/contacts/:id/groups",
  operationId: "listGroupsOfContact",
  summary: "The groups a contact is in.",
  auth: "bearer",
  response: z.array(z.object({ id: z.string(), name: z.string() })),
})

/* Addresses ---------------------------------------------------------------- */

registerNativeRoute({
  method: "GET",
  path: "/api/contacts/:id/addresses",
  operationId: "listContactAddresses",
  summary:
    "The contact's addresses (`role`, `includeArchived=true`); `meta.canEdit` says whether the caller may change them.",
  auth: "bearer",
  response: z.array(addressSchema),
  meta: z.object({ canEdit: z.boolean() }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/contacts/:id/addresses",
  operationId: "addContactAddress",
  summary: "Add an address: 201 when created, 200 when the same address was already there.",
  auth: "bearer",
  requestBody: addressFieldsSchema,
  status: [200, 201],
  response: addressSchema,
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/contacts/:id/addresses/:aid",
  operationId: "updateContactAddress",
  summary: "Change an address's fields (a verified address loses its verification).",
  auth: "bearer",
  requestBody: addressFieldsSchema,
  response: addressSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/contacts/:id/addresses/:aid/archive",
  operationId: "archiveContactAddress",
  summary: "Archive an address.",
  auth: "bearer",
  response: addressSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/contacts/:id/addresses/:aid/stale",
  operationId: "markContactAddressStale",
  summary: "Mark an address out of date, or clear the mark.",
  auth: "bearer",
  requestBody: addressStaleSchema,
  response: addressSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/contacts/:id/addresses/:aid/verify",
  operationId: "verifyContactAddress",
  summary:
    "Record that the signed-in person verified the address, and how. A person's act: refused for restricted sessions and agent tokens.",
  auth: "bearer",
  requestBody: verifyAddressSchema,
  response: addressSchema,
})

/* -------------------------------------------------------------------------- */
/* Companies                                                                  */
/* -------------------------------------------------------------------------- */

registerNativeRoute({
  method: "GET",
  path: "/api/contacts/companies",
  operationId: "listCompanies",
  summary: "Companies the caller sees, a page at a time (`page`, `limit` up to 100, `query`).",
  auth: "bearer",
  response: z.array(companyRowSchema),
  meta: pageMetaSchema,
})

registerNativeRoute({
  method: "GET",
  path: "/api/contacts/companies/similar",
  operationId: "listSimilarCompanies",
  summary:
    "Companies that look like the one being typed (`name`, `domain`, `excludeId`): a hint, never a refusal.",
  auth: "bearer",
  response: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      domain: z.string().nullable(),
      reason: z.enum(["same_name", "same_domain"]),
    }),
  ),
})

registerNativeRoute({
  method: "POST",
  path: "/api/contacts/companies",
  operationId: "createCompany",
  summary: "Create a company; `meta.notice` when a personal mail domain was not saved.",
  auth: "bearer",
  requestBody: createCompanySchema,
  status: 201,
  response: companySchema,
  meta: companyWriteMetaSchema,
})

registerNativeRoute({
  method: "GET",
  path: "/api/contacts/companies/:id",
  operationId: "getCompany",
  summary: "One company the caller sees, with its people count and open deal.",
  auth: "bearer",
  response: companyRowSchema,
})

registerNativeRoute({
  method: "PATCH",
  path: "/api/contacts/companies/:id",
  operationId: "updateCompany",
  summary:
    "Change a company (`closed` ends or reopens the relationship); `meta.notice` when a personal mail domain was not saved.",
  auth: "bearer",
  requestBody: patchCompanySchema,
  response: companySchema,
  meta: companyWriteMetaSchema,
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/contacts/companies/:id",
  operationId: "deleteCompany",
  summary: "Delete a company; its deals and projects lose the link.",
  auth: "bearer",
  response: z.object({
    id: z.string(),
    dealsCleared: z.number().int(),
    projectsCleared: z.number().int(),
  }),
})

registerNativeRoute({
  method: "GET",
  path: "/api/contacts/companies/:id/activity",
  operationId: "getCompanyActivity",
  summary:
    "A page of the company's timeline: its people's mail, tickets, invoices, meetings and deals (`before`, `limit`, `source`).",
  auth: "bearer",
  response: activitySchema,
})

registerNativeRoute({
  method: "GET",
  path: "/api/contacts/companies/:id/waiting",
  operationId: "listCompanyWaitingApprovals",
  summary: "The pending approvals about this company the caller may see.",
  auth: "bearer",
  response: z.object({ approvalIds: z.array(z.string()) }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/contacts/companies/:id/contacts",
  operationId: "linkCompanyContacts",
  summary: "Make contacts people of this company.",
  auth: "bearer",
  requestBody: companyPeopleSchema,
  response: z.object({
    companyId: z.string(),
    linked: z.array(z.string()),
    skipped: z.array(z.string()),
  }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/contacts/companies/:id/contacts/remove",
  operationId: "unlinkCompanyContacts",
  summary: "Remove contacts from this company.",
  auth: "bearer",
  requestBody: companyPeopleSchema,
  response: z.object({
    companyId: z.string(),
    unlinked: z.array(z.string()),
    skipped: z.array(z.string()),
  }),
})

registerNativeRoute({
  method: "POST",
  path: "/api/contacts/companies/:id/discussion",
  operationId: "openCompanyDiscussion",
  summary: "The company's discussion thread, created the first time with the caller enrolled.",
  auth: "bearer",
  response: discussionSchema,
})

registerNativeRoute({
  method: "GET",
  path: "/api/contacts/companies/:id/sharing",
  operationId: "getCompanySharing",
  summary: "Who sees the company, and whether the caller may change it.",
  auth: "bearer",
  response: companySharingSchema,
})

registerNativeRoute({
  method: "PUT",
  path: "/api/contacts/companies/:id/sharing",
  operationId: "setCompanySharing",
  summary:
    "Set the company's general access and grants (each kind given replaces that kind, one left out is unchanged).",
  auth: "bearer",
  requestBody: resourceSharingSchema,
  response: companySharingSchema,
})

/* -------------------------------------------------------------------------- */
/* Trusted senders                                                            */
/* -------------------------------------------------------------------------- */

registerNativeRoute({
  method: "GET",
  path: "/api/trusted-senders",
  operationId: "listTrustedSenders",
  summary: "The organisation's trusted sender addresses and domains.",
  auth: "bearer",
  response: z.array(trustedSenderSchema),
})

registerNativeRoute({
  method: "POST",
  path: "/api/trusted-senders",
  operationId: "addTrustedSender",
  summary: "Trust a sender address or domain (admins).",
  auth: "bearer",
  requestBody: trustedSenderCreateSchema,
  status: 201,
  response: trustedSenderSchema,
})

registerNativeRoute({
  method: "DELETE",
  path: "/api/trusted-senders/:id",
  operationId: "removeTrustedSender",
  summary: "Stop trusting a sender address or domain (admins).",
  auth: "bearer",
  response: z.object({ removed: z.literal(true) }),
})
