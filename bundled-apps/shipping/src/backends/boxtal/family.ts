// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The carrier family ("fedex", "ups", ...) of a Boxtal offer: its operator code is the prefix
// of the offer code ("FEDX-InternationalEconomy"), its label the carrier name. A leaf module
// over the brand table only.

import { carrierBrandOf } from "../../carriers"

/** The carrier family of a Boxtal offer code, falling back to the carrier label. */
export function boxtalCarrierFamilyOf(
  offerCode: string | null | undefined,
  carrierLabel?: string | null,
): string | null {
  const code = (offerCode ?? "").trim()
  if (!code && !carrierLabel) return null
  return carrierBrandOf({ carrier_code: code.split("-")[0] ?? "", carrier: carrierLabel ?? "" })
}
