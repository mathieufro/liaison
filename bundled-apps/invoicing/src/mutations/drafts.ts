// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Invoicing mutations: drafts (create, update, discard).

import { asHandlerSummary, statementLine } from "../approval-cards"
import { type BuyerVatFacts, checkBuyerVat, consumerDeclaredAgainstEvidence } from "../buyer-vat"
import { operationCategory } from "../einvoicing/classify-operation"
import type { DraftLine, DraftLineInput, IssueBatchOp } from "../issue"
import {
  bindStatement,
  checkIssuerGuard,
  type GuardCtx,
  type UsableStatement,
} from "../issuer-guard"
import { dueOn, paymentTermsOf } from "../payment-terms"
import { recipientOf } from "../recipient"
import {
  type DiscardParked,
  type DiscardResult,
  discardRunDraft,
  KEPT_AFTER_STOP,
  LAST_INVOICE,
  putBack,
  SCHEDULE_ENDED,
  SCHEDULE_PAUSED,
} from "../recurring/end-schedule"
import {
  type Applies,
  afterRunWrite,
  checkUnchangedSince,
  draftDiff,
  type EditCtx,
  issuedRefusal,
  logRunEdit,
  parkForPerson,
  type RunDraft,
  type RunRowResult,
  refuse,
  refuseOnceIssuing,
  runDraftOf,
  turnOf,
} from "../recurring/restage"
import { dayOf, type Row, draftLines as runDraftLines } from "../recurring/run-card"
import { classifyLines, lineRateBp } from "../tax"
import { type RecordLanded, underApprovalProtocol } from "./approval-protocol"
import { type OpenCard, readMilestones } from "./billing-plan"
import { assertNoLiveInvoiceForOrder } from "./credit-coverage"
import {
  deleteDraftRow,
  draftDeleteOps,
  findIssuerProfile,
  getDraft,
  insertDraftRow,
  loadDraftLines,
  resolveIssuerProfileOrError,
  updateDraftRow,
} from "./db-helpers"
import { restageIssueApprovals } from "./issue-fingerprint"
import {
  billingDraftHeaderLockedError,
  cardLinesLockedError,
  deductionLinesLockedError,
  markReconciliation,
  withdrawIssueApprovals,
} from "./issue-handover"
import { liftMisplacedCountry, netLinesForIssuer, normaliseDraftLines } from "./lines"
import { raiseHeldApproval } from "./prepaid-hold"
import {
  type DocumentType,
  type DraftInsert,
  type DraftRow,
  type MutationsCtx,
  normaliseNotesOrThrow,
  type PreflightResult,
  toPreflightResult,
  VALID_TYPES,
} from "./shared"

/**
 * How a draft call runs: `tool` (the agent's call, may park an approval), `direct` (in-app
 * callers, never park) or `preflight` (the stage-time check: every validation the call makes,
 * then stop before any write or approval).
 */
type DraftRunMode = "tool" | "direct" | "preflight"

/** What a `preflight` run returns once every validation passed: the buyer facts it resolved. */
type PreflightPassed = {
  preflight: "passed"
  buyer: BuyerVatFacts | null
  /** It passed the issuer guard only on a person's statement: a person decides the call. */
  reliesOnStatement?: boolean
}

/**
 * Map a draft validation's thrown `code: message` error onto the kernel's preflight contract.
 * An error without a code is not a validation outcome (a fault), so it propagates.
 */
function thrownToPreflight(err: unknown): PreflightResult {
  const message = err instanceof Error ? err.message : String(err)
  const m = /^([a-z][a-z0-9_]*):\s*([\s\S]*)$/.exec(message)
  if (!m) throw err
  return { error: { code: m[1] as string, message: m[2] as string } }
}

// ── Drafts ────────────────────────────────────────────────────────────────

/** The e-invoicing fields a draft carries (kind, operation category, structured billing). */
type DraftEinvoiceInput = Pick<
  DraftInsert,
  | "customer_kind"
  | "operation_category"
  | "billing_line1"
  | "billing_line2"
  | "billing_postcode"
  | "billing_city"
  | "billing_country_code"
>

export interface DraftsCreateInput extends DraftEinvoiceInput {
  type: DocumentType
  /** A person's statement of what this invoice bills when the customer also pays a live Stripe
   *  subscription (issuer-guard.ts), by id: only a person writes it. */
  billsOtherStatementId?: string | null
  counterparty_contact_id: string | null
  /** Counterparty snapshot fields shown in the editor's "Customer" section — persisted onto the
   *  draft `documents` row and carried through to the issued document. */
  counterparty_name?: string | null
  counterparty_address?: string | null
  /** Ship to snapshot. RENDER ONLY: printed as the PDF's SHIP TO block when it differs from the
   *  billing address, and never an input to `classify()`, which keys off counterparty_country. */
  counterparty_shipping_address?: string | null
  counterparty_shipping_name?: string | null
  counterparty_vat_id?: string | null
  counterparty_email?: string | null
  /** Counterparty ISO country — drives the tax treatment at issue (non-EU ⇒ export zero-rated). */
  counterparty_country?: string | null
  tax_treatment?: string | null
  /** When omitted, defaults to the org's sole issuer profile; a typed error is
   *  returned if the org has zero or several (see resolveIssuerProfileOrError). */
  issuer_profile_id?: string | null
  // Optional: when omitted, currency derives from the issuer profile's
  // default_currency (fallback EUR). The drafts_create tool params DO accept
  // `currency` now (manifest) so the agent can match a Shopify order's
  // currency (e.g. USD) when reconciling an order into an invoice.
  currency?: string
  incoterm?: string
  due_at?: string | null
  /** Optional Shopify order id/name to LINK + IDEMPOTENTLY DEDUPE this invoice: the partial UNIQUE
   *  constraint on documents.shopify_order_id rejects a second draft for the same order, so a looping
   *  agent cannot double-bill an order it already invoiced. */
  shopify_order_id?: string | null
  /** The order's HUMAN name ("#1149"), printed on the document and indexed for
   *  search. Set it alongside `shopify_order_id` whenever you know it. */
  shopify_order_number?: string | null
  /** The customer's purchase order number, when they gave one. Printed as a "PO
   *  number" line on the document PDF and indexed for documents_search. */
  po_number?: string | null
  /** Free-text notes printed on the document PDF under the totals (contract reference, extra
   *  customs information, a special mention). Non financial: trimmed, blank becomes null, and
   *  refused past NOTES_MAX_LENGTH characters. Stays editable after issue via documents_update. */
  notes?: string | null
  /** The intra-EU buyer is a private consumer although the org's data suggests a business
   *  (buyer-vat.ts). Recorded on `external_refs.buyer_is_consumer`, read again at issue. */
  buyer_is_consumer?: boolean | null
  items: DraftLineInput[]
  /** Add this invoice as a row of a month-end run (its issuer and period). */
  run_id?: string | null
  /** With `run_id`: the month the work was done, `YYYY-MM`; the run's period when absent. */
  run_period?: string | null
  /** Add it even when the run already bills the same customer the same lines. */
  allow_duplicate?: boolean | null
  /** The client project this document bills. Kept on the issued document, so the project and
   *  its company show the money; checked readable before anything is drafted. */
  project_id?: string | null
}

/**
 * The intra-EU business-buyer guard for a draft's buyer (buyer-vat.ts), thrown as the
 * `code: message` error the draft tools use. Returns the VAT number to store (the caller's, or
 * one an earlier document for the same buyer carries).
 */
async function guardDraftBuyer(
  ctx: MutationsCtx,
  draft: {
    type: DocumentType
    id?: string | null
    issuerCountry: string
    counterparty_country: string | null
    counterparty_contact_id: string | null
    counterparty_name: string | null
    counterparty_email: string | null
    counterparty_address: string | null
    counterparty_vat_id: string | null
    customer_kind: string | null
    buyer_is_consumer: boolean
  },
): Promise<{ vat: string | null; facts: BuyerVatFacts | null }> {
  if (draft.type === "credit_note" || draft.type === "purchase_order")
    return { vat: draft.counterparty_vat_id, facts: null }
  const r = await checkBuyerVat(ctx, {
    issuerCountry: draft.issuerCountry,
    taxCountry: draft.counterparty_country,
    counterparty: {
      contact_id: draft.counterparty_contact_id,
      legal_name: draft.counterparty_name,
      email: draft.counterparty_email,
      address: draft.counterparty_address,
      vat_id: draft.counterparty_vat_id,
      customer_kind: draft.customer_kind,
    },
    buyerIsConsumer: draft.buyer_is_consumer,
    excludeDocumentId: draft.id ?? null,
  })
  if (!r.ok) throw new Error(`${r.error.error.code}: ${r.error.error.message}`)
  return { vat: r.facts.vat_id ?? draft.counterparty_vat_id, facts: r.facts }
}

