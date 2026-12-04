// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `deferred_tax_override` — the human resolution of a tax review park.
//
// The order handler parks an order instead of issuing when its tax cannot be trusted as is: our
// computed tax disagrees with Shopify's reported amount (shopify_tax_mismatch), seller tax sits on
// an exempt treatment (tax_on_exempt_treatment), a line would take the OSS placeholder rate
// (tax_rate_placeholder), or an order to another member state is charged no VAT and carries no
// VAT number (buyer_vat_missing: once the number is on the Shopify order, shopify_reported re-reads
// it and issues the reverse charge), or a buyer VAT number cannot carry the reverse charge
// (vat_id_unverified, vat_id_malformed: only as_computed, without the number). Those facts never change on their own, so the retry cron leaves the park
// alone (deferred.ts HUMAN_REVIEW_KINDS) and a person decides here, through a GATED call:
//   - `shopify_reported`: issue with the tax Shopify reported on each line,
//   - `as_computed`: issue with the tax treatment's own rate on every line.
// A VIES wait (vies_unavailable, vies_no_egress) issues by itself once VIES answers; a person who
// will not wait takes as_computed here too (without the number, VAT charged).
// The decision re-drives the ordinary order flow (same documents, numbering, PDF, email), resolves
// the park, records the choice on every issued document and clears the attention row.
//
// A Stripe invoice parked on its tax (stripe_tax_mismatch, stripe_total_mismatch) is decided the
// same way: it is read from Stripe again and issued, `shopify_reported` at the rate Stripe charged
// on each line, `as_computed` keeping what Stripe collected on each line, split at the rate
// Liaison's own tax rule gives the customer (the invoice totals what the customer paid). A Stripe
// invoice on a buyer VAT number that cannot carry the reverse charge (vat_id_unverified,
// vat_id_malformed, or a VIES wait) takes as_computed without the number, like a Shopify order.
// A person's shopify_reported on a Stripe rate mismatch may be remembered for the product
// (`remember_for_product`, stripe-product-rates.ts): that call is never auto-approved, and only a
// person's approval or own click records the rule; an agent acting alone issues and is told so.
// The rule is an invoicing settings change: without that scope the invoice still issues (the
// one-off decision needs only documents:write) and the answer says the rate was not remembered.

import { refuseTool, type ToolRefusal } from "@liaison/app-sdk"
import {
  isViesWait,
  needsHumanReview,
  resolvableWithoutVatId,
  resolveParkAttention,
  STRIPE_INVOICE_PARK,
  toDeferredRow,
} from "../deferred"
import {
  type OrderPaidCtx,
  type OrderPaidPayload,
  onShopifyOrderPaid,
  type TaxOverrideMode,
} from "./shopify-order-paid"
import {
  currentStripeInvoice,
  onStripeInvoiceFinalized,
  type StripeCtx,
} from "./stripe-invoice-finalized"
import {
  mayRememberRates,
  personDeciding,
  RATES_SCOPE,
  rememberable,
  rememberProductRates,
} from "./stripe-product-rates"

export const TAX_OVERRIDE_MODES: readonly TaxOverrideMode[] = ["shopify_reported", "as_computed"]

const TERMINAL = new Set(["resolved", "permanent_failure"])

export type TaxOverrideResult =
  | {
      status: "completed"
      deferred_id: string
      mode: TaxOverrideMode
      documents: Array<{ document_id: string; number: string; scope: string }>
      /** `remember_for_product`: the product rates now remembered, and why none were, if so. */
      remembered?: Array<{ product_ref: string; tax_rate_bp: number; liaison_rate_bp: number }>
      not_remembered?: string
      /** The scope remembering needed and the deciding authority lacked (kernel__request_scope). */
      missing_scope?: string
    }
  | { status: "error"; error: { code: string; message: string } }
  | ToolRefusal

function err(code: string, message: string): TaxOverrideResult {
  return { status: "error", error: { code, message } }
}

type OverrideInput = { deferred_id?: string; mode?: string; remember_for_product?: boolean }

type ParkCheck =
  | { ok: true; id: string; mode: TaxOverrideMode; row: Record<string, unknown> }
  | { ok: false; error: ToolRefusal }

/** A deliberate refusal (refuseTool): the host answers it as a 4xx at warn, never a 500 fault. */
function refuse(code: string, message: string): ParkCheck {
  return { ok: false, error: refuseTool(code, message) }
}

