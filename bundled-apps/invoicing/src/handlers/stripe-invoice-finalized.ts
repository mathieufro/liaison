// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A Stripe invoice finalized while Liaison issues the invoices of card payments (mode A): one
// Liaison invoice per Stripe invoice, keyed `external_ref = stripe:<in_id>` (unique), in the
// issuer's own series, dated the day the number is taken in the issuer's time zone (never
// `finalized_at`, so a late event never moves a legal date or year).
//
// Steps, in order, each one stopping or parking with its reason:
//   1. the sale already has a document under any of its names (stripe-sale.ts), or Stripe no longer
//      holds the invoice open: stop, and close what waited;
//   1b. with no person deciding: past its last automatic retry, it stays with the person; a payment
//      with no Stripe invoice always does;
//   2. the card stream: Stripe issues, stop; nobody decided yet, park until a person decides;
//   3. finalized before Stripe was connected: stop;
//   4. a zero total: stop; a negative total: park for a person;
//   5. issuer profile missing: park awaiting_config; buyer's email or address missing: awaiting_data;
//   6. every line's rate against the one Liaison's own tax rule gives this issuer and buyer (a line
//      Stripe charged no tax on, or at an explicit 0 %, included), and Stripe's tax per line
//      against its rate, more than 1 minor unit apart: park for review (deferred_tax_override
//      decides it; a customer with no country in Stripe is said so);
//   7. the e-invoicing gate refuses: park on the buyer's identity;
//   8. issue, due on the issue date, paid already when Stripe says so; link the Stripe invoice.
//
// No approval card at any amount: the invoice is made by the product from a paid Stripe invoice,
// not drafted by an agent, so the issuer's approval threshold (for agent-issued documents) never
// applies. A park an earlier version left waiting on such a card is retried like any other.
//
// A person's click (`byPerson`) that is refused at 4 to 7 leaves the park it was made on as it is:
// nothing it leaves behind issues later by itself.
//
// The typed payload is the Stripe app's `invoice:finalized` (and `invoice:paid`): minor units as
// strings across the JSON bridge, as the Shopify order payload is.

import { viesNoEgressWords } from "../buyer-vat"
import {
  closeParksOfKind,
  type DeferredRow,
  isBulkDeadLettered,
  park,
  parksOf,
  raiseViesWaitAttention,
  resolveOpenParks,
  resolveParkAttention,
  STRIPE_INVOICE_PARK,
  VIES_NO_EGRESS_REASON,
  VIES_WAIT_KIND,
} from "../deferred"
import {
  EINVOICE_IDENTITY_PARK_KIND,
  GATE_CODES,
  type GateCode,
  raiseIdentityAttention,
} from "../einvoicing/gate"
import { checkEinvoiceGate } from "../einvoicing/issue-gate"
import { issuerParkBlockedOn, raiseIssuerAttention } from "../einvoicing/seller"
import { type Counterparty, type DraftLine, taxCountryOf, waitsOnVies } from "../issue"
import { civilDateOf, issueDateParts } from "../issue-date"
import { lineAmounts, lineTax } from "../money"
import { findIssuerProfile } from "../mutations/db-helpers"
import { issueWithFxRate } from "../mutations/fx-issue"
import { type ErrorEnvelope, type MutationsCtx, toBigInt } from "../mutations/shared"
import { isoOf, issuerAt, type StreamIssuer, streamRows } from "../streams"
import { classify, lineRateBp } from "../tax"
import { isPersonOnly, sayLineOf } from "./stripe-lines"
import {
  isRemembered,
  type ProductRate,
  productRatesOf,
  productRefOf,
} from "./stripe-product-rates"
import { claimOps, isSaleTaken, recordSale, saleDocument, stripeRef } from "./stripe-sale"

export { stripeRef }

type Row = Record<string, unknown>

export interface StripeInvoiceLine {
  description?: string | null
  quantity?: number | string | null
  /** Unit price before tax, minor units. */
  unit_amount_excl_minor?: string | number | null
  /** Line amount as Stripe states it (used when the unit price before tax is absent). */
  amount_minor?: string | number | null
  discount_minor?: string | number | null
  tax_rate_bp?: number | null
  /** Tax Stripe charged on the line, minor units. Absent: the line is not judged. Stated with no
   *  rate: Stripe charged no tax on it, judged at the rate Liaison's tax rule gives the buyer. */
  tax_minor?: string | number | null
  period_start?: string | null
  period_end?: string | null
  product_name?: string | null
  /** The Stripe product the line sells, and its price: what a remembered product rate matches. */
  product_id?: string | null
  price_id?: string | null
}

export interface StripeInvoicePayload {
  stripe_invoice_id: string
  customer_id?: string | null
  subscription_id?: string | null
  contact_id?: string | null
  number?: string | null
  status?: string | null
  total_minor: string | number
  tax_minor?: string | number | null
  currency: string
  period_start?: string | null
  period_end?: string | null
  finalized_at?: string | null
  paid_at?: string | null
  charge_id?: string | null
  /** Every charge of the invoice, when there are several. */
  charge_ids?: string[] | null
  billing_reason?: string | null
  next_payment_attempt?: string | null
  failure_code?: string | null
  customer?: {
    name?: string | null
    email?: string | null
    country?: string | null
    address?: string | null
    vat_id?: string | null
  } | null
  lines?: StripeInvoiceLine[]
}

export type StripeCtx = MutationsCtx & {
  resolveContact?(params: { email?: string; name?: string; externalId?: string }): Promise<unknown>
}

export type FinalizedResult =
  | {
      status: "ok"
      document_id: string
      number: string
      /** Issued on a person's tax decision: its issuer, and the lines whose rate was not Liaison's. */
      issuer_profile_id?: string
      rate_lines?: TaxMismatch[]
    }
  | { status: "skipped"; reason: string; document_id?: string }
  | { status: "deferred"; deferred_id: string; reason: string; why?: string; words?: string }
  | { status: "error"; error: ErrorEnvelope["error"] }

/** Parks of this flow carry `blocked_on.kind` starting with this, so the retry sweep routes them here. */
export const STRIPE_PARK_PREFIX = "stripe_"
export { STRIPE_INVOICE_PARK }
export const STRIPE_UNDECIDED_PARK = "stripe_issuer_undecided"
export const STRIPE_TAX_PARK = "tax_check"

/** The event's payload: the kernel delivers `{entity, action, data}`, a direct call the payload. */
export function payloadOf<T>(event: unknown): T {
  const e = (event ?? {}) as { data?: unknown }
  return (e.data && typeof e.data === "object" ? e.data : event) as T
}

export async function documentByRef(
  ctx: Pick<MutationsCtx, "db">,
  ref: string,
): Promise<Row | null> {
  const rows = (await ctx.db.findMany("documents", {
    where: { external_ref: ref },
    limit: 1,
  })) as Row[]
  return rows[0] ?? null
}

