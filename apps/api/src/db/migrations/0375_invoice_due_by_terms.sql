-- SPDX-License-Identifier: FSL-1.1-ALv2
-- Unpaid invoices issued with no due date get the date their payment terms give.
--
-- Invoices made by some flows (milestones, advances, retainers, planned vs done, rows added to a
-- month-end run) were issued with no due date before the invoicing app gave every invoice one
-- (bundled-apps/invoicing/src/payment-terms.ts). Nothing counted them overdue: no Home row, no
-- reminder. This applies the app's own rule to them: the days its schedule billed under
-- (`external_refs.due_days`), else the customer's terms (`counterparty_identities.
-- payment_terms_days`), else the issuer profile's (`default_payment_terms_days`), else 30, counted
-- from the issue date.
--
-- Only an issued invoice still owed (unpaid or partly paid; not paid, refunded, voided or
-- cancelled), with no due date, that was not imported from another system. Then:
--   1. an invoice with no legal original yet (its first render has not succeeded) takes the date
--      as its `due_at`: the app lets a person set it there, and the render carries it;
--   2. an invoice whose legal original is fixed keeps `due_at` empty: the app locks every date the
--      legal original carries (documents-update.ts, LEGAL_ORIGINAL_LOCKED_FIELDS). It gets the date
--      as `external_refs.payment_due_by` instead, which the overdue scan and the document reads use
--      when there is no due date. The issued document itself does not change.
-- A no-op where invoicing is absent. Re-runnable: a second pass changes nothing.
-- reviewed-dynamic: one guarded UPDATE of owed invoices with no due date, run only where the tables exist
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'app_invoicing' AND table_name = 'documents' AND column_name = 'legal_original_id'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'app_invoicing' AND table_name = 'issuer_profiles'
      AND column_name = 'default_payment_terms_days'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'app_invoicing' AND table_name = 'counterparty_identities'
      AND column_name = 'payment_terms_days'
  ) THEN
    UPDATE app_invoicing.documents d
       SET due_at = CASE WHEN t.locked THEN d.due_at ELSE t.due_on END,
           external_refs = CASE WHEN t.locked
             THEN COALESCE(d.external_refs, '{}'::jsonb)
                  || jsonb_build_object('payment_due_by', to_char(t.due_on, 'YYYY-MM-DD'))
             ELSE d.external_refs END
      FROM (
        SELECT d2.id, d2.org_id, (d2.legal_original_id IS NOT NULL) AS locked,
               (d2.issued_at::date + COALESCE(
                  CASE WHEN btrim(d2.external_refs ->> 'due_days') ~ '^[0-9]{1,3}$'
                       THEN btrim(d2.external_refs ->> 'due_days')::int END,
                  CASE WHEN ci.payment_terms_days BETWEEN 0 AND 999 THEN ci.payment_terms_days END,
                  CASE WHEN ip.default_payment_terms_days BETWEEN 0 AND 999
                       THEN ip.default_payment_terms_days END,
                  30)) AS due_on
          FROM app_invoicing.documents d2
          LEFT JOIN app_invoicing.issuer_profiles ip
            ON ip.id = d2.issuer_profile_id AND ip.org_id = d2.org_id
          LEFT JOIN app_invoicing.counterparty_identities ci
            ON ci.contact_id = d2.counterparty_contact_id AND ci.org_id = d2.org_id
         WHERE d2.type = 'invoice'
           AND d2.due_at IS NULL
           AND d2.issued_at IS NOT NULL
           AND d2.number IS NOT NULL
           AND d2.status NOT IN ('draft', 'pending_approval', 'paid', 'refunded', 'voided', 'cancelled')
           AND COALESCE(d2.payment_status, 'unpaid') IN ('unpaid', 'partial')
           AND NOT (COALESCE(d2.external_refs, '{}'::jsonb) ? 'import_source')
      ) t
     WHERE d.id = t.id AND d.org_id = t.org_id
       AND (NOT t.locked
            OR (d.external_refs ->> 'payment_due_by') IS DISTINCT FROM to_char(t.due_on, 'YYYY-MM-DD'));
  END IF;
END $$;
