// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Scope taint (modules/agent/scopes/scope-taint.ts) refuses, on a turn that has read scoped data,
// every tool that is neither `readOnly` nor writing an enforcing sink. Reads must never be
// refused, so every genuinely read-only manifest tool carries `readOnly: true`.
//
// The sets below are the audit: each tool was marked only after reading its handler down to
// the storage and network calls and finding no insert, update or delete, no outbound send and
// no state save. A tool whose "read" writes something (a read-state row, a lazy seed, a
// self-heal insert, a cross-app call into such a tool) is deliberately absent. Changing a set
// means re-auditing that handler.
//
// PLATFORM BOOKKEEPING IS NOT A WRITE (2026-09-22, scope-taint.ts consequence 1). A row the
// platform writes AROUND a read, carrying none of the turn's data, does not make the read a
// sink: the database connector's audit row (read name, row count, SQL hash, never the rows or
// the raw SQL), the viewer's own participant row on a task thread they may already read, a
// compute service's result cache. Pinning those as writes refused every read after the first
// one of a conversation (the live QA walk of 2026-09-22: kpi_run, db_read, projects.get).

import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { validateAppManifest } from "~/modules/apps/contract"

const REPO = join(import.meta.dir, "..", "..", "..", "..", "..")
const BUNDLED_DIR = join(REPO, "bundled-apps")
const IN_TREE_DIR = join(REPO, "apps", "api", "src", "apps")

