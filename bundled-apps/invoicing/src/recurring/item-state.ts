// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Whether a month-end row can be approved as it stands: `ready`, or `needs_fix` with the reason a
// person reads on the row. One function, from facts already on the draft (who it bills, where, and
// its total), so the card's "Approve N" counts exactly the rows shown as ready.

import { reverseChargeVatStanding } from "../buyer-vat"
import { storedTaxCountry } from "../issue"
import {
  BILLED_BY_STRIPE,
  checkIssuerGuard,
  type GuardCtx,
  type GuardVerdict,
  STRIPE_UNREACHABLE,
} from "../issuer-guard"
import type { ReadsFetch } from "../reads"
import { classify } from "../tax"
import { draftTotals, type Row } from "./run-card"

export type RunItemState =
  | { state: "ready" }
  | { state: "needs_fix"; reason: string; credit_note?: true }

export const NOTHING_TO_BILL = "Nothing to bill"
export const NEGATIVE_TOTAL = "A negative total is a credit note"
export const NO_ADDRESS = "No billing address"
export const NO_CUSTOMER = "No customer"
export const NO_EMAIL = "No customer email"
export const NO_COUNTRY = "No customer country"
export const VAT_UNVERIFIED = "VAT number not validated in VIES: no reverse charge without it"
export const VIES_NO_EGRESS =
  "This server cannot reach VIES to check the VAT number: an admin allows access to ec.europa.eu"

function blank(v: unknown): boolean {
  return v === null || v === undefined || String(v).trim() === ""
}

/**
 * The issuer guard on a month-end row: the reason it holds the row (its customer pays a live Stripe
 * subscription, or Stripe cannot be asked), or null. A schedule made before Stripe was connected
 * stops here at its next run. A person's statement of what else it bills lets it through: the one
 * its schedule holds, made for that schedule, or the one its draft holds (a row added by hand),
 * each checked against the customer the row's draft bills.
 */
export async function rowIssuerHold(
  ctx: GuardCtx,
  draft: Row,
  schedule: Row | null,
): Promise<string | null> {
  const guard = await rowIssuerVerdict(ctx, draft, schedule)
  return guard.ok ? null : guard.reason
}

/** The guard's verdict on a month-end row, with the statement it passed on (rowIssuerHold). */
export async function rowIssuerVerdict(
  ctx: GuardCtx,
  draft: Row,
  schedule: Row | null,
): Promise<GuardVerdict> {
  const scheduled =
    schedule && typeof schedule.bills_other_statement_id === "string"
      ? schedule.bills_other_statement_id
      : null
  return checkIssuerGuard(ctx, {
    contactId:
      typeof draft.counterparty_contact_id === "string"
        ? draft.counterparty_contact_id
        : ((schedule?.contact_id as string | undefined) ?? null),
    companyId: (schedule?.company_id as string | undefined) ?? null,
    emails: [draft.counterparty_email as string | null],
    ...(scheduled
      ? { statementId: scheduled, target: { kind: "schedule" as const, id: String(schedule?.id) } }
      : { target: { kind: "invoice" as const, id: String(draft.id) }, orHeld: true }),
  })
}

/**
 * The tax hold on a month-end row: its customer's VAT number would carry the reverse charge (0 %
 * VAT) but VIES says it is invalid or rejects it as written, or it is another member state's
 * number. The row waits on its Fix, as the issue would refuse it. This server unable to reach VIES
 * at all holds it too, saying what an admin opens. A VIES outage is no fix a person can make: the
 * row stays ready (a recent confirmation stands in for VIES, and the issue asks VIES again). Null
 * otherwise.
 */
export async function rowVatHold(
  ctx: Pick<GuardCtx, "db"> & { fetch?: ReadsFetch },
  draft: Row,
): Promise<string | null> {
  const vat = typeof draft.counterparty_vat_id === "string" ? draft.counterparty_vat_id.trim() : ""
  if (!vat || typeof draft.issuer_profile_id !== "string") return null
  const issuer = (await ctx.db.findOne("issuer_profiles", draft.issuer_profile_id)) as Row | null
  if (!issuer) return null
  const dest = String(
    storedTaxCountry(draft) ?? draft.counterparty_country ?? draft.billing_country_code ?? "",
  )
  const regime = classify({
    issuer_country: issuer.country as string | null,
    issuer_postcode: (issuer.postcode as string | null) ?? null,
    counterparty_country: dest,
    has_vat_id: true,
  })
  if (regime.treatment !== "eu_reverse_charge") return null
  const contactId =
    typeof draft.counterparty_contact_id === "string" ? draft.counterparty_contact_id : null
  const standing = await reverseChargeVatStanding(ctx, vat, dest, contactId)
  if (standing === "no_egress") return VIES_NO_EGRESS
  return standing === "invalid" || standing === "other_country" || standing === "rejected"
    ? VAT_UNVERIFIED
    : null
}

export function runItemState(
  draft: Row,
  lines: Row[],
  issuerHold: string | null = null,
): RunItemState {
  if (issuerHold) return { state: "needs_fix", reason: issuerHold }
  if (blank(draft.counterparty_name)) return { state: "needs_fix", reason: NO_CUSTOMER }
  if (blank(draft.counterparty_address) && blank(draft.billing_line1))
    return { state: "needs_fix", reason: NO_ADDRESS }
  // What issuing requires of the recipient (an issued invoice is a legal record).
  if (blank(draft.counterparty_email)) return { state: "needs_fix", reason: NO_EMAIL }
  if (blank(draft.counterparty_country) && blank(draft.billing_country_code))
    return { state: "needs_fix", reason: NO_COUNTRY }
  const { total } = draftTotals(lines)
  if (lines.length === 0 || total === 0n) return { state: "needs_fix", reason: NOTHING_TO_BILL }
  if (total < 0n) return { state: "needs_fix", reason: NEGATIVE_TOTAL, credit_note: true }
  return { state: "ready" }
}

/** The reasons `runItemState` writes into a row's note, so a fixed row loses them. */
export const STATE_REASONS = [
  NOTHING_TO_BILL,
  NEGATIVE_TOTAL,
  NO_ADDRESS,
  NO_CUSTOMER,
  NO_EMAIL,
  NO_COUNTRY,
  VAT_UNVERIFIED,
  VIES_NO_EGRESS,
  BILLED_BY_STRIPE,
  STRIPE_UNREACHABLE,
]
