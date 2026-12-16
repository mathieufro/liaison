// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL create preflight: every field limit DHL would refuse (spec "Field limits"), checked
// before anything is reserved or sent, each refusal naming the party and the field. Also the
// declared value 0 (edge 16), a customs line without HS code or origin (edge 15), a sender
// country without a time-zone rule (no planned shipping time), and more parcels than one DHL
// answer can carry under the host's 1 MB response cap (A32). A return from outside the sender
// country needs Import Express on the account (S24, A34: read from the DHL settings).

import type {
  CarrierAddress,
  CarrierCtx,
  CreateRequest,
  NeutralCarrierError,
  Result,
} from "../types"
import { addressLinesOf, companyNameOf, DHL_ADDRESS_LINE_MAX, fullNameOf } from "./address"
import { missingShipperEori, SHIPPER_EORI_MESSAGE } from "./customs"
import { readDhlImportExpressEnabled } from "./settings"
import { hasTimeZoneRule } from "./time"

/**
 * The most parcels Liaison buys in one DHL shipment. DHL returns every label in the create
 * answer and the host caps an answer at 1 MB: floor((900 000 - 150 000 waybill allowance) /
 * 150 000 per label) = 5. Provisional: re-derived from measured bytes per piece in the live run.
 */
export const DHL_MAX_PIECES_PER_CREATE = 5

/** Countries whose addresses need a province or state code at DHL. */
const PROVINCE_COUNTRIES = new Set(["US", "CA", "AU", "BR", "MX", "IN", "AR", "CN", "JP"])

const CONTENT_DESCRIPTION_MAX = 70
const REFERENCE_MAX = 35

/** The shipment's content description (`content.description`, <= 70, no leading space). */
export function contentDescriptionOf(req: CreateRequest): string {
  const names = [
    ...new Set(req.customs.articles.map((a) => a.description.replace(/\s+/g, " ").trim())),
  ].filter((n) => n !== "")
  const joined = names.length > 0 ? names.join(", ") : "Goods"
  if (joined.length <= CONTENT_DESCRIPTION_MAX) return joined
  const cut = joined.slice(0, CONTENT_DESCRIPTION_MAX)
  const space = cut.lastIndexOf(" ")
  return (space > 20 ? cut.slice(0, space) : cut).replace(/[,\s]+$/, "")
}

type Refusal = {
  field: string
  message: string
  code?: "dhl_field_invalid" | "dhl_too_many_pieces"
}

function refuse(r: Refusal): Result<void, NeutralCarrierError> {
  return {
    ok: false,
    error: {
      kind: "validation",
      code: r.code ?? "dhl_field_invalid",
      message: r.message.startsWith("DHL Express: ") ? r.message : `DHL Express: ${r.message}`,
    },
  }
}

function partyRefusal(party: "shipper" | "receiver", addr: CarrierAddress): Refusal | null {
  const loc = addr.location
  const at = (field: string, message: string): Refusal => ({
    field: `${party}.${field}`,
    message: `the ${party} ${field} ${message}`,
  })
  const lines = addressLinesOf(addr)
  if (lines.length === 0) return at("addressLine1", "is required")
  if (lines.length > 3) {
    return at(
      "address",
      `needs more than 3 lines of ${DHL_ADDRESS_LINE_MAX} characters; shorten it`,
    )
  }
  for (const [i, line] of lines.entries()) {
    if (line.length > DHL_ADDRESS_LINE_MAX) {
      return at(`addressLine${i + 1}`, `is longer than ${DHL_ADDRESS_LINE_MAX} characters`)
    }
  }
  const city = loc.city.trim()
  if (city === "") return at("cityName", "is required")
  if (city.length > 45) return at("cityName", "is longer than 45 characters")
  if (loc.postalCode.trim().length > 12) return at("postalCode", "is longer than 12 characters")
  const country = loc.countryIsoCode.trim().toUpperCase()
  const state = (loc.state ?? "").trim()
  if (PROVINCE_COUNTRIES.has(country) && state === "") {
    return at("provinceCode", `is required for ${country} addresses`)
  }
  if (state.length > 35) return at("provinceCode", "is longer than 35 characters")
  const phone = addr.contact.phone.trim()
  if (phone === "") return at("phone", "is required")
  if (phone.length > 70) return at("phone", "is longer than 70 characters")
  if (addr.contact.email.trim().length > 70) return at("email", "is longer than 70 characters")
  const fullName = fullNameOf(addr)
  if (fullName === "") return at("fullName", "is required")
  if (fullName.length > 255) return at("fullName", "is longer than 255 characters")
  const company = companyNameOf(addr)
  if (company.length > 100) return at("companyName", "is longer than 100 characters")
  return null
}

