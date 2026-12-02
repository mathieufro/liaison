// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A PERSON WHO LEAVES TAKES NO DEAL WITH THEM. Deactivating a deal owner hands their open deals to
// the person who takes over their accounts (`accountsTo`), or leaves them with no owner when
// nobody is named, in the deactivation's own transaction (kernel-bulk.ts). Won and lost deals keep
// their owner: they are history. Each moved deal announces `projects:task updated` with its new
// assignee, so boards and Home follow. Their open tasks follow the same answer (handOverOpenTasks).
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
  await reassign(tx, args, deals)
  return deals
}

// A leaver's OPEN TASKS follow the same answer as their deals: the tasks assigned to them whose
// status is not finished (a task with no status counts as open), outside archived tasks and
// projects. Deals are left to the deal hand-over above (an open deal moves there; a won or lost
// one is history and keeps its owner), so no deal's task is counted here.

/** The open tasks assigned to a person, deals aside. */
export async function openTasksAssignedTo(
  tx: PrivilegedDb,
  orgId: string,
  userId: string,
): Promise<LeaverDeal[]> {
  const rows = extractRows<{ id: string; key: string; number: number; title: string }>(
    await tx.execute(drizzleSql`
      SELECT t.id::text AS id, p.key, t.number, t.title
      FROM ${projectsRel("tasks")} t
      JOIN ${projectsRel("projects")} p ON p.id = t.project_id AND p.org_id = t.org_id
      LEFT JOIN ${projectsRel("project_statuses")} s ON s.id = t.status_id
      WHERE t.org_id = ${orgId}::uuid AND t.assignee_id = ${userId}::uuid
        AND t.archived_at IS NULL AND p.archived_at IS NULL AND s.terminal IS NOT TRUE
        AND NOT EXISTS (
          SELECT 1 FROM ${projectsRel("deals")} d WHERE d.task_id = t.id AND d.org_id = t.org_id)
      ORDER BY p.key, t.number
      FOR UPDATE OF t`),
  )
  return rows.map((r) => ({
    id: r.id,
    key: formatTaskKey(r.key, Number(r.number)),
    title: r.title,
  }))
}

/** Give a leaver's open tasks to `toUserId` (null: unassigned), announcing each. */
export async function handOverOpenTasks(
  tx: PrivilegedDb,
  args: { orgId: string; actorId: string; fromUserId: string; toUserId: string | null },
): Promise<LeaverDeal[]> {
  const tasks = await openTasksAssignedTo(tx, args.orgId, args.fromUserId)
  if (tasks.length === 0) return tasks
  await reassign(tx, args, tasks)
  return tasks
}

/** Set the tasks' assignee to `toUserId` and announce each change, so boards and Home follow. */
async function reassign(
  tx: PrivilegedDb,
  args: { orgId: string; actorId: string; fromUserId: string; toUserId: string | null },
  rows: LeaverDeal[],
): Promise<void> {
  await tx.execute(drizzleSql`
    UPDATE ${projectsRel("tasks")} SET assignee_id = ${args.toUserId}::uuid, updated_at = now()
    WHERE org_id = ${args.orgId}::uuid
      AND id = ANY(${`{${rows.map((d) => d.id).join(",")}}`}::uuid[])`)
  for (const d of rows) {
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
}