/** A draft call parked for a person's decision (see parkConsumerDeclaration). */
export interface DraftParked {
  status: "pending_approval"
  approval_id: string | null
}

/**
 * A draft whose buyer the agent declared a private consumer against business evidence is not
 * written until a person approves it (buyer-vat.ts): the approval card lists the evidence. Null
 * when the call may go on (no such declaration, the call IS the approved one, or the person's own
 * call holds the deciding scope).
 */
async function parkConsumerDeclaration(
  ctx: MutationsCtx,
  toolName: "invoicing:drafts_create" | "invoicing:drafts_update",
  facts: BuyerVatFacts | null,
  customer: string | null,
  payload: unknown,
): Promise<DraftParked | null> {
  if (ctx.approval || !consumerDeclaredAgainstEvidence(facts)) return null
  const evidence = facts?.consumer_override_evidence ?? []
  const approval = await ctx.requestApproval({
    tool_name: toolName,
    ...asHandlerSummary({
      kind: toolName.replace(/^invoicing:/, ""),
      title: `${toolName.endsWith("create") ? "Create" : "Update"} a draft for ${customer ?? "the buyer"} as a PRIVATE CONSUMER`,
      subtitle: "The agent declared this buyer a private consumer",
      lines: [
        "WARNING: the agent declared this buyer a private consumer (consumer VAT, no reverse charge), but the org's data says business.",
        ...evidence.slice(0, 5).map((e) => `- ${e}`),
        "Approve only if you know the buyer is a private person; otherwise reject and add the buyer's VAT number.",
      ],
    }),
    current_payload: payload,
  })
  return approval.auto_approved
    ? null
    : { status: "pending_approval", approval_id: approval.approval_id }
}

/**
 * One customer, one issuer (issuer-guard.ts): an invoice draft for a customer a live Stripe
 * subscription bills is refused, in the preflight and in the handler alike, unless the call names
 * a person's statement of what else it bills. Never parked for approval: an agent's words are no
 * statement, and the refusal says the person states it in Invoicing. A Shopify order counts only
 * when Shopify confirms it. Answers the statement it passed on (the draft then holds it), or null.
 */
async function guardDraftIssuer(
  ctx: MutationsCtx,
  buyer: { contactId: string | null; email: string | null },
  statementId: string | null | undefined,
  draftId: string | null,
  shopifyOrderId: unknown,
): Promise<UsableStatement | null> {
  const guard = await checkIssuerGuard(ctx as GuardCtx, {
    contactId: buyer.contactId,
    emails: [buyer.email],
    statementId,
    target: { kind: "invoice", id: draftId },
    shopifyOrderId,
  })
  if (!guard.ok) throw new Error(`${guard.error.error.code}: ${guard.error.error.message}`)
  return guard.statement ?? null
}

type DraftCreated = { draft_id: string } & ReturnType<typeof serializeDraftRow> & {
    run_row?: RunRowResult
    message?: string
  }

/** The run a new draft joins, checked before anything is written. */
async function runToJoin(ctx: MutationsCtx, runId: string): Promise<Row> {
  const run = (await ctx.db.findOne("recurring_runs", runId)) as Row | null
  if (!run)
    refuse(
      "run_not_found",
      `No month-end run ${runId}, so nothing was added. Read the runs with recurring_run_get.`,
    )
  if (run.status === "issued" || run.status === "nothing_to_issue") {
    refuse(
      "run_closed",
      `Month-end run ${runId} is ${String(run.status)}, so nothing was added to it. Make a separate invoice instead.`,
    )
  }
  return run
}

/** Whether a run already bills this customer: the same lines (a repeat) or other ones (a note). */
async function sameCustomerInRun(
  ctx: MutationsCtx,
  runId: string,
  customer: { contact: string | null; name: string | null },
  lines: DraftLine[],
): Promise<{ duplicateOf: string | null; alsoBilled: boolean }> {
  const sig = (
    ls: Array<{ description?: unknown; quantity?: unknown; unit_price_minor?: unknown }>,
  ) =>
    JSON.stringify(
      ls.map((l) => [String(l.description ?? ""), Number(l.quantity), String(l.unit_price_minor)]),
    )
  const wanted = sig(lines)
  let alsoBilled = false
  const items = (await ctx.db.findMany("recurring_run_items", {
    where: { run_id: runId },
    limit: 500,
  })) as Row[]
  for (const item of items) {
    if (item.state === "left_out") continue
    const doc = (await ctx.db.findOne("documents", String(item.document_id))) as Row | null
    if (!doc) continue
    const same =
      (customer.contact !== null && doc.counterparty_contact_id === customer.contact) ||
      (customer.name !== null &&
        String(doc.counterparty_name ?? "")
          .trim()
          .toLowerCase() === customer.name.trim().toLowerCase())
    if (!same) continue
    alsoBilled = true
    if (sig(await runDraftLines(ctx, String(doc.id))) === wanted)
      return { duplicateOf: String(doc.id), alsoBilled }
  }
  return { duplicateOf: null, alsoBilled }
}

/**
 * drafts_create as the tool runs it: a consumer declared against business evidence parks an
 * approval card first (parkConsumerDeclaration).
 */
export async function draftsCreateTool(
  ctx: MutationsCtx,
  input: DraftsCreateInput,
): Promise<DraftCreated | DraftParked | DraftOnCard> {
  const r = await createDraft(ctx, input, "tool")
  if ("preflight" in r) throw new Error("drafts_create: a tool run returned a preflight result")
  return r
}

/**
 * drafts_create's stage-time check (manifest `preflight`): the same createDraft run, stopped
 * before the insert and before any approval is parked, so a call the handler would refuse is
 * refused before a person is asked to decide it. Read-only.
 */
export async function draftsCreatePreflight(
  ctx: MutationsCtx,
  input: DraftsCreateInput,
): Promise<PreflightResult> {
  try {
    const r = await createDraft(ctx, input, "preflight")
    return toPreflightResult({
      ok: true,
      buyer: "preflight" in r ? r.buyer : null,
      reliesOnStatement: "preflight" in r && r.reliesOnStatement === true,
    })
  } catch (err) {
    return thrownToPreflight(err)
  }
}

/** Create a draft, for in-app callers that hold no approval to park (the tool runs draftsCreateTool). */
export async function draftsCreate(
  ctx: MutationsCtx,
  input: DraftsCreateInput,
): Promise<DraftCreated> {
  const r = await createDraft(ctx, input, "direct")
  if ("status" in r) throw new Error("approval_required: this draft needs a person's approval")
  if ("preflight" in r) throw new Error("drafts_create: a direct run returned a preflight result")
  // In-app callers draft from their own source (a card, a plan, a retainer) and name no project_id.
  if (r.draft_id === null)
    throw new Error(`drafts_create: a direct run resolved to a card: ${r.message}`)
  return r
}

const blankText = (v: unknown): boolean => typeof v !== "string" || v.trim() === ""

/**
 * A draft that names its customer by contact takes the recipient from that contact, as the
 * editor's contact picker does: its company or name, email, billing address and country, and the
 * VAT number recorded for it. A value the caller passed is never overwritten. Nothing is read when
 * every field is already given.
 */
async function withContactRecipient(
  ctx: MutationsCtx,
  input: DraftsCreateInput,
): Promise<DraftsCreateInput> {
  const contactId = input.counterparty_contact_id
  if (!contactId) return input
  const noAddress = blankText(input.counterparty_address) && blankText(input.billing_line1)
  const noCountry = blankText(input.counterparty_country) && blankText(input.billing_country_code)
  const wanted =
    blankText(input.counterparty_name) ||
    blankText(input.counterparty_email) ||
    blankText(input.counterparty_vat_id) ||
    noAddress ||
    noCountry
  if (!wanted) return input
  const r = await recipientOf(ctx, { contactId, companyId: null })
  return {
    ...input,
    counterparty_name: blankText(input.counterparty_name)
      ? r.counterparty_name
      : input.counterparty_name,
    counterparty_email: blankText(input.counterparty_email)
      ? r.counterparty_email
      : input.counterparty_email,
    counterparty_vat_id: blankText(input.counterparty_vat_id)
      ? r.counterparty_vat_id
      : input.counterparty_vat_id,
    counterparty_address: noAddress ? r.counterparty_address : input.counterparty_address,
    counterparty_country: noCountry ? r.counterparty_country : input.counterparty_country,
    ...(noAddress
      ? {
          billing_line1: r.billing_line1,
          billing_line2: r.billing_line2,
          billing_postcode: r.billing_postcode,
          billing_city: r.billing_city,
        }
      : {}),
    ...(noCountry || (noAddress && blankText(input.billing_country_code))
      ? { billing_country_code: r.billing_country_code }
      : {}),
  }
}

