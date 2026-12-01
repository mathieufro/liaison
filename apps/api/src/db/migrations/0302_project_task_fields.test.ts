// SPDX-License-Identifier: FSL-1.1-ALv2
//
// 0302 adds per-project task fields, `tasks.status_entered_at` and the append-only
// `task_transitions`. Runs the migration file itself against tasks shaped like the ones it meets
// on a live database (no transition yet):
//   - a task whose audit trail moved it into its current status, then edited it there: its time
//     in status starts at the move, not at the later edit;
//   - a task with no status event: it entered its status when it was created;
//   - each gets exactly one `system` transition into its status, and a second run adds none;
//   - the table is FORCE RLS, readable exactly when the task is, and no scope holder (`*`
//     included) can change or remove a transition;
//   - the backfill is one pass (no per-task scan of the audit events): checked on its plan below,
//     and run once at 10 000 tasks with 100 000 audit events.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { sql as drizzleSql, eq } from "drizzle-orm"
import { createProject } from "~/apps/projects/service/create-project"
import { createTask } from "~/apps/projects/service/tasks"
import { extractRows } from "~/db"
import { __privileged_db__ as db } from "~/db/connection"
import { withSystemDb } from "~/db/privileged"
import { type UserContext, withRlsContext } from "~/db/rls"
import { tasks } from "~/db/schema/app_projects"
import { auditLog } from "~/db/schema/kernel"
import { seedAuditEntry, seedOrgRow, seedUserRow } from "~/seed/factories/org/rows"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

const MIGRATION = join(import.meta.dir, "0302_project_task_fields.sql")
const SCOPES = [
  "projects:projects:read",
  "projects:projects:write",
  "projects:tasks:read",
  "projects:tasks:write",
]

function migrationStatements(): string[] {
  return readFileSync(MIGRATION, "utf8")
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => s.replace(/--.*$/gm, "").trim() !== "")
}

async function runMigration(): Promise<void> {
  const statements = migrationStatements()
  await withSystemDb("0302-test-run", async (tx) => {
    for (const statement of statements) await tx.execute(drizzleSql.raw(statement))
  })
}

type PlanNode = {
  "Node Type": string
  "Relation Name"?: string
  "Parent Relationship"?: string
  Plans?: PlanNode[]
}

function planNodes(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(planNodes)]
}

let orgId: string
let actor: UserContext
let projectId: string
let statusA: string
let statusB: string

beforeAll(async () => {
  await acquireTestLock()
  orgId = await seedOrgRow({ name: "0302 Org", slug: `m0302-${Date.now()}-${Math.random()}` })
  const ownerId = await seedUserRow({
    orgId,
    email: `m0302-${Date.now()}@test.com`,
    name: "Owner",
    status: "active",
    passwordHash: "hash",
    authVersion: 1,
    permissionVersion: 1,
  })
  actor = {
    actorType: "user",
    userId: ownerId,
    orgId,
    scopes: SCOPES,
    dimensionGrants: { "*": ["*"] },
  }
  const project = await withRlsContext(actor, (tx) =>
    createProject({ tx, orgId, actor, input: { name: `m0302-${Date.now()}` } }),
  )
  projectId = project.id
  statusA = project.statuses[0]!.id
  statusB = project.statuses[1]!.id
})

afterAll(async () => {
  await releaseTestLock()
})

/** A task as a database before 0302 holds it: in status B, with no transition. */
async function legacyTask(title: string, createdAt: string): Promise<string> {
  const task = await withRlsContext(actor, (tx) =>
    createTask({ tx, orgId, actor, input: { projectId, statusId: statusA, title } }),
  )
  await withSystemDb("0302-test-legacy", async (tx) => {
    await tx.execute(
      drizzleSql`DELETE FROM app_projects.task_transitions WHERE task_id = ${task.id}::uuid`,
    )
    await tx.execute(drizzleSql`
      UPDATE app_projects.tasks
      SET status_id = ${statusB}::uuid, created_at = ${createdAt}::timestamptz,
          status_entered_at = now()
      WHERE id = ${task.id}::uuid
    `)
  })
  return task.id
}

