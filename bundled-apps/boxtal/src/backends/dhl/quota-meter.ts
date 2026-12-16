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
// CAVEAT: the app db bridge has no atomic increment (no UPDATE ... RETURNING for apps). Inside
// one run every meter over the same db handle reads and writes one call at a time, so parallel
// calls of a fan-out lose no count; two concurrent runs can still both read N and both write
// N+1: the counter is approximate across runs. DHL's own 429 is the hard stop.

import type { BackendId, CarrierCtx } from "../types"

/** `rates` for POST /rates (kept to 60 percent of the quota), `other` for everything else. */
export type DhlCallKind = "rates" | "other"

export type QuotaDecision = { allowed: true } | { allowed: false; message: string }

export interface QuotaMeter {
  /** Count one call of `kind`, or refuse it. A throw (the row could not be read) means unknown. */
  before(kind: DhlCallKind): Promise<QuotaDecision>
  /**
   * DHL answered 429: refuse every call until `untilMs` (DHL's Retry-After) when given, else
   * until the next UTC midnight (the daily reset, unverified: OPEN-4).
   */
  exhausted(untilMs?: number): Promise<void>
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

/**
 * The read-then-write chain per run (keyed by the run's db handle): parallel DHL calls inside
 * one run (a quote fan-out, quote_batch) count one after the other and lose no update.
 */
const queues = new WeakMap<object, Promise<void>>()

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

  async function countOne(kind: DhlCallKind): Promise<QuotaDecision> {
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
  }

  /** One read-then-write at a time over this run's rows, whichever meter asks. */
  function serial<T>(step: () => Promise<T>): Promise<T> {
    const key = ctx.db ?? ctx
    const previous = queues.get(key) ?? Promise.resolve()
    const run = previous.then(step, step)
    queues.set(
      key,
      run.then(
        () => undefined,
        () => undefined,
      ),
    )
    return run
  }

  return {
    before(kind) {
      return serial(() => countOne(kind))
    },
    exhausted(untilMs) {
      return serial(async () => {
        const t = now()
        const day = utcDay(t)
        const until =
          untilMs !== undefined && untilMs > t
            ? new Date(untilMs).toISOString()
            : nextUtcMidnight(t)
        await upsert(day, await today(day), () => ({ exhausted_until: until }))
      })
    },
  }
}

/** Today's usage as the settings card shows it (read only, no write path). */
export interface QuotaUsage {
  /** Calls counted today (UTC day), rates and other. */
  used: number
  per_day: number
  /** When calls may resume (ISO), while DHL said the quota is spent or the rates share is used. */
  exhausted_until: string | null
  /** Rates (quotes) are paused for the day: the rates share is used up. */
  rates_paused: boolean
}

/**
 * The stored counter for today, never an estimate (charter: "the number shown is the stored
 * counter"). `exhausted_until` is DHL's own stop while it holds, else the next UTC midnight once
 * the day's calls reach the allowance.
 */
export async function readQuotaUsage(
  ctx: CarrierCtx,
  backendId: BackendId,
  perDay: number,
  nowMs: number = Date.now(),
): Promise<QuotaUsage> {
  const rows = ctx.db
    ? await ctx.db.findMany(TABLE, { where: { backend: backendId, day: utcDay(nowMs) }, limit: 1 })
    : []
  const row = readRow(rows[0])
  const used = (row?.calls_rates ?? 0) + (row?.calls_other ?? 0)
  const stopped =
    row?.exhausted_until && Date.parse(row.exhausted_until) > nowMs ? row.exhausted_until : null
  const ratesPaused = stopped != null || used >= RATES_SHARE * perDay
  return {
    used,
    per_day: perDay,
    exhausted_until: stopped ?? (used >= perDay || ratesPaused ? nextUtcMidnight(nowMs) : null),
    rates_paused: ratesPaused,
  }
}