const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The project a draft bills, when the caller names one: a project the person can read through
 * projects' own read, else a typed refusal before anything is drafted or an approval parked.
 * A purchase order bills a supplier, never a client project. Also the person's own planned vs
 * done card of that project still waiting for its Create invoice, when there is one.
 */
async function billedProjectOrRefuse(
  ctx: MutationsCtx,
  input: { type: DocumentType; project_id?: string | null },
  outcome = "Nothing was drafted.",
): Promise<{ id: string; openCard: OpenCard | null } | null> {
  const raw = input.project_id
  if (raw === undefined || raw === null || raw === "") return null
  if (input.type === "purchase_order")
    refuse("invalid_project", `A purchase order bills a supplier, not a client project. ${outcome}`)
  if (typeof raw !== "string" || !PROJECT_ID.test(raw))
    refuse("invalid_project", `project_id ${String(raw)} is not a project id. ${outcome}`)
  const read = await readMilestones(ctx, raw, [])
  if (!read)
    refuse(
      "project_unreadable",
      `Project ${raw} could not be read: check the id with the projects search. ${outcome}`,
    )
  return { id: raw, openCard: read.openCard }
}

/**
 * A drafts_create for an invoice of a project whose planned vs done card (the person's own, with
 * work to bill and no invoice yet) waits for its Create invoice: that button drafts this period's
 * invoice, so a second one made here would bill the same work twice. The call is not refused: it
 * resolves to the card, drafts nothing, and says how the invoice gets made. A month-end run's row
 * is its schedule's own invoice, and a quote or proforma bills nothing the card bills.
 */
export interface DraftOnCard {
  draft_id: null
  drafted: false
  reconcile_card: { reconciliation_id: string; from: string | null; to: string | null }
  message: string
}

function onOpenCard(
  input: { type: DocumentType; run_id?: string | null },
  project: { id: string; openCard: OpenCard | null } | null,
): DraftOnCard | null {
  const card = project?.openCard
  if (!project || !card || input.type !== "invoice" || input.run_id) return null
  const period = card.from && card.to ? ` for ${card.from} to ${card.to}` : ""
  return {
    draft_id: null,
    drafted: false,
    reconcile_card: { reconciliation_id: card.reconciliationId, from: card.from, to: card.to },
    message: `This invoice is made from the planned vs done card${period} of project ${project.id} (reconciliation ${card.reconciliationId}), which has no invoice yet: pressing Create invoice on that card drafts it with the period's lines, so no second draft was made here. Point the person to that card; anything else the project bills goes on its draft once it exists (drafts_update).`,
  }
}

/**
 * The project a drafts_update names: checked as drafts_create checks it, against the draft's own
 * type. A draft that bills a billing plan step (an advance or the final invoice) keeps its
 * project: the plan belongs to it. The company follows at issue (the contact's, else the
 * project's), as for a new draft.
 */
async function draftProjectOrRefuse(
  ctx: MutationsCtx,
  draftId: string,
  projectId: string | null,
): Promise<string | null> {
  const existing = await getDraft(ctx.db, draftId)
  if (!existing) throw new Error(`not_found: draft ${draftId}`)
  const current = existing.source?.billing_project_id ?? null
  const next = projectId === "" ? null : projectId
  if (next === current) return current
  const role = existing.source?.invoice_role
  if (current && (role === "advance" || role === "final"))
    refuse(
      "invalid_project",
      `Draft ${draftId} is the ${role} invoice of project ${current}'s billing plan, so its project cannot change. Nothing was changed. Discard it and draft from the other project's plan instead.`,
    )
  const project = await billedProjectOrRefuse(
    ctx,
    { type: existing.type, project_id: next },
    `Draft ${draftId} was not changed.`,
  )
  return project?.id ?? null
}