const READ_ONLY: Record<string, string[]> = {
  // In-tree first-party apps.
  tickets: [
    "activity_read", // a timeline read the kernel makes, in a read-only savepoint
    "search",
    "get",
    "inboxCounts",
    "backlogHealth",
    "slaReport",
    "listForContact",
    "teams.list",
    "categories.list",
    "categories.tree", // the settings page's tree read (rows + version)
    "approval_route_read", // the ticket's assignee, through get, for who an approval is for
    "templates.list",
    "csat.summary",
    "csat.list",
    "inboxes.list",
    "apiKeys.list",
    "idSegment.get",
    "approveFromHome.get",
    "company_tickets", // the company page's Support read: the company's people, then one findMany
  ],
  projects: [
    "activity_read", // a timeline read the kernel makes, in a read-only savepoint
    "approval_route_read", // the task's assignee, through get, for who an approval is for
    "search",
    // Enrols the caller on the task's discussion thread, exactly as opening the task does.
    "get",
    "comments",
    "task_time_get",
    "budget_get",
    // Margin and the cost rates behind it: finance's reads, nothing stored.
    "margin_get",
    "cost_rates_list",
    "capacity_get",
    // The dated sheet, and its file staged for the caller only (no record is written).
    "timesheet_get",
    "timesheet_export",
    "days_off_list",
    "time_settings_get",
    // A reconcile's facts: the period's tasks under the asker's own rows, nothing stored.
    "reconcile_facts",
    "reconcile_get",
    // The invoicing app's internal reads: a reconciliation's billed lines, tasks' done state.
    "reconcile_lines_read",
    "milestone_status_read",
    // Client reports: the list, one report, a week's sources; and the milestone a client is
    // shown on an approval link (the kernel's page reads it). Nothing stored.
    "client_reports_list",
    "client_report_get",
    "client_report_sources_get",
    "milestone_client_action_view",
    "tasks_byAssignee",
    "attentionItems",
    "tasks_byProject",
    "portfolio_rollup",
    // Grouped counts and sums of tasks the caller can read: no write, no gate.
    "tasks_aggregate",
    // Lists the org's project templates (names, sizes, readable flag): no write, no gate.
    "templates_list",
    "webhook_info",
    // listChecklist in its own read: no write, no gate.
    "checklist_get",
    "labels.list", // taxonomy read, no write
    "labels.tree", // the settings page's tree read (rows + version), no write
    // The deal tools that only read: each answers from the deal rows the caller's own grants reach.
    "deals_search",
    "deals_rollup",
    "deals_followup_candidates",
    "deal_send_state",
    // The company page: the open deals for the agent's context, and the Work section's read.
    "company_context",
    "company_work",
  ],
  knowledge: ["search", "review_queue", "get", "find_by_title", "synced_sources.list"],
  mail: [
    "activity_read", // a timeline read the kernel makes, in a read-only savepoint
    "listAccounts",
    "getAccount",
    "getSyncStatus",
    "search",
    "read",
    "providers.get",
    "suppression_check", // two privileged reads of kernel.suppressions, by fingerprint
  ],
  calendar: [
    "list_calendars",
    "list_events",
    "search_events",
    "get_event", // one event by id, the event tab's read
    "find_free_slots", // synced-event reads plus a Google freebusy.query, writes nothing
    "list_accounts",
    "activity_read", // a timeline read the kernel makes, in a read-only savepoint
  ],
  "mcp-manager": ["list_connections"],
  github: [
    "github_list_repos",
    "github_list_commits",
    "github_get_commit",
    "github_list_pull_requests",
    "github_get_pull_request",
    "github_list",
    "github_list_issues",
    "github_list_milestones",
    "github_list_labels",
    "github_list_releases",
    "github_list_tags",
    "github_read_file",
    "github_list_tree",
    "github_search",
  ],
  gitlab: [
    "gitlab_list_projects",
    "gitlab_list_commits",
    "gitlab_get_commit",
    "gitlab_list_merge_requests",
    "gitlab_get_merge_request",
    "gitlab_list_issues",
    "gitlab_list_milestones",
    "gitlab_list_labels",
    "gitlab_list_releases",
    "gitlab_list_tags",
    "gitlab_read_file",
    "gitlab_list_tree",
    "gitlab_search",
  ],
  // shared_drives lists the org Drive connections and (for an admin) the Shared Drives the
  // connecting account is a member of (drives.list); only the token cache is touched.
  "google-drive": ["search", "read", "shared_drives", "picker_state"],
  // Every call writes one audit row (read name, outcome, row count, SQL hash); the target is
  // reached through a read-only role, so nothing else is written anywhere. The two Report
  // access reads only read the app's own store, the catalog and the org's directory.
  database: [
    "db_list_reads",
    "db_read",
    "db_describe",
    "db_probe",
    "db_query",
    "report_access_get",
    "report_access_find_people",
  ],
  // The API connector's reads (ctx.api, the platform-held API connections): an
  // adapter row read, then the upstream GET (or readOnlyPost search) through the
  // platform transport. Around them only platform
  // bookkeeping: the audit row (connection, operation name, status, ms) and the
  // oauth2 token / customer caches, none of which carries the turn's data.
  "api-connector": [
    "connector_list_operations",
    "connector_read",
    // The adapter authoring reads: the stored adapter, its versions, the guide, and one page
    // of one READ operation (connector_adapter_test refuses a write before any request).
    "connector_adapter_get",
    "connector_adapter_versions",
    "connector_adapter_reference",
    "connector_adapter_test",
    // The settings screen's connection list and Test panel, and the customer card:
    // the same platform reads (ctx.api), never a write.
    "settings_connections",
    "settings_adapter_test",
    "customer_lookup",
  ],
  // Bundled (catalog) first-party apps.
  ads: [
    "campaigns_list",
    "adsets_list",
    "ads_list",
    "targeting_search",
    "media_list",
    "audiences_list",
    "pages_list",
    "account_info",
    "graph_get",
    "creative_get",
    "ad_preview",
    "counts",
    "pending_approvals_list",
    "google_campaigns_list",
    "google_adgroups_list",
    "google_ads_list",
    "google_insights_query",
    "google_account_info",
    "google_search_terms",
    "google_recommendations_list",
    "merchant_feed_status",
    "merchant_product_issues",
    "experiment_list",
    "manual_spend_list",
    "dealer_profiles_list",
    // A transient Meta async report run on the fixed Meta host for large pulls,
    // otherwise a plain GET; read back by this call alone.
    "insights_query",
    // Deterministic formulas over the reads above; they write nothing.
    "metrics_list",
    "metrics_run",
  ],
  boxtal: [
    // Reads its rules out of app config and returns them with the rule
    // vocabulary; it touches no table and calls nothing outside the process.
    "attention_rules_list",
    "packages_list",
    "settings_sender_address_get",
    "settings_carrier_allowlist_get",
    "settings_label_format_get",
    "settings_product_codes_get",
    "settings_packaging_policy_get",
    // The DHL Express settings and the carrier policy (app config only).
    "settings_dhl_get",
    "settings_carrier_policy_get",
    // The DHL connection card: its status (app config, the quota counter, shipment rows) and the
    // check before storage (one DHL rate request; it stores nothing, the kernel stores the key).
    "dhl_connection_status",
    "dhl_connection_check",
    // The settings page's own reads of the settings above.
    "settings_sender_form_get",
    "settings_form_get",
    "ready_list",
    "returns_list",
    "exceptions_list",
    "stuck_list",
    "get_documents",
    "list_content_categories",
    "search",
    // Cross-call only readOnly reads (shopify orders_search/orders_get, invoicing
    // documents_get/documents_search/documents_for_orders, kernel contacts_read).
    "quote",
    "shipment_draft_get",
    // shipment_draft_get plus the DHL terms preview (app_config reads), for the create card.
    "create_card_context",
    "prep_unlinked_list",
    "prep_order_prefill",
    // A shipment's print record, the data document templates fill.
    "print_record_get",
    // An order's print record: the same data, for the papers an order needs before a label. Its
    // variant SKU lookup reads the cache and shopify variants_brief, never writing the cache.
    "order_print_record_get",
    // Write back only Boxtal's or the invoicing app's own state (the shipment snapshot, a settled
    // proforma, the resolved-draft cache), best effort: a failed write never fails the read.
    "track",
    "get_shipment",
    "prep_list",
    // 0.14.27-0.14.28 (#145, #152): same, the proforma settle and the draft cache refresh.
    "queue_counts",
    "to_prepare_list",
    // prep_list's unscoped read folded into units per product code: the same best-effort writes.
    "to_ship_by_product",
  ],
  invoicing: [
    "activity_read", // a timeline read the kernel makes, in a read-only savepoint
    "client_action_view_get", // a quote as its acceptance link shows it, read by the kernel
    "documents_search",
    "documents_get",
    "documents_for_orders",
    "documents_for_card_payments", // the payments page's invoice links: claim rows and documents by key
    // What the order-created auto-flow would park (issuer mapping lookup only), asked by the Shopify
    // app before a draft order create or complete; writes nothing.
    "orders_invoiceability_check",
    "hs_codes_lookup",
    "pending_approvals_list",
    "vat_validate",
    // Reads the web and VIES for a buyer's number; writes nothing.
    "vat_lookup",
    "viewer_access",
    "contact_relationships_get",
    "deferred_list",
    "settings_issuer_profile_list",
    "settings_tax_regime_list",
    "settings_hs_code_list",
    "settings_shop_mapping_list",
    "documents_preview_pdf",
    "documents_download_pdf",
    // The approval cards' reads: issuer profiles and the buyer's VAT
    // status (a VIES lookup), written nowhere.
    "documents_issue_preview",
    "documents_update_preview",
    "documents_correct_issued_preview",
    // A saved draft's card read: the document and the total issuing it would write, written nowhere.
    "draft_issue_preview",
    // The same card reads with the person's "also bills" statement (bills_other_statements, read
    // only), and a document as a card about it shows it: written nowhere.
    "draft_issue_card_context",
    "issue_card_context",
    "schedule_card_context",
    "document_card_context",
    "counterparty_identity_get",
    "counterparty_identity_lookup",
    "einvoicing_classify",
    "einvoicing_readiness",
    "legal_originals_verify",
    // The milestone draft card's read: the step, its amount and its customer, written nowhere.
    "milestone_draft_preview",
    "einvoice_transmission_get",
    // The payment reminder guard: reads one document's paid, credited or voided state.
    "document_send_state",
    "einvoicing_settings_get",
    // The settings page's own reads of the same settings and of the installed platforms.
    "einvoicing_settings_values",
    "einvoicing_provider_options",
    // The Received tab's reads: list and one received e-invoice, from the app's own rows.
    "received_einvoices_list",
    "received_einvoices_get",
    // A customer's earlier sales, lines and Shopify orders (cross-calls only reads).
    "customer_history",
    // A project's invoiced amount, for the projects app's margin; writes nothing.
    "project_invoiced_get",
    // A planned vs done card's invoice preview and what it lacks, for the projects app; writes nothing.
    "preview_totals",
    // A project's billing plan, its steps and the invoices they made; writes nothing.
    "billing_plan_get",
    // Recurring schedules and a month-end run with its rows, read as stored.
    "recurring_list",
    "recurring_run_get",
    // The drafts and invoices one schedule made, read from the app's own rows; writes nothing.
    "recurring_schedule_documents",
    // Who a month-end run's card is for (approvalRoute), asked by the kernel.
    "approval_route_read",
    // Who issues what per issuer profile, and the card stream's issuer the payment connector's refunds read.
    "issuer_stream_get",
    "card_stream_issuer",
    // The bound revenue streams and the apps that could be bound.
    "revenue_streams_list",
    // A stream's sales of a window as the catch-up would invoice them; nothing written.
    "sales_catch_up_preview",
    // Renders each sale as an unnumbered, watermarked preview PDF (as documents_preview_pdf):
    // the issue path on a context that writes nothing, no document, number or mail.
    "sales_preview_pdfs",
    // The VAT rates people remembered per card-processor product, and their issuers' names; writes nothing.
    "stripe_product_rates_list",
  ],
  monitoring: ["incidents_list", "incidents_get", "incidents_summary", "webhook_info"],
  stripe: [
    // revenue-stream@1: a one-off checkout payment read back as a sale.
    "rs_sale_get",
    "rs_sales_list",
    "connection_precheck", // the key check run on a key before it is stored: records nothing
    "settings_load",
    // The webhook's setup: path, events, set or not, the state; never the secret.
    "webhook_status",
    "home_load",
    // The mirror readers: app-database reads, plus the kernel's own company search for a suggestion.
    "customers_search",
    "customers_get",
    "subscriptions_search",
    "invoices_search",
    "mrr_query",
    "payments_search",
    "payments_summary", // the Home's payments block: mirror reads only
    "balance_read", // the account's balance and payouts, read live upstream; nothing stored
    "payments_invoices", // mirror rows by id, plus invoicing's own read of their documents
    "buyers_list", // who paid, from the mirror's paid payments
    "disputes_list",
    "customer_context", // also the tickets app's own get, for the ticket's contact
    "activity_read",
    "approval_route_read",
    "billing_status_for_counterparty",
    "invoice_send_state", // a live read of one invoice upstream, at the moment a reminder would leave
    "card_update_link", // a hosted page's link, read from config, the mirror or one invoice; never stored
    "subscription_cancel_effect", // the cancel card's MRR and invoice lines, plus the projects app's own deal search
    "refunds_for_charge", // a charge's refunds listed live upstream, by id; nothing stored
    "reconcile_candidates", // mirror rows an event may have missed, missing invoices re-read upstream; nothing stored
    "waiting_state", // mirror rows by id, for invoicing's Home lines; nothing stored
    "payment_payload", // one charge re-read upstream with the mirror's buyer, for a person's decision; nothing stored
    "invoice_payload", // one invoice re-read upstream with the mirror's buyer, for a parked invoice's retry; nothing stored
  ],
  agreements: [
    "home_load",
    "agreements_search",
    "agreement_get",
    "templates_list",
    "template_get",
    "approval_route_read",
    "client_action_view_get",
    "agreement_evidence_get",
    "agreement_passage_get",
    "activity_read",
  ],
  pennylane: [
    "supplier_invoices_list",
    "supplier_invoice_get",
    "customer_invoices_list",
    "trial_balance_get",
    "pnl_summary",
    "cash_position",
    "transactions_list",
    "spend_by_category",
    "runway_estimate",
    "home_load",
    // The e-invoicing platform (PA) provider ops that only read Pennylane: an existing
    // deposit or booking, a deposit's status, the registration, received e-invoices.
    "einvoicing_find",
    "einvoicing_find_booking",
    "einvoicing_status",
    "einvoicing_registration_status",
    "einvoicing_received_list",
    "einvoicing_received_get",
  ],
  // A missing install_metadata row is derived in memory on the read path, never inserted.
  shopify: [
    // revenue-stream@1: an order as its webhook delivered it, read back as a sale.
    "rs_sale_get",
    "rs_sales_list",
    "orders_invoice_links",
    "home_load",
    "analytics_query",
    "orders_search",
    "orders_get",
    "customers_search",
    "customers_segment_search",
    "customers_get",
    "customers_get_by_external_id",
    "draft_orders_list",
    "draft_orders_get",
    // B2B companies: locations, contacts with roles, catalogs.
    "companies_search",
    "companies_get",
    "locations_list",
    "products_search",
    // The short display code per SKU, read from the kernel product attributes.
    "products_short_codes",
    "products_get",
    // The channels a publish/unpublish would act on (the approval card's context); a GraphQL read.
    "products_publication_targets",
    "markets_list",
    "markets_get",
    "variants_search",
    "variants_get",
    "variants_brief",
    "variants_market_price",
    "inventory_levels_list",
    "inventory_value",
    "repeat_rate",
    "abandoned_checkouts_list",
    "fulfillments_get",
    "fulfillment_orders_get",
    "returns_search",
    "returns_get",
    "refunds_get",
    "discounts_get",
    "discounts_search",
    "metafields_list",
    "settings_load",
    // Shipping: the policy, a cart's rates and the carrier service's state. Preview and status
    // may refresh the app's own 5-minute copy of the delivery profile's grid (Shopify's data,
    // keyed by the profile, never by the call's arguments); nothing of the org's is written.
    "shipping_rules_get",
    "shipping_rates_preview",
    "carrier_service_status",
    // Stock per product code over every variant and location, and open orders whose lines sell
    // a non-canonical variant: GraphQL reads plus the kernel's product-code resolver.
    "stock_by_code",
    "orders_noncanonical_lines",
    // A stock receipt's location check and its prepared request: built from live reads, sent
    // only by the gated inventory_receive.
    "inventory_receive_check",
    "inventory_receive_prepare",
  ],
  social: [
    "findings_list",
    "findings_get",
    "dm_list",
    "dm_get",
    "watched_list",
    "monitor_terms_list",
    "counts",
    "connections_status",
    "quota_status",
  ],
}

