// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A Stripe product's VAT rate, as a person decided it. Stripe's invoice lines carry no product tax
// code and Liaison holds no per-product rate, so a line Stripe charged at a rate other than the one
// Liaison's own tax rule gives the buyer parks for a person (stripe_tax_mismatch). A French press
// subscription at 2.1 %, an e-book or an event at 5.5 %, would park on every invoice. So the
// person's `shopify_reported` decision may be remembered (`deferred_tax_override` with
// `remember_for_product`): "this product takes rate R where Liaison's rule says L", per issuer.
// The next invoice of that product at R, where Liaison's rule says L, issues on its own; any other
// rate, product or buyer (a reverse charge, an export) is still judged.
//
// Only a person creates a rule: the approver of the override card, or a person's own click. The
// stage-time preflight makes such a call `noAutoApprove`, and the handler checks again, so an agent
// proposes it on the card and never sets it alone. A rule is listed and removed in the invoicing
// settings (`stripe_product_rates_list`, `stripe_product_rate_delete`), and writing one is a
// settings change (`RATES_SCOPE`, the table's rlsScope "settings"): the handler checks the scope
// before it writes, so a person without it still issues the invoice and is told why nothing was
// remembered, instead of the row-level denial failing the whole call.

import type { ErrorEnvelope } from "../mutations/shared"

type Row = Record<string, unknown>

export const PRODUCT_RATES = "stripe_product_rates"

/** The scope a remembered rate needs: the invoicing settings, where rules are listed and removed. */
export const RATES_SCOPE = "invoicing:settings:write"

/** What a line needs to be matched with a rule: its Stripe product (or price) and its rate. */
export interface RatedLine {
  product_id?: string | null
  price_id?: string | null
  tax_rate_bp?: number | null
}

export interface ProductRate {
  id: string
  issuer_profile_id: string
  stripe_product_ref: string
  product_name: string | null
  tax_rate_bp: number
  liaison_rate_bp: number
  decided_by: string | null
  deferred_id: string | null
}

/** A line a person's decision may remember: one of the park's rate mismatches. */
export interface RememberableLine {
  description?: string
  tax_rate_bp: number
  liaison_rate_bp?: number
  product_ref?: string
}

interface RatesDb {
  findMany(table: string, opts?: Record<string, unknown>): Promise<unknown[]>
  insert(table: string, row: Row): Promise<unknown>
  delete(table: string, id: string): Promise<unknown>
  findOne(table: string, id: string): Promise<unknown>
}

export interface RatesCtx {
  db: RatesDb
  approval?: { approvalDeciderId: string } | null
  turn?: { get(): Promise<unknown> }
  getUserId(): Promise<string>
  hasScope?(scope: string): Promise<boolean>
}

/** The Stripe product a line sells: its product id, else its price id; null when Stripe named neither. */
export function productRefOf(l: RatedLine): string | null {
  const id = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null)
  return id(l.product_id) ?? id(l.price_id)
}

const toRate = (r: Row): ProductRate => ({
  id: String(r.id ?? ""),
  issuer_profile_id: String(r.issuer_profile_id ?? ""),
  stripe_product_ref: String(r.stripe_product_ref ?? ""),
  product_name: typeof r.product_name === "string" ? r.product_name : null,
  tax_rate_bp: Number(r.tax_rate_bp),
  liaison_rate_bp: Number(r.liaison_rate_bp),
  decided_by: typeof r.decided_by === "string" ? r.decided_by : null,
  deferred_id: typeof r.deferred_id === "string" ? r.deferred_id : null,
})

/** The rules of one issuer. */
export async function productRatesOf(
  ctx: { db: Pick<RatesDb, "findMany"> },
  issuerProfileId: string,
): Promise<ProductRate[]> {
  const rows = (await ctx.db.findMany(PRODUCT_RATES, {
    where: { issuer_profile_id: issuerProfileId },
    limit: 1000,
  })) as Row[]
  return rows.map(toRate)
}

/** A person decided that this line's product takes the line's rate where Liaison's rule says `liaisonRateBp`. */
export function isRemembered(
  rules: readonly ProductRate[],
  l: RatedLine,
  liaisonRateBp: number,
): boolean {
  const ref = productRefOf(l)
  if (!ref || typeof l.tax_rate_bp !== "number") return false
  return rules.some(
    (r) =>
      r.stripe_product_ref === ref &&
      r.tax_rate_bp === l.tax_rate_bp &&
      r.liaison_rate_bp === liaisonRateBp,
  )
}

async function actingAgent(ctx: RatesCtx): Promise<string | null> {
  try {
    const raw: unknown = ctx.turn ? await ctx.turn.get() : null
    const t = (typeof raw === "string" ? JSON.parse(raw) : raw) as {
      agentId?: string | null
    } | null
    return t?.agentId ?? null
  } catch {
    // An unreadable turn is an agent's: a person still decides.
    return "unknown"
  }
}