async function createDraft(
  ctx: MutationsCtx,
  given: DraftsCreateInput,
  mode: DraftRunMode,
): Promise<DraftCreated | DraftParked | DraftOnCard | PreflightPassed> {
  if (!VALID_TYPES.includes(given.type)) {
    throw new Error(`invalid_type: ${given.type}`)
  }
  const input = await withContactRecipient(ctx, given)
  const project = await billedProjectOrRefuse(ctx, input)
  const onCard = onOpenCard(input, project)
  if (onCard) return mode === "preflight" ? { preflight: "passed", buyer: null } : onCard
  const projectId = project?.id ?? null
  // Resolve the issuer profile up front — `documents.issuer_profile_id` is NOT
  // NULL, so an absent id must be defaulted (single-issuer org) or turned into a
  // TYPED error BEFORE the insert, never let through as a raw 23502 the agent
  // reads only as "Tool execution failed".
  const joining = input.run_id ? await runToJoin(ctx, input.run_id) : null
  if (joining && input.type !== "invoice")
    refuse(
      "invalid_type",
      `A month-end run bills invoices, so a ${input.type} draft was not added.`,
    )
  const issuerResolution = await resolveIssuerProfileOrError(
    ctx.db,
    joining ? String(joining.issuer_profile_id) : input.issuer_profile_id,
    ctx,
  )
  if (!issuerResolution.ok) {
    throw new Error(`${issuerResolution.error.error.code}: ${issuerResolution.error.error.message}`)
  }
  const resolvedIssuer = issuerResolution.issuer
  // `documents.currency` is NOT NULL. An explicit `currency` param wins (the
  // agent sets it to a Shopify order's currency when reconciling); otherwise it
  // derives from the resolved issuer profile's default_currency. (Without a value
  // a draft with no explicit currency 500s with a not-null violation; surfaced by
  // the chaos finance actor.)
  let currency = input.currency
  if (!currency) {
    const rows = await ctx.db.findMany("issuer_profiles", {
      where: { id: resolvedIssuer.id },
      limit: 1,
    })
    const issuerRow = rows[0] as Record<string, unknown> | undefined
    const dc = issuerRow?.default_currency
    if (typeof dc === "string" && dc) currency = dc
  }
  // IDEMPOTENCY — one invoice per Shopify order. When the caller links a shopify_order_id, refuse a
  // SECOND document for an order that already has one: a looping/retrying agent (re-running orders_search
  // and re-issuing each turn) would otherwise double-bill the customer (the bf-batch ~35-duplicate-approval
  // failure). The partial UNIQUE constraint on documents.shopify_order_id is the DB backstop for the race;
  // this pre-check turns the would-be duplicate into a CLEAR, agent-readable error (naming the existing
  // document) so the agent learns the order is already invoiced and stops the loop, instead of a raw 500.
  // Only an invoice draft is a second invoice: a quote, proforma or credit note draft for the
  // order is not, and the guard counts invoices only.
  if (input.shopify_order_id && input.type === "invoice") {
    await assertNoLiveInvoiceForOrder(ctx.db, input.shopify_order_id)
  }
  // BL-44: route a destination country the agent put in the informational `tax_treatment` onto the
  // field of record `counterparty_country` before persisting (it drives the issue-time tax rate).
  const { counterparty_country, tax_treatment } = liftMisplacedCountry({
    counterparty_country: input.counterparty_country ?? null,
    tax_treatment: input.tax_treatment ?? null,
  })
  // Typed prices are gross under an issuer with prices_include_tax: store the NET price the
  // document model expects, so the draft, its preview totals and the issued document agree.
  // EXCEPT credit_note: its items are reversal amounts mirroring an already-net original
  // invoice (credit_note_create_and_issue's own documented contract — "lines commonly carry
  // NEGATIVE unit_price_minor mirroring what is reversed on the original invoice"), never a
  // typed retail price, so dividing included tax out of them here would corrupt the mirrored
  // amount. Applying it anyway would also make the two documented credit-note creation paths
  // (this draft route and the direct credit_note_create_and_issue, which never converts)
  // disagree on the SAME conceptual input under an inclusive issuer.
  const guarded = await guardDraftBuyer(ctx, {
    type: input.type,
    issuerCountry: resolvedIssuer.country,
    counterparty_country,
    counterparty_contact_id: input.counterparty_contact_id ?? null,
    counterparty_name: input.counterparty_name ?? null,
    counterparty_email: input.counterparty_email ?? null,
    counterparty_address: input.counterparty_address ?? null,
    counterparty_vat_id: input.counterparty_vat_id ?? null,
    customer_kind: input.customer_kind ?? null,
    buyer_is_consumer: input.buyer_is_consumer === true,
  })
  const counterpartyVatId = guarded.vat
  // Lines and notes are validated BEFORE any approval is parked: a person must never approve a
  // draft whose lines or notes the insert then refuses.
  // A month-end run bills services: a line added to it with no kind is one.
  const normalisedItems = normaliseDraftLines(input.items ?? []).map((l) =>
    joining && l.line_kind === undefined ? { ...l, line_kind: "service" as const } : l,
  )
  const draftLines =
    input.type === "credit_note"
      ? normalisedItems
      : netLinesForIssuer(normalisedItems, resolvedIssuer, {
          issuer_country: resolvedIssuer.country,
          counterparty_country,
          has_vat_id: !!counterpartyVatId,
        })
  const notes = normaliseNotesOrThrow(input.notes) ?? null
  // A row added to a run: the same customer with the same lines is refused, so a retry never bills twice.
  const inRun = joining
    ? await sameCustomerInRun(
        ctx,
        String(joining.id),
        { contact: input.counterparty_contact_id ?? null, name: input.counterparty_name ?? null },
        draftLines,
      )
    : null
  if (joining && inRun?.duplicateOf && input.allow_duplicate !== true) {
    refuse(
      "already_in_run",
      `Month-end run ${String(joining.id)} already bills this customer these lines (draft ${inRun.duplicateOf}), so nothing was added. Change that draft with drafts_update, or pass allow_duplicate if the customer is really billed twice.`,
    )
  }
  const statement =
    input.type === "invoice"
      ? await guardDraftIssuer(
          ctx,
          {
            contactId: input.counterparty_contact_id ?? null,
            email: input.counterparty_email ?? null,
          },
          input.billsOtherStatementId,
          null,
          input.shopify_order_id,
        )
      : null
  const reliesOnStatement = statement !== null
  if (mode === "preflight") return { preflight: "passed", buyer: guarded.facts, reliesOnStatement }
  if (joining && mode === "tool") {
    const said = statementLine(statement)
    const parkedRun = await parkForPerson(
      ctx as EditCtx,
      "invoicing:drafts_create",
      `Add ${input.counterparty_name ?? "a customer"} to the month-end run`,
      input,
      said ? [said] : [],
    )
    if (parkedRun) return { status: "pending_approval", approval_id: parkedRun.approval_id }
  }
  const parked =
    mode === "tool"
      ? await parkConsumerDeclaration(
          ctx,
          "invoicing:drafts_create",
          guarded.facts,
          input.counterparty_name ?? null,
          input,
        )
      : consumerDeclaredAgainstEvidence(guarded.facts) && !ctx.approval
        ? { status: "pending_approval" as const, approval_id: null }
        : null
  if (parked) return parked
  const draft = await insertDraftRow(ctx.db, {
    type: input.type,
    counterparty_contact_id: input.counterparty_contact_id,
    counterparty_name: input.counterparty_name ?? null,
    counterparty_address: input.counterparty_address ?? null,
    counterparty_shipping_address: input.counterparty_shipping_address ?? null,
    counterparty_shipping_name: input.counterparty_shipping_name ?? null,
    counterparty_vat_id: counterpartyVatId,
    counterparty_email: input.counterparty_email ?? null,
    counterparty_country,
    tax_treatment,
    issuer_profile_id: resolvedIssuer.id,
    currency: currency ?? "EUR",
    incoterm: input.incoterm ?? "DAP",
    due_at: input.due_at ?? null,
    // The order link lives on `external_refs` as well as the draft's own column:
    // issuing writes a NEW document row from the draft's external_refs and then
    // deletes the draft, so a link held ONLY in the column would be lost the
    // moment the invoice was issued -- taking the order-number PDF line, the
    // by-order search, and the one-invoice-per-order idempotency check with it.
    external_refs: {
      ...(input.shopify_order_id ? { shopify_order_id: input.shopify_order_id } : {}),
      ...(input.shopify_order_number ? { shopify_order_number: input.shopify_order_number } : {}),
      ...(input.po_number ? { po_number: input.po_number } : {}),
      ...(input.buyer_is_consumer === true ? { buyer_is_consumer: true } : {}),
      // The evidence a person approved the consumer declaration against, shown again on the
      // issue card.
      ...(consumerDeclaredAgainstEvidence(guarded.facts)
        ? { buyer_is_consumer_evidence: guarded.facts?.consumer_override_evidence ?? [] }
        : {}),
    },
    shopify_order_id: input.shopify_order_id ?? null,
    shopify_order_number: input.shopify_order_number ?? null,
    po_number: input.po_number ?? null,
    // Normalised at the boundary (trim, blank -> null, length cap): the draft is what the
    // issue path copies onto the document, so a bad value must never get this far.
    notes,
    customer_kind: input.customer_kind ?? null,
    operation_category: input.operation_category ?? null,
    billing_line1: input.billing_line1 ?? null,
    billing_line2: input.billing_line2 ?? null,
    billing_postcode: input.billing_postcode ?? null,
    billing_city: input.billing_city ?? null,
    billing_country_code: input.billing_country_code ?? null,
    lines: draftLines,
    billing_project_id: projectId,
  })
  // The person's statement is held by this draft from now on: no other draft may use it.
  if (statement) await bindStatement(ctx, statement, draft.id)
  // Kernel audit trail — a brand new draft entering the document lifecycle.
  await ctx.emit({
    entity: "document",
    action: "created",
    entityId: draft.id,
    data: {
      document_id: draft.id,
      type: draft.type,
      number: null,
      status: "draft",
    },
  })
  if (joining)
    return joinRun(ctx, joining, draft, inRun?.alsoBilled === true, input.run_period ?? null)
  // Return the persisted draft (lines included), not just an opaque id — mirroring drafts_update.
  // A one-shot drafts_create otherwise left the agent with NO tool-backed view of what it created,
  // so it narrated lines/HS-codes from memory and the judge had no evidence the export invoice
  // genuinely "carries" the per-line customs facts (incl. a lifted hs_code). draft_id is kept for
  // backward compatibility; the serialized body adds id/lines/customs facts the caller can read back.
  return { draft_id: draft.id, ...serializeDraftRow(draft) }
}

/** The due date and operation type of an added row whose caller gave none. */
async function addedRowTerms(ctx: MutationsCtx, run: Row, draft: DraftRow): Promise<Row> {
  const out: Row = {}
  if (!draft.due_at) {
    const issuer: { id: string; timezone?: string | null; default_payment_terms_days?: unknown } =
      (await findIssuerProfile(ctx.db, draft.issuer_profile_id)) ?? {
        id: draft.issuer_profile_id,
      }
    const terms = await paymentTermsOf(ctx.db, {
      issuer,
      contactId: draft.counterparty_contact_id,
      externalRefs: draft.external_refs,
    })
    // Added after the issue day, it is due counted from today: it issues no earlier.
    const zone = issuer.timezone || "UTC"
    const today = (await ctx.time.civil({ timezone: zone })).date
    const issueOn = dayOf(run.issue_on) as string
    const countedFrom = today > issueOn ? today : issueOn
    out.due_at = dueOn(countedFrom, terms.days)
    out.external_refs = { ...(draft.external_refs ?? {}), due_counted_from: countedFrom }
  }
  if (!draft.operation_category) {
    const { category } = operationCategory(draft.lines, { authoritative: false })
    out.operation_category = category ?? "services"
    out.operation_category_source = "explicit"
  }
  return out
}