// Reads that write, pinned so a future mark cannot slip in unaudited. It is also the reviewed
// exception list of the read-shaped-name check below: a tool named like a read that carries no
// readOnly mark (and declares no writesToTable) must be listed here, with what it writes.
const READS_THAT_WRITE: Record<string, string[]> = {
  tickets: ["markRead", "ensureSummary", "regenerateSummary"], // read-state upsert; summary UPDATE plus job
  mail: ["export_conversations"], // imports attachments into kernel.files
  "google-drive": ["import"], // inserts kernel.files rows
  shopify: [
    "webhooks_repair", // registers webhook subscriptions with Shopify
    "order_edit_swap_variant_preview", // opens a Shopify order edit session (orderEditBegin), never committed
  ],
  boxtal: [
    // Lists through to_prepare_list, which refreshes prep_draft_cache.
    "quote_batch",
    // Imports the label PDF into kernel.files.
    "import_label_document",
  ],
}

// A tool whose name says it reads: one of these words and none of the write words. Only a
// net for review, never a verdict: what it catches is either marked readOnly after reading the
// handler, or listed in READS_THAT_WRITE.
const READ_WORDS = new Set(
  "get list search track quote describe status read find count counts lookup history summary query info load brief preview".split(
    " ",
  ),
)
const WRITE_WORDS = new Set(
  "set add create update upsert delete remove issue refresh send submit import sync apply ensure regenerate mark repair".split(
    " ",
  ),
)

