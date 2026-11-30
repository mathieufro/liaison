-- SPDX-License-Identifier: FSL-1.1-ALv2
-- A system user: a per-org row that stands in for no person, kept only because a NOT NULL foreign
-- key needs an author. Two kinds exist: the erasure's "Deleted user" sentinel (email
-- `deleted-user-sentinel-<id>`, modules/erasure/erase-user.ts) and the calls document creator
-- "Liaison" (email `calls-system-<id>`, modules/calls/finalise.ts).
--
-- Both used to be plain deactivated members, so the admin members list, kernel__users_list and the
-- share-target picker listed them, and an admin could reactivate one into a seat. Every list,
-- count and picker of people filters user_type = 'member', so marking them 'system' takes them out
-- of all of those at once; reactivation and role assignment refuse a non-member in code, and the
-- database refuses a role on one too (user_roles_member_only, which refused external rows since
-- 0316, now refuses every row that is not a member).
--
-- Their rows stay readable (users_members_only lets members read system rows), so a message or a
-- document they author still names "Deleted user" / "Liaison".
--
-- An erased PERSON's own tombstone (email `deleted-user-<its id>`) stays a member: it was a person.
-- Re-runnable: a second run matches no row.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- expand-safe: replaced at once by the wider check below in the same transaction; every row passes both
ALTER TABLE kernel.users DROP CONSTRAINT IF EXISTS users_type_check;
--> statement-breakpoint
-- expand-safe: a superset of the previous check; the previous release writes only member and external
ALTER TABLE kernel.users ADD CONSTRAINT users_type_check
  CHECK (user_type IN ('member', 'external', 'system'));
--> statement-breakpoint
-- expand-safe: 0316's predicate plus system rows, which the previous release read as member rows; it reads the same rows
ALTER POLICY users_members_only ON kernel.users
  USING (user_type IN ('member', 'system') OR kernel.has_scope('kernel:portal:admin'))
  WITH CHECK (user_type IN ('member', 'system') OR kernel.has_scope('kernel:portal:admin'));
--> statement-breakpoint
-- The kind of an existing row never changes (users_type_immutable), so the backfill below runs with
-- the trigger off, inside this one transaction: no other session ever sees it off.
-- expand-safe: switched back on two statements below, in the same transaction
ALTER TABLE kernel.users DISABLE TRIGGER users_type_immutable;
--> statement-breakpoint
UPDATE kernel.users
  SET user_type = 'system', updated_at = now()
  WHERE user_type = 'member'
    AND status = 'deactivated'
    AND (email = 'deleted-user-sentinel-' || id::text OR email = 'calls-system-' || id::text);
--> statement-breakpoint
ALTER TABLE kernel.users ENABLE TRIGGER users_type_immutable;
--> statement-breakpoint
-- A login that is no superuser may hand a function only to a role holding
-- CREATE on its schema, so liaison_definer holds it for the length of the hand-over.
GRANT CREATE ON SCHEMA kernel TO liaison_definer;
--> statement-breakpoint
-- expand-safe: the previous release gives roles to people only, never to the two placeholder authors this file marks system, so every role it writes still passes
-- 0316's trigger function, widened from "not external" to "a member": a system user holds no
-- role either. Every role row the previous release writes names a member, which this passes.
CREATE OR REPLACE FUNCTION kernel.user_roles_member_only() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  kind text;
BEGIN
  SELECT u.user_type INTO kind FROM kernel.users u WHERE u.id = NEW.user_id;
  IF kind = 'external' THEN
    RAISE EXCEPTION 'an external user holds no role';
  ELSIF kind <> 'member' THEN
    RAISE EXCEPTION 'a system user holds no role';
  END IF;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint
ALTER FUNCTION kernel.user_roles_member_only() OWNER TO liaison_definer;
--> statement-breakpoint
-- expand-safe: taken back from a role that held it for the hand-over above and uses it for nothing else
REVOKE CREATE ON SCHEMA kernel FROM liaison_definer;
--> statement-breakpoint
REVOKE ALL ON FUNCTION kernel.user_roles_member_only() FROM PUBLIC;
