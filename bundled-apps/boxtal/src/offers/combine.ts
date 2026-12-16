// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Combined offers (S29, D2, A12, C3): the answers of every ready backend become one list. With
// several backends the list is ranked cheapest first, every offer names its seller, Boxtal's
// resold DHL services are hidden while DHL Express direct is ready (unless the org re-enabled
// them), and a backend that failed or priced nothing is disclosed in `backend_errors`, never
// dropped silently. With one backend (every Boxtal-only org) the rules are today's exactly:
// the offers in the backend's order, no key added, `error` only when the backend failed (A55).
// Pure: no ctx, no I/O.

import { boxtalCarrierFamilyOf } from "../backends/boxtal/family"
import type { BackendId, CarrierErrorKind, NeutralOffer } from "../backends/types"

export interface BackendFailure {
  code: string
  message: string
  /** The neutral kind of the failure, when the backend classified it. */
  kind?: CarrierErrorKind
}

/** One backend's quote answer: its offers, or the failure it answered with. */
export type BackendAnswer =
  | { backend: BackendId; seller: string; offers: NeutralOffer[] }
  | { backend: BackendId; seller: string; error: BackendFailure }

export interface CombinePolicy {
  /** More than one backend priced this request. */
  multi: boolean
  /** Drop Boxtal offers of the DHL family (DHL Express direct is ready, A12). */
  hideBoxtalDhl: boolean
}

/** A backend that gave no offer for the request, and why (HB-P4-8). */
export interface BackendError {
  backend: BackendId
  code: string
  message: string
}

export interface CombinedOffers {
  offers: NeutralOffer[]
  backend_errors: BackendError[]
  error?: { code: string; message: string }
}

/** Who sells a Boxtal offer, as the offer list shows it. */
export const BOXTAL_SELLER_LABEL = "via Boxtal"

/** The code of a backend that answered with no offer at all. */
export const NO_OFFERS_CODE = "no_offers"

function isBoxtalDhl(answer: { backend: BackendId }, offer: NeutralOffer): boolean {
  if (answer.backend !== "boxtal") return false
  return boxtalCarrierFamilyOf(offer.offer_code, offer.carrier) === "dhl"
}

/** Ascending, a missing value last. */
function nullsLast(a: number | string | null | undefined, b: number | string | null | undefined) {
  if (a == null || a === "") return b == null || b === "" ? 0 : 1
  if (b == null || b === "") return -1
  return a < b ? -1 : a > b ? 1 : 0
}

/** Cheapest first; equal prices by transit days, then by delivery date (DT-3). */
export function compareOffers(a: NeutralOffer, b: NeutralOffer): number {
  if (a.price_ht !== b.price_ht) return a.price_ht - b.price_ht
  return (
    nullsLast(a.transit_days ?? null, b.transit_days ?? null) ||
    nullsLast(a.delivery_date, b.delivery_date)
  )
}

export function combineOffers(answers: BackendAnswer[], policy: CombinePolicy): CombinedOffers {
  const offers: NeutralOffer[] = []
  const backendErrors: BackendError[] = []
  const failures: BackendFailure[] = []
  let priced = false
  for (const answer of answers) {
    if ("error" in answer) {
      failures.push(answer.error)
      if (policy.multi) {
        backendErrors.push({
          backend: answer.backend,
          code: answer.error.code,
          message: answer.error.message,
        })
      }
      continue
    }
    priced = true
    if (policy.multi && answer.offers.length === 0) {
      backendErrors.push({
        backend: answer.backend,
        code: NO_OFFERS_CODE,
        message: `${answer.seller} returned no offer for this shipment.`,
      })
    }
    for (const offer of answer.offers) {
      if (policy.hideBoxtalDhl && isBoxtalDhl(answer, offer)) continue
      if (!policy.multi) {
        offers.push(offer)
        continue
      }
      offers.push({
        ...offer,
        backend: offer.backend ?? answer.backend,
        seller_label:
          offer.seller_label ?? (answer.backend === "boxtal" ? BOXTAL_SELLER_LABEL : answer.seller),
      })
    }
  }
  if (policy.multi) offers.sort(compareOffers)
  if (priced || failures.length === 0) return { offers, backend_errors: backendErrors }
  // Nobody priced: the address refusal tells the person what to fix, else the first failure (C3).
  const first = failures.find((f) => f.kind === "address") ?? failures[0]
  const error = first ? { code: first.code, message: first.message } : undefined
  return error
    ? { offers: [], backend_errors: backendErrors, error }
    : { offers: [], backend_errors: backendErrors }
}
