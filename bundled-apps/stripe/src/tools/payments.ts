// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `payments_search`: the mirror's charges, card as brand, last 4 and expiry.
// `id` returns that one charge. `unmatched` keeps the charges no invoice of the mirror explains. Failure
// messages come from Stripe, so the tool declares `taintSource`.
import { limitOf, offsetOf, pageOf, paymentItem, type ReadCtx, readPage } from "./read-common"

type Obj = Record<string, unknown>

export async function paymentsSearch(params: Obj | undefined, ctx: ReadCtx) {
  const p = params ?? {}
  const limit = limitOf(p.limit)
  const offset = offsetOf(p.cursor)
  const where: Obj = {}
  if (typeof p.id === "string" && p.id) where.stripe_id = p.id
  if (typeof p.customerId === "string" && p.customerId) where.customer_id = p.customerId
  if (typeof p.status === "string" && p.status) where.status = p.status
  if (typeof p.invoiceId === "string" && p.invoiceId) where.invoice_id = p.invoiceId
  if (p.unmatched === true) where.invoice_id = null
  const { rows, more } = await readPage(ctx, "stripe_payments", where, offset, limit, {
    created_at_stripe: "desc",
    id: "asc",
  })
  return pageOf(
    rows.map(paymentItem),
    rows,
    offset,
    limit,
    p.unmatched === true ? "unmatched payments" : "payments",
    more,
  )
}

/** Rows `payments_summary` reads at most, newest first (a busy month of one-off sales). */
export const SUMMARY_SCAN_CAP = 5000
const SUMMARY_PAGE = 500
const DAY_MS = 86_400_000

export interface PaymentTotals {
  currency: string
  grossMinor: number
  refundedMinor: number
  netMinor: number
  succeeded: number
  failed: number
  disputed: number
}

/**
 * `payments_summary` (hidden from the agent): the money the account took over the last `days`
 * (30 by default, at most 365), per currency and never converted: succeeded charges, what was
 * refunded of them, the net, and how many failed or were disputed. Plus the newest payment, so a
 * page can say when the account last took money. It reads the mirror, never Stripe.
 */
export async function paymentsSummary(
  params: Obj | undefined,
  ctx: ReadCtx & { now?: () => Date },
) {
  const p = params ?? {}
  const n = Math.floor(Number(p.days))
  const days = Number.isFinite(n) && n > 0 ? Math.min(365, n) : 30
  const now = ctx.now ? ctx.now() : new Date()
  const sinceMs = now.getTime() - days * DAY_MS
  const by = new Map<string, PaymentTotals>()
  let syncedAt: string | null = null
  let read = 0
  let capped = false
  scan: for (let offset = 0; ; offset += SUMMARY_PAGE) {
    const rows = (await ctx.db.findMany("stripe_payments", {
      orderBy: { created_at_stripe: "desc", id: "asc" },
      limit: SUMMARY_PAGE,
      offset,
    })) as Obj[]
    for (const r of rows) {
      const item = paymentItem(r)
      const seen = r.stripe_updated
      const seenIso =
        seen instanceof Date ? seen.toISOString() : typeof seen === "string" ? seen : null
      if (seenIso && (!syncedAt || seenIso > syncedAt)) syncedAt = seenIso
      const t = item.at ? Date.parse(item.at) : Number.NaN
      if (!Number.isFinite(t) || t < sinceMs) break scan
      const currency = (item.currency ?? "").toLowerCase()
      const line =
        by.get(currency) ??
        ({
          currency,
          grossMinor: 0,
          refundedMinor: 0,
          netMinor: 0,
          succeeded: 0,
          failed: 0,
          disputed: 0,
        } satisfies PaymentTotals)
      by.set(currency, line)
      if (item.status === "succeeded") {
        line.succeeded++
        line.grossMinor += item.amountMinor ?? 0
        line.refundedMinor += item.refundedMinor ?? 0
        line.netMinor = line.grossMinor - line.refundedMinor
      } else if (item.status === "failed") line.failed++
      if (item.disputed) line.disputed++
      if (++read >= SUMMARY_SCAN_CAP) {
        capped = true
        break scan
      }
    }
    if (rows.length < SUMMARY_PAGE) break
  }
  const [newest] = (await ctx.db.findMany("stripe_payments", {
    where: { status: "succeeded" },
    orderBy: { created_at_stripe: "desc", id: "asc" },
    limit: 1,
  })) as Obj[]
  const lastPaymentAt = newest ? paymentItem(newest).at : null
  const totals = [...by.values()].sort(
    (a, b) => b.grossMinor - a.grossMinor || a.currency.localeCompare(b.currency),
  )
  const since = new Date(sinceMs).toISOString()
  const said = totals
    .map(
      (l) =>
        `${l.currency.toUpperCase()} ${l.succeeded} paid, ${l.failed} failed, net ${l.netMinor} minor units`,
    )
    .join("; ")
  return {
    days,
    since,
    totals,
    lastPaymentAt,
    capped,
    syncedAt,
    summary:
      totals.length === 0
        ? `No payment in the last ${days} days.${lastPaymentAt ? ` The last one was at ${lastPaymentAt}.` : ""}`
        : `Last ${days} days: ${said}.${capped ? ` Only the newest ${SUMMARY_SCAN_CAP} payments were read.` : ""}`,
  }
}