function nameWords(tool: string): string[] {
  return tool
    .split(/[_.\s]+|(?<=[a-z0-9])(?=[A-Z])/)
    .filter((w) => w !== "")
    .map((w) => w.toLowerCase())
}

function readsByName(tool: string): boolean {
  const words = nameWords(tool)
  return words.some((w) => READ_WORDS.has(w)) && !words.some((w) => WRITE_WORDS.has(w))
}

type Tool = {
  readOnly?: boolean
  writesToTable?: string
  gated?: boolean
  conditionalGate?: boolean
}
type Manifest = { name: string; tools?: Record<string, Tool> }

function manifestPath(app: string): string {
  const bundled = join(BUNDLED_DIR, app, "app.manifest.json")
  try {
    readFileSync(bundled)
    return bundled
  } catch {
    return join(IN_TREE_DIR, app, "app.manifest.json")
  }
}

function load(path: string): Manifest {
  return JSON.parse(readFileSync(path, "utf8")) as Manifest
}

function allManifestPaths(): string[] {
  const out: string[] = []
  for (const root of [BUNDLED_DIR, IN_TREE_DIR]) {
    for (const e of readdirSync(root, { withFileTypes: true })) {
      if (!e.isDirectory()) continue
      const p = join(root, e.name, "app.manifest.json")
      try {
        readFileSync(p)
        out.push(p)
      } catch {
        // not an app directory
      }
    }
  }
  return out.sort()
}

