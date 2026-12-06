// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The walk states are test data: refused on a public demo box and on a
// production server not declared private, and they need the people's password.
// Their authenticator secret is a real TOTP secret (a code from it verifies).
import { afterEach, describe, expect, it } from "bun:test"
import { env } from "~/lib/env"
import { generateCurrentCode, verifyTotpCode } from "~/modules/auth/totp"
import { DemoModeTestAccess } from "~/modules/demo/demo-mode"
import {
  WALK_TWO_STEP_RECOVERY_CODES,
  WALK_TWO_STEP_SECRET,
  WALK_UPDATE_GATE_ENV,
  walkStatesRefusal,
} from "~/seed/tiers/lively/walk-states"

type MutableEnv = { NODE_ENV: string; LIAISON_PRIVATE_DEMO_BOX: boolean; BASE_URL: string }
const mutable = env as MutableEnv
const saved = {
  NODE_ENV: mutable.NODE_ENV,
  LIAISON_PRIVATE_DEMO_BOX: mutable.LIAISON_PRIVATE_DEMO_BOX,
  BASE_URL: mutable.BASE_URL,
}

describe("walk states", () => {
  afterEach(() => {
    DemoModeTestAccess.set(null)
    Object.assign(mutable, saved)
  })

  it("are seeded on a private test server with a password", () => {
    DemoModeTestAccess.set(false)
    mutable.NODE_ENV = "test"
    expect(walkStatesRefusal("Walk-1!")).toBeNull()
  })

  it("are refused without the people's password", () => {
    DemoModeTestAccess.set(false)
    mutable.NODE_ENV = "test"
    expect(walkStatesRefusal(undefined)).toContain("password")
    expect(walkStatesRefusal("  ")).toContain("password")
  })

  it("are refused on a public demo box", () => {
    DemoModeTestAccess.set(true)
    mutable.LIAISON_PRIVATE_DEMO_BOX = false
    expect(walkStatesRefusal("Walk-1!")).toContain("public demo box")
  })

  it("are refused on a production server not declared private", () => {
    DemoModeTestAccess.set(false)
    mutable.NODE_ENV = "production"
    mutable.LIAISON_PRIVATE_DEMO_BOX = false
    expect(walkStatesRefusal("Walk-1!")).toContain("production")
    mutable.LIAISON_PRIVATE_DEMO_BOX = true
    expect(walkStatesRefusal("Walk-1!")).toBeNull()
  })

  it("hand the two-step person a working authenticator secret and recovery codes", () => {
    expect(verifyTotpCode(WALK_TWO_STEP_SECRET, generateCurrentCode(WALK_TWO_STEP_SECRET))).toBe(
      true,
    )
    expect(new Set(WALK_TWO_STEP_RECOVERY_CODES).size).toBe(WALK_TWO_STEP_RECOVERY_CODES.length)
  })

  it("name the update gate's switch as versions no app reaches", () => {
    for (const v of Object.values(WALK_UPDATE_GATE_ENV)) expect(v).toMatch(/^\d+\.\d+\.\d+$/)
  })
})
