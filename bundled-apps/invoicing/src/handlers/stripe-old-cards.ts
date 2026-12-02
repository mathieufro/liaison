// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The approval cards an earlier version raised for card-paid Stripe invoices above the issuer's
// threshold (`invoicing:invoice_from_stripe_payment`, payload `{stripeInvoiceId}`), with their
// sale parked as `stripe_invoice_approval`. Card-paid invoices no longer wait for a card: the
// deferred sweep issues those parks. This settles the cards around it, so none is left saying
// something that is no longer true and no person's decision is reversed without a word:
//   - a card a person turned down: its invoice is never issued by the sweep. The park becomes one
//     only a person issues, and its Home line says the card was turned down: issue it if it is to
//     be invoiced, or dismiss it.
//   - a card still waiting once the sweep issues its invoice: withdrawn, with a reason saying why.

import { DEAD_LETTER_CAP, type DeferredRow, openRowsOf, STRIPE_INVOICE_PARK } from "../deferred"
import { asJson, type OwnApprovals } from "../mutations/issue-handover"
import type { StripeCtx } from "./stripe-invoice-finalized"
import { type LinesCtx, recountGroup, sayLineOf } from "./stripe-lines"

/** The park kind an earlier version left a sale under while its card waited. */
export const CARD_APPROVAL_PARK = "stripe_invoice_approval"
/** The tool of those cards. */
export const CARD_TOOL = "invoicing:invoice_from_stripe_payment"
/** The payload key naming the Stripe invoice on those cards. */
const CARD_KEY = "stripeInvoiceId"
/** Most records one `latestFor` call takes. */
const IDS_PER_READ = 1000

/** The Home line of an invoice whose old card a person turned down. */
export const TURNED_DOWN_LINE =
  "its approval card was turned down before card payments stopped needing one. Issue it if it is to be invoiced, or dismiss it"

/** Why a waiting old card is withdrawn. */
export const SUPERSEDED_REASON =
  "Issued without this card: an invoice paid by card on Stripe is issued as soon as it is paid, with no approval"

type CardsCtx = StripeCtx & LinesCtx & { approvals?: OwnApprovals }

/**
 * Before the sweep: an old park whose card a person turned down becomes one only a person issues
 * (never retried, never issued by an event), with its line. Returns how many.
 */
export async function keepTurnedDownCards(ctx: CardsCtx): Promise<number> {
  const latestFor = ctx.approvals?.latestFor
  if (!latestFor) return 0
  const parks: DeferredRow[] = []
  for await (const r of openRowsOf(ctx, "stripe:in_"))
    if (r.blocked_on.kind === CARD_APPROVAL_PARK) parks.push(r)
  let kept = 0
  for (let i = 0; i < parks.length; i += IDS_PER_READ) {
    const page = parks.slice(i, i + IDS_PER_READ)
    const ids = page.map((r) => r.event_id.slice("stripe:".length))
    const rows = asJson(await latestFor(CARD_KEY, ids, [CARD_TOOL]))
    const denied = new Set(
      (Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [])
        .filter((c) => c.status === "denied")
        .map((c) => String(c.target_id)),
    )
    for (const r of page) {
      const id = r.event_id.slice("stripe:".length)
      if (!denied.has(id)) continue
      await ctx.db.update("deferred_events", r.id, {
        status: "awaiting_data",
        reason: "card_turned_down",
        retry_count: Math.max(r.retry_count, DEAD_LETTER_CAP),
        blocked_on: {
          ...r.blocked_on,
          kind: STRIPE_INVOICE_PARK,
          stripe_invoice_id: id,
          turned_down: true,
        },
      })
      await sayLineOf(ctx, r.id, TURNED_DOWN_LINE)
      kept += 1
    }
  }
  if (kept > 0) await recountGroup(ctx)
  return kept
}

/**
 * An old park the sweep just issued: its card, still waiting, is withdrawn with the reason. Read
 * per invoice, so a sweep with no old park asks nothing.
 */
export async function withdrawSupersededCard(ctx: CardsCtx, invoiceId: string): Promise<boolean> {
  const { latestFor, withdraw } = ctx.approvals ?? {}
  if (!latestFor || !withdraw) return false
  const rows = asJson(await latestFor(CARD_KEY, [invoiceId], [CARD_TOOL]))
  const card = (Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : []).find(
    (c) => c.target_id === invoiceId,
  )
  if (card?.status !== "pending" || typeof card.id !== "string") return false
  const out = asJson(await withdraw(card.id, SUPERSEDED_REASON)) as { ok?: boolean } | null
  return out?.ok === true
}
