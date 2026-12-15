// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Boxtal reference parsing. A leaf module: imports nothing, so neutral modules can import it
// without pulling the backend in.

/**
 * Boxtal's OPERATOR-VISIBLE shipment reference, read out of a label document URL.
 *
 * Their label files are named `<REFERENCE>_bordereau_<n>.pdf` (e.g.
 * `2609141542FEDX1CS3FR_bordereau_1.pdf`), and that reference is exactly the code their own
 * shipment list shows — the one an operator reads off the Boxtal screen and expects to find on
 * ours. It is NOT the order payload's `shipmentId`, which is an internal numeric id (24315896)
 * that appears nowhere in their UI, and NOT the carrier tracking number.
 *
 * Returns null for any URL that does not match, so a Boxtal naming change degrades to "no
 * reference shown" rather than to a fabricated one.
 */
export function shipmentRefFromLabelUrl(url: string | null | undefined): string | null {
  if (!url) return null
  const m = /\/shipping-label\/([A-Za-z0-9-]+)_/.exec(url)
  return m?.[1] ?? null
}
