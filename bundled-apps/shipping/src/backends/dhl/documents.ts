// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL Express Get Image (`GET /shipments/{AWB}/get-image`, MyDHL 3.3.1): the waybill copy a
// customs-declarable create asked for but did not return. Never called inside a create (A31)
// and never for the label: the label stored at create is the only label source (A8).

import type { CarrierLogger, CreatedDocument } from "../types"
import type { DhlClient } from "./client"

function rec(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? { ...v } : null
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null
}

/** Fetch the requested documents of one shipment (only the waybill exists in this set). */
export async function dhlFetchDocuments(
  client: DhlClient,
  awb: string,
  kinds: Array<"waybill">,
  opts: { accountNumber: string; pickupYearAndMonth: string; logger?: CarrierLogger },
): Promise<CreatedDocument[]> {
  const out: CreatedDocument[] = []
  for (const kind of kinds) {
    const res = await client.request({
      method: "GET",
      path: `/shipments/${encodeURIComponent(awb)}/get-image`,
      query: {
        shipperAccountNumber: opts.accountNumber,
        typeCode: kind,
        pickupYearAndMonth: opts.pickupYearAndMonth,
        encodingFormat: "pdf",
      },
    })
    const docs = rec(res.json)?.documents
    for (const entry of Array.isArray(docs) ? docs : []) {
      const d = rec(entry)
      const content = str(d?.content)
      if (!d || content === null) continue
      out.push({
        kind,
        bytesBase64: content,
        filename: `dhl-${kind}-${awb}-${out.length + 1}.pdf`,
        mimeType: "application/pdf",
      })
    }
  }
  return out
}
