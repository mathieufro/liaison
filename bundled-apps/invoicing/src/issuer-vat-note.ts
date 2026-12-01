// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The seller's own VAT number on an invoice. An invoice or credit note issued from an EU country
// states the seller's VAT number (VAT Directive art. 226(3)) unless the company is not registered
// for VAT, so issuing is not refused without one: the person deciding to issue reads a calm note
// instead. One check, read wherever issuing is decided: the editor of a draft, an issue approval
// card and a month-end run's card.

import { isEuCountry } from "./tax"

/** What the cards print when the check holds. The editor shows the same words through tr(). */
export const ISSUER_VAT_ID_NOTE =
  "Note: your issuer profile has no VAT number. An invoice issued from an EU country states it, unless your company is not registered for VAT. Add it in Settings > Invoicing, Issuer profiles."

/** The issuer facts the check reads: an issuer_profiles row, or the editor's copy of it. */
export interface IssuerVatFacts {
  country?: unknown
  country_code?: unknown
  vat_id?: unknown
}

/** True when an invoice or credit note of this issuer would be issued without the seller's VAT
 *  number: the issuer is in the EU and its profile has none. False for every other type and when
 *  the issuer is unknown (nothing to say yet). */
export function issuerLacksVatId(
  docType: string | null | undefined,
  issuer: IssuerVatFacts | null | undefined,
): boolean {
  if (docType !== "invoice" && docType !== "credit_note") return false
  if (!issuer) return false
  const country =
    (typeof issuer.country_code === "string" && issuer.country_code) ||
    (typeof issuer.country === "string" ? issuer.country : "")
  if (!isEuCountry(country)) return false
  return typeof issuer.vat_id !== "string" || issuer.vat_id.trim() === ""
}

/** The note for a card, or null when there is nothing to say. */
export function issuerVatIdNote(
  docType: string | null | undefined,
  issuer: IssuerVatFacts | null | undefined,
): string | null {
  return issuerLacksVatId(docType, issuer) ? ISSUER_VAT_ID_NOTE : null
}
