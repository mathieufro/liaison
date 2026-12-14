// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { judge, parseDiagnostics } from "./tsgo-budget"

describe("tsgo-budget", () => {
  it("reads the counts tsgo's --extendedDiagnostics prints", () => {
    const out =
      "Files:              9347\nLines:           2412499\nTypes:           2767366\nInstantiations:  7781953\nMemory used:    4660041K\n"
    expect(parseDiagnostics(out)).toEqual({ files: 9347, instantiations: 7781953 })
    expect(() => parseDiagnostics("error TS2307")).toThrow('no "Files:" line')
  })
  it("is red past 5 % more instantiations or 15 % more peak memory, and says when the budget can come down", () => {
    const b = { instantiations: 1_000_000, rssMb: 1000 }
    const m = (instantiations: number, rssMb: number) => ({
      files: 1,
      instantiations,
      rssMb,
      seconds: 1,
    })
    expect(judge("apps/api", m(1_040_000, 1100), b, true)).toEqual({ red: [], notes: [] })
    expect(judge("apps/api", m(1_060_000, 1000), b, true).red).toEqual([
      "apps/api: 1060000 instantiations, budget 1000000 (+6 %)",
    ])
    expect(judge("apps/api", m(1_000_000, 1200), b, true).red).toEqual([
      "apps/api: peak 1200 MB, budget 1000 MB (+20 %)",
    ])
    // Memory is compared only on the platform the budget was measured on.
    expect(judge("apps/api", m(1_000_000, 1200), b, false).red).toEqual([])
    expect(judge("apps/api", m(800_000, 900), b, true).notes[0]).toContain("lower it with --update")
    expect(judge("new", m(5, 5), undefined, true).notes[0]).toContain("no budget yet")
  })
})
