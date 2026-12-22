// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Neutral readers over stored rows and offers. Rows and offers written before the carrier seam
// carry no backend: they are Boxtal's, and their upstream order id is `boxtal_order_id`.

function nonEmpty(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null
}

/** The backend id a shipment row belongs to; absent = boxtal. */
export function backendIdOfRow(row: { carrier_backend?: unknown }): string {
  return nonEmpty(row.carrier_backend) ?? "boxtal"
}

/** The upstream order id of a shipment row: the neutral column first, then Boxtal's. */
export function carrierOrderIdOf(row: {
  carrier_order_id?: unknown
  boxtal_order_id?: unknown
}): string | null {
  return nonEmpty(row.carrier_order_id) ?? nonEmpty(row.boxtal_order_id)
}

/** The backend id that priced an offer; absent = boxtal. */
export function backendIdOfOffer(offer: { offer_code: string; backend?: unknown }): string {
  return nonEmpty(offer.backend) ?? "boxtal"
}

/**
 * The reference a carrier stores with a shipment, unique per reservation (A33): the order's
 * external id cut to 22 characters, " #", and the first 11 hex characters of the reservation
 * row id (<= 35). The same pure function rebuilds it from a row for the orphan settle.
 */
export function carrierReferenceOf(externalId: string | null | undefined, rowId: string): string {
  const base = (externalId ?? "").replace(/\s+/g, " ").trim().slice(0, 22).trim()
  const token = rowId
    .toLowerCase()
    .replace(/[^0-9a-f]/g, "")
    .slice(0, 11)
  return base ? `${base} #${token}` : `#${token}`
}
