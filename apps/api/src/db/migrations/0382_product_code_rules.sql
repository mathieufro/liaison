-- SPDX-License-Identifier: FSL-1.1-ALv2
-- Product-code rules in the kernel: how a raw SKU reads as a short product code (strip prefixes,
-- strip suffixes, aliases) and the codes' display ranks, one row per org. Until now a shipping
-- app kept them in its own config; one kernel copy lets every app and dashboard resolve a SKU to
-- the same code (`kernel:product_codes_resolve`). The shipping app copies its stored rules here
-- itself, as an app upgrade step, so no data moves in this migration.
--
--  - kernel.product_code_rules: at most one row per org; no row = empty rules (a SKU is only
--    trimmed). Alias and rank keys are stored upper-cased by the writer.
--  - Visible and writable only inside the caller's org (FORCE RLS), like product_attributes.
--
-- expand-only: one new table; every statement re-runnable.

CREATE TABLE IF NOT EXISTS kernel.product_code_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES kernel.organizations(id) ON DELETE CASCADE,
  strip_prefixes jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(strip_prefixes) = 'array'),
  strip_suffixes jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(strip_suffixes) = 'array'),
  aliases jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(aliases) = 'object'),
  ranks jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(ranks) = 'object'),
  updated_by uuid REFERENCES kernel.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS product_code_rules_org_idx
  ON kernel.product_code_rules (org_id);
--> statement-breakpoint

ALTER TABLE kernel.product_code_rules ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE kernel.product_code_rules FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON kernel.product_code_rules TO liaison_rls, liaison_app;
--> statement-breakpoint

DROP POLICY IF EXISTS product_code_rules_select ON kernel.product_code_rules;
--> statement-breakpoint
CREATE POLICY product_code_rules_select ON kernel.product_code_rules FOR SELECT TO liaison_rls
  USING (org_id = (SELECT rls_ctx.org_id())::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS product_code_rules_insert ON kernel.product_code_rules;
--> statement-breakpoint
CREATE POLICY product_code_rules_insert ON kernel.product_code_rules FOR INSERT TO liaison_rls
  WITH CHECK (org_id = (SELECT rls_ctx.org_id())::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS product_code_rules_update ON kernel.product_code_rules;
--> statement-breakpoint
CREATE POLICY product_code_rules_update ON kernel.product_code_rules FOR UPDATE TO liaison_rls
  USING (org_id = (SELECT rls_ctx.org_id())::uuid)
  WITH CHECK (org_id = (SELECT rls_ctx.org_id())::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS product_code_rules_delete ON kernel.product_code_rules;
--> statement-breakpoint
CREATE POLICY product_code_rules_delete ON kernel.product_code_rules FOR DELETE TO liaison_rls
  USING (org_id = (SELECT rls_ctx.org_id())::uuid);