/** The connected card stream that issues a Stripe invoice finalized at `at`, and the issuer it names. */
export async function cardStreamFor(
  ctx: Pick<MutationsCtx, "db">,
  at: string,
  streams?: Row[],
): Promise<{ row: Row; issuer: StreamIssuer } | null> {
  const rows = (streams ?? (await streamRows(ctx))).filter((r) => r.stripe_connected === true)
  if (rows.length === 0) return null
  const named = rows.map((row) => ({ row, issuer: issuerAt(row, at) ?? "undecided" }))
  // Several issuer profiles: the one that issues decides; none issues, the first undecided waits.
  return (
    named.find((n) => n.issuer === "liaison") ??
    named.find((n) => n.issuer === "stripe") ??
    named[0] ??
    null
  )
}

const money = (minor: bigint, currency: string) =>
  `${(Number(minor) / 100).toFixed(2)} ${currency.toUpperCase()}`

function parkPayload(p: StripeInvoicePayload): StripeInvoicePayload & { kind: "stripe_invoice" } {
  return { ...p, kind: "stripe_invoice" }
}

async function parkInvoice(
  ctx: StripeCtx,
  p: StripeInvoicePayload,
  status: "awaiting_config" | "awaiting_data" | "awaiting_dependency",
  reason: string,
  kind: string,
  extra: Row = {},
): Promise<{ id: string; created: boolean }> {
  const def = await park(
    { db: ctx.db },
    {
      event_id: stripeRef(p.stripe_invoice_id),
      event_payload_json: parkPayload(p),
      status,
      reason,
      blocked_on: { kind, stripe_invoice_id: p.stripe_invoice_id, ...extra },
    },
  )
  if (kind !== STRIPE_INVOICE_PARK) await nowWaitsElsewhere(ctx, p)
  return def
}

/** The invoice got past what it first waited for and waits on another park. */
const nowWaitsElsewhere = (ctx: StripeCtx, p: StripeInvoicePayload) =>
  closeParksOfKind(ctx, stripeRef(p.stripe_invoice_id), STRIPE_INVOICE_PARK)

/** What an issue needs of its buyer and Stripe does not hold; null when it is all there. The name
 *  falls back on the email. The one rule of the issue and of the safety job. */
export function buyerLacks(c: StripeInvoicePayload["customer"]): "email" | "address" | null {
  if (typeof c?.email !== "string" || !c.email.includes("@")) return "email"
  return typeof c.address === "string" && c.address.trim() ? null : "address"
}

export const LACKS = {
  email: { reason: "customer_email_missing", words: "its customer has no email in Stripe" },
  address: {
    reason: "customer_address_missing",
    words: "its customer has no billing address in Stripe",
  },
} as const

async function raise(ctx: StripeCtx, action: string, entityId: string, data: Row): Promise<void> {
  if (ctx.emit)
    await ctx.emit({
      entity: "stripe_invoice",
      action,
      entityId,
      data: { ...data, resolved: false },
    })
}

export interface TaxMismatch {
  position: number
  description: string
  /** The rate Stripe charged on the line. */
  tax_rate_bp: number
  /** The rate Liaison's own tax rule gives the buyer, when the line's rate is not it. */
  liaison_rate_bp?: number
  /** The line's rate is a French reduced rate where Liaison's is 20 %. */
  reduced_rate?: boolean
  /** The Stripe product (else price) the line sells: a person's decision on it can be remembered. */
  product_ref?: string
  computed_minor: string
  stripe_minor: string
}

/** Net of a Stripe line before tax: quantity times the unit price before tax, less the discount. */
function lineNet(l: StripeInvoiceLine): { qty: bigint; unit: bigint; discount: bigint } {
  const qty = BigInt(Math.max(1, Math.round(Number(l.quantity ?? 1)) || 1))
  const discount = toBigInt(l.discount_minor ?? 0)
  if (l.unit_amount_excl_minor != null && l.unit_amount_excl_minor !== "") {
    return { qty, unit: toBigInt(l.unit_amount_excl_minor), discount }
  }
  // Only the line amount is known: the unit price is that amount over the quantity.
  return { qty, unit: toBigInt(l.amount_minor ?? 0) / qty, discount }
}

/**
 * Stripe's tax per line against Liaison's, computed half to even from the line's net at its rate.
 * More than 1 minor unit apart on any line: that line is listed. Lines without Stripe's figure or
 * rate are not judged.
 */
export function stripeTaxMismatches(lines: StripeInvoiceLine[]): TaxMismatch[] {
  const out: TaxMismatch[] = []
  for (const [i, l] of lines.entries()) {
    if (typeof l.tax_rate_bp !== "number" || l.tax_minor == null || l.tax_minor === "") continue
    const { qty, unit, discount } = lineNet(l)
    const computed = lineTax({ subtotal_minor: qty * unit - discount, tax_rate_bp: l.tax_rate_bp })
    const charged = toBigInt(l.tax_minor)
    const diff = computed > charged ? computed - charged : charged - computed
    if (diff > 1n) {
      out.push({
        position: i + 1,
        description: String(l.description ?? ""),
        tax_rate_bp: l.tax_rate_bp,
        computed_minor: computed.toString(),
        stripe_minor: charged.toString(),
      })
    }
  }
  return out
}

/**
 * The rate Liaison's own tax rule gives this sale's lines (services): the issuer's regime and the
 * buyer's (its country, its VAT number). French consumer: 20 %; another member state's business
 * with its VAT number: 0 % (reverse charge); outside the EU: 0 % (export). An EU consumer of an
 * issuer under the EUR 10 000 threshold and not in the OSS: the issuer's own rate.
 *
 * Liaison has no setting for an issuer that charges no VAT (the French franchise en base, CGI
 * art. 293 B, or a VAT-exempt activity): its card invoices charged no VAT park for a person, who
 * is told so (`noVatIssuerWords`), never issued without the legal mention such an invoice needs.
 */
export function liaisonRateBp(issuer: LiaisonRateIssuer, counterparty: Counterparty): number {
  const rateFor = (country: string | null, hasVat: boolean) => {
    const c = classify({
      issuer_country: issuer.country,
      issuer_postcode: issuer.postcode ?? null,
      counterparty_country: country,
      has_vat_id: hasVat,
      line_kinds: ["service"],
    })
    return { treatment: c.treatment, rate: lineRateBp(c, { line_kind: "service" }) }
  }
  const dest = taxCountryOf(counterparty)
  const sale = rateFor(dest, !!counterparty.vat_id)
  return sale.treatment === "eu_b2c_oss" && issuer.vat_eu_b2c_below_threshold === true
    ? rateFor(issuer.country, false).rate
    : sale.rate
}

