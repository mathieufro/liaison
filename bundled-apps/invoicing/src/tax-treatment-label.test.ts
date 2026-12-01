// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, test } from "bun:test"
import { taxTreatmentLabel, taxTreatmentWords } from "./tax-treatment-label"

describe("a tax treatment as a person reads it", () => {
  test("never its stored key", () => {
    expect(taxTreatmentLabel("eu_domestic")).toBe("EU domestic VAT")
    expect(taxTreatmentLabel("eu_export_non_eu")).toBe("Export outside the EU")
    expect(taxTreatmentWords("eu_export_non_eu")).toBe("export outside the EU")
    expect(taxTreatmentLabel("unconfigured")).toBe("Not classified yet")
    expect(taxTreatmentLabel("some_new_case")).toBe("Some new case")
  })
})
