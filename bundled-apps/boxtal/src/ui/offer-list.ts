// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The combined offer list as every picker draws it:
// the prep cell's popover and the draft's inline list. Pure: no DOM, no tool call, so the words,
// order and identity rules are tested without a renderer.
//
// An offer is identified by its KEY, the seller plus the code (`{backend ?? "boxtal", offer_code}`):
// two backends can quote the same code, and Ship must buy the offer the cell shows. A list whose
// offers all come from one seller (every Boxtal-only org) reads exactly as before: today's words,
// today's order, no seller chip, and no `backend` sent with the pick.

import { tr } from "./i18n"
import { formatMoneyMinor } from "./kit"

/** The fields every picker reads off an offer (the prep cache's `PrepOffer` has them all). */
export interface OfferLike {
  carrier: string
  service: string
  offer_code: string
  price_ht_minor: number
  currency: string
  delivery_date: string | null
  eta_business_days: number | null
  is_pickup_point: boolean
  /** The seller; absent on a single-backend list. */
  backend?: string
  seller_label?: string
}

/** A backend that gave the quote no offer, and why (prep_quote.backend_errors, quote result). */
export interface BackendErrorView {
  backend: string
  code: string
  message: string
}

export type OfferTag = "cheapest" | "fastest"

export interface OfferLine<T extends OfferLike = OfferLike> {
  key: string
  offer: T
  /** Carrier + service as the carrier wrote it: the option's tooltip. */
  title: string
  /** The service name as a person reads it (readableService), the option's visible name. */
  name: string
  /** The option's accessible name: the line's words (name, price, delivery, Home or Relay), plus
   *  the seller while the list spans sellers. */
  label: string
  /** "DHL Express direct" / "via Boxtal", only while the list spans more than one seller. */
  seller: string | null
  /** "tomorrow, 17 Dec", "Fri, 19 Dec", "in 3 days"; null when the carrier gave nothing. */
  eta: string | null
  tags: OfferTag[]
  price: string
}

const DEFAULT_BACKEND = "boxtal"

/** The seller of an offer: an offer without `backend` is Boxtal's. */
export function backendOfOffer(offer: Pick<OfferLike, "backend">): string {
  return offer.backend ?? DEFAULT_BACKEND
}

/** The offer's identity across sellers. */
export function offerKey(offer: Pick<OfferLike, "backend" | "offer_code">): string {
  return `${backendOfOffer(offer)}:${offer.offer_code}`
}

/** The person-facing name of a backend id. */
export function backendName(backend: string): string {
  if (backend === "dhl_express") return "DHL Express"
  if (backend === "boxtal") return "Boxtal"
  return backend
}

/** Whether the offers come from more than one seller (then every line names its seller). */
export function spansSellers(offers: ReadonlyArray<Pick<OfferLike, "backend">>): boolean {
  return new Set(offers.map(backendOfOffer)).size > 1
}

/** The seller label of an offer, in the reader's language. */
export function sellerLabel(offer: Pick<OfferLike, "backend" | "seller_label">): string {
  const backend = backendOfOffer(offer)
  if (backend === DEFAULT_BACKEND) return tr("via Boxtal")
  if (offer.seller_label === "DHL Express direct" || backend === "dhl_express") {
    return tr("DHL Express direct")
  }
  return offer.seller_label ?? backendName(backend)
}

/** The carrier name DHL Express direct quotes under (backends/dhl/rates.ts). */
const DHL_DIRECT_CARRIER = "DHL Express"

/** Tokens that stay upper case when a DHL product name is title-cased: regions and terms. */
const KEEP_UPPER = new Set(["EU", "UK", "US", "USA", "DDP", "DAP", "DDU", "B2B", "B2C", "TDI"])

/**
 * The service name a person reads. DHL Express names its products in capitals
 * ("EXPRESS WORLDWIDE EU"); those read title-cased ("Express Worldwide EU"), regions and terms
 * kept upper case. Every other name, Boxtal's included, stays as the carrier wrote it.
 */
export function readableService(offer: Pick<OfferLike, "carrier" | "service">): string {
  const service = offer.service
  if (offer.carrier !== DHL_DIRECT_CARRIER || !/[A-Z]/.test(service) || /[a-z]/.test(service)) {
    return service
  }
  return service
    .split(/(\s+)/)
    .map((word) =>
      KEEP_UPPER.has(word) || !/^[A-Z]/.test(word) ? word : word[0] + word.slice(1).toLowerCase(),
    )
    .join("")
}

