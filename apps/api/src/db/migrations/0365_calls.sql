-- SPDX-License-Identifier: FSL-1.1-ALv2
-- expand-only
-- Calls in chat threads (modules/calls): the call itself, who joined it, who was rung, the audio
-- chunks its transcript is built from, its summary, and the media server's webhook deliveries.
-- Plus `push_tokens.kind`, so a phone can register a VoIP token beside its alert token, and
-- `push_tokens.paired_token_id`, the alert row a VoIP row belongs to.
--
-- Who reads what:
--   - kernel.calls and kernel.call_participants: every member of the call's thread (the thread
--     card shows who was in the call, when and for how long).
--   - kernel.call_rings: every member of the call's thread (ring state is not content).
--   - kernel.call_summaries and kernel.call_chunks: CALL MEMBERS only, i.e. users with a
--     call_participants row that has `joined_at` who are still members of the thread. A thread
--     member who never joined reads the call row but none of its content. kernel.is_call_member()
--     is SECURITY DEFINER so the content policies read call_participants without going through
--     its own policy.
--   - kernel.call_webhook_events: privileged pool only (the webhook arrives before any org or
--     user is known).
-- Request sessions only read (liaison_rls has SELECT): every write goes through the calls
-- service on the privileged pool, since most writers (webhook, ring expiry, transcription
-- worker, finaliser) run with no user.
--
-- push_tokens.kind: 'alert' (every row today, and the default) or 'voip'. The new unique index
-- (user_id, platform, kind, token) is added beside the old (user_id, platform, token) one, which
-- the previous release's upsert names as its conflict target; a later contract migration drops
-- the old index once no release upserts on it.
--
-- New tables and an additive column: the previous release never reads the tables, and every
-- push_tokens row it writes takes the default kind. Re-runnable.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kernel.calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES kernel.organizations(id) ON DELETE CASCADE,
  thread_id uuid NOT NULL REFERENCES kernel.threads(id) ON DELETE CASCADE,
  room text NOT NULL,
  started_by uuid REFERENCES kernel.users(id) ON DELETE SET NULL,
  started_at timestamptz,
  scheduled_at timestamptz,
  calendar_event_ref text,
  ended_at timestamptz,
  status text NOT NULL DEFAULT 'ringing' CHECK (
    status IN ('scheduled', 'ringing', 'active', 'ended', 'missed', 'declined', 'failed')
  ),
  transcription boolean NOT NULL DEFAULT false,
  transcription_off_at timestamptz,
  document_id uuid,
  -- Set once the finaliser wrote the call's transcript, summary and card (or found nothing to write).
  finalised_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