describe("manifest readOnly marks", () => {
  const paths = allManifestPaths()

  it("finds the bundled and in-tree manifests at all", () => {
    expect(paths.some((p) => p.includes("bundled-apps/invoicing/"))).toBe(true)
    expect(paths.some((p) => p.includes("apps/tickets/"))).toBe(true)
  })

  for (const path of paths) {
    const rel = path.slice(REPO.length + 1)
    it(`${rel}: parses and validates against the runtime manifest schema`, () => {
      const manifest = load(path)
      expect(validateAppManifest(manifest).error ?? null).toBeNull()
    })

    it(`${rel}: no readOnly tool is gated or declares a write target`, () => {
      const offenders = Object.entries(load(path).tools ?? {})
        .filter(([, t]) => t.readOnly === true)
        .filter(([, t]) => t.gated === true || t.conditionalGate === true || !!t.writesToTable)
        .map(([name]) => name)
      expect(offenders).toEqual([])
    })
  }

  for (const [app, expected] of Object.entries(READ_ONLY)) {
    it(`${app}: exactly the audited read-only tools carry readOnly`, () => {
      const tools = load(manifestPath(app)).tools ?? {}
      for (const name of expected) expect(Object.keys(tools)).toContain(name)
      const marked = Object.entries(tools)
        .filter(([, t]) => t.readOnly === true)
        .map(([name]) => name)
        .sort()
      expect(marked).toEqual([...expected].sort())
    })
  }

  for (const [app, writers] of Object.entries(READS_THAT_WRITE)) {
    it(`${app}: reads that write stay unmarked`, () => {
      const tools = load(manifestPath(app)).tools ?? {}
      for (const name of writers) {
        expect(Object.keys(tools)).toContain(name)
        expect(tools[name].readOnly).toBeUndefined()
      }
    })
  }

  it("a tool named like a read is marked readOnly or listed as a reviewed read that writes", () => {
    const unreviewed = paths.map(load).flatMap((m) =>
      Object.entries(m.tools ?? {})
        .filter(([name, t]) => readsByName(name) && t.readOnly !== true && !t.writesToTable)
        .filter(([name]) => !(READS_THAT_WRITE[m.name] ?? []).includes(name))
        .map(([name]) => `${m.name}:${name}`),
    )
    expect(unreviewed).toEqual([])
  })

  it("the read-name net catches what it should", () => {
    expect(readsByName("get_shipment")).toBe(true)
    expect(readsByName("track")).toBe(true)
    expect(readsByName("listForContact")).toBe(true)
    expect(readsByName("settings_sender_address_set")).toBe(false)
    expect(readsByName("set_status")).toBe(false)
    expect(readsByName("ensureSummary")).toBe(false)
  })

  it("apps outside the audit carry no readOnly mark", () => {
    const audited = new Set(Object.keys(READ_ONLY))
    const stray = paths
      .map(load)
      .filter((m) => !audited.has(m.name))
      .flatMap((m) =>
        Object.entries(m.tools ?? {})
          .filter(([, t]) => t.readOnly === true)
          .map(([name]) => `${m.name}:${name}`),
      )
    expect(stray).toEqual([])
  })
})
