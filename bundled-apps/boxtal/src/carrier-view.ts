// SPDX-License-Identifier: FSL-1.1-ALv2
//
// What a shipment bought from a backend other than Boxtal (DHL Express) shows on its detail
// (S17, S18, S21-S23, charter shipping-dhl-shipment-detail): `get_shipment`'s `carrier` view,
// built from the row, its `carrier_details` and the day's pickup row. No carrier call here: the
// tracking events come from the one track read `get_shipment` already makes. A Boxtal row never
// gets this view, so Boxtal results stay byte-identical (A46).

import { readDhlPickupMode } from "./backends/dhl/settings"
import type { CarrierCtx, NormalizedTracking } from "./backends/types"
import { type CarrierDetails, carrierDetailsOf } from "./link-store"
import { PICKUP_ENTITY } from "./pickup"
import { readQueueFacts } from "./queue-facts"
import { isReconcilable, POLL_INTERVAL_MS, type ReconcileRow } from "./reconcile-tracking"

/** DHL Express product codes as DHL names them (MyDHL API "productCode"). */
const DHL_SERVICES: Record<string, string> = {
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

export type PickupState = "booked" | "daily" | "failed" | "cancelled"

export interface CarrierView {
  /** The seller: the backend that sold the label ("dhl_express"). */
  seller: string
  service: string | null
  awb: string | null
  tracking_url: string | null
  pieces: Array<{
    id: string
    dims: { length: number; width: number; height: number } | null
    weight: number | null
  }>
  documents: Array<{ kind: "label" | "waybill"; file_id: string }>
  /** A customs shipment's invoice: sent electronically (Paperless Trade) or on paper copies. */
  customs: { electronic: boolean; paper_copies?: number; reason?: string } | null
  terms: CarrierDetails["terms"] | null
  pickup: { state: PickupState; date?: string; dcn?: string } | null
  warnings: string[]
  /** When the tracking was last read by the scheduled check (`shipment.polled_at`). */
  last_checked_at: string | null
  /** About when the next scheduled check reads it (every 2 hours while the parcel is live, D7). */
  next_check_at: string | null
  /** The label was voided in Liaison (DHL has no cancel API: the label must be destroyed). */
  label_void: boolean
  /** Why the create returned no label (void and re-create). */
  label_missing_reason: string | null
  /** The waybill was asked for and is not stored (Re-fetch shows only then). */
  waybill_missing: boolean
  /** The DHL connection is gone: tracking is paused. */
  connection_missing: boolean
  /** The tracking read was refused (the daily DHL allowance is used): until when, in words. */
  tracking_paused_until: string | null
  /** Tracking checkpoints, newest first. */
  events: Array<{ status: string | null; at: string | null; label: string | null }>
}

/** An event time in ms for ordering (zone-less times read as UTC, like reads.ts eventSortMs). */
function eventMs(at: string | null): number {
  if (!at) return 0
  const s = at.trim()
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)
  const ms = Date.parse(zoned ? s : `${s.replace(" ", "T")}Z`)
  return Number.isFinite(ms) ? ms : 0
}

function text(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null
}

function trackingUrlFor(seller: string, awb: string | null): string | null {
  if (!awb) return null
  if (seller === "dhl_express") {
    return `https://www.dhl.com/global-en/home/tracking/tracking-express.html?tracking-id=${encodeURIComponent(awb)}`
  }
  return null
}

/** The raw `carrier_details` key (carrierDetailsOf keeps only what the create path rewrites). */
function rawDetail(row: Record<string, unknown>, key: string): unknown {
  const d = row.carrier_details
  return typeof d === "object" && d !== null && !Array.isArray(d) ? Reflect.get(d, key) : undefined
}

function customsOf(row: Record<string, unknown>): CarrierView["customs"] {
  const plt = rawDetail(row, "plt")
  if (typeof plt !== "object" || plt === null) return null
  if (Reflect.get(plt, "accepted") === true) return { electronic: true }
  return {
    electronic: false,
    paper_copies: 3,
    reason:
      Reflect.get(plt, "requested") === true
        ? "DHL did not take the invoice electronically on this lane"
        : "Paperless Trade is not used on this shipment",
  }
}

function termsOf(row: Record<string, unknown>): CarrierView["terms"] {
  const t = rawDetail(row, "terms")
  if (typeof t !== "object" || t === null) return null
  const incoterm = Reflect.get(t, "incoterm")
  if (incoterm !== "DAP" && incoterm !== "DDP") return null
  const iv = Reflect.get(t, "insured_value")
  const value = typeof iv === "object" && iv !== null ? Reflect.get(iv, "value") : null
  const currency = typeof iv === "object" && iv !== null ? Reflect.get(iv, "currency") : null
  return {
    incoterm,
    insured_value:
      typeof value === "number" && typeof currency === "string" ? { value, currency } : null,
  }
}

