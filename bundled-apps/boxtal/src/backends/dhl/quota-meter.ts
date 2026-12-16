// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL Express daily API quota (S26, DT-8), asked by the DHL client before every request and
// told when DHL answers 429.
//
// One `carrier_quota_usage` row per backend and UTC day counts the calls. Rates (the interactive,
// fan-out path) are allowed while the day's total is under 60 percent of the quota, so creates,
// tracking and pickups always keep 40 percent; every other call is allowed under the full quota.
// After a 429 the row's `exhausted_until` (next 00:00 UTC; DHL's reset time is unverified,
// OPEN-4) refuses every call.
//
// CAVEAT: the app db bridge has no atomic increment, so two concurrent runs can both read N and
// both write N+1: the counter is approximate under concurrency. DHL's own 429 is the hard stop.

import type { BackendId, CarrierCtx } from "../types"

/** `rates` for POST /rates (kept to 60 percent of the quota), `other` for everything else. */
export type DhlCallKind = "rates" | "other"

export type QuotaDecision = { allowed: true } | { allowed: false; message: string }

export interface QuotaMeter {
  /** Count one call of `kind`, or refuse it. A throw (the row could not be read) means unknown. */
  before(kind: DhlCallKind): Promise<QuotaDecision>
  /** DHL answered 429: refuse every call until the quota resets. */
  exhausted(): Promise<void>
}

const TABLE = "carrier_quota_usage"
/** The share of the day's quota rates may use. */
export const RATES_SHARE = 0.6

const REFUSED: Readonly<Record<DhlCallKind, string>> = {
  rates: "DHL Express rates unavailable: daily API quota reached",
  other: "DHL Express unavailable: daily API quota reached, it resets at midnight UTC",
}

interface UsageRow {
  id: string
  calls_rates: number
  calls_other: number
  exhausted_until: string | null
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0
}

function readRow(raw: unknown): UsageRow | null {
  if (typeof raw !== "object" || raw === null) return null
  const o: Record<string, unknown> = { ...raw }
  if (typeof o.id !== "string") return null
  return {
    id: o.id,
    calls_rates: num(o.calls_rates),
    calls_other: num(o.calls_other),
    exhausted_until: typeof o.exhausted_until === "string" ? o.exhausted_until : null,
  }
}

/** The bridge's unique-violation text (kept local: DHL code imports no neutral module). */
function isUniqueViolation(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /\b23505\b/.test(msg) || /duplicate key value violates unique constraint/i.test(msg)
}

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

function nextUtcMidnight(ms: number): string {
  const d = new Date(ms)
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString()
}

export function quotaMeterFor(
  ctx: CarrierCtx,
  backendId: BackendId,
  perDay: number,
  now: () => number = () => Date.now(),
): QuotaMeter {
  const db = () => {
    if (!ctx.db) throw new Error("the DHL quota meter needs the app's rows (ctx.db)")
    return ctx.db
  }

  async function today(day: string): Promise<UsageRow | null> {
    const rows = await db().findMany(TABLE, { where: { backend: backendId, day }, limit: 1 })
    return readRow(rows[0])
  }

  /** Write `patch` onto the day's row, inserting it when absent (a lost insert race updates). */
  async function upsert(
    day: string,
    row: UsageRow | null,
    patch: (r: UsageRow | null) => Record<string, unknown>,
  ): Promise<void> {
    if (row) {
      await db().update(TABLE, row.id, patch(row))
      return
    }
    try {
      await db().insert(TABLE, { backend: backendId, day, ...patch(null) })
    } catch (err) {
      if (!isUniqueViolation(err)) throw err
      const winner = await today(day)
      if (!winner) throw err
      await db().update(TABLE, winner.id, patch(winner))
    }
  }

  return {
    async before(kind) {
      const t = now()
      const day = utcDay(t)
      const row = await today(day)
      if (row?.exhausted_until && Date.parse(row.exhausted_until) > t) {
        return { allowed: false, message: REFUSED[kind] }
      }
      const used = (row?.calls_rates ?? 0) + (row?.calls_other ?? 0)
      const cap = kind === "rates" ? RATES_SHARE * perDay : perDay
      if (used >= cap) return { allowed: false, message: REFUSED[kind] }
      const field = kind === "rates" ? "calls_rates" : "calls_other"
      await upsert(day, row, (r) => ({
        [field]: ((kind === "rates" ? r?.calls_rates : r?.calls_other) ?? 0) + 1,
      }))
      return { allowed: true }
    },
    async exhausted() {
      const t = now()
      const day = utcDay(t)
      const until = nextUtcMidnight(t)
      await upsert(day, await today(day), () => ({ exhausted_until: until }))
    },
  }
}
