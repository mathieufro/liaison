// SPDX-License-Identifier: FSL-1.1-ALv2
//
// documents_for_card_payments: the Liaison invoice behind each Stripe payment, for the Stripe
// app's page (its `payments_invoices` proxy). A payment is named by its charge (ch_...) and, when
// it has one, its PaymentIntent (pi_...): a sale's document is keyed by either name, directly
// (`external_ref`) or through `stripe_sales`, the claim table every issuing path and a link made
// by hand write (handlers/stripe-sale.ts). Read only; a payment with no document has no link.
import { documentIdsByKey, stripeRef } from "./handlers/stripe-sale"

type Row = Record<string, unknown>

/** Payments asked about at most per call (a page of the Stripe app's list). */
export const STRIPE_PAYMENTS_MAX = 50

const CHARGE = /^(ch|py)_[A-Za-z0-9_]+$/
const INTENT = /^pi_[A-Za-z0-9_]+$/

export interface StripePaymentLink {
  chargeId: string
  id: string
  number: string | null
  type: string
  status: string
  payment_status: string
}

interface Db {
  findMany(entity: string, opts?: Record<string, unknown>): Promise<unknown[]>
  batch?: unknown
}

export async function documentsForCardPayments(
  ctx: { db: Db },
  input: { payments?: unknown },
): Promise<{ links: StripePaymentLink[] }> {
  const asked = (Array.isArray(input?.payments) ? input.payments : [])
    .map((p) => (p ?? {}) as Row)
    .map((p) => ({
      chargeId: typeof p.chargeId === "string" && CHARGE.test(p.chargeId) ? p.chargeId : null,
      paymentIntent:
        typeof p.paymentIntent === "string" && INTENT.test(p.paymentIntent)
          ? p.paymentIntent
          : null,
    }))
    .filter((p): p is { chargeId: string; paymentIntent: string | null } => p.chargeId !== null)
    .slice(0, STRIPE_PAYMENTS_MAX)
  if (asked.length === 0) return { links: [] }
  const keys = [
    ...new Set(
      asked.flatMap((p) => [
        stripeRef(p.chargeId),
        ...(p.paymentIntent ? [stripeRef(p.paymentIntent)] : []),
      ]),
    ),
  ].sort()
  const byKey = await documentIdsByKey(ctx as never, keys)
  const docIds = [...new Set(byKey.values())]
  if (docIds.length === 0) return { links: [] }
  const docs = (await ctx.db.findMany("documents", {
    where: { id: { in: docIds } },
    limit: docIds.length,
  })) as Row[]
  const byId = new Map(docs.map((d) => [String(d.id), d]))
  const links: StripePaymentLink[] = []
  for (const p of asked) {
    // The PaymentIntent names the sale; the charge is its other name.
    const id =
      (p.paymentIntent ? byKey.get(stripeRef(p.paymentIntent)) : undefined) ??
      byKey.get(stripeRef(p.chargeId))
    const d = id ? byId.get(id) : undefined
    if (!d) continue
    links.push({
      chargeId: p.chargeId,
      id: String(d.id),
      number: typeof d.number === "string" ? d.number : null,
      type: String(d.type),
      status: String(d.status),
      payment_status: String(d.payment_status ?? "unpaid"),
    })
  }
  return { links }
}
