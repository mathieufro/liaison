-- SPDX-License-Identifier: FSL-1.1-ALv2
-- expand-only
-- kernel.away_ranges.handovers: what was given to the next in line while the range ran (a
-- ticket or a task that moved from the person, or a ticket of a client they manage, to the
-- colleague standing in for them), so ending the range hands it back. A list of
-- {app, entityType, entityId, standInId, at, returnedAt}: ids and times only, never content.
-- NULL is an empty list.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- expand-safe: a nullable column, no default; the previous release never reads or writes it
ALTER TABLE kernel.away_ranges ADD COLUMN IF NOT EXISTS handovers jsonb;