function requestRefusal(req: CreateRequest): Refusal | null {
  if (req.parcels.length > DHL_MAX_PIECES_PER_CREATE) {
    return {
      field: "packages",
      code: "dhl_too_many_pieces",
      message: `Liaison buys at most ${DHL_MAX_PIECES_PER_CREATE} parcels per DHL shipment (DHL returns every label in one answer, capped at 1 MB); split it into several shipments`,
    }
  }
  const senderCountry = req.from.location.countryIsoCode
  // A return from a country without a rule plans a fallback time (time.ts); an outbound is refused.
  if (!req.is_return && !hasTimeZoneRule(senderCountry)) {
    return {
      field: "shipper.countryCode",
      message: `no planned shipping time can be computed for the sender country ${senderCountry || "(none)"} yet`,
    }
  }
  const party = partyRefusal("shipper", req.from) ?? partyRefusal("receiver", req.to)
  if (party) return party
  for (const [i, p] of req.parcels.entries()) {
    if (!(p.weight > 0))
      return { field: `packages[${i}].weight`, message: `parcel ${i + 1} has no weight` }
  }
  if (!(req.declared.total > 0)) {
    return {
      field: "content.declaredValue",
      message: "the declared value is 0; DHL needs the goods value",
    }
  }
  const description = contentDescriptionOf(req)
  if (description.length > CONTENT_DESCRIPTION_MAX || /^\s/.test(description)) {
    return { field: "content.description", message: "the content description is invalid" }
  }
  if (req.customs.attach) {
    for (const a of req.customs.articles) {
      const item = a.description.trim() || "an item"
      const hs = (a.tariffNumber ?? "").trim()
      if (hs === "")
        return { field: "lineItems.commodityCodes", message: `"${item}" has no HS code` }
      if (a.originCountry.trim() === "") {
        return {
          field: "lineItems.manufacturerCountry",
          message: `"${item}" has no country of origin`,
        }
      }
      if (hs.length > 18)
        return {
          field: "lineItems.commodityCodes",
          message: `"${item}" HS code is longer than 18 characters`,
        }
      if (a.description.length > 512) {
        return {
          field: "lineItems.description",
          message: `"${item.slice(0, 40)}" description is longer than 512 characters`,
        }
      }
      if (!(a.unitWeight > 0))
        return { field: "lineItems.weight", message: `"${item}" has no weight` }
    }
    const invoiceNumber = req.customs.anchor?.number ?? ""
    if (invoiceNumber.length > REFERENCE_MAX) {
      return { field: "invoice.number", message: "the invoice number is longer than 35 characters" }
    }
  }
  if ((req.carrier_reference ?? "").length > REFERENCE_MAX) {
    return {
      field: "customerReferences",
      message: "the shipment reference is longer than 35 characters",
    }
  }
  const registration = req.registration
  if (registration) {
    for (const [name, value] of Object.entries(registration)) {
      if ((value ?? "").length > REFERENCE_MAX) {
        return {
          field: `registrationNumbers.${name}`,
          message: `the ${name} number is longer than 35 characters`,
        }
      }
    }
  }
  return null
}

/** The DHL preflight of a create request: ok, or the first refusal naming its field. */
export function dhlPreflight(req: CreateRequest): Result<void, NeutralCarrierError> {
  const refusal = requestRefusal(req)
  if (refusal) return refuse(refusal)
  // A15: only a customs-declarable create needs the EORI; the refusal names the setting.
  if (missingShipperEori(req)) {
    return {
      ok: false,
      error: { kind: "validation", code: "shipper_eori_required", message: SHIPPER_EORI_MESSAGE },
    }
  }
  return { ok: true, value: undefined }
}

/**
 * The refusal of a return that starts outside our country (the org receives it, so `to` is the
 * sender settings address) while the account has no Import Express (S24). Null otherwise.
 */
export async function importExpressRefusal(
  ctx: CarrierCtx,
  req: CreateRequest,
): Promise<NeutralCarrierError | null> {
  if (req.is_return !== true) return null
  const origin = req.from.location.countryIsoCode.toUpperCase()
  const ours = req.to.location.countryIsoCode.toUpperCase()
  if (origin === ours) return null
  if (await readDhlImportExpressEnabled(ctx)) return null
  return {
    kind: "validation",
    code: "dhl_return_needs_import_express",
    message: `DHL Express: this return starts outside ${ours}; it needs Import Express on your DHL account (ask DHL, then enable it in Shipping settings)`,
  }
}

/** The backend preflight: the setting-driven return check, then the request checks. */
export async function dhlCreatePreflight(
  ctx: CarrierCtx,
  req: CreateRequest,
): Promise<Result<void, NeutralCarrierError>> {
  const refusal = await importExpressRefusal(ctx, req)
  if (refusal) return { ok: false, error: refusal }
  return dhlPreflight(req)
}