/** The last day of a `YYYY-MM` month, `YYYY-MM-DD`. */
function lastDayOfMonth(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number]
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`
}

/** Make a new draft a row of its run: an added row, keyed by its item, then the card follows. */
async function joinRun(
  ctx: MutationsCtx,
  run: Row,
  draft: DraftRow,
  alsoBilled: boolean,
  workMonth: string | null,
): Promise<DraftCreated> {
  const runId = String(run.id)
  const items = (await ctx.db.findMany("recurring_run_items", {
    where: { run_id: runId },
    orderBy: { position: "asc" },
    limit: 500,
  })) as Row[]
  const first = items[0]
  const issueOn = dayOf(run.issue_on) as string
  // Forgotten work belongs to the month it was done in, which the person names; else the run's.
  const month = workMonth && /^\d{4}-(0[1-9]|1[0-2])$/.test(workMonth) ? workMonth : null
  const periodKey = month ?? (first ? String(first.period_key) : issueOn.slice(0, 7))
  const periodStart = month
    ? `${month}-01`
    : first
      ? dayOf(first.period_start)
      : `${issueOn.slice(0, 7)}-01`
  const periodEnd = month ? lastDayOfMonth(month) : first ? dayOf(first.period_end) : issueOn
  const position = items.reduce((m, i) => Math.max(m, Number(i.position ?? 0)), 0) + 1
  const inserted = (await ctx.db.insert("recurring_run_items", {
    run_id: runId,
    source: "added",
    schedule_id: null,
    schedule_version: null,
    period_key: periodKey,
    period_start: periodStart,
    period_end: periodEnd,
    document_id: draft.id,
    position,
    state: "ready",
    note: ["Added", ...(alsoBilled ? ["Also billed in this run"] : [])].join(" · "),
  })) as Row
  const itemId = String(inserted.id)
  const terms = await addedRowTerms(ctx, run, draft)
  await ctx.db.update("documents", draft.id, {
    external_ref: `recurring:added:${itemId}`,
    // An added row bills the period of its work (the run's unless named), is due by its customer's terms from the run's issue day,
    // and has the operation type its lines give: what the card shows is what issues.
    ...terms,
    service_period_start: periodStart,
    service_period_end: periodEnd,
    external_refs: {
      ...((terms.external_refs as Row | undefined) ?? draft.external_refs ?? {}),
      period_key: periodKey,
      period_start: periodStart,
      period_end: periodEnd,
      recurring_run_item_id: itemId,
      recurring_run_id: runId,
    },
  })
  await logRunEdit(ctx as EditCtx, draft.id, {
    kind: "added",
    fields: [{ field: "row", from: null, to: "added" }],
    applies: null,
  })
  const r = await afterRunWrite(ctx as EditCtx, itemId, {
    extraNotes: alsoBilled
      ? ["Also billed in this run: the customer already has another row in it."]
      : [],
  })
  const fresh = await getDraft(ctx.db, draft.id)
  return {
    draft_id: draft.id,
    ...serializeDraftRow(fresh ?? draft),
    run_row: r,
    message: `Added draft ${draft.id} to month-end run ${runId} as row ${itemId}; the row is ${r.item_state}. The run now approves ${r.approve_count} invoice${r.approve_count === 1 ? "" : "s"} for ${r.approve_total_minor} minor units.`,
  }
}

/**
 * Wire-safe view of a draft: bigint line prices → strings. The sandbox bridge JSON-serialises a
 * handler's return value, and `JSON.stringify` THROWS on a bigint — so returning a raw `DraftRow`
 * (whose `lines[].unit_price_minor` is a bigint from `loadDraftLines`) made drafts_update surface
 * an unparseable "[object Object]", hiding the result so the agent could neither confirm the update
 * nor read back the persisted lines (the export multi-step scenarios stalled here).
 */
function serializeDraftRow(d: DraftRow): Omit<DraftRow, "lines"> & {
  lines: Array<
    Omit<DraftLine, "unit_price_minor" | "discount_minor"> & {
      unit_price_minor: string
      discount_minor?: string
    }
  >
} {
  return {
    ...d,
    lines: d.lines.map(({ unit_price_minor, discount_minor, ...line }) => ({
      ...line,
      unit_price_minor: unit_price_minor.toString(),
      ...(discount_minor == null ? {} : { discount_minor: discount_minor.toString() }),
    })),
  }
}

type DraftUpdated = ReturnType<typeof serializeDraftRow>

/** drafts_update as the tool runs it (see draftsCreateTool). */
export async function draftsUpdateTool(
  ctx: MutationsCtx,
  input: DraftsUpdateInput,
): Promise<DraftUpdated | DraftParked | RunParked> {
  const r = await updateDraft(ctx, input, "tool")
  if ("preflight" in r) throw new Error("drafts_update: a tool run returned a preflight result")
  return r
}

/**
 * drafts_update's stage-time check (manifest `preflight`): the same updateDraft run, stopped
 * before the write and before any approval is parked. Read-only.
 */
export async function draftsUpdatePreflight(
  ctx: MutationsCtx,
  input: Parameters<typeof draftsUpdate>[1],
): Promise<PreflightResult> {
  try {
    const r = await updateDraft(ctx, input, "preflight")
    return toPreflightResult({
      ok: true,
      buyer: "preflight" in r ? r.buyer : null,
      reliesOnStatement: "preflight" in r && r.reliesOnStatement === true,
    })
  } catch (err) {
    return thrownToPreflight(err)
  }
}

/** drafts_update's input. `applies`, `put_back` and `if_unchanged_since` act on a month-end run's draft. */
export interface DraftsUpdateInput {
  draft_id: string
  patch?: Partial<Omit<DraftInsert, "lines">> & {
    lines?: DraftLineInput[]
    buyer_is_consumer?: boolean | null
  }
  applies?: "this_month" | "from_now_on"
  put_back?: boolean
  if_unchanged_since?: string
  /** A person's statement of what this invoice bills when the new buyer also pays a live Stripe
   *  subscription (issuer-guard.ts), by id: only a person writes it. */
  billsOtherStatementId?: string | null
}

/** Update a draft, for in-app callers that hold no approval to park (the tool runs draftsUpdateTool). */
export async function draftsUpdate(
  ctx: MutationsCtx,
  input: DraftsUpdateInput,
): Promise<DraftUpdated> {
  const r = await updateDraft(ctx, input, "direct")
  if ("status" in r)
    throw new Error("approval_required: this draft change needs a person's approval")
  if ("preflight" in r) throw new Error("drafts_update: a direct run returned a preflight result")
  return r
}

type RunParked = { status: "pending_approval"; approval_id: string | null; message: string }
type RunUpdated = DraftUpdated & { run_row: RunRowResult; message: string }

/** The patch keys that change who is billed, what, or when: on a scheduled row they ask how far. */
const TERMS_KEYS = [
  "counterparty_contact_id",
  "counterparty_name",
  "counterparty_address",
  "counterparty_country",
  "counterparty_vat_id",
  "counterparty_email",
  "customer_kind",
  "billing_line1",
  "billing_line2",
  "billing_postcode",
  "billing_city",
  "billing_country_code",
  "due_at",
  "currency",
  "lines",
]

/** Every field a drafts_update patch changes. Anything else in a patch is refused by name. */
export const PATCH_FIELDS: ReadonlySet<string> = new Set([
  "type",
  "lines",
  ...TERMS_KEYS,
  "buyer_is_consumer",
  "counterparty_shipping_address",
  "counterparty_shipping_name",
  "tax_treatment",
  "issuer_profile_id",
  "incoterm",
  "external_refs",
  "notes",
  "po_number",
  "operation_category",
  "project_id",
  "billing_project_id",
])

/**
 * A patch naming a field drafts_update does not change is refused before anything is read or
 * written: a success would report a change that was never made. `items` is what drafts_create
 * calls the lines.
 */
function refuseUnknownFields(draftId: string, patch: unknown): void {
  const unknown = Object.keys((patch ?? {}) as object).filter((k) => !PATCH_FIELDS.has(k))
  if (unknown.length === 0) return
  const named = unknown.map((k) => `"${k}"`).join(", ")
  refuse(
    "unknown_field",
    `The patch names ${named}, which drafts_update does not change, so draft ${draftId} was not changed at all.` +
      (unknown.includes("items") ? ` The lines of a draft are patch.lines.` : "") +
      ` A patch may hold: ${[...PATCH_FIELDS].join(", ")}.`,
  )
}

const ADDRESS_KEYS = [
  "counterparty_address",
  "billing_line1",
  "billing_postcode",
  "billing_city",
  "billing_country_code",
]

function blank(v: unknown): boolean {
  return v === null || v === undefined || String(v).trim() === ""
}

/** The schedule's own form of a draft's terms, for "from now on". */
async function schedulePatchFrom(ctx: MutationsCtx, rd: RunDraft, applies: Applies): Promise<Row> {
  const draft = (await ctx.db.findOne("documents", String(rd.draft.id))) as Row
  const lines = await runDraftLines(ctx, String(draft.id))
  const label = String(rd.run.period_label ?? "")
  // A line with no rate of its own is taxed at issue by the draft's treatment. The schedule keeps
  // a rate on every line, so it takes that one: never 0, which would bill the next months untaxed.
  const unrated = lines.some((l) => l.tax_rate_bp === null || l.tax_rate_bp === undefined)
  const issuer = unrated
    ? await findIssuerProfile(ctx.db, String(draft.issuer_profile_id ?? ""))
    : null
  const refs = (draft.external_refs ?? {}) as Row
  const taxCountry =
    typeof refs.tax_country === "string" && refs.tax_country.trim() !== ""
      ? refs.tax_country
      : ((draft.counterparty_country as string | null) ?? null)
  const classification = issuer
    ? classifyLines(
        {
          issuer_country: issuer.country,
          counterparty_country: taxCountry,
          has_vat_id: !!draft.counterparty_vat_id,
        },
        lines.map((l) => ({ line_kind: (l.line_kind as string | null) ?? "service" })),
      )
    : null
  const rateOf = (l: Row): number => {
    if (l.tax_rate_bp !== null && l.tax_rate_bp !== undefined) return Number(l.tax_rate_bp)
    if (!classification)
      return refuse(
        "rate_unknown",
        `A line of draft ${String(draft.id)} has no VAT rate and its issuer could not be read, so the schedule was not changed. Give the line its tax_rate_bp.`,
      )
    return lineRateBp(classification, { line_kind: (l.line_kind as string | null) ?? "service" })
  }
  const patch: Row = {
    applies,
    // The schedule's version this change was made on: approval writes it only onto that version.
    base_version: Number(rd.schedule?.version ?? 1),
    lines: lines.map((l) => ({
      description: label
        ? String(l.description ?? "")
            .split(label)
            .join("{period}")
        : String(l.description ?? ""),
      qty: Number(l.quantity),
      unit_price_minor: Number(l.unit_price_minor),
      vat_bp: rateOf(l),
      line_kind: l.line_kind ?? "service",
    })),
  }
  if (typeof draft.counterparty_contact_id === "string" && draft.counterparty_contact_id)
    patch.contact_id = draft.counterparty_contact_id
  const due = dayOf(draft.due_at)
  const issueOn = dayOf(rd.run.issue_on)
  if (due && issueOn) {
    // A date-only ISO string parses as UTC midnight.
    const days = Math.round((Date.parse(due) - Date.parse(issueOn)) / 86_400_000)
    if (days === 0) patch.due_rule = "on_issue"
    else if (days === 30) patch.due_rule = "days_30"
    else if (days > 0) {
      patch.due_rule = "days_n"
      patch.due_days = days
    }
  }
  return patch
}

/**
 * A month-end row's draft: the one door through which a row changes. Every change is checked here,
 * whoever makes it, and the answer names the row, the run's new totals and what to tell.
 */
async function updateRunDraft(
  ctx: MutationsCtx,
  input: DraftsUpdateInput,
  mode: DraftRunMode,
  rd: RunDraft,
): Promise<RunUpdated | RunParked | DraftParked | PreflightPassed> {
  const ectx = ctx as EditCtx
  if (rd.item.state === "issued" || rd.draft.status !== "draft") issuedRefusal(rd)
  await refuseOnceIssuing(ectx, rd)
  await checkUnchangedSince(ctx, rd, input.if_unchanged_since)
  const patch = input.patch ?? {}
  const keys = Object.keys(patch)
  const scheduled = rd.item.source !== "added" && rd.schedule !== null
  const termsTouched = keys.some((k) => TERMS_KEYS.includes(k))
  const draftId = String(rd.draft.id)
  if (
    scheduled &&
    termsTouched &&
    input.applies !== "this_month" &&
    input.applies !== "from_now_on"
  ) {
    refuse(
      "applies_required",
      `Draft ${draftId} is a scheduled row of a month-end run, and this change touches its customer, lines or due date; nothing was changed. Ask: this month only, or from now on? Then pass applies this_month or from_now_on. A note or PO reference never asks.`,
    )
  }
  if (input.applies === "from_now_on") {
    if (!scheduled)
      refuse(
        "no_schedule",
        `Draft ${draftId} was added to the run by hand and has no schedule, so "from now on" has nothing to change; nothing was changed. Save it for this month only.`,
      )
    if (typeof patch.currency === "string" && patch.currency !== rd.draft.currency) {
      refuse(
        "schedule_has_no_currency",
        `A schedule bills in its issuer's currency, so a currency change cannot apply from now on; nothing was changed. Change the currency for this month only, or not at all.`,
      )
    }
    const turn = await turnOf(ectx)
    if (turn.agentId !== null && rd.schedule?.issue_mode === "auto") {
      refuse(
        "schedule_issues_by_itself",
        `The schedule of draft ${draftId} issues by itself, so no later card would show a change from now on; nothing was changed. Change the schedule with recurring_schedule_update, which a person approves.`,
      )
    }
  }
  // An address an agent found for a row that has none is only a suggestion: a person uses it.
  const turn = await turnOf(ectx)
  const addressGiven = keys.some((k) => ADDRESS_KEYS.includes(k) && !blank((patch as Row)[k]))
  const lacksAddress = blank(rd.draft.counterparty_address) && blank(rd.draft.billing_line1)
  if (turn.agentId !== null && addressGiven && lacksAddress && !ctx.approval) {
    if (mode === "preflight") return { preflight: "passed", buyer: null }
    const suggestion: Row = { found_by_agent: turn.agentId, at: new Date().toISOString() }
    for (const k of ADDRESS_KEYS) if (k in patch) suggestion[k] = (patch as Row)[k]
    await ctx.db.update("recurring_run_items", String(rd.item.id), { fix_suggestion: suggestion })
    const draft = await getDraft(ctx.db, draftId)
    if (!draft) throw new Error(`not_found: draft ${draftId}`)
    const r = await afterRunWrite(ectx, String(rd.item.id))
    return {
      ...serializeDraftRow(draft),
      run_row: {
        ...r,
        notes: [
          "The address you found is stored as a suggestion on the row; nothing else changed. A person uses it with Use it on the row.",
        ],
      },
      message: `Draft ${draftId} is unchanged: the address is a suggestion until a person uses it.`,
    }
  }
  if (mode === "preflight") {
    if (keys.length > 0) await updatePlainDraft(ctx, { draft_id: draftId, patch }, "preflight")
    return { preflight: "passed", buyer: null }
  }
  if (mode === "tool") {
    const what = input.put_back
      ? `Put ${String(rd.draft.counterparty_name ?? draftId)} back into the month-end run`
      : `Change ${String(rd.draft.counterparty_name ?? draftId)}'s month-end draft`
    const parked = await parkForPerson(ectx, "invoicing:drafts_update", what, input)
    if (parked) return parked
  }
  const beforeLines = await runDraftLines(ctx, draftId)
  const notes: string[] = []
  let keptPastEnd = false
  if (input.put_back) {
    const back = await putBack(ectx, rd)
    keptPastEnd = back.endsBefore
    if (back.restoredEndsOn !== undefined)
      notes.push(`The schedule's end is back to ${back.restoredEndsOn ?? "none"}.`)
    if (back.restoredRows > 0)
      notes.push(
        `Its row${back.restoredRows === 1 ? "" : "s"} in ${back.restoredRows === 1 ? "a later month-end run is" : `${back.restoredRows} later month-end runs are`} back in ${back.restoredRows === 1 ? "its run" : "their runs"} too.`,
      )
  }
  if (keys.length > 0) {
    const written = await updatePlainDraft(ctx, { draft_id: draftId, patch }, mode)
    if ("status" in written) return written
  }
  // A person's address on a row: it goes on the schedule's contact as its billing address too.
  // A schedule whose person was deleted has none to keep the address on.
  const scheduleContact =
    typeof rd.schedule?.contact_id === "string" && rd.schedule.contact_id !== ""
      ? rd.schedule.contact_id
      : null
  if (turn.agentId === null && addressGiven && scheduleContact) {
    notes.push(await billingAddressToContact(ctx, scheduleContact, patch as Row))
  }
  if (addressGiven)
    await ctx.db.update("recurring_run_items", String(rd.item.id), { fix_suggestion: null })
  // How far: "from now on" waits on the row until the run's approval writes it to the schedule.
  if (scheduled && input.applies === "from_now_on") {
    await ctx.db.update("recurring_run_items", String(rd.item.id), {
      schedule_patch: await schedulePatchFrom(ctx, rd, "from_now_on"),
    })
    notes.push(
      "From now on: the schedule takes this change when the run is approved, from its next period.",
    )
  } else if (scheduled && input.applies === "this_month") {
    const pending = rd.item.schedule_patch as Row | null
    if (pending && (typeof pending !== "object" || pending.written !== true)) {
      await ctx.db.update("recurring_run_items", String(rd.item.id), { schedule_patch: null })
    }
  }
  const after = (await ctx.db.findOne("documents", draftId)) as Row
  const fields = draftDiff(rd.draft, beforeLines, after, await runDraftLines(ctx, draftId))
  if (input.put_back) fields.push({ field: "state", from: rd.item.state, to: "back in the run" })
  await logRunEdit(ectx, draftId, {
    kind: input.put_back ? "put_back" : "edit",
    fields,
    applies: scheduled ? (input.applies ?? null) : null,
  })
  const r = await afterRunWrite(ectx, String(rd.item.id), {
    putBack: input.put_back === true,
    extraNotes: notes,
    ...(input.put_back
      ? {
          noteRemove: [LAST_INVOICE, SCHEDULE_PAUSED, SCHEDULE_ENDED],
          // Put back while its schedule is paused or ended: the row issues with the run anyway.
          ...(rd.schedule?.status === "paused" || rd.schedule?.status === "ended" || keptPastEnd
            ? { noteAdd: [KEPT_AFTER_STOP] }
            : {}),
        }
      : {}),
  })
  const draft = await getDraft(ctx.db, draftId)
  if (!draft) throw new Error(`not_found: draft ${draftId}`)
  const changed = fields.map((f) => f.field).join(", ") || "nothing"
  return {
    ...serializeDraftRow(draft),
    run_row: r,
    message: `Draft ${draftId} saved (${changed}); the row is ${r.item_state}. The run now approves ${r.approve_count} invoice${r.approve_count === 1 ? "" : "s"} for ${r.approve_total_minor} minor units.`,
  }
}

