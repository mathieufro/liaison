// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The idempotency keys of writes a person's app may send again (migration 0374,
// lib/client-request-key.ts): one row per org, subject, concrete request path and
// key, holding the first request's body hash and permission hash and, once it
// answered, its status and a minimal replay (ids and a state word, never the
// answer). Privileged pool only (RLS forced, no policy).

import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core"
import { kernel, organizations } from "./organizations"
import { users } from "./users"

export const clientRequestKeys = kernel.table(
  "client_request_keys",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The signed-in person; null for a signing link. Their rows go with them. */
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    /** `user:<id>`, `device:<id>` (a restricted device session) or `link:<token hash>`. */
    subject: text("subject").notNull(),
    /** The concrete request, `<METHOD> <path>`. */
    route: text("route").notNull(),
    clientKey: uuid("client_key").notNull(),
    requestHash: text("request_hash").notNull(),
    /** The caller's scopes and grants at the first request; a replay needs the same. */
    permissionHash: text("permission_hash"),
    /** Null while the first request runs. */
    status: integer("status"),
    /** Ids and a state word of the first answer (lib/client-request-key.ts minimalReplay). */
    replay: jsonb("replay"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: "client_request_keys_pkey",
      columns: [t.orgId, t.subject, t.route, t.clientKey],
    }),
    index("client_request_keys_created_idx").on(t.createdAt),
    index("client_request_keys_user_idx").on(t.userId),
    check(
      "client_request_keys_subject_ck",
      sql`(${t.userId} IS NOT NULL AND ${t.subject} IN ('user:' || ${t.userId}::text, 'device:' || ${t.userId}::text)) OR (${t.userId} IS NULL AND ${t.subject} LIKE 'link:%')`,
    ),
  ],
)
