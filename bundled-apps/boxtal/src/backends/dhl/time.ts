// SPDX-License-Identifier: FSL-1.1-ALv2
//
// DHL's `plannedShippingDateAndTime`: the local date and time the parcel is handed over, with
// the sender's UTC offset (`YYYY-MM-DDTHH:MM:SS GMT+hh:mm`, at most 29 characters). DHL reads
// "now" as a past time, so the value is now + 15 minutes, or the next business day at the
// pickup close time once the offer's cutoff has passed (or on a weekend). Never more than 10
// days ahead.
//
// The offset comes from a pure European rule keyed by the sender country (WET, CET, EET with
// the EU switch on the last Sundays of March and October at 01:00 UTC). A sender country
// outside the rule has no offset: the DHL preflight refuses it, naming the country.

/** DHL's prose example has a space before `GMT`; the schema example has none (pinned live). */
export const PLANNED_FORMAT_WITH_SPACE = true

/** The lead time before a planned shipping time (DHL refuses a time in the past). */
export const PLANNED_LEAD_MS = 15 * 60 * 1000
/** The pickup close time used when the org has not set one. */
export const DEFAULT_CLOSE_TIME = "18:00"
const MAX_DAYS_AHEAD = 10

const WET = ["GB", "IE", "PT", "FO", "IS"] as const
const EET = ["FI", "EE", "LV", "LT", "RO", "BG", "GR", "CY", "UA", "MD"] as const
const CET = [
  "FR",
  "DE",
  "BE",
  "NL",
  "LU",
  "IT",
  "ES",
  "AT",
  "CH",
  "PL",
  "CZ",
  "SK",
  "HU",
  "SI",
  "HR",
  "DK",
  "SE",
  "NO",
  "MT",
  "MC",
  "LI",
  "AD",
  "SM",
  "VA",
  "AL",
  "BA",
  "ME",
  "MK",
  "RS",
] as const

function standardOffsetHours(country: string): number | null {
  const c = country.trim().toUpperCase()
  if ((CET as readonly string[]).includes(c)) return 1
  if ((WET as readonly string[]).includes(c)) return 0
  if ((EET as readonly string[]).includes(c)) return 2
  return null
}

/** The last Sunday of `month` (0-based) in `year` at 01:00 UTC. */
function lastSundayOneUtc(year: number, month: number): number {
  const lastDay = new Date(Date.UTC(year, month + 1, 0))
  const back = lastDay.getUTCDay()
  return Date.UTC(year, month, lastDay.getUTCDate() - back, 1, 0, 0)
}

/** Whether EU summer time is in force at this instant. */
function euSummerTime(utcMs: number): boolean {
  const year = new Date(utcMs).getUTCFullYear()
  return utcMs >= lastSundayOneUtc(year, 2) && utcMs < lastSundayOneUtc(year, 9)
}

/** The sender's UTC offset in minutes at an instant; null = no rule for the country. */
export function senderOffsetMinutes(country: string, utcMs: number): number | null {
  const std = standardOffsetHours(country)
  if (std === null) return null
  return (std + (euSummerTime(utcMs) ? 1 : 0)) * 60
}

/** Whether the sender country has a time-zone rule (the preflight refuses one without). */
export function hasTimeZoneRule(country: string): boolean {
  return standardOffsetHours(country) !== null
}

function pad(n: number): string {
  return String(n).padStart(2, "0")
}

function hhmm(text: string | null | undefined): { h: number; m: number } | null {
  const match = /(\d{2}):(\d{2})/.exec(text ?? "")
  if (!match) return null
  const h = Number(match[1])
  const m = Number(match[2])
  return h <= 23 && m <= 59 ? { h, m } : null
}

function formatLocal(localMs: number, offsetMin: number): string {
  const d = new Date(localMs)
  const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  const sign = offsetMin < 0 ? "-" : "+"
  const abs = Math.abs(offsetMin)
  const offset = `GMT${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  return `${date}T${time}${PLANNED_FORMAT_WITH_SPACE ? " " : ""}${offset}`
}

export interface PlannedOptions {
  /** The offer's local pickup cutoff (`HH:MM`, or a local date-time carrying it). */
  cutoff?: string | null
  /** The pickup close time (`HH:MM`, local); default 18:00. */
  closeTime?: string | null
  /**
   * A return: the sender is the customer abroad. Without a time-zone rule for that country it
   * plans the next business day at 12:00 GMT+00:00 instead of none (GAP-P3-TZ, P4 T12; the day
   * DHL reads is the hand-over day, UNVERIFIED against the sandbox until T18).
   */
  isReturn?: boolean
}

/** A return sender without a rule: the next business day (UTC) at 12:00 GMT+00:00. */
function returnFallback(nowMs: number): string | null {
  const now = new Date(nowMs)
  for (let day = 1; day <= MAX_DAYS_AHEAD; day++) {
    const next = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + day, 12, 0),
    )
    const wd = next.getUTCDay()
    if (wd === 0 || wd === 6) continue
    return formatLocal(next.getTime(), 0)
  }
  return null
}

/**
 * The planned shipping date and time for a sender in `senderCountry`, or null when the country
 * has no time-zone rule (a return then falls back, `isReturn`). Always later than now; at most 10 days ahead.
 */
export function plannedShippingDateAndTime(
  nowMs: number,
  senderCountry: string,
  opts: PlannedOptions = {},
): string | null {
  const nowOffset = senderOffsetMinutes(senderCountry, nowMs)
  if (nowOffset === null) return opts.isReturn ? returnFallback(nowMs) : null
  const candidateUtc = nowMs + PLANNED_LEAD_MS
  const candidateOffset = senderOffsetMinutes(senderCountry, candidateUtc) ?? nowOffset
  const local = new Date(candidateUtc + candidateOffset * 60_000)
  const weekday = local.getUTCDay()
  const cutoff = hhmm(opts.cutoff)
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes()
  const pastCutoff = cutoff !== null && minutes > cutoff.h * 60 + cutoff.m
  const sameDayClose = hhmm(opts.closeTime) ?? hhmm(DEFAULT_CLOSE_TIME) ?? { h: 18, m: 0 }
  const pastClose = minutes > sameDayClose.h * 60 + sameDayClose.m
  if (weekday !== 0 && weekday !== 6 && !pastCutoff && !pastClose) {
    return formatLocal(local.getTime(), candidateOffset)
  }
  // The next business day at the close time.
  const close = sameDayClose
  for (let day = 1; day <= MAX_DAYS_AHEAD; day++) {
    const next = new Date(
      Date.UTC(
        local.getUTCFullYear(),
        local.getUTCMonth(),
        local.getUTCDate() + day,
        close.h,
        close.m,
      ),
    )
    const wd = next.getUTCDay()
    if (wd === 0 || wd === 6) continue
    const offset = senderOffsetMinutes(senderCountry, next.getTime() - candidateOffset * 60_000)
    return formatLocal(next.getTime(), offset ?? candidateOffset)
  }
  return null
}

/** The UTC instant a planned value stands for (tests and the preflight's sanity check). */
export function plannedToUtcMs(planned: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2}) ?GMT([+-])(\d{2}):(\d{2})$/.exec(
    planned,
  )
  if (!m) return null
  const local = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  )
  const offset = (Number(m[8]) * 60 + Number(m[9])) * (m[7] === "-" ? -1 : 1)
  return local - offset * 60_000
}