interface LiaisonRateIssuer {
  country: string | null
  postcode?: string | null
  vat_eu_b2c_below_threshold?: boolean | null
}

/** Mainland France's reduced VAT rates (CGI art. 278-0 bis to 281 nonies). Liaison knows no product
 *  that takes one (Stripe's lines carry no product tax code, Liaison has no per-product VAT rate),
 *  so a line Stripe charged at one of them is a mismatch a person decides, said as such. */
const FR_REDUCED_RATES_BP: readonly number[] = [1000, 550, 210]

/**
 * The lines whose rate is not the one Liaison's own tax rule gives the buyer (`rateBp`): a 0 %
 * line Stripe set by hand, or one Stripe Tax left untaxed ("not collecting"), for a customer who
 * owes VAT; a rate of another country; a French reduced rate (nothing in Liaison says the product
 * takes it). Each says both rates and both taxes.
 */
export function rateMismatches(
  lines: StripeInvoiceLine[],
  rateBp: number,
  issuerCountry?: string | null,
  /** The issuer's remembered product rates: a line of a product a person said takes its rate, where
   *  Liaison's rule says `rateBp`, is not a mismatch (stripe-product-rates.ts). */
  remembered: readonly ProductRate[] = [],
): TaxMismatch[] {
  const out: TaxMismatch[] = []
  const frenchSale = String(issuerCountry ?? "").toUpperCase() === "FR" && rateBp === 2000
  for (const [i, l] of lines.entries()) {
    if (typeof l.tax_rate_bp !== "number" || l.tax_rate_bp === rateBp) continue
    if (isRemembered(remembered, l, rateBp)) continue
    const { qty, unit, discount } = lineNet(l)
    const net = qty * unit - discount
    const product = productRefOf(l)
    out.push({
      position: i + 1,
      description: String(l.description ?? ""),
      tax_rate_bp: l.tax_rate_bp,
      liaison_rate_bp: rateBp,
      ...(frenchSale && FR_REDUCED_RATES_BP.includes(l.tax_rate_bp) ? { reduced_rate: true } : {}),
      ...(product ? { product_ref: product } : {}),
      computed_minor: lineTax({ subtotal_minor: net, tax_rate_bp: rateBp }).toString(),
      stripe_minor:
        l.tax_minor != null && l.tax_minor !== ""
          ? toBigInt(l.tax_minor).toString()
          : lineTax({ subtotal_minor: net, tax_rate_bp: l.tax_rate_bp }).toString(),
    })
  }
  return out
}

/**
 * The lines as a person's `as_computed` decision issues them: each keeps what Stripe collected on
 * it (its net plus Stripe's tax), split at `rateBp`. French practice for VAT not collected: it is
 * taken out of the price paid, never added on top (BOI-TVA-BASE-10-10-10: the taxable base is the
 * consideration received, VAT excluded; 100 paid at 20 % is 83.33 + 16.67). One line each, its
 * quantity named in the description when more than one. Null when a line's collected tax is not
 * known (several taxes on it).
 */
export function collectedAtRate(
  lines: StripeInvoiceLine[],
  rateBp: number,
): StripeInvoiceLine[] | null {
  const out: StripeInvoiceLine[] = []
  for (const l of lines) {
    const { qty, unit, discount } = lineNet(l)
    const stripeTax = l.tax_minor != null && l.tax_minor !== "" ? toBigInt(l.tax_minor) : null
    if (stripeTax === null && typeof l.tax_rate_bp !== "number") return null
    const net = qty * unit - discount
    const paid =
      net +
      (stripeTax ??
        lineTax({ subtotal_minor: net, tax_rate_bp: (l.tax_rate_bp as number | undefined) ?? 0 }))
    // The net that `rateBp` grows to `paid`, rounded half up on its size with the sign kept (BigInt
    // division truncates toward zero, so a negative line, a proration credit, would round the other
    // way); the tax is the rest, within one minor unit of the net's own tax at that rate.
    const base = 10_000n + BigInt(rateBp)
    const size = paid < 0n ? -paid : paid
    const sizeExcl = (size * 10_000n * 2n + base) / (base * 2n)
    const excl = paid < 0n ? -sizeExcl : sizeExcl
    const name = String(l.description ?? l.product_name ?? "Subscription").trim() || "Subscription"
    out.push({
      ...l,
      description: qty > 1n ? `${qty} × ${name}` : name,
      quantity: 1,
      unit_amount_excl_minor: excl.toString(),
      amount_minor: excl.toString(),
      discount_minor: null,
      tax_rate_bp: rateBp,
      tax_minor: (paid - excl).toString(),
    })
  }
  return out
}

/** What `collectedAtRate`'s lines total: what Stripe collected on them. */
export function collectedTotal(lines: StripeInvoiceLine[]): bigint {
  return lines.reduce(
    (sum, l) => sum + toBigInt(l.unit_amount_excl_minor ?? 0) + toBigInt(l.tax_minor ?? 0),
    0n,
  )
}

/** A mismatch in words a person reads: the line, what Stripe charged and what Liaison expects. */
function mismatchWords(m: TaxMismatch): string {
  const pct = (bp: number) => `${bp / 100} %`
  if (typeof m.liaison_rate_bp !== "number")
    return `line ${m.position}: Stripe charged ${m.stripe_minor} of tax, Liaison computes ${m.computed_minor}`
  const base = `line ${m.position}: Stripe charged ${pct(m.tax_rate_bp)} (${m.stripe_minor} of tax), Liaison's rate for this customer is ${pct(m.liaison_rate_bp)} (${m.computed_minor})`
  const remember = m.product_ref
    ? `; with remember_for_product, a person's shopify_reported also remembers that this product takes ${pct(m.tax_rate_bp)}, so its next invoices at that rate issue on their own (the invoicing settings list and remove it)`
    : ""
  return m.reduced_rate
    ? `${base}. ${pct(m.tax_rate_bp)} is a French reduced rate, and nothing in Liaison says this product takes it: if it does (a book, an event ticket...), shopify_reported keeps Stripe's ${pct(m.tax_rate_bp)}${remember}`
    : `${base}${remember}`
}

/**
 * An issuer with no VAT number whose card invoice was charged no VAT may be a company that charges
 * none (the French franchise en base, CGI art. 293 B; a VAT-exempt activity, CGI art. 261). Liaison
 * cannot issue such invoices yet (they need their own legal mention, e.g. "TVA non applicable,
 * art. 293 B du CGI"), so it says so and what works, never issuing one at 0 % without the mention.
 */
