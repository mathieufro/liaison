// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL Express customs (S18, S27, A11): the export declaration of a customs-declarable shipment,
// in the invoice currency (D11, never converted), and the registration numbers of both parties.
// The org's numbers (VAT, EOR, the destination's SDT) go on the org's side of the shipment
// (the shipper, or the receiver of a return); the buyer's VAT on the other side when known.

import type { CreateRequest } from "../types"

export type DhlExportReasonType = "commercial_purpose_or_sale" | "return" | "gift"

export interface DhlLineItem {
  number: number
  description: string
  price: number
  quantity: { value: number; unitOfMeasurement: "PCS" }
  commodityCodes: Array<{ typeCode: "outbound"; value: string }>
  exportReasonType: DhlExportReasonType
  manufacturerCountry: string
  weight: { netValue: number; grossValue: number }
}

export interface DhlExportDeclaration {
  lineItems: DhlLineItem[]
  invoice?: { number: string; date: string }
  exportReasonType: DhlExportReasonType
}

export interface DhlRegistrationNumber {
  typeCode: "VAT" | "EOR" | "SDT"
  number: string
  issuerCountryCode: string
}

/** Our customs reason as DHL's export reason (DT-13: a repair travels as a return). */
export function exportReasonTypeOf(
  reason: CreateRequest["customs"]["reason"],
): DhlExportReasonType {
  switch (reason) {
    case "REPAIR":
    case "RETURN":
      return "return"
    case "GIFT":
      return "gift"
    default:
      return "commercial_purpose_or_sale"
  }
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

function clean(s: string | null | undefined): string {
  return (s ?? "").trim()
}

/** The declaration with its currency, or null when the route needs none (edge 14). */
export function exportDeclarationOf(
  req: Pick<CreateRequest, "customs">,
): (DhlExportDeclaration & { currency: string; total: number }) | null {
  if (!req.customs.attach || req.customs.articles.length === 0) return null
  const reason = exportReasonTypeOf(req.customs.reason)
  let currency: string | null = null
  let total = 0
  const lineItems = req.customs.articles.map((a, i): DhlLineItem => {
    const value = a.invoiceUnitValue ?? a.unitValue
    currency ??= value.currency
    total += value.value * a.quantity
    const weight = round3(a.unitWeight * a.quantity)
    return {
      number: i + 1,
      description: clean(a.description),
      price: round3(value.value),
      quantity: { value: a.quantity, unitOfMeasurement: "PCS" },
      commodityCodes: [{ typeCode: "outbound", value: clean(a.tariffNumber) }],
      exportReasonType: reason,
      manufacturerCountry: clean(a.originCountry).toUpperCase(),
      weight: { netValue: weight, grossValue: weight },
    }
  })
  const anchor = req.customs.anchor
  const number = clean(anchor?.number)
  const date = clean(anchor?.date).slice(0, 10)
  return {
    lineItems,
    ...(number !== "" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? { invoice: { number, date } } : {}),
    exportReasonType: reason,
    currency: currency ?? "EUR",
    total: round3(total),
  }
}

/** The country a registration number was issued by: its letter prefix when it has one. */
function issuerOf(num: string, fallback: string): string {
  const prefix = /^([A-Z]{2})/.exec(num.toUpperCase())?.[1]
  if (prefix === "EL") return "GR"
  // Northern Ireland's XI numbers are issued by the UK (the issuer is a country, ISO 3166).
  if (prefix === "XI") return "GB"
  return prefix ?? fallback.toUpperCase()
}

/** Registration numbers per side; empty when the route needs no declaration (A11). */
export function registrationNumbersOf(req: CreateRequest): {
  shipper: DhlRegistrationNumber[]
  receiver: DhlRegistrationNumber[]
} {
  const r = req.registration
  if (!req.customs.attach || !r) return { shipper: [], receiver: [] }
  const isReturn = req.is_return === true
  const org = isReturn ? req.to : req.from
  const counterparty = isReturn ? req.from : req.to
  const orgCountry = org.location.countryIsoCode
  const destination = req.to.location.countryIsoCode.toUpperCase()
  const ours: DhlRegistrationNumber[] = []
  const vat = clean(r.shipper_vat)
  if (vat) ours.push({ typeCode: "VAT", number: vat, issuerCountryCode: issuerOf(vat, orgCountry) })
  const eori = clean(r.shipper_eori)
  if (eori)
    ours.push({ typeCode: "EOR", number: eori, issuerCountryCode: issuerOf(eori, orgCountry) })
  const sdt = clean(r.sdt)
  if (sdt) ours.push({ typeCode: "SDT", number: sdt, issuerCountryCode: destination })
  const theirs: DhlRegistrationNumber[] = []
  const buyerVat = clean(r.receiver_vat)
  if (buyerVat) {
    theirs.push({
      typeCode: "VAT",
      number: buyerVat,
      // The number's own issuer (its prefix), the ship-to country only when it has none (B3 L3).
      issuerCountryCode: issuerOf(buyerVat, counterparty.location.countryIsoCode),
    })
  }
  return isReturn ? { shipper: theirs, receiver: ours } : { shipper: ours, receiver: theirs }
}

export const SHIPPER_EORI_MESSAGE =
  "DHL Express needs the shipper EORI for customs: set it in Shipping settings (shipper_eori)"

/** Whether a declarable request lacks the shipper EORI (A15). */
export function missingShipperEori(req: CreateRequest): boolean {
  return req.customs.attach && clean(req.registration?.shipper_eori) === ""
}