/**
 * The checks shared by the stage-time preflight and the handler: the params are well formed, the
 * park exists, is still open and is a tax review. Read-only.
 */
async function checkPark(ctx: OrderPaidCtx, input: OverrideInput): Promise<ParkCheck> {
  const id = typeof input.deferred_id === "string" ? input.deferred_id.trim() : ""
  if (!id) return refuse("invalid_params", "deferred_id is required")
  const mode = input.mode as TaxOverrideMode
  if (!TAX_OVERRIDE_MODES.includes(mode)) {
    return refuse("invalid_params", `mode must be one of: ${TAX_OVERRIDE_MODES.join(", ")}`)
  }
  const row = (await ctx.db.findOne("deferred_events", id)) as Record<string, unknown> | null
  if (!row) return refuse("not_found", `deferred event ${id} not found`)
  if (TERMINAL.has(String(row.status ?? ""))) {
    return refuse("already_resolved", `deferred event ${id} is already ${String(row.status)}`)
  }
  const blockedOn = (row.blocked_on as Record<string, unknown> | null) ?? {}
  // Remembering a product's rate keeps Stripe's rate: only shopify_reported on a Stripe rate review.
  if (input.remember_for_product === true) {
    const stripe =
      (row.event_payload_json as { kind?: unknown } | null)?.kind === STRIPE_INVOICE_PARK
    if (!stripe || row.reason !== "stripe_tax_mismatch" || mode !== "shopify_reported") {
      return refuse(
        "invalid_params",
        `remember_for_product remembers that a Stripe product takes the rate Stripe charged: it goes with mode shopify_reported on a Stripe invoice parked on stripe_tax_mismatch. Deferred event ${id} is ${stripe ? `parked on ${String(row.reason ?? "unknown")}` : "not a Stripe invoice"}${mode !== "shopify_reported" ? ` and the mode is ${mode}` : ""}: call it without remember_for_product.`,
      )
    }
  }
  // A VIES wait (an outage, or no outbound access to VIES): it issues by itself once VIES answers;
  // a person who will not wait issues it without the number (as_computed). A Stripe invoice's
  // wait is decided in Stripe (its customer's tax ID) and by the click that re-reads it.
  if (isViesWait(blockedOn)) {
    if (mode !== "as_computed") {
      return refuse(
        "invalid_params",
        `deferred event ${id} waits for VIES to confirm the buyer's VAT number (the source's 0 % is the reverse charge, which needs it). It is invoiced automatically once VIES answers; not to wait, use mode as_computed: it is invoiced without the number, charging the buyer's country's VAT${typeof blockedOn.stripe_invoice_id === "string" ? ", split from what Stripe collected" : ""}.`,
      )
    }
    return { ok: true, id, mode, row }
  }
  if (!needsHumanReview(blockedOn)) {
    return refuse(
      "not_a_tax_review",
      `deferred event ${id} is parked on ${String(blockedOn.kind ?? "unknown")}, not a tax review; it retries on its own once its blocker is fixed`,
    )
  }
  // A buyer VAT number VIES does not confirm: Shopify's 0 % is the reverse charge it cannot have,
  // so only as_computed (without that number) decides it.
  if (resolvableWithoutVatId(row as { reason?: unknown }) && mode !== "as_computed") {
    const stripeId =
      typeof blockedOn.stripe_invoice_id === "string" ? blockedOn.stripe_invoice_id : null
    return refuse(
      "invalid_params",
      stripeId
        ? `deferred event ${id} waits on a buyer VAT number VIES does not confirm: Stripe's 0 % (the reverse charge) needs that number validated. Use mode as_computed to invoice it without the number (the buyer's country's VAT, split from what Stripe collected), or correct the customer's tax ID in Stripe and issue it with invoice_from_stripe_payment (stripeInvoiceId ${stripeId}).`
        : `deferred event ${id} waits on a buyer VAT number VIES does not confirm: Shopify's tax (0 %, the reverse charge) needs that number validated. Use mode as_computed to invoice it without the number (the buyer's country's VAT), or invoice it by hand with the buyer's valid number (invoice_create_and_issue with shopify_order_id) and dismiss this park.`,
    )
  }
  return { ok: true, id, mode, row }
}

/**
 * STAGE-TIME preflight for the gated `deferred_tax_override` (manifest `preflight`): a call on a
 * missing, already resolved or non tax review park is refused before the approval exists. The
 * handler re-runs the same checks, since the park can be resolved while the approval is pending.
 */
