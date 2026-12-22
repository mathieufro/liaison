// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL Express tracking (`GET /tracking`, `exp-api-shipments-tracking-multi`, MyDHL 3.3.1) as
// neutral tracking reads. Several AWBs share one call (repeated `shipmentTrackingNumber`), the
// answer is matched back per AWB in the caller's order; an AWB DHL does not return reads as no
// status. Event codes map to the nine neutral statuses (C2); an unknown code changes nothing and
// is logged, never read as an exception. The table is provisional (OPEN-8) until the reference
// data (`trackingEventCode`) is read with real credentials.

import type { CarrierLogger, NormalizedTracking, PackageTrackingStatus } from "../types"
import { DhlApiError, type DhlClient, DhlTransportError } from "./client"

/** Event codes DHL flags as exceptions (provisional, OPEN-8: shipment on hold, misrouted, damaged). */
export const DHL_EXCEPTION_CODES: ReadonlySet<string> = new Set(["OH", "MS", "DM"])

const EVENT_STATUS: Readonly<Record<string, PackageTrackingStatus>> = {
  PU: "SHIPPED",
  PL: "IN_TRANSIT",
  DF: "IN_TRANSIT",
  AF: "IN_TRANSIT",
  AR: "IN_TRANSIT",
  CR: "IN_TRANSIT",
  RR: "IN_TRANSIT",
  WC: "OUT_FOR_DELIVERY",
  NH: "FAILED_ATTEMPT",
  CA: "FAILED_ATTEMPT",
  BA: "FAILED_ATTEMPT",
  CC: "REACHED_DELIVERY_PICKUP_POINT",
  OK: "DELIVERED",
  RT: "RETURNED",
}

/** The neutral status of one DHL event code; null = unknown (the status stays as it was). */
export function statusOfEventCode(code: string): PackageTrackingStatus | null {
  const c = code.trim().toUpperCase()
  if (DHL_EXCEPTION_CODES.has(c)) return "EXCEPTION"
  return EVENT_STATUS[c] ?? null
}

export type DhlTrackingView = "last-checkpoint" | "all-checkpoints"

function rec(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? { ...v } : null
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null
}

/** An event's time as ISO-like text (`date`T`time` plus the offset when DHL gives one). */
function eventAt(e: Record<string, unknown>): string | null {
  const date = str(e.date)
  if (!date) return null
  const time = str(e.time)
  const offset = str(e.GMTOffset)
  return time ? `${date}T${time}${offset ?? ""}` : date
}

function eventMs(at: string | null): number {
  if (!at) return Number.NEGATIVE_INFINITY
  const ms = Date.parse(at)
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY
}

/** One shipment of a tracking answer as a neutral read (events oldest first). */
export interface DhlShipmentTracking extends NormalizedTracking {
  /** The first event's time (the import reads `pickupYearAndMonth` from it). */
  first_event_at: string | null
  /** The shipper's and the receiver's countries when DHL says them (an import reads the
   *  direction from them); null otherwise. */
  shipper_country: string | null
  receiver_country: string | null
}

/** A party's country in a tracking answer (`<party>.postalAddress.countryCode`), upper case. */
function partyCountry(party: unknown): string | null {
  const code = str(rec(rec(party)?.postalAddress)?.countryCode)
  return code ? code.toUpperCase() : null
}

function readShipment(
  s: Record<string, unknown>,
  awb: string,
  logger?: CarrierLogger,
): DhlShipmentTracking {
  const raw = Array.isArray(s.events) ? s.events : []
  const events = raw
    .map((e) => rec(e))
    .filter((e): e is Record<string, unknown> => e !== null)
    .map((e, i) => ({ e, i, at: eventAt(e) }))
    // Oldest first, by time; same-time events keep DHL's order.
    .sort((a, b) => eventMs(a.at) - eventMs(b.at) || a.i - b.i)
  let status: PackageTrackingStatus | null = null
  const out: NormalizedTracking["events"] = []
  for (const { e, at } of events) {
    const code = str(e.typeCode)
    if (!code) continue
    const mapped = statusOfEventCode(code)
    if (!mapped) {
      logger?.info?.("dhl tracking: unknown event code, status unchanged", { code })
      continue
    }
    status = mapped
    out.push({ status: mapped, at, label: str(e.description) })
  }
  return {
    tracking_number: awb,
    tracking_status: status,
    events: out,
    pickup_deadline: null,
    first_event_at: events[0]?.at ?? null,
    shipper_country: partyCountry(s.shipperDetails),
    receiver_country: partyCountry(s.receiverDetails),
  }
}

/** The empty read of an AWB DHL did not return. */
export function untracked(awb: string): DhlShipmentTracking {
  return {
    tracking_number: awb,
    tracking_status: null,
    events: [],
    pickup_deadline: null,
    first_event_at: null,
    shipper_country: null,
    receiver_country: null,
  }
}

/** A tracking answer as reads per AWB. */
export function readTrackingAnswer(
  json: unknown,
  logger?: CarrierLogger,
): Map<string, DhlShipmentTracking> {
  const out = new Map<string, DhlShipmentTracking>()
  const shipments = rec(json)?.shipments
  for (const entry of Array.isArray(shipments) ? shipments : []) {
    const s = rec(entry)
    const awb = str(s?.shipmentTrackingNumber)
    if (!s || !awb) continue
    out.set(awb, readShipment(s, awb, logger))
  }
  return out
}

