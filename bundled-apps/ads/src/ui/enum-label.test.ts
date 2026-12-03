// SPDX-License-Identifier: FSL-1.1-ALv2
//
// P8 phone sweep: the Campaigns view showed Meta's enums as they are stored ("OUTCOME_SALES",
// "ACTIVE", "CAMPAIGN_PAUSED"). They read as words; the badge tone still reads the raw value.
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { enumLabel } from "./kit"

describe("enumLabel", () => {
  it("reads an API enum as words", () => {
    expect(enumLabel("OUTCOME_SALES")).toBe("Sales")
    expect(enumLabel("OUTCOME_AWARENESS")).toBe("Awareness")
    expect(enumLabel("ACTIVE")).toBe("Active")
    expect(enumLabel("CAMPAIGN_PAUSED")).toBe("Campaign paused")
    expect(enumLabel("ENABLED")).toBe("Enabled")
    expect(enumLabel(null)).toBe("-")
  })

  it("every rendered status, objective and channel type goes through it", () => {
    const kit = readFileSync(join(import.meta.dir, "kit.tsx"), "utf8")
    const campaigns = readFileSync(join(import.meta.dir, "Campaigns.tsx"), "utf8")
    expect(kit).toContain("{enumLabel(props.effectiveStatus)}")
    expect(campaigns).not.toContain("r.objective ??")
    expect(campaigns).not.toContain("r.advertising_channel_type ??")
    expect(campaigns).not.toMatch(/>\s*\{r\.status\}\s*</)
  })

  it("the ad preview drawer fits a phone (never wider than the viewport)", () => {
    const kit = readFileSync(join(import.meta.dir, "kit.tsx"), "utf8")
    expect(kit).not.toMatch(/fixed inset-y-0 right-0 z-40 flex w-\[420px\]/)
    expect(kit).toContain("w-full max-w-[420px]")
  })
})