function noVatIssuerWords(
  issuer: { vat_id?: string | null },
  mismatches: TaxMismatch[],
): string | null {
  if (typeof issuer.vat_id === "string" && issuer.vat_id.trim()) return null
  // A line Stripe charged no tax on where Liaison computes some.
  if (!mismatches.some((m) => toBigInt(m.stripe_minor) === 0n && toBigInt(m.computed_minor) > 0n))
    return null
  return "the issuer profile has no VAT number: if this company is registered for VAT, add your VAT number in the issuer profile (invoicing settings), then issue it; if it charges no VAT (franchise en base, art. 293 B du CGI, or a VAT-exempt activity), Liaison cannot issue its invoices yet, as they need that legal mention: let Stripe send the invoices of card payments (the issuer settings), or issue this one outside Liaison and dismiss the park"
}

/** The customer has no country in Stripe: it was taken as the issuer's, and a person is told so. */
function noCountryWords(p: StripeInvoicePayload, issuerCountry: string): string | null {
  const country = p.customer?.country
  if (typeof country === "string" && country.trim()) return null
  return `the customer has no country in Stripe, so Liaison took ${issuerCountry.toUpperCase()} (the issuer's). If that is not where the customer is, add the customer's billing country in Stripe, then issue it with invoice_from_stripe_payment (stripeInvoiceId ${p.stripe_invoice_id}): it reads the invoice from Stripe again`
}

/**
 * The lines as they are judged: a line Stripe charged no tax on (its tax stated, no rate) takes
 * the rate Liaison's own tax rule gives the buyer, so no tax where that rule asks for some is a
 * mismatch like any other, and an exempt buyer's line issues at 0 %.
 */
export function judgedLines(lines: StripeInvoiceLine[], rateBp: number): StripeInvoiceLine[] {
  return lines.map((l) =>
    typeof l.tax_rate_bp !== "number" &&
    l.tax_minor != null &&
    l.tax_minor !== "" &&
    toBigInt(l.tax_minor) === 0n
      ? { ...l, tax_rate_bp: rateBp }
      : l,
  )
}

/**
 * What the Liaison invoice of these lines totals, computed as issuing computes it (one rounding
 * per line), or null when a line's rate is not known (several taxes on one line).
 */
export function liaisonTotalOf(lines: StripeInvoiceLine[]): bigint | null {
  let total = 0n
  for (const l of lines) {
    if (typeof l.tax_rate_bp !== "number") return null
    const { qty, unit, discount } = lineNet(l)
    total += lineAmounts(
      { quantity: qty.toString(), unit_price_minor: unit, discount_minor: discount },
      l.tax_rate_bp,
    ).total_minor
  }
  return total
}

/** The lines of the Liaison invoice: Stripe's own, at the rate Stripe charged, the period in the description. */
export function invoiceLines(
  p: StripeInvoicePayload,
  opts: {
    /** Each line's tax is the one stated on it (`collectedAtRate`): the invoice keeps it. */
    sourceTax?: boolean
  } = {},
): DraftLine[] {
  return (p.lines ?? []).map((l, i) => {
    const { qty, unit, discount } = lineNet(l)
    const start = (l.period_start ?? p.period_start ?? "").slice(0, 10)
    const end = (l.period_end ?? p.period_end ?? "").slice(0, 10)
    const base = String(l.description ?? l.product_name ?? "Subscription").trim() || "Subscription"
    return {
      position: i + 1,
      description: start && end && !base.includes(start) ? `${base} (${start} to ${end})` : base,
      quantity: qty.toString(),
      unit_price_minor: unit,
      ...(discount > 0n ? { discount_minor: discount } : {}),
      line_kind: "service",
      ...(typeof l.tax_rate_bp === "number" ? { tax_rate_bp_override: l.tax_rate_bp } : {}),
      ...(opts.sourceTax &&
      typeof l.tax_rate_bp === "number" &&
      l.tax_rate_bp > 0 &&
      l.tax_minor != null &&
      l.tax_minor !== ""
        ? { tax_minor_source: toBigInt(l.tax_minor) }
        : {}),
      product_source: null,
      external_id: null,
    }
  })
}

/** The buyer as Stripe names them, linked to a kernel contact by email; null fields stay null. */
async function counterpartyOf(
  ctx: StripeCtx,
  p: StripeInvoicePayload,
  issuerCountry: string,
): Promise<Counterparty> {
  const c = p.customer ?? {}
  const email = typeof c.email === "string" && c.email.includes("@") ? c.email.trim() : null
  let contactId = typeof p.contact_id === "string" && p.contact_id ? p.contact_id : null
  if (!contactId && email && ctx.resolveContact) {
    try {
      const resolved = (await ctx.resolveContact({
        email,
        ...(c.name ? { name: c.name } : {}),
        ...(p.customer_id ? { externalId: `stripe:${p.customer_id}` } : {}),
      })) as { id?: unknown; contactId?: unknown } | null
      const id = resolved?.id ?? resolved?.contactId
      contactId = typeof id === "string" ? id : null
    } catch {
      contactId = null
    }
  }
  const vat = typeof c.vat_id === "string" && c.vat_id.trim() ? c.vat_id.trim() : null
  return {
    contact_id: contactId,
    legal_name: String(c.name ?? "").trim() || (email ?? ""),
    country: String(c.country ?? issuerCountry).toUpperCase(),
    vat_id: vat,
    address: typeof c.address === "string" && c.address.trim() ? c.address.trim() : null,
    email,
    customer_kind: vat ? "business" : "individual",
  }
}

/**
 * A parked Stripe invoice as Stripe answers for it now: the Stripe app reads the invoice again,
 * with the buyer as its mirror holds them today, so a buyer completed in Stripe after the park (an
 * address, a name, an email) reaches the retry, and one voided or paid since is seen. Null when
 * Stripe cannot be read: the payload stored at the park may be out of date (an invoice voided, or
 * paid, or invoiced by hand since), so it is never issued from.
 */
export async function currentStripeInvoice(
  ctx: StripeCtx,
  stripeInvoiceId: string,
): Promise<StripeInvoicePayload | null> {
  if (!ctx.executeTool || !stripeInvoiceId) return null
  try {
    const env = await ctx.executeTool("stripe:invoice_payload", { stripeInvoiceId })
    if (env.status !== "completed") return null
    const fresh = (env.result as { invoice?: StripeInvoicePayload } | null)?.invoice
    return fresh && fresh.stripe_invoice_id === stripeInvoiceId ? fresh : null
  } catch {
    return null
  }
}

/** Why a park of an invoice Stripe no longer holds open (void, uncollectible) was dropped. */
export const NOT_OPEN_IN_STRIPE = "not_open_in_stripe"

/**
 * Whether Stripe still holds the invoice as one to invoice: open or paid. A payload with no status
 * (an older park) reads as the finalized invoice it was parked as.
 */
export function isInvoiceable(p: { status?: string | null }): boolean {
  const status = typeof p.status === "string" ? p.status.trim() : ""
  return status === "" || status === "open" || status === "paid"
}

