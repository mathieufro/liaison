// SPDX-License-Identifier: FSL-1.1-ALv2
//
// "Delete my account" (spec S19): a signed-in user erases their own account in
// this organisation. The route (`POST /api/auth/account/delete`) confirms with
// the emailed step-up code only (purpose `account_delete`, step-up.ts); this
// module holds what happens around the erasure itself:
//
//   * the last admin is refused while other active members remain: an
//     organisation left without an active admin cannot manage its users, roles
//     or settings any more. The way out is named: make another member an
//     admin, or remove the other members and delete the workspace,
//   * the sole member (who is its admin) deletes the workspace with the account
//     instead (`POST /api/auth/account/delete-workspace`, same step-up code):
//     on the managed edition the control plane closes it now and deletes it
//     with its delete timer (`org.close_now`); on a self-hosted server the
//     org's own deletion path runs at once (modules/org/delete/start.ts, the
//     path of `liaison org delete`), which erases everything of the org,
//   * the approvals the user leaves behind are cancelled with a readable
//     reason (approvals/cancel.ts), in the erasure's own transaction,
//   * the erasure is the GDPR one (erasure/erase-user.ts): shared team content
//     stays, anonymised; the user's private rows, sessions and push tokens go.
//
// Other organisations are untouched: an account is one row per organisation,
// and the erasure acts on this one only.

import { randomUUID } from "node:crypto"
import {
  CELL_BILLING_ERROR_CODES,
  type CellBillingReply,
  CLOSED_WORKSPACE_DELETE_AFTER_DAYS,
} from "@liaison/control-plane-contract"
import { and, count, sql as drizzleSql, eq, ne } from "drizzle-orm"
import { extractRows } from "~/db"
import { withSystemDb } from "~/db/privileged"
import { withRlsContext } from "~/db/rls"
import { organizations } from "~/db/schema/kernel"
import { schemaRef } from "~/db/schema-ref"
import { isManagedEdition } from "~/lib/edition"
import { env } from "~/lib/env"
import { authLogger as log } from "~/lib/logger"
import { cancelApprovalsForDeletedAccount } from "~/modules/approvals/cancel"
import { resolveOperatorOrgId } from "~/modules/apps/operator-org"
import {
  BillingUnavailableError,
  callControlBilling,
} from "~/modules/billing-managed/control-client"
import { eraseUser } from "~/modules/erasure/erase-user"
import { OrgDeletionOpenError } from "~/modules/org/delete/ledger"
import {
  beginOrgDeletion,
  handOrgDeletionToWorker,
  runningOrgExport,
} from "~/modules/org/delete/start"

const K = drizzleSql.raw(schemaRef("kernel"))

/** The role that administers an org (default-roles.ts). */
const ADMIN_ROLE = "admin"

export const LAST_ADMIN_MESSAGE =
  "You are the only admin of this organisation, so your account cannot be deleted yet. Make another member an admin in Settings, then delete your account. To close the organisation instead, remove its other members, then delete the workspace with your account."

export const SOLE_MEMBER_MESSAGE =
  "You are the only admin and the only member of this organisation. Delete the workspace with your account instead."

export const NOT_SOLE_MEMBER_MESSAGE =
  "Only the sole member of an organisation can delete its workspace. Remove the other members first, or make another member an admin and delete just your account."

/** The refusal codes the apps act on (error.code of a 409). */
export const ACCOUNT_DELETE_CODES = {
  /** The last admin, other active members remain: transfer admin or remove them. */
  lastAdmin: "LAST_ADMIN",
  /** The sole member: delete the workspace with the account instead. */
  soleMember: "SOLE_MEMBER",
  /** delete-workspace from someone who is not the org's sole member and admin. */
  notSoleMember: "NOT_SOLE_MEMBER",
  /** The server's own (operator) organisation, with other organisations on the server. */
  operatorOrg: "OPERATOR_ORG",
  /** An export or a deletion of the organisation is running; try again later. */
  busy: "WORKSPACE_BUSY",
  /** The control plane cannot close the workspace now; try again shortly. */
  unavailable: "WORKSPACE_CLOSE_UNAVAILABLE",
} as const

export class AccountDeletionError extends Error {
  constructor(
    readonly status: 404 | 409 | 500 | 503,
    message: string,
    readonly code?: string,
    /** Fields the error object carries beyond message and code (SOLE_MEMBER's `workspaceDeletion`). */
    readonly fields: Readonly<Record<string, unknown>> = {},
  ) {
    super(message)
  }
}

/**
 * When deleting a workspace takes effect on THIS server, decided by the same edition
 * check `deleteWorkspaceWithAccount` uses: managed closes it now and deletes it
 * `afterDays` later; self-hosted deletes it at once. The SOLE_MEMBER refusal carries it,
 * so an app states the right timing before the person confirms (never guessed from
 * the host name).
 */
export type WorkspaceDeletionTiming =
  | { timing: "deferred"; afterDays: number }
  | { timing: "immediate" }

