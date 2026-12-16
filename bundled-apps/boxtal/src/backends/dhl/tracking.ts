// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL Express tracking (`GET /tracking`, `exp-api-shipments-tracking-multi`, MyDHL 3.3.1) as
// neutral tracking reads. Several AWBs share one call (repeated `shipmentTrackingNumber`), the
// answer is matched back per AWB in the caller's order; an AWB DHL does not return reads as no
// status. Event codes map to the nine neutral statuses (C2); an unknown code changes nothing and
// is logged, never read as an exception. The table is provisional (OPEN-8) until the reference
// data (`trackingEventCode`) is read with real credentials.

import type { CarrierLogger, NormalizedTracking, PackageTrackingStatus } from "../types"
import type { DhlClient } from "./client"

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

/** One `GET /tracking` for these AWBs (the caller keeps the count within DHL's 200). */
export async function dhlTrackChunk(
  client: DhlClient,
  awbs: string[],
  opts: { view: DhlTrackingView; logger?: CarrierLogger },
): Promise<DhlShipmentTracking[]> {
  const res = await client.request({
    method: "GET",
    path: "/tracking",
    query: {
      shipmentTrackingNumber: awbs,
      trackingView: opts.view,
      levelOfDetail: "shipment",
    },
  })
  const byAwb = readTrackingAnswer(res.json, opts.logger)
  return awbs.map((awb) => byAwb.get(awb) ?? untracked(awb))
}
