-- SPDX-License-Identifier: FSL-1.1-ALv2
-- expand-only
-- A yearly company day off whose date moves with Easter (Good Friday, Easter Monday, Ascension,
-- Whit Monday) is one row: `recurs_rule` names the rule, and the day is computed per year
-- (packages/shared time/days-off.ts). `starts_on` = `ends_on` is its first occurrence, from
-- which it counts. A nullable column with no default (no rewrite) the previous release never
-- names: every statement re-runnable.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- expand-safe: the check bounds only the new column, which the previous release never writes (null passes)
ALTER TABLE app_projects.days_off ADD COLUMN IF NOT EXISTS recurs_rule text
  CONSTRAINT days_off_rule_check CHECK (
    recurs_rule IS NULL
    OR (recurs_rule IN ('good_friday', 'easter_monday', 'ascension', 'whit_monday')
        AND recurs_yearly AND starts_on = ends_on)
  );