export function workspaceDeletionTiming(): WorkspaceDeletionTiming {
  return isManagedEdition()
    ? { timing: "deferred", afterDays: CLOSED_WORKSPACE_DELETE_AFTER_DAYS }
    : { timing: "immediate" }
}

/** Where a user stands among the org's active admins and members. */
export interface AdminStanding {
  isAdmin: boolean
  otherAdmins: number
  /** Other ACTIVE members (`user_type` member), admins or not. */
  otherMembers: number
}

/**
 * Is `userId` the only ACTIVE user of `orgId` holding the admin role? False
 * when the user is not an admin at all.
 */
export async function isLastActiveAdmin(orgId: string, userId: string): Promise<boolean> {
  const s = await adminStanding(orgId, userId)
  return s.isAdmin && s.otherAdmins === 0
}

export async function adminStanding(orgId: string, userId: string): Promise<AdminStanding> {
  // No bypass: users, roles and user_roles are readable org wide under RLS, so
  // an org-bound system context counts this org's admins and nobody else's.
  const rows = await withRlsContext({ actorType: "system", orgId, purpose: "job" }, async (tx) =>
    extractRows<{ is_admin: boolean; other_admins: number; other_members: number }>(
      await tx.execute(drizzleSql`
        WITH admins AS (
          SELECT DISTINCT ur.user_id
            FROM ${K}.user_roles ur
            JOIN ${K}.roles r ON r.id = ur.role_id AND r.org_id = ur.org_id
            JOIN ${K}.users u ON u.id = ur.user_id AND u.org_id = ur.org_id
           WHERE ur.org_id = ${orgId}::uuid
             AND r.name = ${ADMIN_ROLE}
             AND u.status = 'active'
        )
        SELECT EXISTS (SELECT 1 FROM admins WHERE user_id = ${userId}::uuid) AS is_admin,
               (SELECT count(*)::int FROM admins WHERE user_id <> ${userId}::uuid) AS other_admins,
               (SELECT count(*)::int FROM ${K}.users m
                 WHERE m.org_id = ${orgId}::uuid AND m.id <> ${userId}::uuid
                   AND m.status = 'active' AND m.user_type = 'member') AS other_members`),
    ),
  )
  const row = rows[0]
  return {
    isAdmin: !!row?.is_admin,
    otherAdmins: row?.other_admins ?? 0,
    otherMembers: row?.other_members ?? 0,
  }
}

/**
 * Why "Delete my account" is refused for this user, or null when it may go
 * ahead: the last admin with other members left (LAST_ADMIN), or the sole
 * member, whose way out is deleting the workspace (SOLE_MEMBER, with the
 * `workspaceDeletion` timing of this server).
 */
export async function accountDeleteRefusal(
  orgId: string,
  userId: string,
): Promise<AccountDeletionError | null> {
  const s = await adminStanding(orgId, userId)
  if (!s.isAdmin || s.otherAdmins > 0) return null
  return s.otherMembers > 0
    ? new AccountDeletionError(409, LAST_ADMIN_MESSAGE, ACCOUNT_DELETE_CODES.lastAdmin)
    : new AccountDeletionError(409, SOLE_MEMBER_MESSAGE, ACCOUNT_DELETE_CODES.soleMember, {
        workspaceDeletion: workspaceDeletionTiming(),
      })
}

/** Refused unless the user is the org's admin and its only active member. */
export async function workspaceDeleteRefusal(
  orgId: string,
  userId: string,
): Promise<AccountDeletionError | null> {
  const s = await adminStanding(orgId, userId)
  if (s.isAdmin && s.otherMembers === 0) return null
  return new AccountDeletionError(409, NOT_SOLE_MEMBER_MESSAGE, ACCOUNT_DELETE_CODES.notSoleMember)
}

/**
 * Erase the caller's account in this org. The step-up confirmation is the
 * route's job and happens before this is called. Throws AccountDeletionError.
 */
export async function deleteOwnAccount(
  orgId: string,
  userId: string,
): Promise<{ approvalsCancelled: number }> {
  const refused = await accountDeleteRefusal(orgId, userId)
  if (refused) throw refused
  let approvalsCancelled = 0
  const result = await eraseUser(userId, {
    inTransaction: async (tx, ctx) => {
      approvalsCancelled = (await cancelApprovalsForDeletedAccount(tx, ctx.orgId, userId)).length
    },
  })
  if (result.exitCode !== 0) {
    throw new AccountDeletionError(
      500,
      "Your account could not be deleted, and nothing was changed. Try again later.",
    )
  }
  return { approvalsCancelled }
}

/** The ledger's waiver reasons of a workspace its sole member deleted in-app. */
export const SELF_SERVICE_DELETION_WAIVER_REASONS = {
  export: "export: the sole member deleted the workspace in-app after the emailed code",
  legalArchive: "legal_archive: no LEGAL_ARCHIVE_RECIPIENT configured on this server",
} as const

export type WorkspaceDeletion =
  /** Managed: closed now, deleted by the control plane's delete timer at `deleteAfter`. */
  | { deleted: true; workspace: "closed"; deleteAfter: string }
  /** Self-hosted: the org's deletion has started; every request to it now answers 410. */
  | { deleted: true; workspace: "deleting" }

