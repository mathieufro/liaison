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
//
// Concurrency (B3 M2): `shipment_ids` only ever grows (appended at commit); an unlink appends to
// `released_ids`, so no write is a read-modify-write of the list. A link commits only while the
// row it read is still the day's live row in the status read (a guarded batch keyed by backend,
// day and status, which the partial unique index makes one row); a link that loses re-plans.
// Before a booking is cancelled or a refused winner's row dropped, the row first leaves its
// status (guarded), then the shipments are read again: a link that landed first keeps it.
//
// Durability (B3 M1): the create records the dispatch number on its own shipment row with the
// AWB (step 1); a `requesting` row gone stale is settled `requested` from a linked shipment that
// holds one, never failed and booked again.

import { batchPreconditionFailure } from "@liaison/app-sdk"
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

export type PickupStatus = "requesting" | "requested" | "cancelling" | "cancelled" | "failed"

type PickupCtx = Pick<BoxtalToolCtx, "db" | "emit" | "logger" | "fetch" | "connections" | "orgId">

interface PickupRow {
  id: string
  backend: string
  pickup_date: string
  status: PickupStatus
  dispatch_confirmation_number: string | null
  shipment_ids: string[]
  /** Shipments unlinked from the row (appended, never rewritten). */
  released_ids: string[]
  created_at: string | null
  /** When the row entered `cancelling` (a row left there by a killed run is settled, L4). */
  cancelling_at: string | null
}

