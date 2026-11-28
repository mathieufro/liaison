// SPDX-License-Identifier: FSL-1.1-ALv2
//
// What the Stripe page shows beside the mirror's payments, for an account that sells one-off
// payments as much as one that bills subscriptions:
//
//   - `balance_read`: the account's balance (available and pending, per currency, never
//     converted) and its latest payouts, read live from Stripe. These are not mirrored. A key
//     without Balance Read or Payouts Read says which permission is missing, never a zero.
//   - `payments_invoices`: the Liaison invoice behind each payment, asked of invoicing
//     (`invoicing:documents_for_card_payments`). Invoicing off or absent: no link.
//   - `buyers_list`: who paid, from the payments themselves (the email and name typed at
//     checkout). An account whose Checkout makes no Stripe customer still lists its buyers:
//     one row per email, its payments and what they came to per currency.
import { StripeApiError, type StripeHttpCtx, stripeFetch } from "../http"
import { iso, limitOf, type ReadCtx, str } from "./read-common"

type Obj = Record<string, unknown>

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0)

// ---- Balance and payouts ----

export interface MoneyLine {
  currency: string
  amountMinor: number
}

export interface PayoutItem {
  id: string
  amountMinor: number
  currency: string
  status: string
  arrivalDate: string | null
  createdAt: string | null
}

export interface BalanceRead {
  /** Null when the key cannot read the balance (`missing` says so). */
  available: MoneyLine[] | null
  pending: MoneyLine[] | null
  /** Null when the key cannot read payouts. */
  payouts: PayoutItem[] | null
  /** Stripe permissions the key lacks for this read ("Balance", "Payouts"). */
  missing: string[]
  /** Set when Stripe could not be read at all (key refused, Stripe down): nothing is shown. */
  error: string | null
  readAt: string
  summary: string
}

const lines = (v: unknown): MoneyLine[] =>
  (Array.isArray(v) ? (v as Obj[]) : [])
    .map((l) => ({ currency: String(l.currency ?? "").toLowerCase(), amountMinor: num(l.amount) }))
    .filter((l) => l.currency !== "")
    .sort((a, b) => a.currency.localeCompare(b.currency))

const secondsIso = (v: unknown): string | null =>
  typeof v === "number" && Number.isFinite(v) ? new Date(v * 1000).toISOString() : null

async function readOrMissing<T>(
  run: () => Promise<T>,
): Promise<{ value: T } | { missing: true } | { error: string }> {
  try {
    return { value: await run() }
  } catch (err) {
    // A host refusal (no credential stored, the request cut) is no answer either: nothing shown.
    if (!(err instanceof StripeApiError)) return { error: "stripe_unreachable" }
    if (err.code === "permission_missing") return { missing: true }
    return { error: err.code }
  }
}

export async function balanceRead(
  _params: Obj | undefined,
  ctx: StripeHttpCtx & { now?: () => Date },
): Promise<BalanceRead> {
  const readAt = (ctx.now ? ctx.now() : new Date()).toISOString()
  const missing: string[] = []
  const balance = await readOrMissing(() => stripeFetch<Obj>(ctx, "/v1/balance", {}))
  const payouts = await readOrMissing(() =>
    stripeFetch<Obj>(ctx, "/v1/payouts", { params: { limit: 5 } }),
  )
  const error = "error" in balance ? balance.error : "error" in payouts ? payouts.error : null
  if (error)
    return {
      available: null,
      pending: null,
      payouts: null,
      missing,
      error,
      readAt,
      summary: `Stripe could not be read (${error}); no balance is shown.`,
    }
  if ("missing" in balance) missing.push("Balance")
  if ("missing" in payouts) missing.push("Payouts")
  const b = "value" in balance ? balance.value : null
  const p = "value" in payouts ? payouts.value : null
  const payoutItems: PayoutItem[] | null = p
    ? (Array.isArray(p.data) ? (p.data as Obj[]) : []).map((o) => ({
        id: String(o.id),
        amountMinor: num(o.amount),
        currency: String(o.currency ?? "").toLowerCase(),
        status: String(o.status ?? ""),
        arrivalDate: secondsIso(o.arrival_date),
        createdAt: secondsIso(o.created),
      }))
    : null
  const available = b ? lines(b.available) : null
  const pending = b ? lines(b.pending) : null
  const said = [
    available
      ? `available ${available.map((l) => `${l.amountMinor} ${l.currency}`).join(", ") || "none"}`
      : null,
    pending
      ? `pending ${pending.map((l) => `${l.amountMinor} ${l.currency}`).join(", ") || "none"}`
      : null,
    payoutItems ? `${payoutItems.length} recent payouts` : null,
    missing.length > 0 ? `the key cannot read ${missing.join(" or ")}: give it Read on them` : null,
  ]
    .filter(Boolean)
    .join("; ")
  return {
    available,
    pending,
    payouts: payoutItems,
    missing,
    error: null,
    readAt,
    summary: `Balance: ${said}.`,
  }
}