/** Write a person's billing address on the contact; says what happened, never throws. */
async function billingAddressToContact(
  ctx: MutationsCtx,
  contactId: string,
  patch: Row,
): Promise<string> {
  const street = (patch.billing_line1 ?? patch.counterparty_address) as string | undefined
  try {
    const env = await ctx.executeTool("kernel:contacts_address_upsert", {
      contactId,
      role: "billing",
      ...(street ? { street1: String(street).slice(0, 200) } : {}),
      ...(patch.billing_postcode ? { postalCode: String(patch.billing_postcode) } : {}),
      ...(patch.billing_city ? { city: String(patch.billing_city) } : {}),
      ...(typeof patch.billing_country_code === "string" &&
      /^[A-Za-z]{2}$/.test(patch.billing_country_code)
        ? { countryIso2: patch.billing_country_code }
        : {}),
    })
    if (env.status === "completed") {
      const res = env.result as { status?: string; approval_id?: string } | null
      return res?.status === "pending_approval"
        ? `The contact's billing address waits for approval ${res.approval_id ?? ""}; the draft has it already.`.replace(
            "  ",
            " ",
          )
        : "The address is also the contact's billing address now."
    }
    return `The draft has the address, but the contact's billing address was not saved: ${env.status === "error" ? env.error.message : "no answer"}.`
  } catch (err) {
    return `The draft has the address, but the contact's billing address was not saved: ${err instanceof Error ? err.message : String(err)}.`
  }
}