/**
 * One `GET /tracking` for these AWBs (the caller keeps the count within DHL's 200). DHL answers
 * 404 "No data found" when it knows none of them (a label bought minutes ago has no event yet):
 * with `notFoundAsUntracked` that is every AWB untracked, not an error (P3 final L1). An import
 * by AWB keeps the 404: there the AWB must exist.
 */
export async function dhlTrackChunk(
  client: DhlClient,
  awbs: string[],
  opts: { view: DhlTrackingView; logger?: CarrierLogger; notFoundAsUntracked?: boolean },
): Promise<DhlShipmentTracking[]> {
  let res: Awaited<ReturnType<DhlClient["request"]>>
  try {
    res = await client.request({
      method: "GET",
      path: "/tracking",
      query: {
        shipmentTrackingNumber: awbs,
        trackingView: opts.view,
        levelOfDetail: "shipment",
      },
    })
  } catch (err) {
    if (opts.notFoundAsUntracked && err instanceof DhlApiError && err.status === 404) {
      return awbs.map(untracked)
    }
    throw err
  }
  const byAwb = readTrackingAnswer(res.json, opts.logger)
  return awbs.map((awb) => byAwb.get(awb) ?? untracked(awb))
}

/** AWBs per tracking call (DHL's schema maximum, `Y:9589-9597`). */
export const DHL_TRACKING_CHUNK = 200
/** A chunk refused for its size is halved down to this, then left for the next run. */
export const DHL_TRACKING_MIN_CHUNK = 25

/** The read of an AWB whose chunk could not be fetched this run (asked again next run). */
export interface DhlSkippedTracking extends DhlShipmentTracking {
  skipped: true
}

function skipped(awb: string): DhlSkippedTracking {
  return { ...untracked(awb), skipped: true }
}

/** DHL refused the request for its size: URL too long (414, or a 400 naming it), or an answer
 *  over the bridge's response cap. */
function refusedForSize(err: unknown): boolean {
  if (err instanceof DhlTransportError) return err.responseTooLarge
  if (!(err instanceof DhlApiError)) return false
  if (err.status === 414) return true
  return err.status === 400 && /\b(ur[il]|length|too long)\b/i.test(err.detail)
}

/**
 * Track many AWBs: chunks of DHL_TRACKING_CHUNK, a chunk refused for its size halved and retried
 * down to DHL_TRACKING_MIN_CHUNK, then left for the next run (its reads are `skipped`). Results
 * per AWB in order. Any other error (quota included) is thrown: the caller's pass stops there.
 */
export async function dhlTrackMany(
  client: DhlClient,
  awbs: string[],
  opts: { logger?: CarrierLogger } = {},
): Promise<DhlShipmentTracking[]> {
  const out = new Map<string, DhlShipmentTracking>()
  const queue: string[][] = []
  for (let i = 0; i < awbs.length; i += DHL_TRACKING_CHUNK) {
    queue.push(awbs.slice(i, i + DHL_TRACKING_CHUNK))
  }
  for (let chunk = queue.shift(); chunk; chunk = queue.shift()) {
    try {
      const reads = await dhlTrackChunk(client, chunk, {
        view: "last-checkpoint",
        logger: opts.logger,
        notFoundAsUntracked: true,
      })
      for (const r of reads) if (r.tracking_number) out.set(r.tracking_number, r)
    } catch (err) {
      if (!refusedForSize(err)) throw err
      if (chunk.length > DHL_TRACKING_MIN_CHUNK) {
        const half = Math.ceil(chunk.length / 2)
        queue.unshift(chunk.slice(0, half), chunk.slice(half))
        continue
      }
      opts.logger?.warn?.("dhl tracking: chunk refused for its size, left for the next run", {
        awbs: chunk.length,
      })
      for (const awb of chunk) out.set(awb, skipped(awb))
    }
  }
  return awbs.map((awb) => out.get(awb) ?? untracked(awb))
}

/** Several DHL shipments carry one reference and none can be told apart (never adopted, M3). */
export class DhlAmbiguousReferenceError extends Error {
  constructor() {
    super("DHL Express: several DHL shipments carry this reference: check MyDHL+")
    this.name = "DhlAmbiguousReferenceError"
  }
}

function dayShift(iso: string, days: number): string {
  const ms = Date.parse(iso)
  const base = Number.isFinite(ms) ? ms : Date.now()
  return new Date(base + days * 86_400_000).toISOString().slice(0, 10)
}

/**
 * The AWBs DHL holds under our unique reference (`customerReferences` CU, A33) around the day the
 * create was made (`since` -1/+1 day). An empty answer (404) is no shipment.
 */
export async function dhlShipmentsByReference(
  client: DhlClient,
  reference: string,
  opts: { accountNumber: string; since: string; logger?: CarrierLogger },
): Promise<string[]> {
  let json: unknown
  try {
    const res = await client.request({
      method: "GET",
      path: "/tracking",
      query: {
        shipmentReference: reference,
        shipmentReferenceType: "CU",
        shipperAccountNumber: opts.accountNumber,
        dateRangeFrom: dayShift(opts.since, -1),
        dateRangeTo: dayShift(opts.since, 1),
        trackingView: "last-checkpoint",
        levelOfDetail: "shipment",
      },
    })
    json = res.json
  } catch (err) {
    if (err instanceof DhlApiError && err.status === 404) return []
    throw err
  }
  return [...readTrackingAnswer(json, opts.logger).keys()]
}