export interface FinalizedOptions {
  /** A person decided this invoice (the issue-now click). */
  byPerson?: boolean
  /** The park that person decided on. */
  park?: DeferredRow
  /** The Stripe invoice a clicked payment pays: that invoice is issued whole, never the payment. */
  paysInvoice?: string
  /**
   * A person's decision on a tax review park (`deferred_tax_override`): `shopify_reported` issues
   * each line at the rate Stripe charged (the source's tax), `as_computed` every line at the rate
   * Liaison's own tax rule gives the buyer. The tax checks do not run again: the decision IS the
   * review.
   */
  taxOverride?: "shopify_reported" | "as_computed"
  /**
   * A person's decision to invoice without the buyer's VAT number (VIES does not confirm it, or
   * cannot be asked): the buyer's country's VAT, with `taxOverride` as_computed.
   */
  withoutVatId?: boolean
}

/** The names a payload gives its sale. */
export const saleNames = (p: StripeInvoicePayload): Array<string | null | undefined> => [
  p.stripe_invoice_id,
  p.charge_id,
  ...(Array.isArray(p.charge_ids) ? p.charge_ids : []),
]

/** The sale has its document: link the Stripe invoice to it and close everything that waited. */
async function alreadyInvoiced(
  ctx: StripeCtx,
  p: StripeInvoicePayload,
  doc: Row,
): Promise<FinalizedResult> {
  const id = String(doc.id)
  await recordSale(ctx, saleNames(p), id)
  if (p.stripe_invoice_id.startsWith("in_"))
    await linkBack(ctx, p.stripe_invoice_id, id, typeof doc.number === "string" ? doc.number : null)
  await closeSale(ctx, saleNames(p), "already_issued")
  return { status: "skipped", reason: "duplicate_document", document_id: id }
}

/** Close the parks of a sale, under each of its names: the given-up ones too, whose line a person
 *  still sees. */
export async function closeSale(
  ctx: StripeCtx,
  ids: ReadonlyArray<string | null | undefined>,
  reason: string,
): Promise<void> {
  for (const id of new Set(ids)) {
    if (!id) continue
    for (const r of await parksOf(ctx, stripeRef(id))) {
      await ctx.db.update("deferred_events", r.id, { status: "resolved", reason })
      await resolveParkAttention(ctx, r)
    }
  }
}

/**
 * With no person deciding, the event (a delivery, a retry, the safety job) changes nothing of what
 * a person decides: an invoice past its last retry keeps the newest payload, for the line.
 */
async function leftToAPerson(
  ctx: StripeCtx,
  p: StripeInvoicePayload,
): Promise<FinalizedResult | null> {
  const parks = await parksOf(ctx, stripeRef(p.stripe_invoice_id))
  const capped = parks.find(
    (r) => isPersonOnly({ ...r, status: "awaiting_data" }) && !isBulkDeadLettered(r.reason),
  )
  if (capped) {
    await ctx.db.update("deferred_events", capped.id, {
      ...(p.customer && p.lines ? { event_payload_json: parkPayload(p) } : {}),
      // Given up on by an earlier version: the safety job raises its line.
      ...(capped.status === "permanent_failure" ? { status: "awaiting_data" } : {}),
    })
    return { status: "deferred", deferred_id: capped.id, reason: "waits_for_a_person" }
  }
  if (!p.stripe_invoice_id.startsWith("in_"))
    return { status: "skipped", reason: "waits_for_a_person" }
  return null
}

/**
 * A person's click is refused for now: the park it was made on stays the only one, with what was
 * missing, so nothing issues later that nobody decided again.
 */
async function refuseClick(
  ctx: StripeCtx,
  on: DeferredRow | undefined,
  why: string,
  words: string,
): Promise<FinalizedResult> {
  if (on) await noteRefusal(ctx, on, why, words)
  return { status: "deferred", deferred_id: on?.id ?? "", reason: "awaiting_data", why, words }
}

/** What an invoice past its retries was last refused for, on its park and its line. */
export async function noteRefusal(
  ctx: StripeCtx,
  on: DeferredRow,
  why: string,
  words: string,
): Promise<void> {
  if (!isPersonOnly(on)) return
  // What the job cannot see for itself stays on the line; an incomplete buyer it reads again.
  const read = why === LACKS.email.reason || why === LACKS.address.reason
  const blocked_on = { ...on.blocked_on, refused: read ? null : words }
  await ctx.db.update("deferred_events", on.id, { reason: why, blocked_on })
  if (!read) await sayLineOf(ctx, on.id, refusedText(words))
}

/** The Home line of an invoice whose last click was refused. */
export const refusedText = (words: string) =>
  `its last issue was refused: ${words}. Fix that, then issue it`

/**
 * Issue the Liaison invoice of one finalized Stripe invoice, or say why not. Idempotent: the
 * unique key stops a replay, a re-emit and a second worker; a concurrent second issue rolls back
 * with its transaction and takes no number.
 */
