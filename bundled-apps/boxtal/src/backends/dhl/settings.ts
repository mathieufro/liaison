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

// — every DHL setting (C8): keys, defaults, validators, readers —

export type DhlInsurance = {
  mode: "off" | "above_threshold"
  threshold: number
  currency: string
}

const INSURANCE_OFF: DhlInsurance = { mode: "off", threshold: 0, currency: "EUR" }

/** Each key's value when unset (`null` = no value: the location, the EORI, every backend on). */
export const DHL_SETTING_DEFAULTS = {
  dhl_pickup_mode: "book_automatically",
  dhl_pickup_close_time: "18:00",
  dhl_pickup_location: null,
  dhl_ddp_markets: [],
  dhl_insurance: INSURANCE_OFF,
  dhl_import_express_enabled: false,
  dhl_quota_per_day: DHL_QUOTA_PER_DAY_DEFAULT,
  shipper_eori: null,
  dhl_sdt_numbers: {},
  backends_enabled: null,
} as const satisfies Record<string, unknown>

export type DhlSettingKey = keyof typeof DHL_SETTING_DEFAULTS

export function isDhlSettingKey(key: string): key is DhlSettingKey {
  return Object.hasOwn(DHL_SETTING_DEFAULTS, key)
}

export type SettingCheck = { ok: true; value: unknown } | { ok: false; message: string }

const KNOWN_BACKENDS = new Set(["boxtal", "dhl_express"])

function isoList(v: unknown): string[] | null {
  const items = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : null
  if (!items) return null
  const out = new Set<string>()
  for (const item of items) {
    if (typeof item !== "string") return null
    const code = item.trim().toUpperCase()
    if (code === "") continue
    if (!/^[A-Z]{2}$/.test(code)) return null
    out.add(code)
  }
  return [...out].sort()
}

/**
 * One DHL setting checked and normalised; "" clears any key (B1-3: empty string = unset). The
 * refusal names the key, so a settings form or an agent knows which field to fix.
 */
export function validateDhlSetting(key: string, value: unknown): SettingCheck {
  const bad = (why: string): SettingCheck => ({ ok: false, message: `${key}: ${why}` })
  if (!isDhlSettingKey(key)) return bad("not a DHL Express setting")
  if (value === "") return { ok: true, value: "" }
  switch (key) {
    case "dhl_pickup_mode":
      return value === "book_automatically" || value === "regular_daily"
        ? { ok: true, value }
        : bad("must be book_automatically or regular_daily")
    case "dhl_pickup_close_time":
      return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim())
        ? { ok: true, value: value.trim() }
        : bad("must be a local time HH:MM, 00:00 to 23:59")
    case "dhl_pickup_location": {
      if (typeof value !== "string") return bad("must be text")
      const v = value.trim()
      return v.length <= 80 ? { ok: true, value: v } : bad("must be at most 80 characters")
    }
    case "dhl_ddp_markets": {
      const list = isoList(value)
      return list ? { ok: true, value: list } : bad("must be a list of 2-letter country codes")
    }
    case "dhl_insurance": {
      if (typeof value !== "object" || value === null)
        return bad("must be {mode, threshold, currency}")
      const mode = "mode" in value ? value.mode : undefined
      if (mode === "off") return { ok: true, value: INSURANCE_OFF }
      if (mode !== "above_threshold") return bad("mode must be off or above_threshold")
      const threshold = "threshold" in value ? Number(value.threshold) : Number.NaN
      const currency =
        "currency" in value && typeof value.currency === "string"
          ? value.currency.trim().toUpperCase()
          : ""
      if (!Number.isFinite(threshold) || threshold < 0) return bad("threshold must be 0 or more")
      if (!/^[A-Z]{3}$/.test(currency)) return bad("currency must be a 3-letter code")
      return { ok: true, value: { mode, threshold, currency } }
    }
    case "dhl_import_express_enabled":
      return typeof value === "boolean" ? { ok: true, value } : bad("must be true or false")
    case "dhl_quota_per_day": {
      const n = positiveInt(value)
      return n ? { ok: true, value: n } : bad("must be a whole number above 0")
    }
    case "shipper_eori": {
      if (typeof value !== "string") return bad("must be text")
      const v = value.replace(/\s+/g, "").toUpperCase()
      return v.length <= 35 ? { ok: true, value: v } : bad("must be at most 35 characters")
    }
    case "dhl_sdt_numbers": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return bad("must map 2-letter country codes to numbers")
      }
      const out: Record<string, string> = {}
      for (const [country, num] of Object.entries(value)) {
        const code = country.trim().toUpperCase()
        if (!/^[A-Z]{2}$/.test(code)) return bad(`${country} is not a 2-letter country code`)
        if (typeof num !== "string") return bad(`the ${code} number must be text`)
        const n = num.trim()
        if (n.length > 35) return bad(`the ${code} number must be at most 35 characters`)
        if (n !== "") out[code] = n
      }
      return { ok: true, value: out }
    }
    case "backends_enabled": {
      if (!Array.isArray(value)) return bad("must be a list of backend ids")
      const ids = [...new Set(value)]
      for (const id of ids) {
        if (typeof id !== "string" || !KNOWN_BACKENDS.has(id)) {
          return bad(`must name only ${[...KNOWN_BACKENDS].join(", ")}`)
        }
      }
      return { ok: true, value: ids }
    }
  }
}

