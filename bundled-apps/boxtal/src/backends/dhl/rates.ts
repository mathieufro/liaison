// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL Express rates (`POST /rates`, MyDHL 3.3.1) as neutral offers. One offer per product DHL
// prices for the shipper account (`BILLC`); `price_ht` is that total minus the tax DHL itemises
// (`STTXA`), so a DHL offer ranks pre-tax beside the others (A10). A product without an account
// price is skipped and logged; when every product was skipped the answer is a refusal naming
// them, never an empty list that looks like "no carrier serves this route".

import type { CarrierLogger, NeutralOffer, QuoteParty, QuoteRequest } from "../types"
import type { DhlClient } from "./client"
import { DhlFieldError, DhlNoAccountPriceError } from "./local-errors"
import { plannedShippingDateAndTime } from "./time"

export const DHL_SELLER_LABEL = "DHL Express direct"

export interface DhlRatesAddress {
  postalCode: string
  cityName: string
  countryCode: string
  provinceCode?: string
}

export interface DhlRatesBody {
  customerDetails: { shipperDetails: DhlRatesAddress; receiverDetails: DhlRatesAddress }
  accounts: Array<{ typeCode: "shipper"; number: string }>
  plannedShippingDateAndTime: string
  unitOfMeasurement: "metric"
  isCustomsDeclarable: boolean
  monetaryAmount?: Array<{ typeCode: "declaredValue"; value: number; currency: string }>
  nextBusinessDay: true
  getAdditionalInformation: Array<{ typeCode: "allValueAddedServices"; isRequested: true }>
  packages: Array<{
    weight: number
    dimensions: { length: number; width: number; height: number }
  }>
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

function dim(n: number): number {
  return Math.max(1, round3(n))
}

function ratesAddress(party: QuoteParty): DhlRatesAddress {
  return {
    postalCode: party.postalCode,
    cityName: party.city,
    countryCode: party.country.toUpperCase(),
    ...(party.state ? { provinceCode: party.state } : {}),
  }
}

/** The rates body for a routed quote request (from/to/parcels already resolved). */
export function ratesBody(
  req: QuoteRequest,
  opts: { accountNumber: string; nowMs: number },
): DhlRatesBody {
  const from = req.from
  const to = req.to
  if (!from || !to)
    throw new DhlFieldError("route", "DHL Express: the quote needs a sender and a recipient")
  const planned = plannedShippingDateAndTime(opts.nowMs, from.country, {
    isReturn: req.is_return === true,
  })
  if (planned === null) {
    throw new DhlFieldError(
      "shipper.countryCode",
      `DHL Express: no planned shipping time can be computed for the sender country ${from.country || "(none)"}`,
    )
  }
  const parcels = req.parcels ?? []
  if (parcels.length === 0)
    throw new DhlFieldError("packages", "DHL Express: the quote needs at least one parcel")
  const declared = req.declared_invoice
  return {
    customerDetails: { shipperDetails: ratesAddress(from), receiverDetails: ratesAddress(to) },
    accounts: [{ typeCode: "shipper", number: opts.accountNumber }],
    plannedShippingDateAndTime: planned,
    unitOfMeasurement: "metric",
    isCustomsDeclarable: req.customs_declarable ?? false,
    ...(declared && declared.value > 0
      ? {
          monetaryAmount: [
            {
              typeCode: "declaredValue",
              value: round3(declared.value),
              currency: declared.currency,
            },
          ],
        }
      : {}),
    nextBusinessDay: true,
    getAdditionalInformation: [{ typeCode: "allValueAddedServices", isRequested: true }],
    packages: parcels.map((p) => ({
      weight: Math.max(0.001, round3(p.weight)),
      dimensions: { length: dim(p.length), width: dim(p.width), height: dim(p.height) },
    })),
  }
}

// — answer readers (tolerant of missing keys) —

function rec(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? { ...v } : null
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null
}

function billc(list: unknown): Record<string, unknown> | null {
  for (const e of arr(list)) {
    const r = rec(e)
    if (r && r.currencyType === "BILLC") return r
  }
  return null
}

function datePart(v: unknown): string | null {
  const s = str(v)
  return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null
}

function timePart(v: unknown): string | null {
  const s = str(v)
  const m = s ? /T(\d{2}:\d{2})/.exec(s) : null
  return m?.[1] ?? null
}

function vasOf(product: Record<string, unknown>): string[] {
  const detailed = arr(product.detailedPriceBreakdown)
  const entries = billc(detailed) ? [billc(detailed)] : detailed.map(rec)
  const codes = new Set<string>()
  for (const entry of entries) {
    for (const b of arr(entry?.breakdown)) {
      const code = str(rec(b)?.serviceCode)
      if (code) codes.add(code)
    }
  }
  return [...codes]
}

/** One neutral offer from one DHL product, or null when DHL gave no account (`BILLC`) price. */
function offerOf(product: Record<string, unknown>): NeutralOffer | null {
  const total = billc(product.totalPrice)
  const ttc = num(total?.price)
  const currency = str(total?.priceCurrency)
  if (ttc === null || currency === null) return null
  let tax = 0
  for (const item of arr(billc(product.totalPriceBreakdown)?.priceBreakdown)) {
    const r = rec(item)
    if (r?.typeCode === "STTXA") tax += num(r.price) ?? 0
  }
  const code = str(product.productCode) ?? ""
  const name = str(product.productName) ?? code
  const pickup = rec(product.pickupCapabilities)
  const delivery = rec(product.deliveryCapabilities)
  return {
    offer_code: code,
    local_offer_code: str(product.localProductCode),
    carrier: "DHL Express",
    carrier_code: "DHL",
    service: name,
    service_code: code,
    price_ttc: ttc,
    price_ht: Math.round((ttc - tax) * 100) / 100,
    currency,
    collection_date: datePart(pickup?.localCutoffDateAndTime),
    pickup_cutoff: timePart(pickup?.localCutoffDateAndTime),
    delivery_date: datePart(delivery?.estimatedDeliveryDateAndTime),
    transit_days: num(delivery?.totalTransitDays),
    insurance_ht: null,
    needs_relay_point: false,
    collection_type: "COMPANY",
    pickup_at_sender: true,
    // DHL collects at the sender either way (a pickup booked per day, or the regular one).
    pickup_mode: "pickup",
    vas_available: vasOf(product),
    backend: "dhl_express",
    seller_label: DHL_SELLER_LABEL,
  }
}

/**
 * The offers of a rates answer. `products: []` (no product on the lane) is `[]`; products that
 * all lack an account price throw `DhlNoAccountPriceError`.
 */
export function offersFromRates(json: unknown, logger?: CarrierLogger): NeutralOffer[] {
  const products = arr(rec(json)?.products)
  const offers: NeutralOffer[] = []
  const skipped: string[] = []
  for (const p of products) {
    const product = rec(p)
    if (!product) continue
    const offer = offerOf(product)
    if (offer) offers.push(offer)
    else skipped.push(str(product.productName) ?? str(product.productCode) ?? "?")
  }
  if (skipped.length > 0) {
    logger?.warn?.("dhl rates: products without an account price skipped", { products: skipped })
  }
  if (offers.length === 0 && skipped.length > 0) throw new DhlNoAccountPriceError(skipped)
  return offers
}

/** Price a routed request. */
export async function dhlRates(
  client: DhlClient,
  req: QuoteRequest,
  opts: { accountNumber: string; nowMs: number; logger?: CarrierLogger },
): Promise<NeutralOffer[]> {
  const body = ratesBody(req, opts)
  const res = await client.request({ method: "POST", path: "/rates", body })
  return offersFromRates(res.json, opts.logger)
}