export async function deferredTaxOverridePreflight(
  ctx: OrderPaidCtx,
  input: OverrideInput,
): Promise<{ ok: true; noAutoApprove?: true } | { error: { code: string; message: string } }> {
  const check = await checkPark(ctx, input)
  if (!check.ok) return { error: check.error.error }
  // Remembering a product's rate is a person's decision: no auto-approve policy answers it.
  return input.remember_for_product === true ? { ok: true, noAutoApprove: true } : { ok: true }
}

export async function deferredTaxOverride(
  ctx: OrderPaidCtx,
  input: OverrideInput,
): Promise<TaxOverrideResult> {
  const check = await checkPark(ctx, input)
  if (!check.ok) return check.error
  const { id, mode, row } = check
  if ((row.event_payload_json as { kind?: unknown } | null)?.kind === STRIPE_INVOICE_PARK)
    return stripeTaxOverride(ctx, id, mode, row, input.remember_for_product === true)
  const payload = row.event_payload_json as OrderPaidPayload
  const result = await onShopifyOrderPaid(
    {
      ...payload,
      tax_override: {
        mode,
        deferred_id: id,
        ...(resolvableWithoutVatId(
          row as { reason?: unknown; blocked_on?: Record<string, unknown> },
        )
          ? { without_vat_id: true }
          : {}),
      },
    },
    ctx,
  )
  if (result.status === "deferred" || result.status === "pending_approval") {
    return err(
      "still_blocked",
      result.status === "deferred"
        ? `the order is still blocked (${result.reason}): fix that blocker first`
        : "the sale waits on its review card first (its revenue stream is in review mode)",
    )
  }
  if (result.status === "skipped" && result.reason !== "duplicate_document") {
    return err("not_issued", `the order was not issued: ${result.reason}`)
  }

  const actor = await ctx.getUserId()
  const now = new Date().toISOString()
  const documents = result.status === "ok" ? result.documents : []
  for (const d of documents) {
    const doc = (await ctx.db.findOne("documents", d.document_id)) as Record<string, unknown> | null
    const log = (doc?.lifecycle_log as Array<Record<string, unknown>> | undefined) ?? []
    await ctx.db.update("documents", d.document_id, {
      lifecycle_log: [
        ...log,
        {
          event: "tax_override",
          actor,
          ts: now,
          mode,
          deferred_id: id,
          park_reason: row.reason ?? null,
        },
      ],
    })
  }
  await ctx.db.update("deferred_events", id, { status: "resolved", reason: `tax_override_${mode}` })
  const blocked = (row.blocked_on as Record<string, unknown> | null) ?? {}
  if (isViesWait(blocked)) {
    await resolveParkAttention(ctx, { id, blocked_on: blocked })
  } else if (ctx.emit) {
    await ctx.emit({
      entity: "deferred",
      action: "tax_review",
      entityId: id,
      data: {
        deferred_id: id,
        order_id: payload.id,
        order_label: payload.order_number ?? payload.id,
        reason: row.reason ?? null,
        resolved: true,
      },
    })
  }
  return {
    status: "completed",
    deferred_id: id,
    mode,
    documents: documents.map((d) => ({
      document_id: d.document_id,
      number: d.number,
      scope: d.scope,
    })),
  }
}

/** A Stripe invoice's tax review decided: read again from Stripe, issued with the decision. */
/** The host's context is the whole mutations surface (the Stripe issue path needs it); a narrower
 *  one (a test of the order flow) cannot issue a Stripe invoice. */
function isStripeCtx(ctx: OrderPaidCtx): ctx is OrderPaidCtx & StripeCtx {
  const db = ctx.db
  return (
    "decideApproval" in ctx &&
    typeof ctx.decideApproval === "function" &&
    "delete" in db &&
    typeof db.delete === "function" &&
    "updateMany" in db &&
    typeof db.updateMany === "function" &&
    "count" in db &&
    typeof db.count === "function"
  )
}

