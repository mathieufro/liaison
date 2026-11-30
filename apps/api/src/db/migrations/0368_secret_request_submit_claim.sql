-- SPDX-License-Identifier: FSL-1.1-ALv2
-- expand-only
-- A secret card's submit (POST /api/secret-requests/:id/submit) holds the card from its check to
-- its settle: `submit_claimed_until`, set and cleared by the submit on the privileged pool. While
-- it is in the future, a second submit and a cancel are refused and the expiry sweep skips the
-- card; a claim left by a process that died lapses by itself. Nullable, no default: the previous
-- release never reads or writes it.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE kernel.secret_requests ADD COLUMN IF NOT EXISTS submit_claimed_until timestamptz;
