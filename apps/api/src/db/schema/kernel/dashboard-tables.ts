// SPDX-License-Identifier: FSL-1.1-ALv2
import { sql } from "drizzle-orm"
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import type { DashboardOrgAccess } from "./dashboards"
import { kernel, organizations } from "./organizations"
import { users } from "./users"

/**
 * A dashboard table (migration 0298): typed columns people and agents write rows into. Its rows
 * live in kernel.app_documents (app `dashboards`, collection `t_<id hex>`), whose restrictive
 * policies follow this row's sharing. Shared as dashboards are: its owner, `orgAccess` and
 * kernel.resource_grants rows of type `kernel.dashboard_table`.
 */
/** A table sync rule as stored (modules/dashboards/tables/sync-rules.ts reads and checks it). */
export interface StoredSyncRule {
  id: string
  /** Off = frozen: the ledger stays as it is and nothing is applied. */
  enabled: boolean
  when: { column: string; in: string[] }
  qty: { column: string; minus?: string }
  target: {
    /** This table's link column naming the item. */
    link: string
    /** When `link` is a link to another table's rows: that table's link column naming the item. */
    through?: string
    /** `<app>:<tool>`, a tool declaring `syncTarget`. */
    tool: string
    /** The target's location id, when the app has several. */
    location?: string
  }
  /** Who saved it last: the rule acts within what they may do (re-checked on every edit). */
  authorId?: string
  /** When it was last turned on (rows already in state then are its baseline). */
  enabledAt?: string
  /** Set when a column change made the rule's meaning unsure: nothing applies until the owner saves
   *  it again (choosing how the ledger follows). */
  suspended?: { reason: string; at: string }
}

/** Who made the change a sync ledger row entry's state comes from (tables/sync-ledger.ts). */
export interface StoredSyncActor {
  kind: "person" | "agent" | "routine" | "mcp" | "system" | "undo"
  userId: string | null
  agentId: string | null
  changeId: string | null
}

export const dashboardTables = kernel.table(
  "dashboard_tables",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    columns: jsonb("columns").$type<Record<string, unknown>[]>().notNull().default([]),
    /** Dropped columns (their labels for history); a dropped key is never reused. */
    droppedColumns: jsonb("dropped_columns")
      .$type<Record<string, unknown>[]>()
      .notNull()
      .default([]),
    /** A project's tasks as the rows (migration 0305, tables/backing.ts); null = a plain table. */
    backing: jsonb("backing").$type<Record<string, unknown> | null>(),
    /** Table sync rules (migration 0383, tables/sync-rules.ts); empty = none. */
    syncRules: jsonb("sync_rules").$type<StoredSyncRule[]>().notNull().default([]),
    agentWritesNeedApproval: boolean("agent_writes_need_approval").notNull().default(false),
    orgAccess: text("org_access").$type<DashboardOrgAccess>().notNull().default("none"),
    aclUserIds: jsonb("acl_user_ids").$type<string[]>().notNull().default([]),
    aclRoleIds: jsonb("acl_role_ids").$type<string[]>().notNull().default([]),
    ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "set null" }),
    version: integer("version").notNull().default(1),
    /** Moves with every row write, in its transaction: cached block reads key on it. */
    rowsGeneration: bigint("rows_generation", { mode: "number" }).notNull().default(0),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "dashboard_tables_org_access_check",
      sql`${table.orgAccess} IN ('none', 'viewer', 'editor')`,
    ),
    uniqueIndex("dashboard_tables_org_name_uidx").on(table.orgId, sql`lower(${table.name})`),
    index("dashboard_tables_owner_user_fk_idx")
      .on(table.ownerUserId)
      .where(sql`${table.ownerUserId} IS NOT NULL`),
    index("dashboard_tables_created_by_fk_idx")
      .on(table.createdBy)
      .where(sql`${table.createdBy} IS NOT NULL`),
    index("dashboard_tables_updated_by_fk_idx")
      .on(table.updatedBy)
      .where(sql`${table.updatedBy} IS NOT NULL`),
  ],
)

export type DashboardTableRow = typeof dashboardTables.$inferSelect

export type DashboardTableChangeOp = "create" | "update" | "delete" | "undo"

/**
 * One row write of a dashboard table (migration 0298): the cells before and after (the changed
 * cells only, for an update), who made it and when. No foreign key to the table: the history
 * outlives a deleted table for retention and export, and no RLS reader sees it then.
 */