export async function onStripeInvoiceFinalized(
  event: unknown,
  ctx: StripeCtx,
  opts: FinalizedOptions = {},
): Promise<FinalizedResult> {
  const p = payloadOf<StripeInvoicePayload>(event)
  if (!p || typeof p.stripe_invoice_id !== "string" || !p.stripe_invoice_id) {
    return { status: "skipped", reason: "invalid_payload" }
  }
  const ref = stripeRef(p.stripe_invoice_id)

  // 1. One document per sale, whatever made it and whichever of its names it carries.
  const existing = await saleDocument(ctx, saleNames(p))
  if (existing) return alreadyInvoiced(ctx, p, existing)

  // An invoice voided or written off in Stripe since it was finalized (a park retried later
  // reads it again) has nothing left to invoice: its park is dropped and no number is taken.
  if (!isInvoiceable(p)) {
    await resolveOpenParks(ctx, ref, NOT_OPEN_IN_STRIPE)
    return { status: "skipped", reason: NOT_OPEN_IN_STRIPE }
  }

  // 1b. What a person decides is never decided by an event.
  if (!opts.byPerson) {
    const left = await leftToAPerson(ctx, p)
    if (left) return left
  }
  const drop = async (reason: string): Promise<FinalizedResult> => {
    await resolveOpenParks(ctx, ref, reason)
    return { status: "skipped", reason }
  }

  // 2. Who issues.
  const finalizedAt = isoOf(p.finalized_at) ?? new Date().toISOString()
  const stream = await cardStreamFor(ctx, finalizedAt)
  if (!stream) {
    if (opts.byPerson)
      return refuseClick(ctx, opts.park, "card_stream_missing", "no card stream issues it")
    const def = await parkInvoice(
      ctx,
      p,
      "awaiting_config",
      "card_stream_missing",
      STRIPE_INVOICE_PARK,
    )
    return { status: "deferred", deferred_id: def.id, reason: "awaiting_config" }
  }
  if (stream.issuer === "stripe") {
    await markIssuedBy(ctx, p.stripe_invoice_id, "stripe")
    return drop("issued_by_stripe")
  }
  if (stream.issuer === "undecided" && !opts.byPerson) {
    const def = await parkInvoice(
      ctx,
      p,
      "awaiting_config",
      "issuer_undecided",
      STRIPE_UNDECIDED_PARK,
      {
        issuer_profile_id: stream.row.issuer_profile_id ?? null,
      },
    )
    if (def.created) {
      await raise(ctx, "issuer_undecided", def.id, {
        deferred_id: def.id,
        stripe_invoice_id: p.stripe_invoice_id,
        total: money(toBigInt(p.total_minor), p.currency),
      })
    }
    return { status: "deferred", deferred_id: def.id, reason: "awaiting_config" }
  }

  // 3. Finalized before Stripe was connected: Stripe's invoice stands alone.
  const connectedAt = isoOf(stream.row.created_at)
  if (connectedAt && finalizedAt < connectedAt) {
    await markIssuedBy(ctx, p.stripe_invoice_id, "before_connection")
    return drop("before_connection")
  }

  // 3b. A payment of a Stripe invoice is never invoiced by itself: it may be a part of it.
  if (opts.paysInvoice)
    return refuseClick(
      ctx,
      opts.park,
      "pays_stripe_invoice",
      `it pays the Stripe invoice ${opts.paysInvoice}, which is invoiced as a whole: issue that one (stripeInvoiceId) once it waits here, or link this payment to the invoice already made for it`,
    )

  // 4. Totals.
  const total = toBigInt(p.total_minor)
  if (total === 0n) {
    // Nothing to invoice: Stripe's own zero invoice stands.
    await markIssuedBy(ctx, p.stripe_invoice_id, "stripe")
    return drop("zero_total")
  }
  if (total < 0n) {
    if (opts.byPerson) return refuseClick(ctx, opts.park, "negative_total", "its total is negative")
    const def = await parkInvoice(ctx, p, "awaiting_data", "negative_total", STRIPE_INVOICE_PARK)
    await sayLineOf(ctx, def.id, "its total is negative")
    return { status: "deferred", deferred_id: def.id, reason: "awaiting_data" }
  }

  // 5. Issuer and buyer.
  const issuer = await findIssuerProfile(ctx.db, String(stream.row.issuer_profile_id ?? ""))
  if (!issuer) {
    if (opts.byPerson)
      return refuseClick(
        ctx,
        opts.park,
        "issuer_profile_missing",
        "the issuer profile of card payments is missing",
      )
    const def = await parkInvoice(
      ctx,
      p,
      "awaiting_config",
      "issuer_profile_missing",
      STRIPE_INVOICE_PARK,
    )
    return { status: "deferred", deferred_id: def.id, reason: "awaiting_config" }
  }
  const stripeBuyer = await counterpartyOf(ctx, p, issuer.country)
  // A person's decision not to use the buyer's VAT number (VIES does not confirm it, or cannot be
  // asked): the buyer is invoiced without it, at their country's VAT.
  const counterparty: Counterparty = opts.withoutVatId
    ? { ...stripeBuyer, vat_id: null }
    : stripeBuyer
  const lacks = buyerLacks(p.customer)
  if (lacks) {
    const { reason, words } = LACKS[lacks]
    if (opts.byPerson) return refuseClick(ctx, opts.park, reason, words)
    const def = await parkInvoice(ctx, p, "awaiting_data", reason, STRIPE_INVOICE_PARK, {
      customer_id: p.customer_id ?? null,
      ...(lacks === "address" ? { contact_id: counterparty.contact_id } : {}),
    })
    await sayLineOf(ctx, def.id, `${words}. Add it there and the invoice is issued`)
    return { status: "deferred", deferred_id: def.id, reason: "awaiting_data" }
  }

  // 6. Tax as charged, line by line: every line at the rate Liaison's own rule gives the buyer (a
  //    line with no tax, or at an explicit 0 %, included), and Stripe's tax against its rate.
  const rateBp = liaisonRateBp(issuer, counterparty)
  // Decided at Liaison's rate (`as_computed`): each line keeps what Stripe collected on it, split at
  // that rate (null: a line's collected tax is not known, several taxes on it).
  const collected =
    opts.taxOverride === "as_computed" ? collectedAtRate(p.lines ?? [], rateBp) : null
  const judged = collected ?? judgedLines(p.lines ?? [], rateBp)
  const noCountry = noCountryWords(p, issuer.country)
  const ownRate = stripeTaxMismatches(judged)
  // A payment with no Stripe invoice carries the rate the person who issues it stated: theirs.
  const personsRate = !p.stripe_invoice_id.startsWith("in_")
  // The rates a person remembered for this issuer's products: those lines are not judged again.
  const remembered = personsRate ? [] : await productRatesOf(ctx, issuer.id)
  const rateOff = personsRate
    ? []
    : rateMismatches(judged, rateBp, issuer.country, remembered).filter(
        (m) => !ownRate.some((o) => o.position === m.position),
      )
  const mismatches = opts.taxOverride
    ? []
    : [...ownRate, ...rateOff].sort((a, b) => a.position - b.position)
  if (mismatches.length > 0) {
    const noVat = noVatIssuerWords(issuer, mismatches)
    const words = [
      mismatchWords(mismatches[0]!),
      ...(noCountry ? [noCountry] : []),
      ...(noVat ? [noVat] : []),
    ].join("; ")
    if (opts.byPerson) return refuseClick(ctx, opts.park, "stripe_tax_mismatch", words)
    const def = await parkInvoice(ctx, p, "awaiting_data", "stripe_tax_mismatch", STRIPE_TAX_PARK, {
      lines: mismatches,
      detail: `${words}. A person decides with deferred_tax_override: mode shopify_reported issues each line at the rate Stripe charged; as_computed keeps what Stripe collected and splits it at Liaison's rate for this customer, so the invoice totals what the customer paid`,
    })
    if (def.created && ctx.emit) {
      await ctx.emit({
        entity: "deferred",
        action: "stripe_tax_review",
        entityId: def.id,
        data: {
          deferred_id: def.id,
          stripe_invoice_id: p.stripe_invoice_id,
          reason: words,
          resolved: false,
        },
      })
    }
    return { status: "deferred", deferred_id: def.id, reason: "awaiting_data" }
  }

  // 6b. The whole invoice as charged. Each line's tax may differ from Stripe's by one minor unit
  //     (checked above); what that leaves goes on one 0-tax "Rounding adjustment" line, so the
  //     invoice totals the charge exactly. Anything more, or a line with several taxes (no single
  //     rate to issue at), waits for a person.
  //     Decided at Liaison's rate (`as_computed`), each line is what Stripe collected on it, so
  //     the invoice still totals the charge: the customer paid that, VAT included.
  const liaisonTotal =
    opts.taxOverride === "as_computed"
      ? collected
        ? collectedTotal(collected)
        : null
      : liaisonTotalOf(judged)
  const residual = liaisonTotal === null ? null : total - liaisonTotal
  const tolerance = BigInt((p.lines ?? []).length)
  if (residual === null || residual > tolerance || -residual > tolerance) {
    const difference = [
      liaisonTotal === null
        ? "a line carries several taxes, so no single rate can be issued"
        : `Stripe charged ${money(total, p.currency)}, Liaison computes ${money(liaisonTotal, p.currency)}`,
      ...(noCountry ? [noCountry] : []),
    ].join("; ")
    if (opts.byPerson) return refuseClick(ctx, opts.park, "stripe_total_mismatch", difference)
    const def = await parkInvoice(
      ctx,
      p,
      "awaiting_data",
      "stripe_total_mismatch",
      STRIPE_TAX_PARK,
      {
        liaison_total_minor: liaisonTotal === null ? null : liaisonTotal.toString(),
        stripe_total_minor: total.toString(),
        detail: difference,
      },
    )
    if (def.created && ctx.emit) {
      await ctx.emit({
        entity: "deferred",
        action: "stripe_tax_review",
        entityId: def.id,
        data: {
          deferred_id: def.id,
          stripe_invoice_id: p.stripe_invoice_id,
          reason: difference,
          resolved: false,
        },
      })
    }
    return { status: "deferred", deferred_id: def.id, reason: "awaiting_data" }
  }

  const lines = invoiceLines({ ...p, lines: judged }, { sourceTax: collected !== null })
  if (residual !== 0n) {
    lines.push({
      position: lines.length + 1,
      description: "Rounding adjustment",
      quantity: "1",
      unit_price_minor: residual,
      line_kind: "service",
      tax_rate_bp_override: 0,
      product_source: null,
      external_id: null,
    })
  }
  // 7. The e-invoicing gate, before any number.
  const gate = await checkEinvoiceGate(ctx, { type: "invoice", issuer, counterparty, lines })
  if (!gate.ok && "seller" in gate) {
    // Enforce mode: the organization's own issuer profile cannot sign the e-invoice. The invoice
    // waits on the issuer (never on the buyer's identity), the people who may edit the issuer get
    // one attention item, and it is issued once Settings is completed.
    const gap = gate.error.error
    if (opts.byPerson)
      return refuseClick(
        ctx,
        opts.park,
        "issuer_incomplete",
        "the issuer profile cannot sign an e-invoice",
      )
    const def = await park(
      { db: ctx.db },
      {
        event_id: stripeRef(p.stripe_invoice_id),
        event_payload_json: parkPayload(p),
        status: "awaiting_dependency",
        reason: "issuer_incomplete",
        blocked_on: { ...issuerParkBlockedOn(gap), stripe_invoice_id: p.stripe_invoice_id },
      },
    )
    await nowWaitsElsewhere(ctx, p)
    await raiseIssuerAttention(ctx, {
      park: def,
      gap,
      waiting: `Stripe invoice ${p.number ?? p.stripe_invoice_id}`,
    })
    return { status: "deferred", deferred_id: def.id, reason: "awaiting_dependency" }
  }
  if (!gate.ok) {
    const code = String(gate.error.error.code ?? "einvoice_gate")
    if (opts.byPerson)
      return refuseClick(
        ctx,
        opts.park,
        code,
        "its customer's e-invoicing identity is not complete",
      )
    const def = await parkInvoice(ctx, p, "awaiting_data", code, EINVOICE_IDENTITY_PARK_KIND, {
      contact_id: counterparty.contact_id,
      code,
    })
    if ((GATE_CODES as readonly string[]).includes(code)) {
      await raiseIdentityAttention(ctx, {
        park: def,
        contact_id: counterparty.contact_id,
        code: code as GateCode,
        data: {
          order_label: p.number ?? p.stripe_invoice_id,
          contact_label: counterparty.legal_name,
        },
      })
    }
    return { status: "deferred", deferred_id: def.id, reason: "awaiting_data" }
  }

  // 8. Issue.
  const when = await issueDateParts(ctx, issuer)
  if (!when.ok) return { status: "error", error: when.error.error }
  let settlement: { paid_at: string; source: string } | null = null
  if (p.status === "paid" && p.paid_at) {
    const paid = await civilDateOf(ctx, issuer, p.paid_at)
    if (paid.ok) settlement = { paid_at: paid.date, source: "stripe" }
  }
  const issuing = {
    type: "invoice" as const,
    issuer,
    counterparty,
    external_ref: ref,
    // Every name of the sale, unique: of two transactions on it, one commits (stripe-sale.ts).
    commit_with: claimOps(saleNames(p), { $ref: "document" }),
    // Issued with no person: its e-invoice goes out like every other no-person issue (the card
    // stream's standing authorization when on, else the daily send card), never its own card.
    einvoice_send: opts.byPerson ? ("stage" as const) : ("batch" as const),
    ...(settlement ? { settlement } : {}),
    draft: {
      currency: p.currency.toUpperCase(),
      incoterm: "DAP",
      year_of_issue: when.year_of_issue,
      issued_at: when.issued_at,
      due_at: when.issued_at,
      external_refs: {
        stripe_invoice_id: p.stripe_invoice_id,
        ...(p.number ? { stripe_invoice_number: p.number } : {}),
        ...(p.charge_id ? { stripe_charge_id: p.charge_id } : {}),
        ...(p.subscription_id ? { stripe_subscription_id: p.subscription_id } : {}),
        ...(p.customer_id ? { stripe_customer_id: p.customer_id } : {}),
      },
      lines,
    },
  }
  let issued: Awaited<ReturnType<typeof issueWithFxRate>>
  try {
    issued = await issueWithFxRate(ctx, issuing)
  } catch (err) {
    // Another transaction issued or linked this sale between the check above and the commit:
    // this one rolled back, with its number.
    const other = isSaleTaken(err) ? await saleDocument(ctx, saleNames(p)) : null
    if (!other) throw err
    return alreadyInvoiced(ctx, p, other)
  }
  if (!issued.ok && waitsOnVies(issued.error.error.code)) {
    // VIES cannot be asked about the buyer's VAT number: an outage with nothing that confirmed the
    // number before, or no outbound access to VIES at all. The invoice waits for VIES and the
    // retry sweep issues it once VIES answers; Home hears of it at once when only an admin can
    // help, after a day of outage otherwise.
    const code = issued.error.error.code
    const vat = String(counterparty.vat_id ?? "")
    const dest = String(counterparty.tax_country ?? counterparty.country ?? "")
    const notToWait = `Not to wait: deferred_tax_override mode as_computed issues it without the number, charging ${dest} VAT taken out of what Stripe collected`
    const words =
      code === VIES_NO_EGRESS_REASON
        ? viesNoEgressWords(
            vat,
            dest,
            `then the invoice is issued automatically, or by a click on invoice_from_stripe_payment (stripeInvoiceId ${p.stripe_invoice_id}). ${notToWait}`,
          )
        : `VIES, the EU's VAT number service, cannot be reached right now, so the buyer's VAT number ${vat} cannot be confirmed for the reverse charge (0 % VAT). Nothing was issued and no number was used. Retry in a few minutes (invoice_from_stripe_payment, stripeInvoiceId ${p.stripe_invoice_id}); the invoice is also issued automatically once VIES answers. ${notToWait}`
    if (opts.byPerson) return refuseClick(ctx, opts.park, code, words)
    const def = await parkInvoice(ctx, p, "awaiting_dependency", code, VIES_WAIT_KIND, {
      vat_id: counterparty.vat_id,
      sale_label: `Stripe invoice ${p.stripe_invoice_id}`,
      detail: words,
    })
    if (code === VIES_NO_EGRESS_REASON) {
      const [row] = (await ctx.db.findMany("deferred_events", {
        where: { id: def.id },
        limit: 1,
      })) as Array<Record<string, unknown>>
      await raiseViesWaitAttention(ctx, {
        id: def.id,
        blocked_on: (row?.blocked_on as Record<string, unknown> | undefined) ?? {},
      })
    }
    return { status: "deferred", deferred_id: def.id, reason: "awaiting_dependency" }
  }
  if (
    !issued.ok &&
    (issued.error.error.code === "vat_id_unverified" ||
      issued.error.error.code === "vat_id_malformed")
  ) {
    // VIES says the number is invalid or rejects it as written, or it is another member state's:
    // no reverse charge. A person corrects it in Stripe and issues the invoice by click, which
    // reads Stripe again.
    const code = issued.error.error.code
    const why =
      code === "vat_id_malformed"
        ? "VIES rejects it as it is written"
        : `VIES does not confirm it for the buyer's member state, ${counterparty.tax_country ?? counterparty.country}`
    const words = `the buyer's VAT number ${String(counterparty.vat_id ?? "")} is not validated (${why}), so it cannot be invoiced under the reverse charge (0 % VAT). Correct the customer's VAT number (tax ID) in Stripe, then issue it with invoice_from_stripe_payment (stripeInvoiceId ${p.stripe_invoice_id}): it reads the invoice from Stripe again; or deferred_tax_override mode as_computed issues it without the number, charging ${counterparty.tax_country ?? counterparty.country} VAT taken out of what Stripe collected`
    if (opts.byPerson) return refuseClick(ctx, opts.park, code, words)
    const def = await parkInvoice(ctx, p, "awaiting_data", code, STRIPE_TAX_PARK, {
      vat_id: counterparty.vat_id,
      detail: words,
    })
    if (def.created && ctx.emit) {
      await ctx.emit({
        entity: "deferred",
        action: "stripe_tax_review",
        entityId: def.id,
        data: {
          deferred_id: def.id,
          stripe_invoice_id: p.stripe_invoice_id,
          reason: words,
          resolved: false,
        },
      })
    }
    return { status: "deferred", deferred_id: def.id, reason: "awaiting_data" }
  }
  if (!issued.ok) return { status: "error", error: issued.error.error }
  await closeSale(ctx, saleNames(p), "issued")
  await linkBack(ctx, p.stripe_invoice_id, issued.result.document_id, issued.result.number ?? null)
  await noticeIfLate(ctx, p, issuer, when.issued_at, issued.result)
  return {
    status: "ok",
    document_id: issued.result.document_id,
    number: issued.result.number,
    ...(opts.taxOverride ? { issuer_profile_id: issuer.id, rate_lines: rateOff } : {}),
  }
}

