-- SPDX-License-Identifier: FSL-1.1-ALv2
-- Our own sent mail by its Message-ID, per org, whatever mailbox sent it: what a
-- delivery report is matched against (its In-Reply-To and References) when the
-- send check reads whether a staged draft's recipient bounced. Without it each
-- report scanned every outbound message of the org, once per draft, and Home's
-- approval feed of a person with a few mail drafts ran past its time bound.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- index-build: app_mail.messages 1000000 1304
CREATE INDEX IF NOT EXISTS messages_org_outbound_external_message_id_idx
  ON app_mail.messages (org_id, external_message_id)
  WHERE direction = 'outbound';
