// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The carrier pickup booked inline with the day's first label (S21, D8, DT-7, edges 9-11, A35),
// for a backend with `capabilities.pickup` (DHL Express; never Boxtal, which books its own).
//
// One `carrier_pickup` row per backend and planned local day. Only a live booking holds the day
// (the manifest's partial unique index on `requesting`/`requested`):
// - `planPickup`, before the create: no live row -> insert `requesting` at once (committed, so a
//   concurrent create sees it) and ask the carrier; a live row -> link to it and do not ask; a
//   `requesting` row older than STALE_RESERVATION_MS (a create killed mid-flight) is settled
//   `failed` first. `regular_daily` never asks and keeps no row.
// - `settlePickup`, after it: a dispatch number -> `requested`; asked but no number, or an
//   uncertain create -> `failed` + one attention event; a refused create -> the row is deleted
//   when nobody else linked to it, else `failed` + the event. A `failed` row leaves the index,
//   so the next create that day asks again.
// - `releasePickupFor`, on a void: unlink; the last live shipment gone -> cancel the booking once.

import { dhlNow } from "./backends/dhl/index"
import {
  readDhlPickupCloseTime,
  readDhlPickupLocation,
  readDhlPickupMode,
} from "./backends/dhl/settings"
import { plannedShippingDateAndTime } from "./backends/dhl/time"
import { backendOf } from "./backends/index"
import type { CarrierBackend, PickupPlan } from "./backends/types"
import type { BoxtalToolCtx } from "./ctx"
import { isUniqueViolation } from "./db-errors"
import { STALE_RESERVATION_MS } from "./link-store"

export const PICKUP_ENTITY = "carrier_pickup"

export type PickupStatus = "requesting" | "requested" | "cancelled" | "failed"

type PickupCtx = Pick<BoxtalToolCtx, "db" | "emit" | "logger" | "fetch" | "connections" | "orgId">

interface PickupRow {
  id: string
  backend: string
  pickup_date: string
  status: PickupStatus
  dispatch_confirmation_number: string | null
  shipment_ids: string[]
  created_at: string | null
}

/** What one create does about the day's pickup. */
export interface PickupSlot {
  backendLabel: string
  portal: string
  date: string | null
  /** The day's pickup row this shipment is linked to (null = no row). */
  rowId: string | null
  /** The body's pickup block: `requested` only for the create that holds the `requesting` row. */
  plan: PickupPlan
}

/** How the create ended, for `settlePickup`. */
export type CreateEnd =
  | { kind: "created"; dispatch_confirmation_number: string | null }
  | { kind: "uncertain" }
  | { kind: "refused" }

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null
}

function rowOf(raw: unknown): PickupRow | null {
  if (typeof raw !== "object" || raw === null) return null
  const r: Record<string, unknown> = { ...raw }
  const id = str(r.id)
  const status = r.status
  if (
    !id ||
    (status !== "requesting" &&
      status !== "requested" &&
      status !== "cancelled" &&
      status !== "failed")
  ) {
    return null
  }
  return {
    id,
    backend: String(r.backend ?? ""),
    pickup_date: String(r.pickup_date ?? ""),
    status,
    dispatch_confirmation_number: str(r.dispatch_confirmation_number),
    shipment_ids: Array.isArray(r.shipment_ids) ? r.shipment_ids.map(String) : [],
    created_at: str(r.created_at),
  }
}

/** The planned local day of a create made at `nowMs` (the day the create body plans). */
export function pickupDateOf(
  nowMs: number,
  senderCountry: string,
  opts: { cutoff?: string | null; closeTime?: string | null },
): string | null {
  return plannedShippingDateAndTime(nowMs, senderCountry, opts)?.slice(0, 10) ?? null
}

async function writeNow(ctx: PickupCtx, id: string, data: Record<string, unknown>): Promise<void> {
  if (ctx.db.updateNow) await ctx.db.updateNow(PICKUP_ENTITY, id, data)
  else await ctx.db.update(PICKUP_ENTITY, id, data)
}

async function readRow(ctx: PickupCtx, id: string): Promise<PickupRow | null> {
  return rowOf(await ctx.db.findOne(PICKUP_ENTITY, id))
}

async function link(ctx: PickupCtx, rowId: string, shipmentId: string): Promise<void> {
  // Appended at commit, so two creates linking at once both stay.
  await ctx.db.batch({
    ops: [{ update: PICKUP_ENTITY, id: rowId, append: { shipment_ids: [shipmentId] } }],
  })
}

function bookMessage(slot: Pick<PickupSlot, "backendLabel" | "portal">, date: string): string {
  return `Book the ${slot.backendLabel} pickup for ${date} in ${slot.portal}`
}

function checkFirstMessage(
  slot: Pick<PickupSlot, "backendLabel" | "portal">,
  date: string,
): string {
  return `The ${slot.backendLabel} label call had no answer: check ${slot.portal} for a pickup on ${date} before booking one`
}

async function fail(
  ctx: PickupCtx,
  row: Pick<PickupRow, "id" | "pickup_date">,
  message: string,
  data: Record<string, unknown> = {},
): Promise<void> {
  await writeNow(ctx, row.id, { status: "failed", ...data })
  try {
    await ctx.emit?.({
      entity: "pickup",
      action: "failed",
      entityId: row.id,
      data: { date: row.pickup_date, message, resolved: false },
    })
  } catch (err) {
    ctx.logger?.error?.("pickup failed and not reported", { pickup_id: row.id, err: String(err) })
  }
}

/**
 * Decide this create's pickup (before the create, after the reservation). The day is the one the
 * create body plans with (the backend clock); `nowMs` ages a `requesting` row.
 */
