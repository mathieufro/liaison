// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A PERSON WHO LEAVES TAKES NO DEAL WITH THEM. Deactivating a deal owner hands their open deals to
// the person who takes over their accounts (`accountsTo`), or leaves them with no owner when
// nobody is named, in the deactivation's own transaction (kernel-bulk.ts). Won and lost deals keep
// their owner: they are history. Each moved deal announces `projects:task updated` with its new
// assignee, so boards and Home follow.
import { sql as drizzleSql } from "drizzle-orm"
import { projectsRel } from "~/apps/projects/schema-refs"
import { extractRows, type PrivilegedDb } from "~/db"
import { formatTaskKey } from "./task-key"

export interface LeaverDeal {
  id: string
  key: string
  title: string
}

/** The open deals a person owns: the root tasks of pipeline projects still open, not archived. */
export async function openDealsOwnedBy(
  tx: PrivilegedDb,
  orgId: string,
  userId: string,
): Promise<LeaverDeal[]> {
  const rows = extractRows<{ id: string; key: string; number: number; title: string }>(
    await tx.execute(drizzleSql`
      SELECT t.id::text AS id, p.key, t.number, t.title
      FROM ${projectsRel("deals")} d
      JOIN ${projectsRel("tasks")} t ON t.id = d.task_id AND t.org_id = d.org_id
      JOIN ${projectsRel("projects")} p ON p.id = t.project_id AND p.org_id = t.org_id
      WHERE d.org_id = ${orgId}::uuid AND d.outcome = 'open'
        AND t.assignee_id = ${userId}::uuid AND t.archived_at IS NULL AND p.archived_at IS NULL
      ORDER BY p.key, t.number
      FOR UPDATE OF t`),
  )
  return rows.map((r) => ({
    id: r.id,
    key: formatTaskKey(r.key, Number(r.number)),
    title: r.title,
  }))
}

/** Give a leaver's open deals to `toUserId` (null: no owner), announcing each. */
export async function handOverOpenDeals(
  tx: PrivilegedDb,
  args: { orgId: string; actorId: string; fromUserId: string; toUserId: string | null },
): Promise<LeaverDeal[]> {
  const deals = await openDealsOwnedBy(tx, args.orgId, args.fromUserId)
  if (deals.length === 0) return deals
  await tx.execute(drizzleSql`
    UPDATE ${projectsRel("tasks")} SET assignee_id = ${args.toUserId}::uuid, updated_at = now()
    WHERE org_id = ${args.orgId}::uuid
      AND id = ANY(${`{${deals.map((d) => d.id).join(",")}}`}::uuid[])`)
  for (const d of deals) {
    await tx.queueEvent({
      app: "projects",
      entity: "task",
      action: "updated",
      entityId: d.id,
      data: {
        id: d.id,
        changedFields: ["assigneeId"],
        assigneeId: args.toUserId,
        previousAssigneeId: args.fromUserId,
      },
      actorId: args.actorId,
      actorType: "user",
      orgId: args.orgId,
    })
  }
  return deals
}
