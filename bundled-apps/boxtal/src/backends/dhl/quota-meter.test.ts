// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL daily quota (S26, DT-8): rates stop at 60 percent of the day's quota so creates,
// tracking and pickups keep the rest; a 429 refuses everything until the next UTC midnight; each
// UTC day starts at zero; the quota comes from the `dhl_quota_per_day` setting (empty = 250).
import { describe, expect, it } from "bun:test"
import { createMockDb, type MockDb } from "../../test-db"
import type { CarrierAdminCtx, CarrierCtx } from "../types"
import { quotaMeterFor } from "./quota-meter"
import { DHL_QUOTA_PER_DAY_DEFAULT, readDhlQuotaPerDay } from "./settings"

const noFetch: CarrierCtx["fetch"] = async () => {
  throw new Error("no fetch in quota tests")
}

function ctxOver(db: CarrierAdminCtx["db"]): CarrierCtx {
  return { fetch: noFetch, connections: {}, db }
}

/** A settable UTC clock. */
function clock(iso: string) {
  let t = Date.parse(iso)
  return { now: () => t, set: (next: string) => (t = Date.parse(next)) }
}

const rowsOf = (db: MockDb) => db.__all("carrier_quota_usage")

describe("quotaMeterFor", () => {
  it("perDay 250: the 151st rates call is refused while other calls run to 250", async () => {
    const db = createMockDb()
    const c = clock("2026-12-16T10:00:00Z")
    const meter = quotaMeterFor(ctxOver(db), "dhl_express", 250, c.now)
    for (let i = 0; i < 150; i++) expect(await meter.before("rates")).toEqual({ allowed: true })
    expect(await meter.before("rates")).toEqual({
      allowed: false,
      message: "DHL Express rates unavailable: daily API quota reached",
    })
    for (let i = 150; i < 250; i++) expect((await meter.before("other")).allowed).toBe(true)
    const refused = await meter.before("other")
    expect(refused.allowed).toBe(false)
    expect(rowsOf(db)).toHaveLength(1)
    expect(rowsOf(db)[0]).toMatchObject({
      backend: "dhl_express",
      day: "2026-12-16",
      calls_rates: 150,
      calls_other: 100,
    })
  })

  it("a 429 refuses both kinds until the next UTC midnight, then allows", async () => {
    const db = createMockDb()
    const c = clock("2026-12-16T22:30:00Z")
    const meter = quotaMeterFor(ctxOver(db), "dhl_express", 250, c.now)
    expect((await meter.before("other")).allowed).toBe(true)
    await meter.exhausted()
    expect(rowsOf(db)[0]?.exhausted_until).toBe("2026-12-17T00:00:00.000Z")
    expect((await meter.before("rates")).allowed).toBe(false)
    expect((await meter.before("other")).allowed).toBe(false)
    c.set("2026-12-16T23:59:59Z")
    expect((await meter.before("other")).allowed).toBe(false)
    c.set("2026-12-17T00:00:01Z")
    expect((await meter.before("rates")).allowed).toBe(true)
    expect((await meter.before("other")).allowed).toBe(true)
  })

  it("a 429 with a resume time refuses until then only, not until midnight (B-5)", async () => {
    const db = createMockDb()
    const c = clock("2026-12-16T09:00:00Z")
    const meter = quotaMeterFor(ctxOver(db), "dhl_express", 250, c.now)
    await meter.exhausted(Date.parse("2026-12-16T09:02:00Z"))
    expect(rowsOf(db)[0]?.exhausted_until).toBe("2026-12-16T09:02:00.000Z")
    expect((await meter.before("other")).allowed).toBe(false)
    c.set("2026-12-16T09:02:01Z")
    expect((await meter.before("other")).allowed).toBe(true)
  })

  it("parallel calls in one run lose no count (B-4)", async () => {
    const db = createMockDb()
    const meter = quotaMeterFor(ctxOver(db), "dhl_express", 250, clock("2026-12-16T08:00:00Z").now)
    await Promise.all(Array.from({ length: 10 }, () => meter.before("rates")))
    // A second meter over the same rows (another call site in the same run) shares the order.
    const other = quotaMeterFor(ctxOver(db), "dhl_express", 250, clock("2026-12-16T08:00:00Z").now)
    await Promise.all([meter.before("other"), other.before("other"), other.before("rates")])
    expect(rowsOf(db)).toHaveLength(1)
    expect(rowsOf(db)[0]).toMatchObject({ calls_rates: 11, calls_other: 2 })
  })

  it("a 429 before any call that day still records the stop", async () => {
    const db = createMockDb()
    const meter = quotaMeterFor(ctxOver(db), "dhl_express", 250, clock("2026-12-16T08:00:00Z").now)
    await meter.exhausted()
    expect((await meter.before("other")).allowed).toBe(false)
  })

  it("a new UTC day starts at zero", async () => {
    const db = createMockDb()
    const c = clock("2026-12-16T23:00:00Z")
    const meter = quotaMeterFor(ctxOver(db), "dhl_express", 10, c.now)
    for (let i = 0; i < 6; i++) await meter.before("rates")
    expect((await meter.before("rates")).allowed).toBe(false)
    c.set("2026-12-17T00:00:00Z")
    expect((await meter.before("rates")).allowed).toBe(true)
    expect(rowsOf(db).map((r) => [r.day, r.calls_rates])).toEqual([
      ["2026-12-16", 6],
      ["2026-12-17", 1],
    ])
  })

  it("each backend counts on its own row", async () => {
    const db = createMockDb({
      seed: {
        carrier_quota_usage: [
          { id: "q1", backend: "boxtal", day: "2026-12-16", calls_rates: 999, calls_other: 999 },
        ],
      },
    })
    const meter = quotaMeterFor(ctxOver(db), "dhl_express", 250, clock("2026-12-16T09:00:00Z").now)
    expect((await meter.before("rates")).allowed).toBe(true)
  })

  it("a unique conflict on the day's first insert re-reads and updates the winner's row", async () => {
    const db = createMockDb()
    const racing: CarrierAdminCtx["db"] = {
      findMany: (e, o) => db.findMany(e, o),
      update: (e, id, d) => db.update(e, id, d),
      delete: (e, id) => db.delete(e, id),
      insert: async (e, _d) => {
        // Another run inserted the day's row between our read and our insert.
        await db.insert(e, {
          backend: "dhl_express",
          day: "2026-12-16",
          calls_rates: 3,
          calls_other: 0,
        })
        throw new Error('duplicate key value violates unique constraint "carrier_quota_usage_uq"')
      },
    }
    const meter = quotaMeterFor(
      ctxOver(racing),
      "dhl_express",
      250,
      clock("2026-12-16T09:00:00Z").now,
    )
    expect((await meter.before("rates")).allowed).toBe(true)
    expect(rowsOf(db)).toHaveLength(1)
    expect(rowsOf(db)[0]?.calls_rates).toBe(4)
  })

  it("a ctx without db makes the meter throw (the client sends nothing)", async () => {
    const meter = quotaMeterFor({ fetch: noFetch, connections: {} }, "dhl_express", 250)
    await expect(meter.before("rates")).rejects.toThrow()
  })
})

describe("readDhlQuotaPerDay", () => {
  const withSetting = (value: unknown) =>
    ctxOver(
      createMockDb({
        seed: { app_config: [{ id: "c1", key: "dhl_quota_per_day", value }] },
      }),
    )

  it("unset or empty -> 250", async () => {
    expect(DHL_QUOTA_PER_DAY_DEFAULT).toBe(250)
    expect(await readDhlQuotaPerDay(ctxOver(createMockDb()))).toBe(250)
    expect(await readDhlQuotaPerDay(withSetting(""))).toBe(250)
    expect(await readDhlQuotaPerDay({ fetch: noFetch, connections: {} })).toBe(250)
  })

  it('"100" and 100 -> 100', async () => {
    expect(await readDhlQuotaPerDay(withSetting("100"))).toBe(100)
    expect(await readDhlQuotaPerDay(withSetting(100))).toBe(100)
  })

  it("junk or non-positive -> 250", async () => {
    for (const v of ["abc", 0, -5, "1.5x", null, { n: 1 }]) {
      expect(await readDhlQuotaPerDay(withSetting(v))).toBe(250)
    }
  })
})