/** Today's words for one offer: carrier + service, price HT, ETA, and a relay/home tag, e.g.
 *  "UPS Express: 18.00 EUR, 1d, Home". No dash punctuation. */
export function formatOfferOption(
  offer: Pick<
    OfferLike,
    "carrier" | "service" | "price_ht_minor" | "currency" | "eta_business_days" | "is_pickup_point"
  >,
): string {
  const service = readableService(offer)
  const head = service ? `${offer.carrier} ${service}` : offer.carrier
  const tail: string[] = [formatMoneyMinor(offer.price_ht_minor, offer.currency)]
  if (offer.eta_business_days != null) tail.push(`${offer.eta_business_days}d`)
  tail.push(offer.is_pickup_point ? "Relay" : "Home")
  return `${head}: ${tail.join(", ")}`
}

/**
 * An option's accessible name: the words its line shows, so a screen reader hears the promise the
 * eye reads. Carrier + service, price HT, the delivery estimate as the line words it ("Fri, 18
 * Dec", "in 2 days"), Home or Relay, in the reader's language.
 */
function offerAccessibleName(offer: OfferLike, eta: string | null): string {
  const service = readableService(offer)
  const head = service ? `${offer.carrier} ${service}` : offer.carrier
  const tail: string[] = [formatMoneyMinor(offer.price_ht_minor, offer.currency)]
  if (eta) tail.push(eta)
  tail.push(offer.is_pickup_point ? tr("Relay") : tr("Home"))
  return `${head}: ${tail.join(", ")}`
}

