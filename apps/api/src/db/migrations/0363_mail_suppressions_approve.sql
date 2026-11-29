-- SPDX-License-Identifier: FSL-1.1-ALv2
-- Lifting an opt-out (mail:suppression_remove) is decided by its own scope now,
-- mail:suppressions:approve, instead of mail:approve, so mail:approve can be given to a mail role
-- without the right to lift a person's refusal. Whoever decides lifts today keeps deciding them:
-- every role and direct grant holding mail:approve gets mail:suppressions:approve beside it. A
-- grant of mail, mail:*, mail:suppressions, mail:suppressions:* or * already covers it. Only adds:
-- no grant is removed, and the previous release reads the same tables and columns unchanged.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- Run as liaison_admin (BYPASSRLS): the grant tables force row security, so a migration login that
-- is no superuser would read no row and change nothing.
SET LOCAL ROLE liaison_admin;
--> statement-breakpoint
WITH added AS (
  INSERT INTO kernel.role_scope_grants (id, role_id, scope)
  SELECT gen_random_uuid(), g.role_id, 'mail:suppressions:approve'
    FROM kernel.role_scope_grants g
   WHERE g.scope = 'mail:approve'
     AND NOT EXISTS (
       SELECT 1 FROM kernel.role_scope_grants h
        WHERE h.role_id = g.role_id
          AND h.scope IN ('mail:suppressions:approve', 'mail:suppressions:*', 'mail:suppressions',
                          'mail:*', 'mail', '*'))
  ON CONFLICT (role_id, scope) DO NOTHING
  RETURNING role_id
)
UPDATE kernel.users u
   SET permission_version = u.permission_version + 1
 WHERE u.id IN (SELECT ur.user_id FROM kernel.user_roles ur JOIN added a ON a.role_id = ur.role_id);
--> statement-breakpoint
WITH added AS (
  INSERT INTO kernel.user_scope_grants (id, user_id, org_id, scope)
  SELECT gen_random_uuid(), g.user_id, g.org_id, 'mail:suppressions:approve'
    FROM kernel.user_scope_grants g
   WHERE g.scope = 'mail:approve'
     AND NOT EXISTS (
       SELECT 1 FROM kernel.user_scope_grants h
        WHERE h.user_id = g.user_id AND h.org_id = g.org_id
          AND h.scope IN ('mail:suppressions:approve', 'mail:suppressions:*', 'mail:suppressions',
                          'mail:*', 'mail', '*'))
  ON CONFLICT (user_id, org_id, scope) DO NOTHING
  RETURNING user_id
)
UPDATE kernel.users u
   SET permission_version = u.permission_version + 1
 WHERE u.id IN (SELECT user_id FROM added);
--> statement-breakpoint
RESET ROLE;
