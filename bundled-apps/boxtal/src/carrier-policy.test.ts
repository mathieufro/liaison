// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The settings page's "Show DHL Express offers sold by Boxtal" switch reads whether the person may
// change it (HB-P4-9): the switch is then disabled with the reason instead of refused on click. A
// ctx that cannot tell (no hasScope, or it fails) answers false, the safe side.
import { describe, expect, it } from "bun:test"
import { settingsCarrierPolicyGet, settingsCarrierPolicySet } from "./settings"
import { createMockDb } from "./test-db"

const ctxWith = (hasScope?: (scope: string) => Promise<boolean>) => ({
  db: createMockDb(),
  config: { get: async () => undefined, has: async () => false },
  ...(hasScope ? { hasScope } : {}),
})

describe("settings_carrier_policy_get", () => {
  it("a person holding boxtal:catalog:write may change it", async () => {
    const asked: string[] = []
    const ctx = ctxWith(async (scope) => {
      asked.push(scope)
      return true
    })
    expect(await settingsCarrierPolicyGet(ctx)).toEqual({
      show_boxtal_dhl: false,
      can_change: true,
    })
    expect(asked).toEqual(["boxtal:catalog:write"])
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