/** A calendar date ("2026-12-17") read as a LOCAL day, so it never shifts by the zone offset. */
function localDay(value: string): Date | null {
  const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (plain) {
    return new Date(Number(plain[1]), Number(plain[2]) - 1, Number(plain[3]))
  }
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return null
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

function dayDiff(from: Date, to: Date): number {
  return Math.round((startOfDay(to).getTime() - startOfDay(from).getTime()) / 86_400_000)
}

/**
 * The delivery estimate in words, relative and absolute: "today, 16 Dec", "tomorrow, 17 Dec",
 * "Fri, 19 Dec"; from the transit days alone "in 3 days". Null when the carrier gave neither, or
 * the date is unreadable or in the past (never "Invalid Date", never a negative transit).
 */
export function deliveryEstimate(
  offer: Pick<OfferLike, "delivery_date" | "eta_business_days">,
  now: Date,
  locale: string,
): string | null {
  const day = offer.delivery_date ? localDay(offer.delivery_date) : null
  if (day) {
    const diff = dayDiff(now, day)
    if (diff >= 0) {
      const date = day.toLocaleDateString(locale, { day: "numeric", month: "short" })
      if (diff === 0) return tr("today, {{date}}", { date })
      if (diff === 1) return tr("tomorrow, {{date}}", { date })
      const weekday = day.toLocaleDateString(locale, { weekday: "short" })
      return `${weekday}, ${date}`
    }
  }
  const days = offer.eta_business_days
  if (days == null || !Number.isFinite(days) || days < 0) return null
  if (days === 0) return tr("today")
  if (days === 1) return tr("in 1 day")
  return tr("in {{count}} days", { count: days })
}

/** How fast an offer is, for the "Fastest" tag: the delivery day, else the transit days. */
function speedOf(offer: OfferLike, now: Date): number | null {
  const day = offer.delivery_date ? localDay(offer.delivery_date) : null
  if (day) return dayDiff(now, day)
  return offer.eta_business_days ?? null
}

/**
 * The lines of one picker, in the offers' order (the server ranks them: cheapest first across
 * sellers). "Cheapest" tags the first cheapest offer and "Fastest" the first fastest one, both
 * only when there is a choice to make (more than one offer, and for Fastest a strictly faster
 * offer than another one).
 */
export function buildOfferLines<T extends OfferLike>(
  offers: readonly T[],
  now: Date,
  locale: string,
): OfferLine<T>[] {
  const multi = spansSellers(offers)
  const choice = offers.length > 1
  let cheapestAt = -1
  offers.forEach((o, i) => {
    const best = cheapestAt === -1 ? null : offers[cheapestAt]
    if (!best || o.price_ht_minor < best.price_ht_minor) cheapestAt = i
  })
  const speeds = offers.map((o) => speedOf(o, now))
  let fastestAt = -1
  speeds.forEach((s, i) => {
    if (s == null) return
    const best = fastestAt === -1 ? null : speeds[fastestAt]
    if (best == null || s < best) fastestAt = i
  })
  const fastest = fastestAt === -1 ? null : speeds[fastestAt]
  const fasterThanSome = fastest != null && speeds.some((s) => s != null && s > fastest)
  return offers.map((offer, i) => {
    const seller = multi ? sellerLabel(offer) : null
    const eta = deliveryEstimate(offer, now, locale)
    const words = offerAccessibleName(offer, eta)
    const tags: OfferTag[] = []
    if (choice && i === cheapestAt) tags.push("cheapest")
    if (choice && fasterThanSome && i === fastestAt) tags.push("fastest")
    return {
      key: offerKey(offer),
      offer,
      title: offer.service ? `${offer.carrier} ${offer.service}` : offer.carrier,
      name: readableService(offer) || offer.carrier,
      label: seller ? `${words}, ${seller}` : words,
      seller,
      eta,
      tags,
      price: formatMoneyMinor(offer.price_ht_minor, offer.currency),
    }
  })
}

/**
 * The short seller tag the collapsed trigger shows after the mark: only when another offer of
 * the same carrier and service is sold by a different seller, else null.
 */
export function triggerSellerTag(
  chosen: Pick<OfferLike, "carrier" | "service" | "backend">,
  offers: ReadonlyArray<Pick<OfferLike, "carrier" | "service" | "backend">>,
): string | null {
  const seller = backendOfOffer(chosen)
  const twin = offers.some(
    (o) =>
      backendOfOffer(o) !== seller &&
      o.carrier.toLowerCase() === chosen.carrier.toLowerCase() &&
      o.service.toLowerCase() === chosen.service.toLowerCase(),
  )
  if (!twin) return null
  return seller === DEFAULT_BACKEND ? tr("via Boxtal") : tr("direct")
}

/** Which address field a refusal names, when its message says so. */
function refusedField(message: string): string | null {
  if (/postal|post code|postcode|zip/i.test(message)) return tr("postal code")
  if (/city/i.test(message)) return tr("city")
  if (/country/i.test(message)) return tr("country")
  if (/street|address ?line/i.test(message)) return tr("street")
  return null
}

/**
 * One disclosure line per backend that gave no offer, in plain words, mapped by code:
 * "DHL Express: daily API quota reached", "DHL Express: refused the address (postal code)",
 * "Boxtal: no answer". The raw message stays out of the line (it goes on the line's title).
 */
export function disclosureLine(error: BackendErrorView): string {
  const name = backendName(error.backend)
  switch (error.code) {
    case "carrier_quota":
      return tr("{{name}}: daily API quota reached", { name })
    case "address_refused": {
      const field = refusedField(error.message)
      return field
        ? tr("{{name}}: refused the address ({{field}})", { name, field })
        : tr("{{name}}: refused the address", { name })
    }
    case "carrier_unavailable":
    case "backend_unavailable":
    case "timeout":
      return tr("{{name}}: no answer", { name })
    case "carrier_auth":
      return tr("{{name}}: refused the connection's credentials", { name })
    case "carrier_account_invalid":
      return tr("{{name}}: refused the account number", { name })
    case "carrier_no_account_price":
      return tr("{{name}}: no price on your account for this shipment", { name })
    case "no_offers":
      return tr("{{name}}: no offer for this shipment", { name })
    default:
      return tr("{{name}}: could not price this shipment", { name })
  }
}

/** A seller whose offer cannot be bought now (prep_list `unready_backends`). */
export interface UnreadyBackend {
  backend: string
  reason: "not_connected" | "turned_off"
}

/** Why Ship is off for an offer whose seller cannot buy now, else null. */
export function unreadySellerReason(
  offer: Pick<OfferLike, "backend"> | null,
  unready: readonly UnreadyBackend[] | undefined,
): string | null {
  if (!offer || !unready || unready.length === 0) return null
  const backend = backendOfOffer(offer)
  const hit = unready.find((u) => u.backend === backend)
  if (!hit) return null
  const name = backendName(backend)
  return hit.reason === "turned_off"
    ? tr("{{name}} is turned off for quotes: pick another offer", { name })
    : tr("{{name}} is not connected: pick another offer", { name })
}
