// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The settings page's "Show DHL Express offers sold by Boxtal" switch reads whether the person may
// change it: the switch is then disabled with the reason instead of refused on click. A
// ctx that cannot tell (no hasScope, or it fails) answers false, the safe side.
import { describe, expect, it } from "bun:test"
import { settingsCarrierPolicyGet, settingsCarrierPolicySet, settingsDhlSet } from "./settings"
import { createMockDb } from "./test-db"

const ctxWith = (hasScope?: (scope: string) => Promise<boolean>) => ({
  db: createMockDb(),
  config: { get: async () => undefined, has: async () => false },
  ...(hasScope ? { hasScope } : {}),
})

describe("settings_carrier_policy_get", () => {
  it("a person holding shipping:catalog:write may change it", async () => {
    const asked: string[] = []
    const ctx = ctxWith(async (scope) => {
      asked.push(scope)
      return true
    })
    expect(await settingsCarrierPolicyGet(ctx)).toEqual({
      show_boxtal_dhl: false,
      can_change: true,
    })
    expect(asked).toEqual(["shipping:catalog:write"])
  })

  it("without the scope, without hasScope, or when it fails -> can_change false", async () => {
    expect((await settingsCarrierPolicyGet(ctxWith(async () => false))).can_change).toBe(false)
    expect((await settingsCarrierPolicyGet(ctxWith())).can_change).toBe(false)
    const failing = ctxWith(async () => {
      throw new Error("bridge down")
    })
    expect((await settingsCarrierPolicyGet(failing)).can_change).toBe(false)
  })

  it("reads back what the set wrote", async () => {
    const ctx = ctxWith(async () => true)
    await settingsCarrierPolicySet(ctx, { show_boxtal_dhl: true })
    expect((await settingsCarrierPolicyGet(ctx)).show_boxtal_dhl).toBe(true)
  })
})

// The cached quotes were priced under the old policy: which sellers quote, and whether Boxtal's
// DHL shows. A change expires them so the next sync prices every row again, instead of showing
// the old offers for up to 12 h.
describe("a policy change expires the cached quotes", () => {
  const QUOTED = "2026-12-16T08:00:00.000Z"
  async function seeded() {
    const ctx = ctxWith(async () => true)
    await ctx.db.insert("prep_quote", { document_ref: "doc-1", offers: [], quoted_at: QUOTED })
    await ctx.db.insert("prep_quote", { document_ref: "doc-2", offers: [], quoted_at: QUOTED })
    return ctx
  }
  const quotedAts = async (ctx: Awaited<ReturnType<typeof seeded>>) =>
    ((await ctx.db.findMany("prep_quote", {})) as Array<{ quoted_at: string | null }>).map(
      (q) => q.quoted_at,
    )

  it("showing or hiding Boxtal's DHL", async () => {
    const ctx = await seeded()
    await settingsCarrierPolicySet(ctx, { show_boxtal_dhl: true })
    expect(await quotedAts(ctx)).toEqual([null, null])
  })

  it("the same value again changes nothing", async () => {
    const ctx = await seeded()
    await settingsCarrierPolicySet(ctx, { show_boxtal_dhl: false })
    expect(await quotedAts(ctx)).toEqual([QUOTED, QUOTED])
  })

  it("turning DHL Express on or off for quotes; another DHL setting leaves them", async () => {
    const ctx = await seeded()
    await settingsDhlSet(ctx, { dhl_pickup_close_time: "17:00" })
    expect(await quotedAts(ctx)).toEqual([QUOTED, QUOTED])
    await settingsDhlSet(ctx, { backends_enabled: ["boxtal"] })
    expect(await quotedAts(ctx)).toEqual([null, null])
  })
})
