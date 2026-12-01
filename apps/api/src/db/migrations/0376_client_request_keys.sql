-- SPDX-License-Identifier: FSL-1.1-ALv2
-- expand-only
-- kernel.client_request_keys: a write a person's app can send again after a lost answer
-- carries an `Idempotency-Key` (a uuid the app keeps for the retry; lib/client-request-key.ts).
-- The first request claims the key through this table's primary key (org, subject, concrete
-- request path, key), runs, and keeps its status and a minimal replay: ids and a state word,
-- never the answer (it can hold a secret or personal data). The same key again answers that
-- replay when the caller's permissions are unchanged; a claim whose run died is taken over
-- after twice the request timeout. `subject` is `user:<id>`, `device:<id>` or `link:<token
-- hash>`; `user_id` is the signed-in person (null for a signing link) and goes with them.
-- Kept 7 days (the hourly client-request-key-retention job). Privileged pool only (RLS
-- forced, no policy).
--
-- A new table, every statement re-runnable: the previous release never reads it.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kernel.client_request_keys (
  org_id uuid NOT NULL REFERENCES kernel.organizations(id) ON DELETE CASCADE,
  user_id uuid REFERENCES kernel.users(id) ON DELETE CASCADE,
  subject text NOT NULL,
  route text NOT NULL,
  client_key uuid NOT NULL,
  request_hash text NOT NULL,
  permission_hash text,
  status integer,
  replay jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT client_request_keys_pkey PRIMARY KEY (org_id, subject, route, client_key),
  CONSTRAINT client_request_keys_subject_ck CHECK (
    (user_id IS NOT NULL AND subject IN ('user:' || user_id::text, 'device:' || user_id::text))
    OR (user_id IS NULL AND subject LIKE 'link:%')
  )
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS client_request_keys_created_idx ON kernel.client_request_keys (created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS client_request_keys_user_idx ON kernel.client_request_keys (user_id);
--> statement-breakpoint
ALTER TABLE kernel.client_request_keys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE kernel.client_request_keys FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON kernel.client_request_keys FROM liaison_rls;
