-- SPDX-License-Identifier: FSL-1.1-ALv2
-- S18: a phone's push delivery ends with the sign-in it was registered under.
--
-- A push row and its receipt credential named the user and the device, never
-- the sign-in, so ending one sign-in (a sign-out with no device id, or a reuse
-- revocation of the whole refresh family) could not find the phone it was on:
-- the phone, now signed out, kept receiving the person's notifications. Each
-- row now records the session family (sessions.family_id, the refresh chain of
-- one sign-in) of the bearer that registered it, and so does the credential;
-- ending that family deletes the rows and revokes the credentials. Null on rows
-- from before this migration (re-registration on the next launch fills it) and
-- for a bearer with no session.
--
-- `app` says which app holds the token: the wrapped Capacitor app (every row
-- that exists today, the default) or the native apps, which take data-only FCM
-- messages. An FCM token does not say which app it belongs to.
--
-- Additive only: the previous release writes neither column and reads neither,
-- and both have a default (null, 'capacitor') that is what it means.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE kernel.push_tokens ADD COLUMN IF NOT EXISTS session_family_id uuid;
--> statement-breakpoint
-- expand-safe: the previous release inserts no `app`, so every row it writes takes the 'capacitor' default, which the check accepts.
ALTER TABLE kernel.push_tokens
  ADD COLUMN IF NOT EXISTS app text NOT NULL DEFAULT 'capacitor'
  CONSTRAINT push_tokens_app_check CHECK (app IN ('capacitor', 'native'));
--> statement-breakpoint
ALTER TABLE kernel.notification_device_credentials ADD COLUMN IF NOT EXISTS session_family_id uuid;
--> statement-breakpoint
-- Ending a sign-in revokes its receipt credentials by user and family, inside
-- the transaction that holds its session rows' locks (push/end-user-push.ts):
-- without an index that UPDATE scanned the table, which only grows (revoked
-- rows are kept). Live rows only.
-- index-build: kernel.notification_device_credentials 100000 63
CREATE INDEX IF NOT EXISTS notification_device_credentials_user_family_live_idx
  ON kernel.notification_device_credentials (user_id, session_family_id)
  WHERE revoked_at IS NULL;
