// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL Express settings, read from the app's `app_config` key/value rows through the carrier
// ctx (A34: DHL code never imports the neutral settings module). Empty string = unset.

import type { CarrierCtx } from "../types"

export const DHL_QUOTA_PER_DAY_KEY = "dhl_quota_per_day"
/** DHL's default daily API quota for a MyDHL API key. */
export const DHL_QUOTA_PER_DAY_DEFAULT = 250

async function configValue(ctx: CarrierCtx, key: string): Promise<unknown> {
  if (!ctx.db) return undefined
  const rows = await ctx.db.findMany("app_config", { where: { key }, limit: 1 })
  const row: unknown = rows[0]
  if (typeof row !== "object" || row === null || !("value" in row)) return undefined
  return row.value
}

/** A positive whole number from a stored number or numeric string, else null. */
function positiveInt(v: unknown): number | null {
  const n =
    typeof v === "number" ? v : typeof v === "string" && /^\s*\d+\s*$/.test(v) ? Number(v) : NaN
  return Number.isInteger(n) && n > 0 ? n : null
}

/** The connection's daily DHL API quota (`dhl_quota_per_day`); unset, empty or junk = 250. */
export async function readDhlQuotaPerDay(ctx: CarrierCtx): Promise<number> {
  return positiveInt(await configValue(ctx, DHL_QUOTA_PER_DAY_KEY)) ?? DHL_QUOTA_PER_DAY_DEFAULT
}

export const DHL_PICKUP_MODE_KEY = "dhl_pickup_mode"
export type DhlPickupMode = "book_automatically" | "regular_daily"

/** How DHL collects: a pickup booked with the day's first label (default) or a regular daily
 *  pickup the org already has. Unset, empty or junk = `book_automatically`. */
export async function readDhlPickupMode(ctx: CarrierCtx): Promise<DhlPickupMode> {
  const v = await configValue(ctx, DHL_PICKUP_MODE_KEY)
  return v === "regular_daily" ? "regular_daily" : "book_automatically"
}

export const SHIPPER_EORI_KEY = "shipper_eori"
export const DHL_SDT_NUMBERS_KEY = "dhl_sdt_numbers"

function text(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null
}

/** The shipper's EORI number (`shipper_eori`), or null when unset or empty (A11, A15). */
export async function readShipperEori(ctx: CarrierCtx): Promise<string | null> {
  return text(await configValue(ctx, SHIPPER_EORI_KEY))
}

/** The per-destination SDT numbers (`dhl_sdt_numbers`: ISO2 -> number); unset or junk = {}. */
export async function readDhlSdtNumbers(ctx: CarrierCtx): Promise<Record<string, string>> {
  let v = await configValue(ctx, DHL_SDT_NUMBERS_KEY)
  if (typeof v === "string") {
    try {
      v = JSON.parse(v)
    } catch {
      return {}
    }
  }
  const out: Record<string, string> = {}
  if (typeof v !== "object" || v === null || Array.isArray(v)) return out
  for (const [country, num] of Object.entries(v)) {
    const n = text(num)
    if (/^[A-Za-z]{2}$/.test(country) && n) out[country.toUpperCase()] = n
  }
  return out
}