/**
 * The person deciding this call: the approver of an approved card, or the person whose own click
 * this is. Null for an agent acting without a person's approval.
 */
export async function personDeciding(ctx: RatesCtx): Promise<string | null> {
  if (ctx.approval?.approvalDeciderId) return ctx.approval.approvalDeciderId
  if ((await actingAgent(ctx)) !== null) return null
  return await ctx.getUserId()
}

/**
 * Whether this call may write a rule: RATES_SCOPE in the execution's authority (a click: the
 * person's own scopes; an approved card: the requester's joined with the approver's, as every
 * approved write runs). A host that cannot say answers no (the safe side).
 */
export async function mayRememberRates(ctx: RatesCtx): Promise<boolean> {
  if (typeof ctx.hasScope !== "function") return false
  try {
    return (await ctx.hasScope(RATES_SCOPE)) === true
  } catch {
    return false
  }
}

/** The lines of a decision that can be remembered: a rate Liaison's rule does not give, on a named product. */
export function rememberable(lines: readonly RememberableLine[]): RememberableLine[] {
  return lines.filter(
    (m) =>
      typeof m.product_ref === "string" &&
      m.product_ref !== "" &&
      typeof m.liaison_rate_bp === "number" &&
      m.liaison_rate_bp !== m.tax_rate_bp,
  )
}

/** Record a person's decision for each line's product; a rule already there is kept as it is. */
export async function rememberProductRates(
  ctx: RatesCtx,
  input: {
    issuerProfileId: string
    lines: readonly RememberableLine[]
    decidedBy: string
    deferredId: string | null
  },
): Promise<Array<{ product_ref: string; tax_rate_bp: number; liaison_rate_bp: number }>> {
  const rules = await productRatesOf(ctx, input.issuerProfileId)
  const out: Array<{ product_ref: string; tax_rate_bp: number; liaison_rate_bp: number }> = []
  for (const m of rememberable(input.lines)) {
    const ref = m.product_ref as string
    const liaison = m.liaison_rate_bp as number
    const rule = { product_ref: ref, tax_rate_bp: m.tax_rate_bp, liaison_rate_bp: liaison }
    if (out.some((o) => o.product_ref === ref && o.tax_rate_bp === m.tax_rate_bp)) continue
    out.push(rule)
    if (isRemembered(rules, { product_id: ref, tax_rate_bp: m.tax_rate_bp }, liaison)) continue
    await ctx.db.insert(PRODUCT_RATES, {
      issuer_profile_id: input.issuerProfileId,
      stripe_product_ref: ref,
      product_name: m.description?.trim() ? m.description.trim() : null,
      tax_rate_bp: m.tax_rate_bp,
      liaison_rate_bp: liaison,
      decided_by: input.decidedBy,
      deferred_id: input.deferredId,
    })
  }
  return out
}

/** stripe_product_rates_list: every remembered rate, with its issuer's name. */
export async function stripeProductRatesList(
  ctx: { db: Pick<RatesDb, "findMany"> },
  input: { limit?: number } = {},
): Promise<{ items: Row[] }> {
  const limit = Math.min(Math.max(Number(input.limit) || 500, 1), 1000)
  const rows = (await ctx.db.findMany(PRODUCT_RATES, {
    orderBy: { stripe_product_ref: "asc" },
    limit,
  })) as Row[]
  const issuers = (await ctx.db.findMany("issuer_profiles", { limit: 200 })) as Row[]
  const nameOf = new Map(issuers.map((i) => [String(i.id), String(i.legal_name ?? "")]))
  return {
    items: rows.map((r) => ({
      ...toRate(r),
      issuer_legal_name: nameOf.get(String(r.issuer_profile_id)) ?? null,
    })),
  }
}

/**
 * stripe_product_rate_delete: forget a remembered rate. The product's next invoice at that rate
 * parks for a person again; invoices already issued keep their rate.
 */
export async function stripeProductRateDelete(
  ctx: { db: Pick<RatesDb, "findOne" | "delete"> },
  input: { id?: string },
): Promise<{ status: "completed"; deleted: true } | ErrorEnvelope> {
  const id = typeof input.id === "string" ? input.id.trim() : ""
  if (!id) return { status: "error", error: { code: "invalid_params", message: "id is required" } }
  const row = (await ctx.db.findOne(PRODUCT_RATES, id)) as Row | null
  if (!row)
    return {
      status: "error",
      error: {
        code: "not_found",
        message: `no remembered product rate ${id}: stripe_product_rates_list lists them`,
      },
    }
  await ctx.db.delete(PRODUCT_RATES, id)
  return { status: "completed", deleted: true }
}
