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
 *   required scopes, so access revoked since the call cannot decide it.
 * - Anyone else must be in the audience (the notify-set, or any holder of the
 *   deciding scope for a shared-surface draft), hold the row's own deciding
 *   scope and every scope its proposing turn read (taint, rule 8c), and, for a
 *   dimension-constrained row, hold dimension grants covering it (a super-admin
 *   bypasses that last check).
 */
import type { PrivilegedDb } from "~/db"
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
  metadata: { taintAudienceMustHold?: unknown } | null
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
  if (row.resource_owner_id === userId) {
    const taint = rowTaintMustHold(row.metadata)
    if (row.requested_by !== userId || taint.length === 0) return true
    const perms = await loadEffectivePermissions(args.tx, userId, args.orgId)
    return requesterStillMayDecide(args.orgId, row.tool_name, taint, perms.scopes)
  }
  const inAudience = args.sharedSurface || (row.notify_user_ids ?? []).includes(userId)
  if (!inAudience) return false
  const perms = await loadEffectivePermissions(args.tx, userId, args.orgId)
  if (!hasScope(decidingScope(authorityFacts(row)), perms.scopes)) return false
  if (!rowTaintMustHold(row.metadata).every((scope) => hasScope(scope, perms.scopes))) return false
  const constraint = row.dimension_constraint
  if (
    constraint &&
    !bypassesDimensionConstraint(perms.scopes) &&
    !dimensionGrantCovers(perms.dimensionGrants, constraint.key, constraint.values)
  )
    return false
  return true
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