/** The period the invoice bills: its lines' own, else the one Stripe gives the invoice. */
function periodText(p: StripeInvoicePayload): string {
  const days = (k: "period_start" | "period_end") =>
    (p.lines ?? [])
      .map((l) => (l[k] ?? p[k] ?? "").slice(0, 10))
      .filter(Boolean)
      .sort()
  const start = days("period_start")[0]
  const end = days("period_end").at(-1)
  return start && end ? `${start} to ${end}` : "not given by Stripe"
}

/**
 * Stripe finalized the invoice in an earlier calendar month than the one Liaison dated it in (the
 * zone of the issue date): the people who issue invoices are told once. The period billed decides
 * nothing: an invoice in arrears and a cycle renewal both bill across months.
 */
async function noticeIfLate(
  ctx: StripeCtx,
  p: StripeInvoicePayload,
  issuer: { timezone?: string | null },
  issuedAt: string,
  doc: { document_id: string; number?: string | null },
): Promise<void> {
  const finalizedAt = isoOf(p.finalized_at)
  if (!finalizedAt) return
  const finalizedOn = await civilDateOf(ctx, issuer, finalizedAt)
  if (!finalizedOn.ok) return
  const finalizedMonth = finalizedOn.date.slice(0, 7)
  const issuedMonth = issuedAt.slice(0, 7)
  if (finalizedMonth >= issuedMonth) return
  await raise(ctx, "issued_late_period", doc.document_id, {
    document_id: doc.document_id,
    number: doc.number ?? null,
    stripe_number: p.number ?? p.stripe_invoice_id,
    period: periodText(p),
    finalized_month: finalizedMonth,
    issued_month: issuedMonth,
  })
}

/** Tell the Stripe app that Stripe's own invoice stands (no Liaison document), so its safety job
 *  walks past it. Best effort: the next run asks again. */
async function markIssuedBy(
  ctx: StripeCtx,
  stripeInvoiceId: string,
  issuedBy: "stripe" | "before_connection",
): Promise<void> {
  if (!ctx.executeTool) return
  try {
    await ctx.executeTool("stripe:invoice_document_link", { stripeInvoiceId, issuedBy })
  } catch {
    // Examined again on the next run; it decides the same.
  }
}

/** Tell the Stripe app which document its invoice became (`liaison_document_id`, set once). Best effort. */
export async function linkBack(
  ctx: StripeCtx,
  stripeInvoiceId: string,
  documentId: string,
  documentNumber: string | null = null,
): Promise<void> {
  if (!ctx.executeTool) return
  try {
    await ctx.executeTool("stripe:invoice_document_link", {
      stripeInvoiceId,
      documentId,
      ...(documentNumber ? { documentNumber } : {}),
    })
  } catch {
    // The safety job finds it again; the document itself is what counts.
  }
}
