// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Dashboard's wording and rounding: MER with two decimals, Health in plain language (no raw Meta
// status), and "Open approvals" through the host's `app.openApprovals()` (the bare `navigate("/")`
// did nothing on the phone apps and landed on Home on the web).
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { formatRatio, noSpendChipLabel, noSpendLineLabel } from "./ui-logic"

const src = readFileSync(join(import.meta.dir, "Dashboard.tsx"), "utf8")

describe("formatRatio", () => {
  it("rounds to two decimals", () => {
    expect(formatRatio("153.5334")).toBe("153.53")
    expect(formatRatio(2)).toBe("2.00")
    expect(formatRatio("0.005")).toBe("0.01")
  })
  it("keeps what is not a number as it came, and dashes an absent one", () => {
    expect(formatRatio("n/a")).toBe("n/a")
    expect(formatRatio(null)).toBe("-")
  })
})

describe("Health wording", () => {
  it("says it in plain language", () => {
    expect(noSpendChipLabel(2)).toBe("2 active campaigns with no spend this week")
    expect(noSpendChipLabel(1)).toBe("1 active campaign with no spend this week")
    expect(noSpendLineLabel("Spring sale")).toBe("Spring sale (running, no spend this week)")
  })
})

describe("Dashboard source", () => {
  it("formats both MER values, words Health plainly and opens approvals through the host", () => {
    expect(src).not.toContain("{m().value}")
    expect(src.match(/formatRatio\(m\(\)\.value\)/g)?.length).toBe(2)
    expect(src).not.toContain("zombie ACTIVE campaign")
    expect(src).not.toContain("(ACTIVE, no spend")
    expect(src).not.toContain('navigate("/")')
    expect(src.match(/app\.openApprovals\(\)/g)?.length).toBe(2)
  })
})