/**
 * Delete the workspace with the caller's account: the caller must be its admin
 * and its only active member (the route confirmed the step-up code first).
 * Throws AccountDeletionError.
 */
export async function deleteWorkspaceWithAccount(
  orgId: string,
  userId: string,
): Promise<WorkspaceDeletion> {
  const refused = await workspaceDeleteRefusal(orgId, userId)
  if (refused) throw refused
  return isManagedEdition()
    ? closeManagedWorkspace(orgId, userId)
    : deleteSelfHostedOrg(orgId, userId)
}

/** Managed: ask the control plane to close the workspace now (`org.close_now`). */
async function closeManagedWorkspace(orgId: string, userId: string): Promise<WorkspaceDeletion> {
  let reply: CellBillingReply<"org.close_now">
  try {
    reply = await callControlBilling("org.close_now", { requestId: randomUUID(), orgId })
  } catch (err) {
    if (err instanceof BillingUnavailableError) {
      throw new AccountDeletionError(
        503,
        "Your workspace could not be closed right now, and nothing was changed. Try again shortly.",
        ACCOUNT_DELETE_CODES.unavailable,
      )
    }
    throw err
  }
  if (reply.ok) {
    log.warn(
      { orgId, userId, deleteAfter: reply.deleteAfter },
      "Workspace closed by its sole member",
    )
    return { deleted: true, workspace: "closed", deleteAfter: reply.deleteAfter }
  }
  log.warn({ orgId, userId, code: reply.code }, "Workspace close refused by the control plane")
  if (
    reply.code === CELL_BILLING_ERROR_CODES.orgMoving ||
    reply.code === CELL_BILLING_ERROR_CODES.billingUnavailable ||
    reply.code === CELL_BILLING_ERROR_CODES.rateLimited
  ) {
    throw new AccountDeletionError(
      503,
      "Your workspace could not be closed right now, and nothing was changed. Try again shortly.",
      ACCOUNT_DELETE_CODES.unavailable,
    )
  }
  throw new AccountDeletionError(
    500,
    "Your workspace could not be closed, and nothing was changed. Contact support.",
  )
}

/** Self-hosted: the org's one deletion path, as `liaison org delete` runs it. */
async function deleteSelfHostedOrg(orgId: string, userId: string): Promise<WorkspaceDeletion> {
  const [org] = await withSystemDb("workspace-delete-org", (db) =>
    db
      .select({ id: organizations.id, slug: organizations.slug, name: organizations.name })
      .from(organizations)
      .where(and(eq(organizations.id, orgId), eq(organizations.class, "standard")))
      .limit(1),
  )
  if (!org) throw new AccountDeletionError(404, "Organisation not found")
  // The operator's org holds the server's app installs for every other org:
  // it goes only when it is the last one (the server is then empty).
  if ((await resolveOperatorOrgId({ fresh: true })) === orgId) {
    const [others] = await withSystemDb("workspace-delete-other-orgs", (db) =>
      db.select({ n: count() }).from(organizations).where(ne(organizations.id, orgId)),
    )
    if ((others?.n ?? 0) > 0) {
      throw new AccountDeletionError(
        409,
        "This is the server's own organisation, so only the server's operator can delete it.",
        ACCOUNT_DELETE_CODES.operatorOrg,
      )
    }
  }
  if (await runningOrgExport(orgId)) {
    throw new AccountDeletionError(
      409,
      "An export of this organisation is running. Try again once it has finished.",
      ACCOUNT_DELETE_CODES.busy,
    )
  }
  const at = new Date().toISOString()
  const recipient = env.LEGAL_ARCHIVE_RECIPIENT ?? null
  let row: Awaited<ReturnType<typeof beginOrgDeletion>>
  try {
    row = await beginOrgDeletion({
      orgId: org.id,
      slug: org.slug,
      name: org.name,
      operator: `self-service:${userId}`,
      waivers: [
        { kind: "without-export", at, reason: SELF_SERVICE_DELETION_WAIVER_REASONS.export },
        ...(recipient === null
          ? [
              {
                kind: "no-legal-archive" as const,
                at,
                reason: SELF_SERVICE_DELETION_WAIVER_REASONS.legalArchive,
              },
            ]
          : []),
      ],
      export: null,
      legalArchiveRecipient: recipient,
    })
  } catch (err) {
    if (err instanceof OrgDeletionOpenError) {
      throw new AccountDeletionError(
        409,
        "This organisation is already being deleted.",
        ACCOUNT_DELETE_CODES.busy,
      )
    }
    throw err
  }
  log.warn({ orgId, userId, deletionId: row.id }, "Workspace deletion started by its sole member")
  const handed = await handOrgDeletionToWorker(row)
  if (!handed.ok) {
    // The org is already marked deleting; the ledger records the failure and the
    // operator's `liaison org delete` resumes it.
    log.error({ deletionId: row.id, detail: handed.detail }, "workspace deletion not queued")
  }
  return { deleted: true, workspace: "deleting" }
}