-- One live call per thread: a second start conflicts here and returns the live one.
CREATE UNIQUE INDEX IF NOT EXISTS calls_one_live_per_thread ON kernel.calls (thread_id)
  WHERE status IN ('ringing', 'active');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS calls_org_thread_idx ON kernel.calls (org_id, thread_id, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS calls_started_by_idx ON kernel.calls (started_by);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kernel.call_participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES kernel.organizations(id) ON DELETE CASCADE,
  call_id uuid NOT NULL REFERENCES kernel.calls(id) ON DELETE CASCADE,
  user_id uuid REFERENCES kernel.users(id) ON DELETE CASCADE,
  client_action_id uuid REFERENCES kernel.client_actions(id) ON DELETE CASCADE,
  identity text NOT NULL,
  device_id text,
  joined_at timestamptz,
  left_at timestamptz,
  final_seq integer,
  CONSTRAINT call_participants_one_party CHECK (num_nonnulls(user_id, client_action_id) = 1),
  CONSTRAINT call_participants_identity_key UNIQUE (call_id, identity)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS call_participants_user_idx ON kernel.call_participants (user_id, call_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS call_participants_client_action_idx
  ON kernel.call_participants (client_action_id) WHERE client_action_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kernel.call_summaries (
  call_id uuid PRIMARY KEY REFERENCES kernel.calls(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES kernel.organizations(id) ON DELETE CASCADE,
  summary jsonb,
  followups jsonb,
  -- The transcript's lines (speaker identity, offset, text), read by call members through
  -- GET /api/calls/:id/transcript and the agent's call_get; speaker names resolve at read.
  transcript jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kernel.call_rings (
  call_id uuid NOT NULL REFERENCES kernel.calls(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES kernel.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES kernel.users(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'ringing' CHECK (
    state IN ('ringing', 'answered', 'declined', 'cancelled', 'expired')
  ),
  answered_device text,
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (call_id, user_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS call_rings_user_ringing_idx ON kernel.call_rings (user_id)
  WHERE state = 'ringing';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kernel.call_chunks (
  org_id uuid NOT NULL REFERENCES kernel.organizations(id) ON DELETE CASCADE,
  call_id uuid NOT NULL REFERENCES kernel.calls(id) ON DELETE CASCADE,
  participant_key text NOT NULL,
  seq integer NOT NULL CHECK (seq >= 0),
  captured_at_ms bigint NOT NULL,
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  object_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  text text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (call_id, participant_key, seq)
);
--> statement-breakpoint
-- The minute sweep re-enqueues pending chunks older than two minutes.
CREATE INDEX IF NOT EXISTS call_chunks_pending_idx ON kernel.call_chunks (created_at)
  WHERE status = 'pending';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kernel.call_webhook_events (
  event_id text PRIMARY KEY,
  org_id uuid REFERENCES kernel.organizations(id) ON DELETE CASCADE,
  received_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS call_webhook_events_received_idx ON kernel.call_webhook_events (received_at);
--> statement-breakpoint
ALTER TABLE kernel.calls ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE kernel.calls FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE kernel.call_participants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE kernel.call_participants FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE kernel.call_summaries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE kernel.call_summaries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE kernel.call_rings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE kernel.call_rings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE kernel.call_chunks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE kernel.call_chunks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE kernel.call_webhook_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE kernel.call_webhook_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON kernel.calls, kernel.call_participants, kernel.call_summaries, kernel.call_rings,
  kernel.call_chunks, kernel.call_webhook_events FROM liaison_rls, PUBLIC;
--> statement-breakpoint
GRANT SELECT ON kernel.calls, kernel.call_participants, kernel.call_summaries, kernel.call_rings,
  kernel.call_chunks TO liaison_rls;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON kernel.calls, kernel.call_participants,
  kernel.call_summaries, kernel.call_rings, kernel.call_chunks, kernel.call_webhook_events
  TO liaison_admin, liaison_app;
--> statement-breakpoint
-- is_call_member() runs as liaison_definer: it reads who joined, and whether they are still in
-- the thread, without the policies of those tables.
GRANT SELECT (call_id, user_id, joined_at) ON kernel.call_participants TO liaison_definer;
--> statement-breakpoint
GRANT SELECT (id, org_id, thread_id) ON kernel.calls TO liaison_definer;
--> statement-breakpoint
GRANT SELECT ON kernel.thread_participants TO liaison_definer;
--> statement-breakpoint
-- A login that is no superuser may hand a function only to a role holding
-- CREATE on its schema, so liaison_definer holds it for the length of the hand-over.
GRANT CREATE ON SCHEMA kernel TO liaison_definer;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION kernel.is_call_member(p_call_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT EXISTS (
    SELECT 1
      FROM kernel.call_participants p
      JOIN kernel.calls c ON c.id = p.call_id
      JOIN kernel.thread_participants tp ON tp.thread_id = c.thread_id AND tp.user_id = p.user_id
     WHERE p.call_id = p_call_id
       AND p.user_id = p_user_id
       AND p.joined_at IS NOT NULL
  )
$fn$;
--> statement-breakpoint
ALTER FUNCTION kernel.is_call_member(uuid, uuid) OWNER TO liaison_definer;
--> statement-breakpoint
-- expand-safe: taken back from a role that held it for the hand-over above and uses it for nothing else
REVOKE CREATE ON SCHEMA kernel FROM liaison_definer;
--> statement-breakpoint
REVOKE ALL ON FUNCTION kernel.is_call_member(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
-- reviewed-dynamic: a GRANT EXECUTE, no dynamic SQL
GRANT EXECUTE ON FUNCTION kernel.is_call_member(uuid, uuid)
  TO liaison_rls, liaison_app, liaison_admin, liaison_definer;
--> statement-breakpoint
CREATE POLICY calls_select ON kernel.calls FOR SELECT TO liaison_rls
  USING (
    org_id = (SELECT rls_ctx.org_id())::uuid
    AND kernel.is_thread_participant(thread_id, (SELECT rls_ctx.user_id())::uuid)
  );
--> statement-breakpoint
CREATE POLICY call_participants_select ON kernel.call_participants FOR SELECT TO liaison_rls
  USING (
    org_id = (SELECT rls_ctx.org_id())::uuid
    AND EXISTS (SELECT 1 FROM kernel.calls c WHERE c.id = call_id)
  );
--> statement-breakpoint
CREATE POLICY call_rings_select ON kernel.call_rings FOR SELECT TO liaison_rls
  USING (
    org_id = (SELECT rls_ctx.org_id())::uuid
    AND EXISTS (SELECT 1 FROM kernel.calls c WHERE c.id = call_id)
  );
--> statement-breakpoint
CREATE POLICY call_summaries_select ON kernel.call_summaries FOR SELECT TO liaison_rls
  USING (
    org_id = (SELECT rls_ctx.org_id())::uuid
    AND kernel.is_call_member(call_id, (SELECT rls_ctx.user_id())::uuid)
  );
--> statement-breakpoint
CREATE POLICY call_chunks_select ON kernel.call_chunks FOR SELECT TO liaison_rls
  USING (
    org_id = (SELECT rls_ctx.org_id())::uuid
    AND kernel.is_call_member(call_id, (SELECT rls_ctx.user_id())::uuid)
  );
--> statement-breakpoint
-- expand-safe: a new column with a default the CHECK accepts; the previous release writes no kind, so every row it writes is 'alert'
ALTER TABLE kernel.push_tokens
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'alert' CHECK (kind IN ('alert', 'voip'));
--> statement-breakpoint
-- A VoIP row names the alert row of the same phone (D34): forgetting the phone (sign-out, the
-- device deleted, its token claimed by another user) deletes its alert row, and the cascade takes
-- the VoIP row with it, so a signed-out phone never rings. The previous release writes no VoIP rows.
-- expand-safe: a new nullable column; the previous release never writes it
ALTER TABLE kernel.push_tokens
  ADD COLUMN IF NOT EXISTS paired_token_id uuid REFERENCES kernel.push_tokens(id) ON DELETE CASCADE;
--> statement-breakpoint
-- index-build: kernel.push_tokens 5000 10ms
CREATE INDEX IF NOT EXISTS push_tokens_paired_token_idx ON kernel.push_tokens (paired_token_id)
  WHERE paired_token_id IS NOT NULL;
--> statement-breakpoint
-- One row per device token per kind (alert, voip): the conflict target of the registration
-- upsert once it names a kind. The table holds one row per registered phone.
-- index-build: kernel.push_tokens 5000 10ms
CREATE UNIQUE INDEX IF NOT EXISTS push_tokens_user_platform_kind_token_idx
  ON kernel.push_tokens (user_id, platform, kind, token);