// ---- The Liaison invoice behind a payment ----

export interface PaymentInvoiceLink {
  documentId: string
  number: string | null
  status: string
}

export async function paymentsInvoices(params: Obj | undefined, ctx: ReadCtx) {
  const raw = params?.ids
  const ids = (Array.isArray(raw) ? (raw as unknown[]) : [])
    .filter((v): v is string => typeof v === "string" && /^(ch|py)_[A-Za-z0-9_]+$/.test(v))
    .slice(0, 50)
  const links: Record<string, PaymentInvoiceLink> = {}
  if (ids.length === 0 || !ctx.executeTool) return { links, summary: "No payment asked about." }
  const rows = (await ctx.db.findMany("stripe_payments", {
    where: { stripe_id: { in: ids } },
    limit: ids.length,
  })) as Obj[]
  const intentOf = new Map(rows.map((r) => [String(r.stripe_id), str(r.payment_intent)]))
  const env = await ctx.executeTool("invoicing:documents_for_card_payments", {
    payments: ids.map((id) => ({ chargeId: id, paymentIntent: intentOf.get(id) ?? null })),
  })
  if (env.status !== "completed")
    return {
      links,
      summary:
        env.status === "error" && env.error.code === "tool_not_found"
          ? "Invoicing is not on: no payment has a Liaison invoice."
          : "Invoicing could not be read: no invoice link is shown.",
    }
  const found = ((env.result as { links?: unknown } | null)?.links ?? []) as Obj[]
  for (const l of Array.isArray(found) ? found : []) {
    const charge = str(l.chargeId)
    const id = str(l.id)
    if (!charge || !id || !ids.includes(charge)) continue
    links[charge] = { documentId: id, number: str(l.number), status: String(l.status ?? "") }
  }
  const n = Object.keys(links).length
  return { links, summary: `${n} of ${ids.length} payments have a Liaison invoice.` }
}

// ---- Buyers from payments ----

export interface BuyerRow {
  email: string
  name: string | null
  customerId: string | null
  payments: number
  totals: MoneyLine[]
  lastPaymentAt: string | null
}

/** Rows `buyers_list` reads at most, newest first. */
export const BUYERS_SCAN_CAP = 5000
const PAGE = 500

export async function buyersList(params: Obj | undefined, ctx: ReadCtx) {
  const limit = limitOf(params?.limit)
  const query = typeof params?.query === "string" ? params.query.trim().toLowerCase() : ""
  const by = new Map<string, BuyerRow & { byCurrency: Map<string, number> }>()
  let read = 0
  let capped = false
  let syncedAt: string | null = null
  scan: for (let offset = 0; ; offset += PAGE) {
    const rows = (await ctx.db.findMany("stripe_payments", {
      where: { status: "succeeded" },
      orderBy: { created_at_stripe: "desc", id: "asc" },
      limit: PAGE,
      offset,
    })) as Obj[]
    for (const r of rows) {
      const t = iso(r.stripe_updated)
      if (t && (!syncedAt || t > syncedAt)) syncedAt = t
      const email = str(r.billing_email)?.toLowerCase() ?? null
      if (email) {
        const row =
          by.get(email) ??
          ({
            email,
            name: str(r.billing_name),
            customerId: str(r.customer_id),
            payments: 0,
            totals: [],
            lastPaymentAt: iso(r.created_at_stripe),
            byCurrency: new Map(),
          } as BuyerRow & { byCurrency: Map<string, number> })
        by.set(email, row)
        row.payments++
        row.name ??= str(r.billing_name)
        row.customerId ??= str(r.customer_id)
        const cur = String(r.currency ?? "").toLowerCase()
        row.byCurrency.set(
          cur,
          (row.byCurrency.get(cur) ?? 0) +
            num(Number(r.amount_minor)) -
            num(Number(r.refunded_minor)),
        )
      }
      if (++read >= BUYERS_SCAN_CAP) {
        capped = true
        break scan
      }
    }
    if (rows.length < PAGE) break
  }
  const all = [...by.values()]
    .filter(
      (b) => !query || b.email.includes(query) || (b.name ?? "").toLowerCase().includes(query),
    )
    .map(({ byCurrency, ...b }) => ({
      ...b,
      totals: [...byCurrency.entries()]
        .map(([currency, amountMinor]) => ({ currency, amountMinor }))
        .sort((a, b) => a.currency.localeCompare(b.currency)),
    }))
  const items = all.slice(0, limit)
  return {
    items,
    total: all.length,
    capped,
    syncedAt,
    summary:
      all.length === 0
        ? "No buyer: no paid payment names an email."
        : `${all.length} buyers from paid payments, newest first${all.length > items.length ? `; the first ${items.length} shown` : ""}.${capped ? ` Only the newest ${BUYERS_SCAN_CAP} payments were read.` : ""}`,
  }
}
