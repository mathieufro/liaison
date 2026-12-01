-- SPDX-License-Identifier: FSL-1.1-ALv2
-- expand-only
-- A session command's client id (POST /api/me/node-sessions/:id/commands, `clientCommandId`): an
-- app that lost the answer to a send asks again with the same id, and the server, holding the
-- session's row lock, finds the first command by it and stores nothing twice (409 duplicate). No
-- index: the lookup is scoped to one session through node_session_commands_seq_key (session_id,
-- seq). Nullable, no default: the previous release never reads or writes it.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE kernel.node_session_commands ADD COLUMN IF NOT EXISTS client_command_key uuid;
