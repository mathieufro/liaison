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
