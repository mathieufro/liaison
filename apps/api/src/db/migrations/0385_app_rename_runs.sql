-- SPDX-License-Identifier: FSL-1.1-ALv2
-- expand-only
-- kernel.app_rename_runs: the append-only record of app-id rename runs
-- (modules/apps/app-rename-ledger.ts). One row per forward or reverse run that
-- applied, failed or was refused, with what it changed and the steps it still
-- runs outside Postgres. `from_name` / `to_name` are always the registry
-- entry's ids; `direction` says which way the run went. A row's status is fixed
-- at insert; only `post_steps` and `finished_at` change afterwards.
--
-- Instance-wide (no org column), privileged pool only: RLS forced with no
-- policy, nothing for the request roles, and no runtime role may DELETE or
-- TRUNCATE (rows are never removed).
--
-- New table, every statement re-runnable: the previous release never reads it.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kernel.app_rename_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_name text NOT NULL,
  to_name text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('forward', 'reverse')),
  release text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL CHECK (status IN ('applied', 'failed', 'refused')),
  stats jsonb NOT NULL DEFAULT '{}'::jsonb,
  post_steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  reason text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS app_rename_runs_pair_idx
  ON kernel.app_rename_runs (from_name, to_name, started_at DESC);
--> statement-breakpoint
ALTER TABLE kernel.app_rename_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE kernel.app_rename_runs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON kernel.app_rename_runs FROM liaison_rls;
--> statement-breakpoint
-- reviewed-dynamic: privilege changes for roles that exist on this instance only, no dynamic SQL
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'liaison_request') THEN
    REVOKE ALL ON kernel.app_rename_runs FROM liaison_request;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'liaison_admin') THEN
    REVOKE DELETE, TRUNCATE ON kernel.app_rename_runs FROM liaison_admin;
    GRANT SELECT, INSERT, UPDATE ON kernel.app_rename_runs TO liaison_admin;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'liaison_app') THEN
    REVOKE DELETE, TRUNCATE ON kernel.app_rename_runs FROM liaison_app;
    GRANT SELECT, INSERT, UPDATE ON kernel.app_rename_runs TO liaison_app;
  END IF;
END
$do$;
