-- SPDX-License-Identifier: FSL-1.1-ALv2
-- expand-only
-- Table sync rules (modules/dashboards/tables/sync-*.ts): a table declares rules that turn a row's
-- state into calls to an app tool declaring a `syncTarget` contract (receiving stock when a row
-- reaches "arrived"), and a ledger records what each rule applied per row and per target item.
--
--  - dashboard_tables.sync_rules: the table's rules (a JSON list; empty = none). Only the table's
--    owner changes it (service), so no new policy: the table's own update policy already holds.
--  - dashboard_table_changes.origin / change_set: where a row write came from (a person's own
--    call, an agent, an MCP client, a job) and the id shared by every change of one write call.
--    A rule decides who it acts for from them, and a write moving many rows at once waits for the
--    owner's confirmation. Null on older rows (read as a person's own write of a set of one).
--  - kernel.dashboard_table_sync_ledger: one row per (org, rule, table row, target item). The row
--    with item_ref '' holds what the table row asks for now; the others what was applied to each
--    item. Readable with the table (like dashboard_table_changes); written only by the kernel's
--    sync consumer and job (privileged), never by a person's session.
--
-- New nullable columns, a constant default and one new table: every statement re-runnable.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- expand-safe: a constant default (no rewrite); the previous release never reads or writes it
ALTER TABLE kernel.dashboard_tables
  ADD COLUMN IF NOT EXISTS sync_rules jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint
-- expand-safe: a nullable column, no default; the previous release never reads or writes it
ALTER TABLE kernel.dashboard_table_changes ADD COLUMN IF NOT EXISTS origin text;
--> statement-breakpoint
-- expand-safe: a nullable column, no default; the previous release never reads or writes it
ALTER TABLE kernel.dashboard_table_changes ADD COLUMN IF NOT EXISTS change_set uuid;
--> statement-breakpoint
-- index-build: kernel.dashboard_table_changes 100000 200ms
CREATE INDEX IF NOT EXISTS dashboard_table_changes_set_idx
  ON kernel.dashboard_table_changes (org_id, change_set) WHERE change_set IS NOT NULL;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS kernel.dashboard_table_sync_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES kernel.organizations(id) ON DELETE CASCADE,
  table_id uuid NOT NULL REFERENCES kernel.dashboard_tables(id) ON DELETE CASCADE,
  rule_id text NOT NULL,
  row_id text NOT NULL,
  item_ref text NOT NULL DEFAULT '',
  link_key text,
  applied_link text,
  through_key text,
  applied_qty integer NOT NULL DEFAULT 0,
  applied_defects integer NOT NULL DEFAULT 0,
  desired_qty integer NOT NULL DEFAULT 0,
  desired_defects integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 0,
  send_seq integer NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN (
    'applied', 'pending', 'in_flight', 'waiting_scope', 'waiting_approval', 'waiting_confirmation',
    'refused', 'error', 'unknown', 'suspended', 'baseline', 'blocked')),
  note text,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  lease_until timestamptz,
  lease_token uuid,
  persisted_request jsonb,
  approval_id uuid,
  approval_version integer,
  actor jsonb,
  change_id uuid,
  change_set uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS dashboard_table_sync_ledger_key_idx
  ON kernel.dashboard_table_sync_ledger (org_id, rule_id, row_id, item_ref);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS dashboard_table_sync_ledger_table_idx
  ON kernel.dashboard_table_sync_ledger (org_id, table_id, row_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS dashboard_table_sync_ledger_due_idx
  ON kernel.dashboard_table_sync_ledger (next_attempt_at)
  WHERE item_ref = '' AND next_attempt_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS dashboard_table_sync_ledger_approval_idx
  ON kernel.dashboard_table_sync_ledger (approval_id) WHERE approval_id IS NOT NULL;
--> statement-breakpoint

ALTER TABLE kernel.dashboard_table_sync_ledger ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE kernel.dashboard_table_sync_ledger FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON kernel.dashboard_table_sync_ledger TO liaison_rls;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON kernel.dashboard_table_sync_ledger TO liaison_app;
--> statement-breakpoint

-- Read with the table, like its change history: a reader of the table reads its sync state.
DROP POLICY IF EXISTS dashboard_table_sync_ledger_select ON kernel.dashboard_table_sync_ledger;
--> statement-breakpoint
CREATE POLICY dashboard_table_sync_ledger_select ON kernel.dashboard_table_sync_ledger
  FOR SELECT TO liaison_rls
  USING (
    org_id = NULLIF((SELECT rls_ctx.org_id()), '')::uuid
    AND table_id IN (SELECT t.id FROM kernel.dashboard_tables t)
  );
