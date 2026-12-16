// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL Paperless Trade (S18, D3, DT-5, DT-6): on a customs-declarable lane whose rated product
// lists `WY`, the create carries VAS `WY` and our invoicing document as `documentImages`
// (`INV` for a sale invoice, `PNV` for a proforma). Never `bypassPLTError` (a silent downgrade):
// a lone WY-lane refusal is retried once without WY by the create. The PDF is read only when
// every other condition holds, and WY is dropped when the body would pass the host's request
// cap (1 MB; DHL's own 5 MB cap never binds).

import type { CarrierLogger, CreateRequest } from "../types"
import type { DhlCreateBody } from "./create"

/** The largest create body Liaison sends with a document image (the host caps a request at 1 MB). */
export const PLT_BODY_MAX_BYTES = 950_000
/** The least time a create POST may be granted to start (the app's own floor, A31). */
export const DHL_MIN_CREATE_MS = 15_000

/**
 * The UTF-8 size of a string, counted by code point: the app sandbox has no TextEncoder and no
 * typed arrays (the host deletes them), so the byte count is computed by hand.
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4
  }
  return bytes
}

function bytesOf(body: DhlCreateBody): number {
  return utf8ByteLength(JSON.stringify(body))
}

/** Whether the request may ask for Paperless Trade at all (no read). */
export function pltEligible(req: CreateRequest): boolean {
  return (
    req.customs.attach &&
    req.customs.anchor !== undefined &&
    (req.offer?.vas_available ?? []).includes("WY")
  )
}

/** The body with WY and our document, when the lane, the PDF and the size allow it. */
export async function withPaperlessTrade(
  req: CreateRequest,
  body: DhlCreateBody,
  logger?: CarrierLogger,
): Promise<{ body: DhlCreateBody; requested: boolean }> {
  const anchor = req.customs.anchor
  if (!anchor || !pltEligible(req)) return { body, requested: false }
  let content: string | null = null
  try {
    content = await anchor.pdfBase64()
  } catch {
    content = null
  }
  if (!content) {
    logger?.info?.("dhl paperless trade skipped", { reason: "invoice_pdf_unavailable" })
    return { body, requested: false }
  }
  const withPlt: DhlCreateBody = {
    ...body,
    valueAddedServices: [...(body.valueAddedServices ?? []), { serviceCode: "WY" }],
    documentImages: [
      { typeCode: anchor.kind === "proforma" ? "PNV" : "INV", imageFormat: "PDF", content },
    ],
  }
  if (bytesOf(withPlt) > PLT_BODY_MAX_BYTES) {
    logger?.info?.("dhl paperless trade skipped", { reason: "body_over_request_cap" })
    return { body, requested: false }
  }
  return { body: withPlt, requested: true }
}

/** The same body without Paperless Trade (the retry after a WY-lane refusal). */
export function withoutPaperlessTrade(body: DhlCreateBody): DhlCreateBody {
  const { documentImages: _images, valueAddedServices, ...rest } = body
  const vas = (valueAddedServices ?? []).filter((v) => v.serviceCode !== "WY")
  return vas.length > 0 ? { ...rest, valueAddedServices: vas } : rest
}