async function stripeTaxOverride(
  ctx: OrderPaidCtx,
  id: string,
  mode: TaxOverrideMode,
  row: Record<string, unknown>,
  rememberForProduct = false,
): Promise<TaxOverrideResult> {
  const stored = (row.event_payload_json ?? {}) as { stripe_invoice_id?: unknown }
  const stripeInvoiceId = String(stored.stripe_invoice_id ?? "")
  if (!isStripeCtx(ctx))
    return err("not_available", "this context cannot issue a Stripe invoice; nothing was issued")
  const stripeCtx = ctx
  const invoice = await currentStripeInvoice(stripeCtx, stripeInvoiceId)
  if (!invoice) {
    return err(
      "payment_source_unreachable",
      `Stripe could not be read for the invoice ${stripeInvoiceId}, so nothing was issued and no number was used: try again in a few minutes`,
    )
  }
  const result = await onStripeInvoiceFinalized(invoice, stripeCtx, {
    byPerson: true,
    park: toDeferredRow(row),
    taxOverride: mode,
    // A VAT number VIES does not confirm (or cannot be asked about): issued without it.
    ...(resolvableWithoutVatId(row as { reason?: unknown; blocked_on?: Record<string, unknown> })
      ? { withoutVatId: true }
      : {}),
  })
  if (result.status === "deferred")
    return err("still_blocked", `the invoice is still blocked: ${result.words ?? result.reason}`)
  if (result.status === "error") return err(result.error.code ?? "error", result.error.message)
  if (result.status === "skipped" && result.reason !== "duplicate_document")
    return err("not_issued", `the invoice was not issued: ${result.reason}`)
  const documents =
    result.status === "ok"
      ? [{ document_id: result.document_id, number: result.number, scope: "invoice" }]
      : []
  const actor = await ctx.getUserId()
  for (const d of documents) {
    const doc = (await ctx.db.findOne("documents", d.document_id)) as Record<string, unknown> | null
    const log = (doc?.lifecycle_log as Array<Record<string, unknown>> | undefined) ?? []
    await ctx.db.update("documents", d.document_id, {
      lifecycle_log: [
        ...log,
        {
          event: "tax_override",
          actor,
          ts: new Date().toISOString(),
          mode,
          deferred_id: id,
          park_reason: row.reason ?? null,
        },
      ],
    })
  }
  // The issue closed the invoice's parks and their Home items (closeSale).
  if (!rememberForProduct) return { status: "completed", deferred_id: id, mode, documents }
  return {
    status: "completed",
    deferred_id: id,
    mode,
    documents,
    ...(await remember(stripeCtx, id, result)),
  }
}

/** A person's `remember_for_product`: each rate-mismatched line's product takes the rate Stripe charged. */
async function remember(
  ctx: OrderPaidCtx & StripeCtx,
  id: string,
  result: Awaited<ReturnType<typeof onStripeInvoiceFinalized>>,
): Promise<{
  remembered: Array<{ product_ref: string; tax_rate_bp: number; liaison_rate_bp: number }>
  not_remembered?: string
  missing_scope?: string
}> {
  if (result.status !== "ok" || !result.issuer_profile_id)
    return {
      remembered: [],
      not_remembered: "the invoice was issued already, so nothing was decided on its lines",
    }
  const lines = rememberable(result.rate_lines ?? [])
  if (lines.length === 0)
    return {
      remembered: [],
      not_remembered:
        "no line was charged at a rate other than Liaison's on a product Stripe names, so there is nothing to remember",
    }
  const decidedBy = await personDeciding(ctx)
  if (!decidedBy)
    return {
      remembered: [],
      not_remembered:
        "only a person remembers a product's rate (an approved card or their own click): the invoice was issued, and the next one of this product parks again; propose deferred_tax_override with remember_for_product on the next park for a person to approve",
    }
  // A remembered rate is an invoicing settings change: checked before anything is written.
  if (!(await mayRememberRates(ctx))) {
    const who = ctx.approval?.approvalDeciderId
      ? "neither the person who asked nor the approver holds"
      : "you do not hold"
    return {
      remembered: [],
      missing_scope: RATES_SCOPE,
      not_remembered: `the invoice was issued at the rate Stripe charged, but that rate was not remembered for the product: remembering it changes the invoicing settings, which needs invoicing settings access (${RATES_SCOPE}) that ${who}. The product's next invoice parks again: an admin, or a person with that access, can decide it with remember_for_product, or ask for the access with kernel__request_scope`,
    }
  }
  return {
    remembered: await rememberProductRates(ctx, {
      issuerProfileId: result.issuer_profile_id,
      lines,
      decidedBy,
      deferredId: id,
    }),
  }
}