export const dashboardTableChanges = kernel.table(
  "dashboard_table_changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    tableId: uuid("table_id").notNull(),
    rowId: text("row_id").notNull(),
    op: text("op").$type<DashboardTableChangeOp>().notNull(),
    before: jsonb("before").$type<Record<string, unknown> | null>(),
    after: jsonb("after").$type<Record<string, unknown> | null>(),
    rowVersion: integer("row_version"),
    undoes: uuid("undoes"),
    actorType: text("actor_type").$type<"user" | "agent" | "system">().notNull(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    agentId: uuid("agent_id"),
    routineId: uuid("routine_id"),
    approvalId: uuid("approval_id"),
    actorLabel: text("actor_label"),
    /** Where the write came from (execute-tool ToolOrigin; null = a person's own REST write). */
    origin: text("origin"),
    /** Shared by every change of one write call (migration 0383): a bulk change is one set. */
    changeSet: uuid("change_set"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("dashboard_table_changes_row_idx").on(
      table.orgId,
      table.tableId,
      table.rowId,
      table.at.desc(),
    ),
    index("dashboard_table_changes_table_idx").on(table.orgId, table.tableId, table.at.desc()),
    index("dashboard_table_changes_actor_fk_idx")
      .on(table.actorId)
      .where(sql`${table.actorId} IS NOT NULL`),
    index("dashboard_table_changes_at_idx").on(table.at),
    index("dashboard_table_changes_set_idx")
      .on(table.orgId, table.changeSet)
      .where(sql`${table.changeSet} IS NOT NULL`),
  ],
)

export type DashboardTableChangeRow = typeof dashboardTableChanges.$inferSelect

export const SYNC_LEDGER_STATES = [
  "applied",
  "pending",
  "in_flight",
  "waiting_scope",
  "waiting_approval",
  "waiting_confirmation",
  "refused",
  "error",
  "unknown",
  "suspended",
  "baseline",
  "blocked",
] as const
export type SyncLedgerState = (typeof SYNC_LEDGER_STATES)[number]

/**
 * What a table sync rule applied (migration 0383, tables/sync-ledger.ts): one row per (org, rule,
 * table row, target item). `itemRef` '' is the table row's own entry: what the row asks for now
 * (written by the sync consumer), the actor of its last change and the job's lease. Every other
 * entry is one target item, with what was applied to it and its own state and attempts.
 */
export const dashboardTableSyncLedger = kernel.table(
  "dashboard_table_sync_ledger",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    tableId: uuid("table_id")
      .notNull()
      .references(() => dashboardTables.id, { onDelete: "cascade" }),
    ruleId: text("rule_id").notNull(),
    rowId: text("row_id").notNull(),
    itemRef: text("item_ref").notNull().default(""),
    /** The link this entry wants (row entry) or was resolved from (item entry). */
    linkKey: text("link_key"),
    /** Row entry only: the link a baseline's amounts stand on until its item is resolved. */
    appliedLink: text("applied_link"),
    /** Row entry of a rule whose link goes through another table: the linked row the link was
     *  resolved through (its id). The same linked row now naming another item is not a move. */
    throughKey: text("through_key"),
    appliedQty: integer("applied_qty").notNull().default(0),
    appliedDefects: integer("applied_defects").notNull().default(0),
    desiredQty: integer("desired_qty").notNull().default(0),
    desiredDefects: integer("desired_defects").notNull().default(0),
    version: integer("version").notNull().default(0),
    sendSeq: integer("send_seq").notNull().default(0),
    state: text("state").$type<SyncLedgerState>().notNull().default("pending"),
    note: text("note"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    /** The run holding the lease (a fencing token): only it releases or renews the lease. */
    leaseToken: uuid("lease_token"),
    persistedRequest: jsonb("persisted_request").$type<Record<string, unknown> | null>(),
    approvalId: uuid("approval_id"),
    approvalVersion: integer("approval_version"),
    actor: jsonb("actor").$type<StoredSyncActor | null>(),
    changeId: uuid("change_id"),
    changeSet: uuid("change_set"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("dashboard_table_sync_ledger_key_idx").on(
      table.orgId,
      table.ruleId,
      table.rowId,
      table.itemRef,
    ),
    index("dashboard_table_sync_ledger_table_idx").on(table.orgId, table.tableId, table.rowId),
    index("dashboard_table_sync_ledger_due_idx")
      .on(table.nextAttemptAt)
      .where(sql`${table.itemRef} = '' AND ${table.nextAttemptAt} IS NOT NULL`),
    index("dashboard_table_sync_ledger_approval_idx")
      .on(table.approvalId)
      .where(sql`${table.approvalId} IS NOT NULL`),
    check(
      "dashboard_table_sync_ledger_state_check",
      sql`${table.state} IN ('applied', 'pending', 'in_flight', 'waiting_scope', 'waiting_approval', 'waiting_confirmation', 'refused', 'error', 'unknown', 'suspended', 'baseline', 'blocked')`,
    ),
  ],
)

export type DashboardTableSyncLedgerRow = typeof dashboardTableSyncLedger.$inferSelect