/** The shipments still on a pickup row. */
export function liveShipmentIds(row: Pick<PickupRow, "shipment_ids" | "released_ids">): string[] {
  const gone = new Set(row.released_ids)
  return row.shipment_ids.filter((id) => !gone.has(id))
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
      status !== "cancelling" &&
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
    released_ids: Array.isArray(r.released_ids) ? r.released_ids.map(String) : [],
    created_at: str(r.created_at),
    cancelling_at: str(r.cancelling_at),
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

/**
 * The guard naming the day's live row in `status` (one row: the partial unique index). A
 * `requested` row is also pinned by its dispatch number: a successor booking the same day has
 * another one, so a row cancelled meanwhile never passes on the successor's behalf (P4 L3). A
 * `requesting` row has no number yet; its window is the accepted one (A35).
 */
function liveGuard(
  row: Pick<PickupRow, "backend" | "pickup_date"> &
    Partial<Pick<PickupRow, "dispatch_confirmation_number">>,
  status: "requesting" | "requested",
) {
  const dcn = row.dispatch_confirmation_number ?? null
  const pin = status === "requested" && dcn !== null ? { dispatch_confirmation_number: dcn } : {}
  return {
    updateMany: PICKUP_ENTITY,
    where: { backend: row.backend, pickup_date: row.pickup_date, status, ...pin },
    data: { status },
    expect: { minRows: 1, maxRows: 1 },
  }
}

/**
 * Link a shipment to the day's live row, only while it is still live in the status read; false
 * when the row left it (dropped, cancelling, failed) and the caller must plan again.
 */
async function link(ctx: PickupCtx, row: PickupRow, shipmentId: string): Promise<boolean> {
  if (row.status !== "requesting" && row.status !== "requested") return false
  try {
    await ctx.db.batch({
      ops: [
        liveGuard(row, row.status),
        { update: PICKUP_ENTITY, id: row.id, append: { shipment_ids: [shipmentId] } },
      ],
    })
    return true
  } catch (err) {
    if (isPreconditionFailed(err)) return false
    throw err
  }
}

/** Unlink a shipment (appended at commit: never loses a concurrent link or unlink). */
async function unlink(ctx: PickupCtx, rowId: string, shipmentId: string): Promise<void> {
  await ctx.db.batch({
    ops: [{ update: PICKUP_ENTITY, id: rowId, append: { released_ids: [shipmentId] } }],
  })
}

/** Move the day's live row out of `from` (guarded); false when it is no longer there. */
async function leave(
  ctx: PickupCtx,
  row: Pick<PickupRow, "backend" | "pickup_date"> &
    Partial<Pick<PickupRow, "dispatch_confirmation_number">>,
  from: "requesting" | "requested",
  to: PickupStatus,
): Promise<boolean> {
  const data =
    to === "cancelling" ? { status: to, cancelling_at: new Date().toISOString() } : { status: to }
  try {
    await ctx.db.batch({ ops: [{ ...liveGuard(row, from), data }] })
    return true
  } catch (err) {
    if (isPreconditionFailed(err)) return false
    throw err
  }
}

function isPreconditionFailed(err: unknown): boolean {
  return batchPreconditionFailure(err) !== null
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

/** Raise the pickup attention item (one event; a failure to emit is logged). */
async function report(
  ctx: PickupCtx,
  row: Pick<PickupRow, "id" | "pickup_date">,
  message: string,
): Promise<void> {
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

/** The live row leaves `from` for `failed` (guarded) and is reported; false = it had moved on. */
async function fail(
  ctx: PickupCtx,
  row: PickupRow,
  from: "requesting" | "requested",
  message: string,
): Promise<boolean> {
  if (!(await leave(ctx, row, from, "failed"))) return false
  await report(ctx, row, message)
  return true
}

/** A dispatch number one of the row's shipments recorded with its AWB (B3 M1), or null. */
async function recordedDispatchNumber(ctx: PickupCtx, row: PickupRow): Promise<string | null> {
  if (row.shipment_ids.length === 0) return null
  const shipments = await ctx.db.findMany("shipment", {
    where: { id: { in: row.shipment_ids } },
    limit: row.shipment_ids.length,
  })
  for (const raw of shipments) {
    const details =
      typeof raw === "object" && raw !== null && "carrier_details" in raw
        ? raw.carrier_details
        : null
    const dcn =
      typeof details === "object" && details !== null && "pickup_dcn" in details
        ? str(details.pickup_dcn)
        : null
    if (dcn) return dcn
  }
  return null
}

/**
 * Settle a `requesting` row whose create was killed (older than STALE_RESERVATION_MS): from the
 * dispatch number a linked shipment recorded, else `failed` (whether the carrier booked is
 * unknown). Returns the row as it now is when it holds the day, else null.
 */
async function settleStale(
  ctx: PickupCtx,
  row: PickupRow,
  message: string,
): Promise<PickupRow | null> {
  const dcn = await recordedDispatchNumber(ctx, row)
  if (dcn) {
    try {
      await ctx.db.batch({
        ops: [
          {
            ...liveGuard(row, "requesting"),
            data: { status: "requested", dispatch_confirmation_number: dcn },
          },
        ],
      })
      return { ...row, status: "requested", dispatch_confirmation_number: dcn }
    } catch (err) {
      if (!isPreconditionFailed(err)) throw err
      return null
    }
  }
  await fail(ctx, row, "requesting", message)
  return null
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
        // A create killed mid-flight: settled from a recorded dispatch number, else failed.
        const settled = await settleStale(ctx, r, checkFirstMessage(base, date))
        if (settled && !held) held = settled
      } else if (!held) {
        held = r
      }
    }
    return held
  }

  // A link that loses its guard (the row left its status meanwhile) plans again; bounded.
  for (let attempt = 0; attempt < 3; attempt++) {
    const held = await live()
    if (held) {
      if (await link(ctx, held, opts.shipmentId)) return notAsked(date, held.id)
      continue
    }
    const row = {
      backend: backend.id,
      pickup_date: date,
      status: "requesting",
      shipment_ids: [opts.shipmentId],
      released_ids: [],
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
      // A concurrent create holds the day: link to it (next turn).
    }
  }
  ctx.logger?.warn?.("pickup not linked: the day's booking kept changing, no pickup asked", {
    date,
  })
  return notAsked(date, null)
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
      await unlink(ctx, row.id, shipmentId)
    }
    return
  }
  if (row.status !== "requesting") return
  if (end.kind === "created") {
    if (end.dispatch_confirmation_number) {
      try {
        await ctx.db.batch({
          ops: [
            {
              ...liveGuard(row, "requesting"),
              data: {
                status: "requested",
                dispatch_confirmation_number: end.dispatch_confirmation_number,
              },
            },
          ],
        })
      } catch (err) {
        // Already settled from the dispatch number this create recorded (the 15-minute rule).
        if (!isPreconditionFailed(err)) throw err
      }
    } else {
      await fail(ctx, row, "requesting", bookMessage(slot, row.pickup_date))
    }
    return
  }
  if (end.kind === "uncertain") {
    await fail(ctx, row, "requesting", checkFirstMessage(slot, row.pickup_date))
    return
  }
  // The winner was refused: the row leaves the day first (a concurrent link then fails its guard
  // and plans again), then the shipments are read again.
  if (!(await leave(ctx, row, "requesting", "cancelled"))) return
  await unlink(ctx, row.id, shipmentId)
  const after = await readRow(ctx, row.id)
  const others = after ? liveShipmentIds(after) : []
  if (others.length === 0) {
    await ctx.db.delete(PICKUP_ENTITY, row.id)
    return
  }
  // A concurrent create linked here (sending no pickup) before the row left the day.
  await writeNow(ctx, row.id, { status: "failed" })
  await report(ctx, row, bookMessage(slot, row.pickup_date))
}

