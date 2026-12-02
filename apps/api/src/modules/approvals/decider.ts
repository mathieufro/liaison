// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Who may decide one approval, on fresh grants: the single answer the decide
 * path and the edit path both read.
 *
 * - The resource owner of a personal-resource approval decides it, with or
 *   without the app's approve scope: it is their own resource.
 * - A tainted request routed to the person who asked (a disclosure decision,
 *   rule 8h, or a restricted read, rule 15) is decided by them on their LIVE
 *   grants: they must still hold what the turn read and the tool's own
 *   required scopes, so access revoked since the call cannot decide it. They
 *   decide it alone (D348) only when the row says so (`requesterDecidesAlone`:
 *   parked solely to disclose the read, or their own resource's); any other
 *   such row (a write gated on its own) also takes its deciding scope.
 * - A row staged after a narrow read (rule 15, `taintSources`) is decided only
 *   by a reader of every restricted record and shared resource the turn read,
 *   on the live lists and sharing; a shared-surface draft routed to its one
 *   approver (`ownerDecidesAsApprover`) is decided by them as an approver.
 * - Anyone else must be in the audience (the notify-set, or any holder of the
 *   deciding scope for a shared-surface draft), hold the row's own deciding
 *   scope and every scope its proposing turn read (taint, rule 8c), and, for a
 *   dimension-constrained row, hold dimension grants covering it (a super-admin
 *   bypasses that last check).
 */
import type { PrivilegedDb } from "~/db"
import {
  readersOfEverySource,
  taintSourcesOf,
} from "~/modules/agent/scopes/taint-approval-audience"
import { authorityFacts, decidingScope } from "~/modules/approvals/authority"
import { rowTaintMustHold } from "~/modules/approvals/taint-narrow"
import { toolRegistry } from "~/modules/apps/app-registries"
import {
  bypassesDimensionConstraint,
  dimensionGrantCovers,
} from "~/modules/permissions/eligible-approvers"
import { hasScope, loadEffectivePermissions } from "~/modules/permissions/permissions"

export interface DeciderRow {
  tool_name: string
  approve_scope: string | null
  resource_owner_id: string | null
  requested_by: string
  notify_user_ids: string[] | null
  metadata: {
    taintAudienceMustHold?: unknown
    requesterDecidesAlone?: unknown
    ownerDecidesAsApprover?: unknown
    taintSources?: unknown
  } | null
  dimension_constraint?: { key: string; values: string[] } | null
}

export async function mayDecideApproval(args: {
  orgId: string
  userId: string
  row: DeciderRow
  /** `isSharedSurfaceApproval(row)`, computed by the caller. */
  sharedSurface: boolean
  /** The privileged transaction the decider's fresh grants are read on. */
  tx: PrivilegedDb
}): Promise<boolean> {
  const { row, userId } = args
  // Rule 15: a request staged after a narrow read is decided only by a reader of every source,
  // on the live lists and sharing.
  const sources = taintSourcesOf(row.metadata)
  const readsSources = async (): Promise<boolean> =>
    sources === null ||
    (await readersOfEverySource(args.orgId, [userId], sources, args.tx)).has(userId)
  if (row.resource_owner_id === userId) {
    const taint = rowTaintMustHold(row.metadata)
    if (row.metadata?.ownerDecidesAsApprover === true) {
      // Routed to them as the one approver who may read the sources: decided as an approver.
      const perms = await loadEffectivePermissions(args.tx, userId, args.orgId)
      return (
        taint.every((scope) => hasScope(scope, perms.scopes)) &&
        holdsDecidingAuthority(row, perms) &&
        (await readsSources())
      )
    }
    if (row.requested_by !== userId || taint.length === 0) return readsSources()
    const perms = await loadEffectivePermissions(args.tx, userId, args.orgId)
    if (!requesterStillMayDecide(args.orgId, row.tool_name, taint, perms.scopes)) return false
    if (row.metadata?.requesterDecidesAlone !== true && !holdsDecidingAuthority(row, perms))
      return false
    return readsSources()
  }
  const inAudience = args.sharedSurface || (row.notify_user_ids ?? []).includes(userId)
  if (!inAudience) return false
  const perms = await loadEffectivePermissions(args.tx, userId, args.orgId)
  if (!rowTaintMustHold(row.metadata).every((scope) => hasScope(scope, perms.scopes))) return false
  return holdsDecidingAuthority(row, perms) && (await readsSources())
}

/** The row's own deciding scope, and dimension grants covering its constraint (a super-admin
 *  bypasses that last check). */
function holdsDecidingAuthority(
  row: DeciderRow,
  perms: Awaited<ReturnType<typeof loadEffectivePermissions>>,
): boolean {
  if (!hasScope(decidingScope(authorityFacts(row)), perms.scopes)) return false
  const constraint = row.dimension_constraint
  return (
    !constraint ||
    bypassesDimensionConstraint(perms.scopes) ||
    dimensionGrantCovers(perms.dimensionGrants, constraint.key, constraint.values)
  )
}

/**
 * A request routed back to its own requester because of what their turn read: they still hold
 * every scope the turn read and every scope the tool itself requires (D348: checked on live
 * grants at decision time). A tool no longer registered requires nothing more here: its run
 * fails on its own when approved.
 */
export function requesterStillMayDecide(
  orgId: string,
  toolName: string,
  taintMustHold: readonly string[],
  liveScopes: string[],
): boolean {
  const [app = "", short = ""] = toolName.split(":")
  const required = toolRegistry.get([orgId, app, short])?.requiredScopes ?? []
  return [...taintMustHold, ...required].every((scope) => hasScope(scope, liveScopes))
}