async function pickupOf(ctx: CarrierCtx, details: CarrierDetails): Promise<CarrierView["pickup"]> {
  const id = text(details.pickup_id)
  if (!id) {
    return (await readDhlPickupMode(ctx)) === "regular_daily" ? { state: "daily" } : null
  }
  const [raw] = ctx.db ? await ctx.db.findMany(PICKUP_ENTITY, { where: { id }, limit: 1 }) : []
  const status = raw && typeof raw === "object" ? Reflect.get(raw, "status") : null
  const date = raw && typeof raw === "object" ? text(Reflect.get(raw, "pickup_date")) : null
  const dcn =
    (raw && typeof raw === "object"
      ? text(Reflect.get(raw, "dispatch_confirmation_number"))
      : null) ?? text(details.pickup_dcn)
  const state: PickupState | null =
    status === "requested" || status === "requesting"
      ? "booked"
      : status === "failed"
        ? "failed"
        : status === "cancelled" || status === "cancelling"
          ? "cancelled"
          : null
  if (!state) return null
  return { state, ...(date ? { date } : {}), ...(dcn && state === "booked" ? { dcn } : {}) }
}

function piecesOf(row: Record<string, unknown>, details: CarrierDetails): CarrierView["pieces"] {
  const ids = details.piece_ids ?? []
  const parcels = readQueueFacts(row.queue_facts).parcels
  return ids.map((id, i) => {
    const p = parcels.length === ids.length ? parcels[i] : undefined
    return {
      id,
      dims:
        p?.length && p.width && p.height
          ? { length: p.length, width: p.width, height: p.height }
          : null,
      weight: p?.weight ?? null,
    }
  })
}

function reconcileRowOf(row: Record<string, unknown>): ReconcileRow {
  const id = row.id
  return {
    id: typeof id === "number" ? id : String(id ?? ""),
    boxtal_order_id: text(row.boxtal_order_id),
    carrier_order_id: text(row.carrier_order_id),
    carrier_backend: text(row.carrier_backend),
    order_status: text(row.order_status),
    tracking_status: text(row.tracking_status),
  }
}

/** The carrier view of a non-Boxtal row. */
export async function buildCarrierView(
  ctx: CarrierCtx,
  row: Record<string, unknown>,
  read: {
    tracking: NormalizedTracking | null
    connectionMissing: boolean
    pausedUntil: string | null
    trackingStatus: string | null
  },
): Promise<CarrierView> {
  const seller = text(row.carrier_backend) ?? "dhl_express"
  const details = carrierDetailsOf(row)
  const awb = text(row.carrier_order_id) ?? text(row.tracking_number)
  const code = text(row.offer_code)
  const files: CarrierView["documents"] = [
    ...(details.label_file_ids ?? []).map((file_id) => ({ kind: "label" as const, file_id })),
    ...(details.document_file_ids?.waybill ?? []).map((file_id) => ({
      kind: "waybill" as const,
      file_id,
    })),
  ]
  const polledAt = text(row.polled_at)
  const polledMs = polledAt ? Date.parse(polledAt) : Number.NaN
  const live = isReconcilable({ ...reconcileRowOf(row), tracking_status: read.trackingStatus })
  const events = [...(read.tracking?.events ?? [])]
    .map((e) => ({ status: e.status ?? null, at: e.at ?? null, label: e.label ?? null }))
    .sort((a, b) => eventMs(b.at) - eventMs(a.at))
  return {
    seller,
    service: code ? (DHL_SERVICES[code] ?? null) : null,
    awb,
    tracking_url: trackingUrlFor(seller, awb),
    pieces: piecesOf(row, details),
    documents: files,
    customs: customsOf(row),
    terms: termsOf(row),
    pickup: await pickupOf(ctx, details),
    warnings: details.warnings ?? [],
    last_checked_at: polledAt,
    next_check_at:
      live && Number.isFinite(polledMs)
        ? new Date(polledMs + POLL_INTERVAL_MS).toISOString()
        : null,
    label_void: details.label_void === true,
    label_missing_reason: details.label_void ? null : (details.label_missing_reason ?? null),
    waybill_missing:
      (details.requested_documents ?? []).includes("waybill") &&
      (details.document_file_ids?.waybill ?? []).length === 0,
    connection_missing: read.connectionMissing,
    tracking_paused_until: read.pausedUntil,
    events,
  }
}