export async function planPickup(
  ctx: PickupCtx,
  backend: CarrierBackend,
  opts: {
    senderCountry: string
    cutoff: string | null
    shipmentId: string
    portal: string
    nowMs: number
  },
): Promise<PickupSlot> {
  const [mode, closeTime, location] = await Promise.all([
    readDhlPickupMode(ctx),
    readDhlPickupCloseTime(ctx),
    readDhlPickupLocation(ctx),
  ])
  const base = { backendLabel: backend.sellerLabel, portal: opts.portal }
  const notAsked = (date: string | null, rowId: string | null): PickupSlot => ({
    ...base,
    date,
    rowId,
    plan: { requested: false, close_time: closeTime, location },
  })
  if (mode === "regular_daily") return notAsked(null, null)
  const date = pickupDateOf(dhlNow(), opts.senderCountry, {
    cutoff: opts.cutoff,
    closeTime,
  })
  if (date === null) return notAsked(null, null)

  const live = async (): Promise<PickupRow | null> => {
    const rows = (
      await ctx.db.findMany(PICKUP_ENTITY, { where: { backend: backend.id, pickup_date: date } })
    )
      .map(rowOf)
      .filter((r): r is PickupRow => r !== null)
    let held: PickupRow | null = rows.find((r) => r.status === "requested") ?? null
    for (const r of rows) {
      if (r.status !== "requesting") continue
      const createdMs = r.created_at ? Date.parse(r.created_at) : Number.NaN
      if (Number.isFinite(createdMs) && opts.nowMs - createdMs > STALE_RESERVATION_MS) {
        // A create killed mid-flight: whether DHL booked is unknown.
        await fail(ctx, r, checkFirstMessage(base, date))
      } else if (!held) {
        held = r
      }
    }
    return held
  }

  const held = await live()
  if (held) {
    await link(ctx, held.id, opts.shipmentId)
    return notAsked(date, held.id)
  }
  const row = {
    backend: backend.id,
    pickup_date: date,
    status: "requesting",
    shipment_ids: [opts.shipmentId],
    close_time: closeTime,
  }
  try {
    const inserted = ctx.db.insertNow
      ? await ctx.db.insertNow(PICKUP_ENTITY, row)
      : await ctx.db.insert(PICKUP_ENTITY, row)
    return {
      ...base,
      date,
      rowId: inserted.id,
      plan: { requested: true, close_time: closeTime, location },
    }
  } catch (err) {
    if (!isUniqueViolation(err)) {
      // No row, no booking: asking DHL without a row would leave a pickup nobody can cancel.
      ctx.logger?.warn?.("pickup row not written: no pickup asked", { err: String(err) })
      return notAsked(date, null)
    }
    // A concurrent create holds the day: link to it.
    const winner = await live()
    if (winner) await link(ctx, winner.id, opts.shipmentId)
    return notAsked(date, winner?.id ?? null)
  }
}

/** Record how the create ended on the pickup this create asked for (or unlink a refused one). */
export async function settlePickup(
  ctx: PickupCtx,
  slot: PickupSlot,
  end: CreateEnd,
  shipmentId: string,
): Promise<void> {
  if (!slot.rowId || slot.date === null) return
  const row = await readRow(ctx, slot.rowId)
  if (!row) return
  if (!slot.plan.requested) {
    // A linked create that bought nothing leaves the booking.
    if (end.kind === "refused" && row.shipment_ids.includes(shipmentId)) {
      await writeNow(ctx, row.id, {
        shipment_ids: row.shipment_ids.filter((id) => id !== shipmentId),
      })
    }
    return
  }
  if (row.status !== "requesting") return
  if (end.kind === "created") {
    if (end.dispatch_confirmation_number) {
      await writeNow(ctx, row.id, {
        status: "requested",
        dispatch_confirmation_number: end.dispatch_confirmation_number,
      })
    } else {
      await fail(ctx, row, bookMessage(slot, row.pickup_date))
    }
    return
  }
  if (end.kind === "uncertain") {
    await fail(ctx, row, checkFirstMessage(slot, row.pickup_date))
    return
  }
  const others = row.shipment_ids.filter((id) => id !== shipmentId)
  if (others.length === 0) {
    await ctx.db.delete(PICKUP_ENTITY, row.id)
    return
  }
  // A concurrent create linked here (sending no pickup) while this one was refused.
  await fail(ctx, row, bookMessage(slot, row.pickup_date), { shipment_ids: others })
}

/**
 * A shipment on this pickup was voided: unlink it; when it was the last one and the booking holds
 * a dispatch number, cancel the booking once (a failure is logged and the row stays `requested`:
 * the operator cancels it in the carrier's portal).
 */
export async function releasePickupFor(
  ctx: PickupCtx,
  pickupId: string,
  shipmentId: string,
  requestorName: string,
): Promise<{ cancelled: boolean }> {
  const row = await readRow(ctx, pickupId)
  if (!row) return { cancelled: false }
  const remaining = row.shipment_ids.filter((id) => id !== shipmentId)
  if (remaining.length !== row.shipment_ids.length) {
    await writeNow(ctx, row.id, { shipment_ids: remaining })
  }
  if (remaining.length > 0 || row.status !== "requested" || !row.dispatch_confirmation_number) {
    return { cancelled: false }
  }
  const backend = backendOf({ carrier_backend: row.backend })
  if (!backend.ok || !backend.value.cancelPickup) return { cancelled: false }
  try {
    await backend.value.cancelPickup(ctx, row.dispatch_confirmation_number, requestorName)
  } catch (err) {
    ctx.logger?.warn?.("pickup not cancelled: cancel it in the carrier portal", {
      pickup_id: row.id,
      err: err instanceof Error ? err.message : String(err),
    })
    return { cancelled: false }
  }
  await writeNow(ctx, row.id, { status: "cancelled" })
  return { cancelled: true }
}
