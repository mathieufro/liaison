-- SPDX-License-Identifier: FSL-1.1-ALv2
-- A client action may now be a `join`: a link that lets a person outside the org into one call
-- (kernel target `kernel/call`). Unlike sign, accept and approve it is no one-shot decision: it
-- stays usable until the call ends or the link is withdrawn, and it is never decided.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- expand-safe: replaced at once by the wider check below in the same transaction; every row passes both
ALTER TABLE kernel.client_actions DROP CONSTRAINT IF EXISTS client_actions_kind_check;
--> statement-breakpoint
-- expand-safe: a superset of the previous check; the previous release writes only sign, accept and approve
ALTER TABLE kernel.client_actions ADD CONSTRAINT client_actions_kind_check
  CHECK (kind IN ('sign', 'accept', 'approve', 'join'));
