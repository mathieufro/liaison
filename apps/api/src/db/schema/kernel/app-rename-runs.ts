// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The append-only record of app-id rename runs (migration 0385,
// modules/apps/app-rename-ledger.ts). Instance-wide (no org column). Privileged
// pool only (RLS forced, no policy); no runtime role may delete a row.

import { index, jsonb, text, timestamp, uuid } from "drizzle-orm/pg-core"
import { kernel } from "./organizations"

/** One step a run still performs outside Postgres (queues, search, caches). */
export interface AppRenamePostStep {
  step: string
  outcome: "pending" | "done" | "failed"
  detail?: string
}

export const appRenameRuns = kernel.table(
  "app_rename_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The registry entry's `from`, whichever way the run went. */
    fromName: text("from_name").notNull(),
    /** The registry entry's `to`, whichever way the run went. */
    toName: text("to_name").notNull(),
    direction: text("direction", { enum: ["forward", "reverse"] }).notNull(),
    /** The release that ran it (`LIAISON_VERSION`). */
    release: text("release").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    /** Set when the last post step is done. */
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /** Fixed at insert. */
    status: text("status", { enum: ["applied", "failed", "refused"] }).notNull(),
    stats: jsonb("stats").$type<Record<string, unknown>>().notNull().default({}),
    postSteps: jsonb("post_steps").$type<AppRenamePostStep[]>().notNull().default([]),
    reason: text("reason"),
  },
  (table) => [
    index("app_rename_runs_pair_idx").on(table.fromName, table.toName, table.startedAt.desc()),
  ],
)

export type AppRenameRunRow = typeof appRenameRuns.$inferSelect
