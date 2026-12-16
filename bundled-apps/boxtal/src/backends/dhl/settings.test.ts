// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL settings (C8): each key's validator (the refusal names the field), "" clears a key,
// lists are normalised, and every reader falls back to its default on unset, empty or junk.
import { describe, expect, it } from "bun:test"
import { createMockDb } from "../../test-db"
import type { CarrierCtx } from "../types"
import {
  DHL_SETTING_DEFAULTS,
  readDhlDdpMarkets,
  readDhlImportExpressEnabled,
  readDhlInsurance,
  readDhlPickupCloseTime,
  readDhlPickupLocation,
  validateDhlSetting,
} from "./settings"

function ctxWith(rows: Array<{ key: string; value: unknown }>): CarrierCtx {
  return {
    fetch: async () => ({ status: 500, headers: {}, body: "" }),
    connections: {},
    db: createMockDb({ seed: { app_config: rows.map((r, i) => ({ id: `c${i}`, ...r })) } }),
  }
}

function refusal(key: string, value: unknown): string | null {
  const r = validateDhlSetting(key, value)
  return r.ok ? null : r.message
}

describe("validators (C8)", () => {
  it("pickup close time: HH:MM, 24:00 refused", () => {
    expect(validateDhlSetting("dhl_pickup_close_time", "17:30")).toEqual({
      ok: true,
      value: "17:30",
    })
    expect(refusal("dhl_pickup_close_time", "24:00")).toMatch(/dhl_pickup_close_time/)
    expect(refusal("dhl_pickup_close_time", "9:00")).toMatch(/HH:MM/)
  })

  it("pickup location: at most 80 characters", () => {
    expect(validateDhlSetting("dhl_pickup_location", "Reception")).toEqual({
      ok: true,
      value: "Reception",
    })
    expect(refusal("dhl_pickup_location", "L".repeat(81))).toMatch(/dhl_pickup_location.*80/)
  })

  it("pickup mode: the two modes only", () => {
    expect(validateDhlSetting("dhl_pickup_mode", "regular_daily").ok).toBe(true)
    expect(refusal("dhl_pickup_mode", "weekly")).toMatch(/dhl_pickup_mode/)
  })

  it("DDP markets: an ISO list, normalised; a non-ISO entry refused", () => {
    expect(validateDhlSetting("dhl_ddp_markets", [" us", "GB", "us"])).toEqual({
      ok: true,
      value: ["GB", "US"],
    })
    expect(validateDhlSetting("dhl_ddp_markets", "ch, no")).toEqual({
      ok: true,
      value: ["CH", "NO"],
    })
    expect(refusal("dhl_ddp_markets", ["USA"])).toMatch(/dhl_ddp_markets/)
  })

  it("shipper EORI: at most 35 characters, upper case, no spaces", () => {
    expect(validateDhlSetting("shipper_eori", " fr 123 ")).toEqual({ ok: true, value: "FR123" })
    expect(refusal("shipper_eori", `FR${"1".repeat(34)}`)).toMatch(/shipper_eori.*35/)
  })

  it("SDT numbers: ISO2 -> number of at most 35", () => {
    expect(validateDhlSetting("dhl_sdt_numbers", { gb: "GB123", NO: " VOEC1 " })).toEqual({
      ok: true,
      value: { GB: "GB123", NO: "VOEC1" },
    })
    expect(refusal("dhl_sdt_numbers", { GBR: "x" })).toMatch(/dhl_sdt_numbers/)
    expect(refusal("dhl_sdt_numbers", { GB: "1".repeat(36) })).toMatch(/35/)
  })

  it("insurance: off, or above a threshold in a currency", () => {
    expect(validateDhlSetting("dhl_insurance", { mode: "off" })).toEqual({
      ok: true,
      value: { mode: "off", threshold: 0, currency: "EUR" },
    })
    expect(
      validateDhlSetting("dhl_insurance", {
        mode: "above_threshold",
        threshold: 500,
        currency: "eur",
      }),
    ).toEqual({ ok: true, value: { mode: "above_threshold", threshold: 500, currency: "EUR" } })
    expect(
      refusal("dhl_insurance", { mode: "above_threshold", threshold: -1, currency: "EUR" }),
    ).toMatch(/dhl_insurance/)
  })

  it("quota, import express and the enabled backends", () => {
    expect(refusal("dhl_quota_per_day", 0)).toMatch(/dhl_quota_per_day/)
    expect(validateDhlSetting("dhl_quota_per_day", "500")).toEqual({ ok: true, value: 500 })
    expect(refusal("dhl_import_express_enabled", "yes")).toMatch(/dhl_import_express_enabled/)
    expect(validateDhlSetting("backends_enabled", ["dhl_express"])).toEqual({
      ok: true,
      value: ["dhl_express"],
    })
    expect(refusal("backends_enabled", ["ups"])).toMatch(/backends_enabled/)
  })

  it('"" clears any key; an unknown key is refused', () => {
    for (const key of Object.keys(DHL_SETTING_DEFAULTS)) {
      expect(validateDhlSetting(key, "")).toEqual({ ok: true, value: "" })
    }
    expect(refusal("dhl_colour", "red")).toMatch(/dhl_colour/)
  })
})

describe("readers fall back to their defaults", () => {
  it("unset", async () => {
    const ctx = ctxWith([])
    expect(await readDhlPickupCloseTime(ctx)).toBe("18:00")
    expect(await readDhlPickupLocation(ctx)).toBeNull()
    expect(await readDhlDdpMarkets(ctx)).toEqual([])
    expect(await readDhlInsurance(ctx)).toEqual({ mode: "off", threshold: 0, currency: "EUR" })
    expect(await readDhlImportExpressEnabled(ctx)).toBe(false)
  })

  it("empty or junk", async () => {
    const ctx = ctxWith([
      { key: "dhl_pickup_close_time", value: "" },
      { key: "dhl_ddp_markets", value: "not a list!" },
      { key: "dhl_insurance", value: { mode: "always" } },
      { key: "dhl_import_express_enabled", value: "true" },
    ])
    expect(await readDhlPickupCloseTime(ctx)).toBe("18:00")
    expect(await readDhlDdpMarkets(ctx)).toEqual([])
    expect(await readDhlInsurance(ctx)).toEqual({ mode: "off", threshold: 0, currency: "EUR" })
    expect(await readDhlImportExpressEnabled(ctx)).toBe(false)
  })

  it("set", async () => {
    const ctx = ctxWith([
      { key: "dhl_pickup_close_time", value: "16:45" },
      { key: "dhl_pickup_location", value: "Loading dock" },
      { key: "dhl_ddp_markets", value: ["GB"] },
      { key: "dhl_insurance", value: { mode: "above_threshold", threshold: 300, currency: "EUR" } },
      { key: "dhl_import_express_enabled", value: true },
    ])
    expect(await readDhlPickupCloseTime(ctx)).toBe("16:45")
    expect(await readDhlPickupLocation(ctx)).toBe("Loading dock")
    expect(await readDhlDdpMarkets(ctx)).toEqual(["GB"])
    expect(await readDhlInsurance(ctx)).toEqual({
      mode: "above_threshold",
      threshold: 300,
      currency: "EUR",
    })
    expect(await readDhlImportExpressEnabled(ctx)).toBe(true)
  })
})