async function updateDraft(
  ctx: MutationsCtx,
  input: DraftsUpdateInput,
  mode: DraftRunMode,
): Promise<DraftUpdated | DraftParked | PreflightPassed | RunUpdated | RunParked> {
  refuseUnknownFields(input.draft_id, input.patch)
  // A new buyer on an invoice draft meets the issuer guard, as a new draft does.
  const p = input.patch ?? {}
  let statement: UsableStatement | null = null
  if ("counterparty_contact_id" in p || "counterparty_email" in p) {
    const current = await getDraft(ctx.db, input.draft_id)
    if (current && current.type === "invoice") {
      statement = await guardDraftIssuer(
        ctx,
        {
          contactId:
            ("counterparty_contact_id" in p
              ? p.counterparty_contact_id
              : current.counterparty_contact_id) ?? null,
          email:
            ("counterparty_email" in p ? p.counterparty_email : current.counterparty_email) ?? null,
        },
        input.billsOtherStatementId,
        input.draft_id,
        current.shopify_order_id ?? current.external_refs?.shopify_order_id,
      )
    }
  }
  const reliesOnStatement = statement !== null
  if ("lines" in p || "currency" in p || "type" in p || "external_refs" in p) {
    const linked = (await ctx.db.findOne("documents", input.draft_id)) as Row | null
    const keyed = linked
      ? {
          id: input.draft_id,
          type: linked.type,
          currency: linked.currency,
          external_ref: (linked.external_ref as string | null) ?? null,
          external_refs: (linked.external_refs as Record<string, unknown> | null) ?? null,
        }
      : null
    const locked = keyed
      ? (billingDraftHeaderLockedError(keyed, p as Row) ??
        ("lines" in p ? cardLinesLockedError(keyed) : null) ??
        ("lines" in p && Array.isArray(p.lines)
          ? deductionLinesLockedError(
              input.draft_id,
              await loadDraftLines(ctx.db, input.draft_id),
              p.lines,
            )
          : null))
      : null
    if (locked) throw new Error(`${locked.error.code}: ${locked.error.message}`)
  }
  const rd = await runDraftOf(ctx, input.draft_id)
  const out = rd
    ? await updateRunDraft(ctx, input, mode, rd)
    : await updatePlainDraft(ctx, { draft_id: input.draft_id, patch: input.patch ?? {} }, mode)
  if ("preflight" in out) return { ...out, reliesOnStatement }
  // Changed: the draft holds the statement its new buyer passed on.
  if (statement && (out as { status?: unknown }).status !== "pending_approval")
    await bindStatement(ctx, statement, input.draft_id)
  if (rd) return out
  // The edit is in: an issue card still waiting on this draft is redrawn from it.
  if (!("preflight" in out) && !("approval_id" in out)) {
    const fresh = await getDraft(ctx.db, input.draft_id)
    if (fresh) await restageIssueApprovals(ctx, fresh)
  }
  return out
}