/** A stored value as its effective setting: the default when unset, empty or invalid. */
export function effectiveDhlSetting(key: DhlSettingKey, stored: unknown): unknown {
  if (stored === undefined || stored === null || stored === "") return DHL_SETTING_DEFAULTS[key]
  const check = validateDhlSetting(key, stored)
  if (!check.ok || check.value === "") return DHL_SETTING_DEFAULTS[key]
  if (key === "backends_enabled" && Array.isArray(check.value) && check.value.length === 0) {
    return DHL_SETTING_DEFAULTS[key]
  }
  if (key === "shipper_eori" && check.value === "") return null
  return check.value
}

async function effective(ctx: CarrierCtx, key: DhlSettingKey): Promise<unknown> {
  return effectiveDhlSetting(key, await configValue(ctx, key))
}

/** The pickup's latest collection time (`HH:MM`, local), default 18:00 (DT-7). */
export async function readDhlPickupCloseTime(ctx: CarrierCtx): Promise<string> {
  const v = await effective(ctx, "dhl_pickup_close_time")
  return typeof v === "string" ? v : DHL_SETTING_DEFAULTS.dhl_pickup_close_time
}

/** Where the courier finds the parcels, or null. */
export async function readDhlPickupLocation(ctx: CarrierCtx): Promise<string | null> {
  const v = await effective(ctx, "dhl_pickup_location")
  return typeof v === "string" && v !== "" ? v : null
}

/** Destinations shipped DDP (D5); default none: DAP everywhere. */
export async function readDhlDdpMarkets(ctx: CarrierCtx): Promise<string[]> {
  const v = await effective(ctx, "dhl_ddp_markets")
  return Array.isArray(v) ? v.filter((c): c is string => typeof c === "string") : []
}

/** The cover policy (D6); default off. */
export async function readDhlInsurance(ctx: CarrierCtx): Promise<DhlInsurance> {
  const v = await effective(ctx, "dhl_insurance")
  const check = validateDhlSetting("dhl_insurance", v)
  if (!check.ok || typeof check.value !== "object" || check.value === null) return INSURANCE_OFF
  const c = check.value
  return "mode" in c && c.mode === "above_threshold" && "threshold" in c && "currency" in c
    ? { mode: "above_threshold", threshold: Number(c.threshold), currency: String(c.currency) }
    : INSURANCE_OFF
}

/** Whether the account has DHL Import Express (returns from abroad, S24); default false. */
export async function readDhlImportExpressEnabled(ctx: CarrierCtx): Promise<boolean> {
  return (await effective(ctx, "dhl_import_express_enabled")) === true
}
