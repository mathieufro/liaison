-- SPDX-License-Identifier: FSL-1.1-ALv2
-- expand-only
-- A call guest's join link (kind 'join', target kernel/call) may ask that the guest be emailed
-- the call's summary and transcript once the call is finalised (calls/guest-mail.ts), an
-- option the inviter ticks, off by default. `after_call_mail_requested_at` is when it was
-- ticked (null: not asked); `after_call_mailed_at` is set once, by the one sender that claims
-- the mail, so a finaliser retry, the minute sweep and the documents backfill never send a
-- second one.
--
-- Two nullable columns with no default (no rewrite) the previous release never names:
-- every statement re-runnable.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE kernel.client_actions ADD COLUMN IF NOT EXISTS after_call_mail_requested_at timestamptz;
--> statement-breakpoint
ALTER TABLE kernel.client_actions ADD COLUMN IF NOT EXISTS after_call_mailed_at timestamptz;