async function audit(taskId: string, action: string, statusId: string, at: string): Promise<void> {
  await seedAuditEntry({
    orgId,
    timestamp: new Date(at),
    actorType: "user",
    app: "projects",
    entityType: "task",
    entityId: taskId,
    action,
    changes: { statusId, changedFields: ["statusId"] },
  })
}

async function state(taskId: string) {
  const [task] = extractRows<{ status_entered_at: Date }>(
    await db.execute(
      drizzleSql`SELECT status_entered_at FROM app_projects.tasks WHERE id = ${taskId}::uuid`,
    ),
  )
  const transitions = extractRows<{
    from_status_id: string | null
    to_status_id: string
    actor_type: string
    at: Date
  }>(
    await db.execute(drizzleSql`
      SELECT from_status_id, to_status_id, actor_type, "at"
      FROM app_projects.task_transitions WHERE task_id = ${taskId}::uuid
    `),
  )
  return { enteredAt: new Date(task!.status_entered_at).toISOString(), transitions }
}

describe("0302 project task fields", () => {
  it("backfills the time in status from the audit trail, else creation, and seeds one transition each", async () => {
    const moved = await legacyTask("moved", "2026-01-01T00:00:00Z")
    await audit(moved, "task.created", statusA, "2026-01-01T00:00:00Z")
    await audit(moved, "task.moved", statusB, "2026-02-01T00:00:00Z")
    await audit(moved, "task.updated", statusB, "2026-03-01T00:00:00Z")
    const quiet = await legacyTask("quiet", "2026-01-05T00:00:00Z")

    await runMigration()

    const m = await state(moved)
    expect(m.enteredAt).toBe("2026-02-01T00:00:00.000Z")
    expect(m.transitions).toHaveLength(1)
    expect(m.transitions[0]).toMatchObject({
      from_status_id: null,
      to_status_id: statusB,
      actor_type: "system",
    })
    expect(new Date(m.transitions[0]!.at).toISOString()).toBe("2026-02-01T00:00:00.000Z")
    const q = await state(quiet)
    expect(q.enteredAt).toBe("2026-01-05T00:00:00.000Z")
    expect(q.transitions).toHaveLength(1)

    // A second run changes nothing.
    await runMigration()
    expect((await state(moved)).transitions).toHaveLength(1)
    expect((await state(moved)).enteredAt).toBe("2026-02-01T00:00:00.000Z")
  })

  it("the backfill finds when each of 10 000 tasks with 100 000 audit events entered its status", async () => {
    const template = await legacyTask("bulk-template", "2026-01-01T00:00:00Z")
    const TASKS = 10_000
    const PER_TASK = 10
    await withSystemDb("0302-test-bulk", async (tx) => {
      // Tasks shaped like the legacy one (no transition), each with ten audit events: A then B
      // alternating, the last one B (its current status), at hourly steps.
      const [tpl] = await tx.select().from(tasks).where(eq(tasks.id, template))
      const copies = Array.from({ length: TASKS }, (_, i) => ({
        orgId: tpl!.orgId,
        projectId: tpl!.projectId,
        statusId: tpl!.statusId,
        number: 1_000_001 + i,
        title: "bulk",
        threadId: tpl!.threadId,
        createdBy: tpl!.createdBy,
        createdAt: tpl!.createdAt,
      }))
      const bulkIds: string[] = []
      for (let i = 0; i < copies.length; i += 1000) {
        const out = await tx
          .insert(tasks)
          .values(copies.slice(i, i + 1000))
          .returning({ id: tasks.id })
        for (const r of out) bulkIds.push(r.id)
      }
      const events = bulkIds.flatMap((taskId) =>
        Array.from({ length: PER_TASK }, (_, k) => ({
          orgId,
          timestamp: new Date(Date.parse("2026-01-01T00:00:00Z") + k * 3_600_000),
          actorType: "user" as const,
          app: "projects",
          entityType: "task",
          entityId: taskId,
          action: "task.updated",
          changes: { statusId: k % 2 === 1 ? statusB : statusA },
        })),
      )
      for (let i = 0; i < events.length; i += 4000) {
        await tx.insert(auditLog).values(events.slice(i, i + 4000))
      }
    })
    const started = performance.now()
    await runMigration()
    const ms = Math.round(performance.now() - started)
    console.log(`0302 backfill: ${TASKS} tasks, ${TASKS * PER_TASK} audit events: ${ms} ms`)
    const [sample] = extractRows<{ status_entered_at: Date; n: number }>(
      await db.execute(drizzleSql`
        SELECT t.status_entered_at,
               (SELECT COUNT(*)::int FROM app_projects.task_transitions x WHERE x.task_id = t.id) AS n
        FROM app_projects.tasks t WHERE t.project_id = ${projectId}::uuid AND t.title = 'bulk' LIMIT 1
      `),
    )
    // The last event (k = 9, status B) is the first after the last A (k = 8).
    expect(new Date(sample!.status_entered_at).toISOString()).toBe("2026-01-01T09:00:00.000Z")
    expect(sample!.n).toBe(1)
  }, 180_000)

  // "One pass" is a property of the plan, so the plan is what is checked: the quadratic form was
  // a correlated subquery that scanned the audit events once per task (a SubPlan under the
  // UPDATE). A wall-clock bound measured the shared test database and the runner's load instead
  // (this file took 30 to 60 s on passing CI runs and 92 s for the backfill alone on a busy one).
  it("the backfill plan reads the audit events once, with no per-task subquery", async () => {
    const backfill = migrationStatements().find((s) => s.includes("WITH pending AS"))
    expect(backfill).toBeDefined()
    const [row] = extractRows<{ "QUERY PLAN": [{ Plan: PlanNode }] }>(
      await withSystemDb("0302-test-plan", (tx) =>
        tx.execute(drizzleSql.raw(`EXPLAIN (FORMAT JSON) ${backfill}`)),
      ),
    )
    const nodes = planNodes(row!["QUERY PLAN"][0].Plan)
    expect(nodes.filter((n) => n["Relation Name"] === "audit_log")).toHaveLength(1)
    expect(nodes.filter((n) => n["Parent Relationship"] === "SubPlan")).toEqual([])
  })

  it("task_transitions is FORCE RLS, follows the task, and a task writer cannot change or remove a row", async () => {
    const [rls] = extractRows<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      await db.execute(drizzleSql`
        SELECT c.relrowsecurity, c.relforcerowsecurity FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'app_projects' AND c.relname = 'task_transitions'
      `),
    )
    expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true })
    const task = await withRlsContext(actor, (tx) =>
      createTask({ tx, orgId, actor, input: { projectId, statusId: statusA, title: "rls" } }),
    )
    // Registration's scope-only policies pass on `*`, `projects` and `projects:*`; the
    // migration's restrictive ones hold for those holders too.
    for (const scopes of [SCOPES, ["*"], ["projects:*"], ["projects"]]) {
      const touched = await withRlsContext({ ...actor, scopes }, async (tx) => {
        const updated = extractRows(
          await tx.execute(drizzleSql`
            UPDATE app_projects.task_transitions SET to_status_id = ${statusB}::uuid
            WHERE task_id = ${task.id}::uuid RETURNING id
          `),
        )
        const deleted = extractRows(
          await tx.execute(drizzleSql`
            DELETE FROM app_projects.task_transitions WHERE task_id = ${task.id}::uuid RETURNING id
          `),
        )
        return updated.length + deleted.length
      })
      expect({ scopes, touched }).toEqual({ scopes, touched: 0 })
    }
    const visible = (scopes: string[]) =>
      withRlsContext(
        { ...actor, scopes },
        async (tx) =>
          extractRows(
            await tx.execute(drizzleSql`
            SELECT id FROM app_projects.task_transitions WHERE task_id = ${task.id}::uuid
          `),
          ).length,
      )
    expect(await visible(SCOPES)).toBe(1)
    expect(await visible(["kernel:threads:read"])).toBe(0)
  })
})
