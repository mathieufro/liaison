// SPDX-License-Identifier: FSL-1.1-ALv2
//
// What a bought row's carrier reads where an operator sees it (the worklist queues, the purchase
// approval card). A DHL Express row stores DHL's one-letter product code ("P") as its offer code,
// which tells nobody anything: it reads as the product instead. A Boxtal row keeps its offer code,
// so Boxtal results stay byte-identical.

/** DHL Express product codes as DHL names them (MyDHL API "productCode"). */
export const DHL_SERVICES: Record<string, string> = {
  P: "Express Worldwide",
  D: "Express Worldwide",
  U: "Express Worldwide",
  N: "Express Domestic",
  K: "Express 9:00",
  E: "Express 9:00",
  T: "Express 12:00",
  Y: "Express 12:00",
  H: "Economy Select",
  W: "Economy Select",
  "1": "Domestic Express 12:00",
}

/** The DHL product a code names, or null for a code this table does not know. */
export function dhlServiceName(code: string | null | undefined): string | null {
  return code ? (DHL_SERVICES[code] ?? null) : null
}

/** "DHL Express Worldwide" for a DHL Express product code, "DHL Express" for an unknown one. */
export function dhlCarrierLabel(code: string | null | undefined): string {
  const service = dhlServiceName(code)
  return service ? `DHL ${service}` : "DHL Express"
}

/** A shipment row's carrier as an operator reads it: the DHL product, else the offer code. */
export function carrierLabelOf(row: {
  carrier_backend?: unknown
  offer_code?: unknown
}): string | null {
  const code = typeof row.offer_code === "string" ? row.offer_code : null
  if (row.carrier_backend === "dhl_express") return dhlCarrierLabel(code)
  return code
}
