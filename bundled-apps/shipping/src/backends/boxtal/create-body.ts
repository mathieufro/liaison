// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Neutral create request -> Boxtal v3 create draft. The same mapping the create path used
// before the seam (shipment.ts `buildCreateDraft`): the declared value is split evenly across
// the parcels (Boxtal rejects a 0-value international parcel), the customs block is attached
// only when the route needs it, and the content category is Boxtal's `content:v1:<code>`.
// Key order matters: the request body is compared byte for byte with the pre-seam one.

import type { BoxtalCreateDraft } from "../../lib/boxtal-v3-client"
import type { CreateRequest } from "../types"

export function buildBoxtalCreateDraft(req: CreateRequest): BoxtalCreateDraft {
  const { currency, total } = req.declared
  const perParcel = req.parcels.length > 0 ? total / req.parcels.length : total
  return {
    shippingOfferCode: req.offer_code,
    fromAddress: req.from,
    toAddress: req.to,
    packages: req.parcels.map((p) => ({
      weight: p.weight,
      length: p.length,
      width: p.width,
      height: p.height,
      value: { value: perParcel, currency },
    })),
    content: req.content_code
      ? { id: `content:v1:${req.content_code}`, description: "" }
      : undefined,
    customsDeclaration: req.customs.attach
      ? {
          reason: req.customs.reason,
          articles: req.customs.articles.map((a) => ({
            description: a.description,
            quantity: a.quantity,
            unitWeight: a.unitWeight,
            unitValue: a.unitValue,
            originCountry: a.originCountry,
            tariffNumber: a.tariffNumber,
          })),
        }
      : undefined,
    insured: false,
    labelType: req.label_format,
    externalId: req.external_id,
    ...(req.collection_date ? { expectedTakingOverDate: req.collection_date } : {}),
  }
}