async function updatePlainDraft(
  ctx: MutationsCtx,
  // `lines` is the forgiving WIRE shape (DraftLineInput — unit_price_minor: bigint|string|number),
  // NOT the strict normalised DraftLine: documents_get returns unit_price_minor as a STRING, so the
  // agent's natural read→patch→write round-trip delivers a string here (BL-41). normaliseDraftLines
  // promotes it. Mirrors drafts_create's `items: DraftLineInput[]` and the DraftLineInput doc contract.
  input: {
    draft_id: string
    patch: Partial<Omit<DraftInsert, "lines">> & {
      lines?: DraftLineInput[]
      buyer_is_consumer?: boolean | null
    }
  },
  mode: DraftRunMode,
): Promise<DraftUpdated | DraftParked | PreflightPassed> {
  const {
    lines,
    buyer_is_consumer: buyerIsConsumerPatch,
    project_id: projectGiven,
    // The column's own name is the same request as `project_id`: it gets the same check, never
    // a raw write.
    billing_project_id: columnGiven,
    ...header
  } = input.patch as typeof input.patch & { project_id?: string | null }
  if (projectGiven !== undefined && columnGiven !== undefined && projectGiven !== columnGiven)
    refuse(
      "invalid_project",
      `The patch names two different projects (project_id and billing_project_id). Draft ${input.draft_id} was not changed. Pass project_id alone.`,
    )
  const projectPatch = projectGiven !== undefined ? projectGiven : columnGiven
  let patch: Partial<DraftInsert> = header
  if (projectPatch !== undefined) {
    patch = {
      ...patch,
      billing_project_id: await draftProjectOrRefuse(ctx, input.draft_id, projectPatch),
    }
  }
  let buyerFacts: BuyerVatFacts | null = null
  // Validated before any approval is parked (see createDraft).
  if ("notes" in header) normaliseNotesOrThrow(header.notes)
  if (lines) normaliseDraftLines(lines)
  if (mode === "preflight" && !(await getDraft(ctx.db, input.draft_id))) {
    throw new Error(`not_found: draft ${input.draft_id}`)
  }
  // A change to who the buyer is re-runs the intra-EU business-buyer guard on the merged draft.
  const BUYER_KEYS = [
    "counterparty_contact_id",
    "counterparty_name",
    "counterparty_address",
    "counterparty_vat_id",
    "counterparty_email",
    "counterparty_country",
    "customer_kind",
    "issuer_profile_id",
    "tax_treatment",
  ] as const
  if (buyerIsConsumerPatch !== undefined || BUYER_KEYS.some((k) => k in header)) {
    const existing = await getDraft(ctx.db, input.draft_id)
    if (!existing) throw new Error(`not_found: draft ${input.draft_id}`)
    const lifted = liftMisplacedCountry(header)
    const pick = <K extends (typeof BUYER_KEYS)[number]>(k: K) =>
      (k in lifted ? lifted[k] : existing[k]) ?? null
    const issuer = await findIssuerProfile(
      ctx.db,
      lifted.issuer_profile_id ?? existing.issuer_profile_id,
    )
    const refs = { ...(lifted.external_refs ?? existing.external_refs ?? {}) }
    const consumer =
      buyerIsConsumerPatch !== undefined
        ? buyerIsConsumerPatch === true
        : refs.buyer_is_consumer === true
    let facts: BuyerVatFacts | null = null
    if (issuer) {
      const guarded = await guardDraftBuyer(ctx, {
        type: lifted.type ?? existing.type,
        id: existing.id,
        issuerCountry: issuer.country,
        counterparty_country: pick("counterparty_country"),
        counterparty_contact_id: pick("counterparty_contact_id"),
        counterparty_name: pick("counterparty_name"),
        counterparty_email: pick("counterparty_email"),
        counterparty_address: pick("counterparty_address"),
        counterparty_vat_id: pick("counterparty_vat_id"),
        customer_kind: pick("customer_kind"),
        buyer_is_consumer: consumer,
      })
      facts = guarded.facts
      buyerFacts = facts
      const vat = guarded.vat
      if (vat && !pick("counterparty_vat_id")) patch = { ...patch, counterparty_vat_id: vat }
      const parked =
        mode === "preflight"
          ? null
          : mode === "tool"
            ? await parkConsumerDeclaration(
                ctx,
                "invoicing:drafts_update",
                facts,
                pick("counterparty_name"),
                input,
              )
            : consumerDeclaredAgainstEvidence(facts) && !ctx.approval
              ? { status: "pending_approval" as const, approval_id: null }
              : null
      if (parked) return parked
    }
    const hadEvidence = "buyer_is_consumer_evidence" in refs
    if (consumer) refs.buyer_is_consumer = true
    else delete refs.buyer_is_consumer
    if (consumer && consumerDeclaredAgainstEvidence(facts))
      refs.buyer_is_consumer_evidence = facts?.consumer_override_evidence ?? []
    else delete refs.buyer_is_consumer_evidence
    if (
      buyerIsConsumerPatch !== undefined ||
      lifted.external_refs ||
      hadEvidence ||
      "buyer_is_consumer_evidence" in refs
    ) {
      patch = { ...patch, external_refs: refs }
    }
  }
  if (lines) {
    const normalised = normaliseDraftLines(lines, "patch.lines")
    // A drafts_update line replacement is typed input exactly like drafts_create's `items` (the
    // manifest documents ONE rule for typed prices on quote/proforma/PO lines, with no carve-out
    // for update): under an issuer with `prices_include_tax`, the price the caller put in the
    // patch is gross and must be net-of-tax before it reaches `document_lines`, the same as at
    // create time. Without this, a drafts_update that sets a NEW price under an inclusive issuer
    // stored the gross figure untouched — issueDocument never re-derives it (netLinesForIssuer
    // only runs at the create/issue boundary), so the issued document, its PDF and any later
    // partial-reversal allocation were silently wrong.
    const existing = await getDraft(ctx.db, input.draft_id)
    if (!existing) {
      throw new Error(`not_found: draft ${input.draft_id}`)
    }
    const lifted = liftMisplacedCountry(header)
    const issuerProfileId = lifted.issuer_profile_id ?? existing.issuer_profile_id
    const issuer = await findIssuerProfile(ctx.db, issuerProfileId)
    const counterpartyCountry =
      "counterparty_country" in lifted ? lifted.counterparty_country : existing.counterparty_country
    const counterpartyVatId =
      patch.counterparty_vat_id ??
      ("counterparty_vat_id" in lifted ? lifted.counterparty_vat_id : existing.counterparty_vat_id)
    // credit_note items are reversal amounts, never typed retail prices — see the matching
    // comment in draftsCreate. Skip the conversion so this agrees with drafts_create and with
    // the direct credit_note_create_and_issue tool.
    const resolvedType = lifted.type ?? existing.type
    const netLines =
      issuer && resolvedType !== "credit_note"
        ? netLinesForIssuer(normalised, issuer, {
            issuer_country: issuer.country,
            counterparty_country: counterpartyCountry,
            has_vat_id: !!counterpartyVatId,
          })
        : normalised
    patch = { ...patch, lines: netLines }
  }
  if (mode === "preflight") return { preflight: "passed", buyer: buyerFacts }
  const updated = await updateDraftRow(ctx.db, input.draft_id, patch)
  // The PO reference has its own column, printed and searched: written with the rest.
  if ("po_number" in header) {
    const po =
      typeof header.po_number === "string" && header.po_number.trim() !== ""
        ? header.po_number.trim()
        : null
    await ctx.db.update("documents", input.draft_id, { po_number: po })
    return serializeDraftRow({ ...updated, po_number: po })
  }
  return serializeDraftRow(updated)
}

export async function draftsDiscard(
  ctx: MutationsCtx,
  input: { draft_id: string; applies?: "this_month" | "end_schedule"; ends_on?: string },
): Promise<DiscardResult | DiscardParked> {
  // Its approved run commits on a session (ownsTransactions): the discard is one commit, recorded
  // as soon as it lands, and a failure before it records that nothing changed.
  return underApprovalProtocol(ctx, "invoicing:drafts_discard", (landed) =>
    discardDraft(ctx, input, landed),
  )
}

async function discardDraft(
  ctx: MutationsCtx,
  input: { draft_id: string; applies?: "this_month" | "end_schedule"; ends_on?: string },
  landed: RecordLanded,
): Promise<DiscardResult | DiscardParked> {
  // A month-end run's draft is taken out through the run's own rules: how far, and what it leaves.
  const rd = await runDraftOf(ctx, input.draft_id)
  if (rd) return discardRunDraft(ctx as EditCtx, rd, input, landed)
  const row = (await ctx.db.findOne("documents", input.draft_id)) as Row | null
  if (!row) {
    await deleteDraftRow(ctx.db, input.draft_id)
    return { ok: true, itemState: null, notes: [] }
  }
  // The draft, its lines and the rows that hang off it go in ONE commit: all or nothing.
  const ops = [
    ...(String(row.status ?? "draft") === "draft" ? await dependentOps(ctx, row) : []),
    ...(await draftDeleteOps(ctx.db, input.draft_id)),
  ]
  await ctx.db.batch({ ops })
  await landed({ document_id: input.draft_id, discarded: true })
  await withdrawIssueApprovals(
    ctx,
    { id: input.draft_id, external_ref: (row.external_ref as string | null) ?? null },
    "discarded",
  )
  await raiseHeldApproval(ctx, { id: input.draft_id, billing_project_id: row.billing_project_id })
  // A draft made from a planned vs done card gives its month back: projects moves the
  // reconciliation to proposed and frees its claims (a lost call is healed by its sweep).
  await markReconciliation(
    ctx,
    {
      external_ref: (row.external_ref as string | null) ?? null,
      external_refs: (row.external_refs as Record<string, unknown> | null) ?? null,
    },
    { to: "released" },
  )
  return { ok: true, itemState: null, notes: [] }
}

/**
 * The rows that hang off a draft go with it: its activity report and annexes are deleted, an
 * advance deduction it reserved is released, a billing step it drafted is planned again. They
 * reference the draft with `restrict`, so they move before the draft's delete.
 */
async function dependentOps(ctx: MutationsCtx, row: Row): Promise<IssueBatchOp[]> {
  const id = String(row.id)
  const ops: IssueBatchOp[] = []
  for (const table of ["activity_reports", "document_attachments"]) {
    const rows = (await ctx.db.findMany(table, { where: { document_id: id }, limit: 500 })) as Row[]
    for (const r of rows) ops.push({ delete: table, id: String(r.id) })
  }
  const deductions = (await ctx.db.findMany("advance_deductions", {
    where: { final_document_id: id },
    limit: 500,
  })) as Row[]
  for (const r of deductions) ops.push({ delete: "advance_deductions", id: String(r.id) })
  ops.push({
    updateMany: "billing_steps",
    where: { document_id: id },
    data: { document_id: null, state: "planned" },
  })
  return ops
}
