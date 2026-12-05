// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Import coverage registry (S13, A33): every org-scoped table is either written
 * by an import kind (its manifest `tables`), exempt with a class and a reason, or
 * planned for a kind not built yet (`planned`: only the mail archive, whose owner
 * model is still open).
 * `coverage-guard.test.ts` fails on any table that is none of these.
 */

/** `deferred`: business data entered by hand that no import kind covers yet (an owner's call). */
export type CoverageClass = "config" | "deferred" | "derived" | "sync" | "system"

export type CoverageEntry =
  | { exempt: CoverageClass; reason: string }
  | { planned: "P3b"; kind: string }

export const IMPORT_COVERAGE: Readonly<Record<string, CoverageEntry>> = {
  "app_agreements.agreement_drafts": {
    exempt: "deferred",
    reason: "agreement drafts are written in the app; an import of past agreements is its own tool",
  },
  "app_agreements.agreement_shares": {
    exempt: "system",
    reason: "who can see an agreement: set by its one access writer, never imported",
  },
  "app_agreements.agreement_template_meta": {
    exempt: "config",
    reason: "agreement templates, saved in the app as versions",
  },
  "app_agreements.agreement_template_versions": {
    exempt: "config",
    reason: "agreement template versions (immutable), saved in the app",
  },
  "app_agreements.agreement_versions": {
    exempt: "derived",
    reason: "frozen versions of an agreement (immutable 10 years), made by prepare, never imported",
  },
  "app_agreements.agreements": {
    exempt: "deferred",
    reason:
      "agreements are drafted in the app; signed past agreements come through the app's own import tool",
  },
  "app_agreements.agreements_settings": {
    exempt: "config",
    reason: "agreements configuration",
  },
  "app_agreements.copy_mails": {
    exempt: "system",
    reason: "the seal's queue of signers' copies by mail, written by the seal, never imported",
  },
  "app_agreements.evidence_packages": {
    exempt: "derived",
    reason: "sealed evidence of a signature (immutable 10 years), never imported",
  },
  "app_agreements.signature_events": {
    exempt: "derived",
    reason: "signature records written by a signer's decision (immutable 10 years), never imported",
  },
  "app_ads.audience_erasure_log": {
    exempt: "system",
    reason: "ads runtime state and configuration",
  },
  "app_ads.dealer_profiles": {
    exempt: "config",
    reason:
      "ads configuration: dealer profiles are set up in the app per dealer (no import kind yet)",
  },
  "app_ads.experiments": { exempt: "system", reason: "ads runtime state and configuration" },
  "app_ads.manual_spend": {
    exempt: "deferred",
    reason: "no import kind yet; hand-entered data",
  },
  "app_ads.metric_formulas": { exempt: "system", reason: "ads runtime state and configuration" },
  "app_ads.pause_ledger": { exempt: "system", reason: "ads runtime state and configuration" },
  "app_api_connector.adapter_versions": {
    exempt: "config",
    reason: "credentials and configuration",
  },
  "app_api_connector.adapters": { exempt: "config", reason: "credentials and configuration" },
  "app_boxtal.app_config": { exempt: "sync", reason: "shipping sync and preparation state" },
  "app_boxtal.attention_rule": { exempt: "sync", reason: "shipping sync and preparation state" },
  "app_boxtal.claim": { exempt: "sync", reason: "shipping sync and preparation state" },
  "app_boxtal.prep_draft_cache": { exempt: "sync", reason: "shipping sync and preparation state" },
  "app_boxtal.prep_meta": { exempt: "sync", reason: "shipping sync and preparation state" },
  "app_boxtal.prep_order_state": { exempt: "sync", reason: "shipping sync and preparation state" },
  "app_boxtal.prep_quote": { exempt: "sync", reason: "shipping sync and preparation state" },
  "app_boxtal.prep_state": { exempt: "sync", reason: "shipping sync and preparation state" },
  "app_boxtal.shipment": { exempt: "sync", reason: "shipping sync and preparation state" },
  "app_boxtal.short_code_sync": {
    exempt: "sync",
    reason: "product short codes not yet synced to the products",
  },
  "app_boxtal.subscription": { exempt: "sync", reason: "shipping sync and preparation state" },
  "app_boxtal.variant_sku": {
    exempt: "derived",
    reason: "cache of each variant's SKU read from the store",
  },
  "app_boxtal.webhook_delivery": { exempt: "sync", reason: "shipping sync and preparation state" },
  "app_calendar.sync_log": { exempt: "system", reason: "calendar sync log" },
  "app_google_drive.imports": {
    exempt: "sync",
    reason:
      "the record of Drive files imported into Liaison files (the files themselves are kernel files)",
  },
  "app_invoicing.activity_reports": {
    exempt: "derived",
    reason:
      "the activity report of an invoice, made from its reconciliation and handed over with the document on issue; follows its document, never imported",
  },
  "app_invoicing.advance_deductions": {
    exempt: "derived",
    reason:
      "an advance invoice's deduction from a final invoice, written when the final invoice is made; follows its documents, never imported",
  },
  "app_invoicing.bills_other_statements": {
    exempt: "derived",
    reason:
      "a person's statement of what else an invoice or schedule bills besides a live Stripe subscription, made on its card and used once by that call; never imported",
  },
  "app_invoicing.billing_steps": {
    exempt: "derived",
    reason:
      "a project's billing schedule (advance, milestones, final), planned in the app and moved by the invoices made from it; follows its documents, never imported",
  },
  "app_invoicing.contact_primary_thread": {
    exempt: "sync",
    reason: "e-invoicing and FX sync state",
  },
  "app_invoicing.contact_relationships": {
    exempt: "sync",
    reason: "e-invoicing and FX sync state",
  },
  "app_invoicing.counterparty_identities": {
    exempt: "sync",
    reason: "e-invoicing and FX sync state",
  },
  "app_invoicing.deferred_events": { exempt: "sync", reason: "e-invoicing and FX sync state" },
  "app_invoicing.document_attachments": {
    exempt: "derived",
    reason:
      "annexes of an invoice (activity report, timesheet) linking kernel files to it; follows its document, never imported",
  },
  "app_invoicing.einvoice_book_batches": {
    exempt: "sync",
    reason: "e-invoicing and FX sync state",
  },
  "app_invoicing.einvoice_send_batches": {
    exempt: "sync",
    reason: "e-invoicing and FX sync state",
  },
  "app_invoicing.einvoice_standing": {
    exempt: "system",
    reason:
      "a standing e-invoice send authorization: it names a kernel grant a person approves, so it is turned on again, never imported",
  },
  "app_invoicing.document_corrections": {
    exempt: "derived",
    reason:
      "in-place corrections of issued documents: written by documents_correct_issued with the before and after, never imported (immutable 10 years)",
  },
  "app_invoicing.einvoice_transmissions": {
    exempt: "sync",
    reason: "e-invoicing and FX sync state",
  },
  "app_invoicing.einvoicing_orphan_events": {
    exempt: "sync",
    reason: "e-invoicing and FX sync state",
  },
  "app_invoicing.einvoicing_settings": {
    exempt: "config",
    reason: "invoicing configuration, set by config apply",
  },
  "app_invoicing.facturx_files": {
    exempt: "derived",
    reason:
      "legal originals: recorded from an imported PDF by the legacy-originals backfill, never by an import (immutable 10 years)",
  },
  "app_invoicing.fx_rates": { exempt: "sync", reason: "e-invoicing and FX sync state" },
  "app_invoicing.hs_code_library": { exempt: "sync", reason: "e-invoicing and FX sync state" },
  "app_invoicing.install_state": {
    exempt: "config",
    reason: "invoicing configuration, set by config apply",
  },
  "app_invoicing.issuer_profiles": {
    exempt: "config",
    reason: "invoicing configuration, set by config apply",
  },
  "app_invoicing.legal_originals": {
    exempt: "derived",
    reason:
      "legal originals: recorded from an imported PDF by the legacy-originals backfill, never by an import (immutable 10 years)",
  },
  "app_invoicing.product_customs_overlay": {
    exempt: "deferred",
    reason: "no import kind yet; hand-entered data",
  },
  "app_invoicing.recurring_run_items": {
    exempt: "derived",
    reason: "generated by each billing period's run from the schedules, never entered or imported",
  },
  "app_invoicing.recurring_runs": {
    exempt: "derived",
    reason: "generated by each billing period's run from the schedules, never entered or imported",
  },
  "app_invoicing.received_einvoice_files": {
    exempt: "sync",
    reason: "e-invoicing and FX sync state",
  },
  "app_invoicing.received_einvoices": { exempt: "sync", reason: "e-invoicing and FX sync state" },
  "app_invoicing.received_retry": { exempt: "sync", reason: "e-invoicing and FX sync state" },
  "app_invoicing.received_sync_state": { exempt: "sync", reason: "e-invoicing and FX sync state" },
  "app_invoicing.sale_previews": {
    exempt: "derived",
    reason:
      "watermarked preview PDFs of sales not invoiced yet, replaced by each preview and removed after 7 days; never imported",
  },
  "app_invoicing.sales": {
    exempt: "derived",
    reason:
      "the sales a buyer reads its documents by, with the buyer identity captured from the source when each was sold; written by the issuing path, never imported",
  },
  "app_invoicing.stripe_sales": {
    exempt: "derived",
    reason:
      "which document a card sale has, written with that document or its link; never imported",
  },
  "app_invoicing.revenue_streams": {
    exempt: "config",
    reason:
      "which sales app's sales are invoiced under which issuer, decided and approved by a person",
  },
  "app_invoicing.stripe_product_rates": {
    exempt: "config",
    reason:
      "a Stripe product's VAT rate per issuer, remembered only from a person's decision on a tax-mismatch card; never imported",
  },
  "app_invoicing.stripe_streams": {
    exempt: "config",
    reason: "which issuer bills a connected payments stream, decided and approved in the UI",
  },
  "app_invoicing.stripe_product_rates": {
    exempt: "config",
    reason:
      "a Stripe product's VAT rate as a person decided it, per issuer, remembered from an approved override and managed in the invoicing settings",
  },
  "app_invoicing.tax_regimes": {
    exempt: "config",
    reason: "invoicing configuration, set by config apply",
  },
  "app_invoicing.webhook_deliveries": { exempt: "sync", reason: "e-invoicing and FX sync state" },
  "app_knowledge.content_cache_entries": { exempt: "sync", reason: "knowledge source sync" },
  "app_knowledge.document_links": {
    exempt: "derived",
    reason: "page links, derived from page bodies",
  },
  "app_knowledge.source_identities": { exempt: "sync", reason: "knowledge source sync" },
  "app_knowledge.source_links": { exempt: "sync", reason: "knowledge source sync" },
  "app_knowledge.source_policies": { exempt: "sync", reason: "knowledge source sync" },
  "app_knowledge.synced_sources": { exempt: "sync", reason: "knowledge source sync" },
  "app_mail.accounts": { planned: "P3b", kind: "mail.archive (imported account)" },
  "app_mail.conversations": { planned: "P3b", kind: "mail.archive" },
  "app_mail.drafts": { exempt: "system", reason: "transient encrypted drafts" },
  "app_mail.messages": { planned: "P3b", kind: "mail.archive" },
  "app_mcp_manager.mcp_connection_access": {
    exempt: "config",
    reason: "credentials and configuration",
  },
  "app_mcp_manager.mcp_connections": { exempt: "config", reason: "credentials and configuration" },
  "app_monitoring.incidents": { exempt: "system", reason: "generated incidents" },
  "app_monitoring.incident_comments": {
    exempt: "system",
    reason: "comments and archived episodes of generated incidents",
  },
  "app_pennylane.account_class_map": {
    exempt: "sync",
    reason: "accounting sync state and configuration",
  },
  "app_pennylane.app_config": { exempt: "sync", reason: "accounting sync state and configuration" },
  "app_pennylane.cash_snapshot": {
    exempt: "sync",
    reason: "accounting sync state and configuration",
  },
  "app_pennylane.einvoicing_inbox": {
    exempt: "sync",
    reason: "accounting sync state and configuration",
  },
  "app_pennylane.pnl_snapshot": {
    exempt: "sync",
    reason: "accounting sync state and configuration",
  },
  "app_pennylane.supplier_invoice_upload": {
    exempt: "sync",
    reason: "accounting sync state and configuration",
  },
  "app_projects.labels": {
    exempt: "config",
    reason: "projects configuration: label groups and values are defined per org in the app",
  },
  "app_projects.task_labels": {
    exempt: "deferred",
    reason: "no import kind maps task labels yet; set by hand or by the agent",
  },
  "app_projects.time_settings": {
    exempt: "config",
    reason: "time settings: hours in a day and the days-off calendar, set per org in the app",
  },
  "app_projects.person_capacity": {
    exempt: "config",
    reason: "days per week per person, set in the app",
  },
  "app_projects.project_time_plan": {
    exempt: "config",
    reason: "a project's time plan, set in the app",
  },
  "app_projects.project_billing_terms": {
    exempt: "config",
    reason: "a project's billing terms, set in the app",
  },
  "app_projects.project_timeboxes": {
    exempt: "config",
    reason: "a project's timebox per period, set in the app or derived from a retainer",
  },
  "app_projects.task_time": {
    exempt: "system",
    reason: "a person's own time, private to them: only they enter it, so no import writes it",
  },
  "app_projects.cost_rates": {
    exempt: "config",
    reason: "cost rates, set in the app by those who may",
  },
  "app_projects.days_off": {
    exempt: "config",
    reason: "company days off, set in the app or read from the shared calendar",
  },
  "app_projects.reconciliations": {
    exempt: "derived",
    reason: "proposed by the agent from a project's tasks and traces, never imported",
  },
  "app_projects.reconciliation_lines": {
    exempt: "derived",
    reason: "lines of a reconciliation, never imported",
  },
  "app_projects.reconciliation_proofs": {
    exempt: "derived",
    reason: "proofs of a reconciliation line, never imported",
  },
  "app_projects.client_reports": {
    exempt: "system",
    reason: "a project's weekly client report, drafted and sent in Liaison, never imported",
  },
  "app_projects.billing_claims": {
    exempt: "system",
    reason: "billing reservations written when an invoice is made, never imported",
  },
  "app_projects.task_transitions": {
    exempt: "derived",
    reason:
      "status history every status change appends (an imported task's create included); follows the task",
  },
  "app_shopify.backfill_progress": { exempt: "sync", reason: "shop mirror and install state" },
  "app_shopify.install_metadata": { exempt: "sync", reason: "shop mirror and install state" },
  "app_shopify.staff_mirror": { exempt: "sync", reason: "shop mirror and install state" },
  "app_shopify.staff_overrides": { exempt: "sync", reason: "shop mirror and install state" },
  "app_shopify.sale_snapshots": {
    exempt: "sync",
    reason: "each order as its webhook delivered it, read back as a sale by invoicing",
  },
  "app_shopify.webhook_deliveries": { exempt: "sync", reason: "shop mirror and install state" },
  "app_social.dm_conversation": {
    exempt: "sync",
    reason: "social sync state and watch configuration",
  },
  "app_social.dm_message": { exempt: "sync", reason: "social sync state and watch configuration" },
  "app_social.finding": { exempt: "sync", reason: "social sync state and watch configuration" },
  "app_social.monitor_term": {
    exempt: "sync",
    reason: "social sync state and watch configuration",
  },
  "app_social.sync_state": { exempt: "sync", reason: "social sync state and watch configuration" },
  "app_social.watched_object": {
    exempt: "sync",
    reason: "social sync state and watch configuration",
  },
  "app_stripe.customer_links": {
    exempt: "sync",
    reason: "links the payments mirror's customers keep through a reconnect",
  },
  "app_stripe.install_metadata": { exempt: "sync", reason: "payments mirror and sync state" },
  "app_stripe.stripe_customers": { exempt: "sync", reason: "payments mirror and sync state" },
  "app_stripe.stripe_disputes": { exempt: "sync", reason: "payments mirror and sync state" },
  "app_stripe.stripe_invoices": { exempt: "sync", reason: "payments mirror and sync state" },
  "app_stripe.stripe_mrr_events": { exempt: "sync", reason: "payments mirror and sync state" },
  "app_stripe.stripe_payments": { exempt: "sync", reason: "payments mirror and sync state" },
  "app_stripe.stripe_refunds": { exempt: "sync", reason: "payments mirror and sync state" },
  "app_stripe.stripe_subscriptions": { exempt: "sync", reason: "payments mirror and sync state" },
  "app_stripe.sync_state": { exempt: "sync", reason: "payments mirror and sync state" },
  "app_stripe.webhook_deliveries": { exempt: "sync", reason: "payments mirror and sync state" },
  "app_tickets.api_keys": { exempt: "system", reason: "secrets" },
  "app_tickets.inboxes": {
    exempt: "config",
    reason: "provisioned by config apply; an inbox is backed by a connected mailbox",
  },
  "app_tickets.ticket_csat": { exempt: "derived", reason: "read state, survey answers" },
  "app_tickets.ticket_reads": { exempt: "derived", reason: "read state, survey answers" },
  "kernel.agent_knowledge_pointers": { exempt: "derived", reason: "derived from knowledge" },
  "kernel.agent_local_claims": { exempt: "system", reason: "agent runtime state" },
  "kernel.agent_memory": {
    exempt: "derived",
    reason: "written by agents as they work; never brought over from another system",
  },
  "kernel.agent_migration_ledger": { exempt: "system", reason: "ledger of a one-off migration" },
  "kernel.agent_runs": { exempt: "system", reason: "agent runtime state" },
  "kernel.agent_skill_index": { exempt: "system", reason: "agent runtime state" },
  "kernel.agent_thread_checkpoints": { exempt: "system", reason: "agent runtime state" },
  "kernel.agent_turn_events": { exempt: "system", reason: "agent runtime state" },
  "kernel.agent_turns": { exempt: "system", reason: "agent runtime state" },
  "kernel.agents": {
    exempt: "config",
    reason: "provisioned by config apply (agent configuration, not business records)",
  },
  "kernel.api_adapter_versions": { exempt: "config", reason: "credentials and configuration" },
  "kernel.api_adapters": { exempt: "config", reason: "credentials and configuration" },
  "kernel.buyer_invoice_keys": { exempt: "config", reason: "credentials and configuration" },
  "kernel.buyer_invoice_links": { exempt: "system", reason: "five-minute download links" },
  "kernel.client_request_keys": {
    exempt: "system",
    reason: "seven-day answers to retried writes (idempotency keys)",
  },
  "kernel.app_build_artifacts": {
    exempt: "derived",
    reason: "bytes the app builder built from a draft version, rebuilt from its files",
  },
  "kernel.app_code_modules": {
    exempt: "derived",
    reason:
      "Worker modules the platform builds from drafts, transforms and templates, rebuilt from them",
  },
  "kernel.app_document_usage": {
    exempt: "derived",
    reason: "per-collection counters the data-store service keeps in step with app_documents",
  },
  "kernel.app_documents": {
    exempt: "system",
    reason:
      "app and agent data store documents, written by apps through ctx.store and the agent's data tools, never imported",
  },
  "kernel.app_draft_versions": {
    exempt: "config",
    reason: "versions of an app builder draft, written in the workspace or by an agent",
  },
  "kernel.app_drafts": {
    exempt: "config",
    reason: "app builder drafts, made in the workspace or by an agent",
  },
  "kernel.app_logs": {
    exempt: "system",
    reason: "lines custom apps and draft previews logged, kept 7 days",
  },
  "kernel.app_attention_items": {
    exempt: "derived",
    reason: "attention lists the instance recomputes from each app's own data, never imported",
  },
  "kernel.app_usage_daily": {
    exempt: "derived",
    reason: "per-day app run counters the instance records as runs settle, never imported",
  },
  "kernel.app_scope_grant_audit": { exempt: "derived", reason: "grant audit trail" },
  "kernel.app_seeded_assets": { exempt: "config", reason: "org and app configuration" },
  "kernel.app_sequences": { exempt: "config", reason: "org and app configuration" },
  "kernel.approval_handle_counters": {
    exempt: "system",
    reason: "per-org numbering of approval handles",
  },
  "kernel.approval_policies": {
    exempt: "config",
    reason: "policy configuration, set by config apply",
  },
  "kernel.approval_requests": { exempt: "system", reason: "agent runtime state" },
  "kernel.approved_handler_executions": { exempt: "system", reason: "agent runtime state" },
  "kernel.apps": { exempt: "config", reason: "org and app configuration" },
  "kernel.apps_active_version": {
    exempt: "system",
    reason: "instance-wide app version state (org_id reserved, always NULL)",
  },
  "kernel.apps_installed": {
    exempt: "system",
    reason:
      "installed app versions; org_id marks an org-private custom app, installed, not imported",
  },
  "kernel.attention_events": { exempt: "system", reason: "per-user and per-device state" },
  "kernel.away_ranges": { exempt: "system", reason: "per-user and per-device state" },
  "kernel.calls": { exempt: "system", reason: "calls happen in a thread, never imported" },
  "kernel.call_participants": {
    exempt: "system",
    reason: "who joined a call, written by the call itself",
  },
  "kernel.call_rings": { exempt: "system", reason: "a call's ring state, written by the call" },
  "kernel.call_summaries": {
    exempt: "derived",
    reason: "a call's summary, derived from its transcript",
  },
  "kernel.call_chunks": {
    exempt: "system",
    reason: "a call's audio chunks in transcription, written by the call",
  },
  "kernel.call_webhook_events": {
    exempt: "system",
    reason: "the media server's delivery ids, for dedupe",
  },
  "kernel.client_actions": {
    exempt: "system",
    reason: "requests to clients and their tokens: made by sending, never imported",
  },
  "kernel.client_action_events": {
    exempt: "system",
    reason: "a client request's append-only trail, written by the request itself",
  },
  "kernel.client_action_devices": {
    exempt: "system",
    reason: "the address and browser of a client request's events",
  },
  "kernel.portal_people": {
    exempt: "system",
    reason: "client portal accounts, made by inviting a person, never imported",
  },
  "kernel.portal_shares": {
    exempt: "system",
    reason: "what a client company sees, opened by a person's click",
  },
  "kernel.audit_log": { exempt: "system", reason: "audit, credits, demo and search bookkeeping" },
  "kernel.auto_approve_policies": {
    exempt: "config",
    reason: "policy configuration, set by config apply",
  },
  "kernel.browser_push_subscriptions": {
    exempt: "system",
    reason: "per-user and per-device state",
  },
  "kernel.config_applied_fields": { exempt: "config", reason: "org and app configuration" },
  "kernel.connected_accounts": { exempt: "system", reason: "credentials and secrets" },
  "kernel.contact_addresses": {
    exempt: "deferred",
    reason: "no import kind yet; addresses come from the shipping sync or are entered by hand",
  },
  "kernel.contact_group_members": {
    exempt: "deferred",
    reason: "no import kind yet; hand-entered data",
  },
  "kernel.contact_segments": {
    exempt: "config",
    reason: "segments are saved contact filters or hand-picked groups, set up in the app",
  },
  "kernel.credit_balances": {
    exempt: "system",
    reason: "audit, credits, demo and search bookkeeping",
  },
  "kernel.dashboards": {
    exempt: "config",
    reason: "dashboards made in the workspace or by an agent",
  },
  "kernel.dashboard_versions": {
    exempt: "config",
    reason: "the saved versions of a dashboard, kept by the workspace for revert",
  },
  "kernel.dashboard_tables": {
    exempt: "config",
    reason: "dashboard tables made in the workspace or by an agent (their rows are app documents)",
  },
  "kernel.dashboard_table_changes": {
    exempt: "system",
    reason: "the history of a dashboard table's rows, written with each row change",
  },
  "kernel.dashboard_viewer_states": {
    exempt: "config",
    reason: "the time range each person last chose on a dashboard, set in the workspace",
  },
  "kernel.credit_transactions": {
    exempt: "system",
    reason: "audit, credits, demo and search bookkeeping",
  },
  "kernel.demo_world_marks": {
    exempt: "system",
    reason: "audit, credits, demo and search bookkeeping",
  },
  "kernel.desktop_devices": { exempt: "system", reason: "per-user and per-device state" },
  "kernel.device_flow_requests": { exempt: "system", reason: "credentials and secrets" },
  "kernel.disabled_app_skills": { exempt: "config", reason: "org and app configuration" },
  "kernel.document_template_rules": {
    exempt: "config",
    reason: "the org's needed-template rules, made in settings or by an agent",
  },
  "kernel.document_templates": {
    exempt: "config",
    reason: "the org's document templates, made in settings or by an agent",
  },
  "kernel.effect_ledger": {
    exempt: "system",
    reason: "once-only ledger of outside effects (agent runtime state)",
  },
  "kernel.file_upload_sessions": { exempt: "system", reason: "transient upload state" },
  "kernel.webhook_inbox": {
    exempt: "system",
    reason: "inbound webhook deliveries awaiting or past their handler (delivery bookkeeping)",
  },
  "kernel.import_ledger": { exempt: "system", reason: "import framework bookkeeping" },
  "kernel.import_transforms": { exempt: "system", reason: "import framework bookkeeping" },
  "kernel.import_uploads": { exempt: "system", reason: "import framework bookkeeping" },
  "kernel.import_runs": { exempt: "system", reason: "import framework bookkeeping" },
  "kernel.invitations": { exempt: "system", reason: "credentials and secrets" },
  "kernel.mailbox_client_jobs": { exempt: "system", reason: "credentials and secrets" },
  "kernel.mailbox_migration_state": { exempt: "system", reason: "credentials and secrets" },
  "kernel.mailbox_server_keys": { exempt: "system", reason: "credentials and secrets" },
  "kernel.mcp_connections": { exempt: "system", reason: "credentials and secrets" },
  "kernel.node_attachments": { exempt: "system", reason: "node runtime" },
  "kernel.node_capabilities": { exempt: "system", reason: "node runtime" },
  "kernel.node_connections": { exempt: "system", reason: "node runtime" },
  "kernel.node_jobs": { exempt: "system", reason: "node runtime" },
  "kernel.node_level_confirmations": { exempt: "system", reason: "node runtime" },
  "kernel.node_permission_prompts": { exempt: "system", reason: "node runtime" },
  "kernel.node_profiles": { exempt: "system", reason: "node runtime" },
  "kernel.node_sessions": { exempt: "system", reason: "node runtime" },
  "kernel.nodes": { exempt: "system", reason: "node runtime" },
  "kernel.notification_deliveries": { exempt: "system", reason: "per-user and per-device state" },
  "kernel.notification_device_credentials": { exempt: "system", reason: "credentials and secrets" },
  "kernel.notification_receipts": { exempt: "system", reason: "per-user and per-device state" },
  "kernel.oauth_accounts": { exempt: "system", reason: "credentials and secrets" },
  "kernel.oauth_providers": { exempt: "system", reason: "credentials and secrets" },
  "kernel.org_app_access": { exempt: "config", reason: "org and app configuration" },
  "kernel.org_app_features": { exempt: "config", reason: "org and app configuration" },
  "kernel.org_billing_state": {
    exempt: "system",
    reason: "billing status pushed by the control plane (managed edition), never imported",
  },
  "kernel.org_exports": { exempt: "system", reason: "export archive bookkeeping" },
  "kernel.org_transfer_ledger": {
    exempt: "system",
    reason: "this instance's record of org moves, written by the transfer itself, never imported",
  },
  "kernel.password_resets": { exempt: "system", reason: "credentials and secrets" },
  "kernel.pending_events": { exempt: "system", reason: "per-user and per-device state" },
  "kernel.product_attributes": {
    exempt: "config",
    reason: "per-SKU product configuration (short codes), set in the apps or by an agent",
  },
  "kernel.product_code_rules": {
    exempt: "config",
    reason: "per-org product-code rules (strip, alias, rank), set in the apps or by an agent",
  },
  "kernel.push_tokens": { exempt: "system", reason: "per-user and per-device state" },
  "kernel.reply_thread_followers": {
    exempt: "derived",
    reason: "rebuilt from threads and messages",
  },
  "kernel.roles": { exempt: "config", reason: "roles and grants, set by config apply" },
  "kernel.secret_requests": { exempt: "system", reason: "credentials and secrets" },
  "kernel.routine_runs": { exempt: "system", reason: "agent runtime state" },
  "kernel.routine_state": { exempt: "system", reason: "agent runtime state" },
  "kernel.saved_views": { exempt: "system", reason: "per-user and per-device state" },
  "kernel.scope_disclosure_policy": {
    exempt: "config",
    reason: "policy configuration, set by config apply",
  },
  "kernel.scope_requests": { exempt: "system", reason: "agent runtime state" },
  "kernel.search_document_clusters": {
    exempt: "system",
    reason: "audit, credits, demo and search bookkeeping",
  },
  "kernel.sessions": { exempt: "system", reason: "credentials and secrets" },
  "kernel.suppression_links": {
    exempt: "system",
    reason: "opt-out link tokens of sent mail, never imported",
  },
  "kernel.suppressions": { exempt: "system", reason: "compliance list, never imported" },
  "kernel.sub_agent_definitions": {
    exempt: "config",
    reason: "agent configuration, defined in the app or by agents (not business records)",
  },
  "kernel.thread_brief_marks": { exempt: "derived", reason: "rebuilt from threads and messages" },
  "kernel.thread_briefs": { exempt: "derived", reason: "rebuilt from threads and messages" },
  "kernel.thread_episodes": { exempt: "derived", reason: "rebuilt from threads and messages" },
  "kernel.thread_node_settings": { exempt: "system", reason: "node runtime" },
  "kernel.thread_references": { exempt: "derived", reason: "rebuilt from threads and messages" },
  "kernel.timeline_entries": { exempt: "derived", reason: "rebuilt from threads and messages" },
  "kernel.tour_progress": { exempt: "system", reason: "per-user and per-device state" },
  "kernel.trusted_senders": { exempt: "config", reason: "security configuration, set in the UI" },
  "kernel.user_key_wraps": { exempt: "system", reason: "credentials and secrets" },
  "kernel.user_mailbox_identities": { exempt: "system", reason: "credentials and secrets" },
  "kernel.user_roles": { exempt: "config", reason: "roles and grants, set by config apply" },
  "kernel.user_scope_grants": { exempt: "config", reason: "roles and grants, set by config apply" },
  "kernel.user_thread_state": { exempt: "derived", reason: "rebuilt from threads and messages" },
}