/**
 * A shipment on this pickup was voided: unlink it; when it was the last one and the booking holds
 * a dispatch number, cancel the booking once (a failure is logged and the row goes back to
 * `requested`: the operator cancels it in the carrier's portal). The row is `cancelling` while the
 * carrier is asked, so a create linking meanwhile plans again instead of riding a dead booking.
 */
export async function releasePickupFor(
  ctx: PickupCtx,
  pickupId: string,
  shipmentId: string,
  requestorName: string,
): Promise<{ cancelled: boolean }> {
  const row = await readRow(ctx, pickupId)
  if (!row) return { cancelled: false }
  if (row.shipment_ids.includes(shipmentId) && !row.released_ids.includes(shipmentId)) {
    await unlink(ctx, row.id, shipmentId)
  }
  if (row.status !== "requested" || !row.dispatch_confirmation_number) {
    return { cancelled: false }
  }
  const dcn = row.dispatch_confirmation_number
  const fresh = await readRow(ctx, row.id)
  if (!fresh || liveShipmentIds(fresh).length > 0) return { cancelled: false }
  const backend = backendOf({ carrier_backend: row.backend })
  if (!backend.ok || !backend.value.cancelPickup) return { cancelled: false }
  if (!(await leave(ctx, row, "requested", "cancelling"))) return { cancelled: false }
  // A link that committed before the row left `requested` keeps the booking.
  const after = await readRow(ctx, row.id)
  if (!after || liveShipmentIds(after).length > 0) {
    await restoreRequested(ctx, row)
    return { cancelled: false }
  }
  try {
    await backend.value.cancelPickup(ctx, dcn, requestorName)
  } catch (err) {
    ctx.logger?.warn?.("pickup not cancelled: cancel it in the carrier portal", {
      pickup_id: row.id,
      err: err instanceof Error ? err.message : String(err),
    })
    await restoreRequested(ctx, row)
    return { cancelled: false }
  }
  await writeNow(ctx, row.id, { status: "cancelled" })
  return { cancelled: true }
}

/** A `cancelling` row back to `requested`; a new booking took the day meanwhile -> reported. */
async function restoreRequested(ctx: PickupCtx, row: PickupRow): Promise<void> {
  try {
    await writeNow(ctx, row.id, { status: "requested" })
  } catch (err) {
    if (!isUniqueViolation(err)) throw err
    await writeNow(ctx, row.id, { status: "failed" })
    await report(
      ctx,
      row,
      `Two ${row.backend === "dhl_express" ? "DHL Express" : "carrier"} pickups may be booked for ${row.pickup_date}: check the carrier portal and cancel the extra one`,
    )
  }
}

/**
 * `cancelling` rows left by a killed run (P3 final L4): a cancel holds the row for one carrier
 * call, so a row still there after STALE_RESERVATION_MS was interrupted and whether the carrier
 * cancelled the booking is unknown. Each is moved to `failed` (guarded on the state read) and
 * reported: check the portal. At most `limit` per run; returns how many were settled.
 */
export async function settleInterruptedCancels(
  ctx: PickupCtx,
  nowMs: number,
  limit = 20,
): Promise<number> {
  const rows = (await ctx.db.findMany(PICKUP_ENTITY, { where: { status: "cancelling" }, limit }))
    .map(rowOf)
    .filter((r): r is PickupRow => r !== null)
  let settled = 0
  for (const row of rows) {
    const since = Date.parse(row.cancelling_at ?? row.created_at ?? "")
    if (!Number.isFinite(since) || nowMs - since < STALE_RESERVATION_MS) continue
    try {
      await ctx.db.batch({
        ops: [
          {
            updateMany: PICKUP_ENTITY,
            where: {
              backend: row.backend,
              pickup_date: row.pickup_date,
              status: "cancelling",
              cancelling_at: row.cancelling_at,
              dispatch_confirmation_number: row.dispatch_confirmation_number,
            },
            data: { status: "failed" },
            expect: { minRows: 1 },
          },
        ],
      })
    } catch (err) {
      if (isPreconditionFailed(err)) continue
      throw err
    }
    const dhl = row.backend === "dhl_express"
    const portal = dhl ? "MyDHL+" : "the carrier portal"
    const booking = row.dispatch_confirmation_number
      ? `pickup ${row.dispatch_confirmation_number}`
      : "the pickup"
    await report(
      ctx,
      row,
      `A ${dhl ? "DHL Express" : "carrier"} pickup cancel for ${row.pickup_date} was interrupted: check in ${portal} whether ${booking} is still booked, and cancel it there if no parcel goes that day`,
    )
    settled++
  }
  return settled
}
