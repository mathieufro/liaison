-- SPDX-License-Identifier: FSL-1.1-ALv2
-- A waiting approval staged after a narrow read (rule 15: a restricted record, or a shared
-- resource only some people see) carries what the turn read in its payload, and names its
-- sources in `metadata.taintSources`. Its deciders are narrowed at staging to the approvers who
-- read every source (`notify_user_ids`) and re-checked on live lists and sharing when they decide
-- (approvals/decider.ts). Reading the row followed neither: the table's select policy still let
-- an approvals admin (and a ticket or mail reader, for a shared-surface draft) read it whatever
-- the record's list or the resource's sharing said. A record's list and a resource's sharing have
-- no admin bypass, so neither does the card that carries their content.
--
-- A restrictive read policy narrows such a row to its requester, and to its owner or a notified
-- decider who reads every source NOW: on each restricted record's list (`restricted_readers`,
-- an unknown record admits nobody) and able to read each resource under their own row security
-- (`can_read_resource`). Every other row reads as before (the CASE guard: no source is cast or
-- looked up unless the row names one).
--
-- expand-only: two new functions and one new restrictive policy; every statement re-runnable.

-- Is the request's person on this restricted record's list (or is the record open)? A scope that
-- is not a restricted record's, or a record that cannot be found, admits nobody.
CREATE OR REPLACE FUNCTION kernel.restricted_scope_readable(p_org uuid, p_scope text)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_user text := NULLIF((SELECT rls_ctx.user_id()), '');
  readers uuid[];
BEGIN
  IF v_user IS NULL OR p_scope IS NULL THEN
    RETURN false;
  END IF;
  readers := kernel.restricted_readers(p_org, p_scope);
  RETURN readers IS NULL OR v_user::uuid OPERATOR(pg_catalog.=) ANY (readers);
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION kernel.restricted_scope_readable(uuid, text) FROM PUBLIC;
--> statement-breakpoint
-- reviewed-dynamic: a privilege grant on the function above, no dynamic SQL
GRANT EXECUTE ON FUNCTION kernel.restricted_scope_readable(uuid, text) TO liaison_rls;
--> statement-breakpoint
-- Does the request's person read every source an approval row names (`metadata.taintSources`:
-- `restricted` scopes, `resources` as `<type>:<uuid>`)? SECURITY INVOKER on purpose: a resource
-- is judged by the caller's own row security on its table, as `can_read_resource` does. A
-- malformed resource admits nobody.
CREATE OR REPLACE FUNCTION kernel.approval_taint_sources_readable(p_org uuid, p_sources jsonb)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = kernel, pg_temp AS $fn$
  SELECT NOT EXISTS (
      SELECT 1
        FROM pg_catalog.jsonb_array_elements_text(
               CASE WHEN pg_catalog.jsonb_typeof(p_sources -> 'restricted') = 'array'
                    THEN p_sources -> 'restricted' ELSE '[]'::jsonb END) AS r(scope)
       WHERE NOT kernel.restricted_scope_readable(p_org, r.scope)
    )
    AND NOT EXISTS (
      SELECT 1
        FROM pg_catalog.jsonb_array_elements_text(
               CASE WHEN pg_catalog.jsonb_typeof(p_sources -> 'resources') = 'array'
                    THEN p_sources -> 'resources' ELSE '[]'::jsonb END) AS s(resource)
       WHERE NOT CASE
               WHEN s.resource ~ '^[a-z_.]+:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                 THEN kernel.can_read_resource(
                        pg_catalog.left(s.resource, pg_catalog.length(s.resource) - 37),
                        pg_catalog.right(s.resource, 36)::uuid)
               ELSE false
             END
    )
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION kernel.approval_taint_sources_readable(uuid, jsonb) FROM PUBLIC;
--> statement-breakpoint
-- reviewed-dynamic: a privilege grant on the function above, no dynamic SQL
GRANT EXECUTE ON FUNCTION kernel.approval_taint_sources_readable(uuid, jsonb) TO liaison_rls;
--> statement-breakpoint
-- reviewed-dynamic: creates the policy once, so the file stays re-runnable; no dynamic SQL
-- expand-safe: a restrictive read policy only; the previous release reads approval rows the same way, minus rows staged after a narrow read for people who do not read their sources, which it never shows them as theirs to decide
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
                  WHERE schemaname = 'kernel' AND tablename = 'approval_requests'
                    AND policyname = 'approval_requests_taint_sources') THEN
    CREATE POLICY approval_requests_taint_sources ON kernel.approval_requests
      AS RESTRICTIVE FOR SELECT TO liaison_rls
      USING (
        CASE
          WHEN jsonb_typeof(metadata -> 'taintSources') = 'object' THEN
            requested_by = NULLIF((SELECT rls_ctx.user_id()), '')::uuid
            OR (
              (
                resource_owner_id = NULLIF((SELECT rls_ctx.user_id()), '')::uuid
                OR NULLIF((SELECT rls_ctx.user_id()), '')::uuid = ANY (notify_user_ids)
              )
              AND kernel.approval_taint_sources_readable(org_id, metadata -> 'taintSources')
            )
          ELSE true
        END
      );
  END IF;
END
$do$;
