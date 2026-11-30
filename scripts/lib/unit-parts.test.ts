// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { partLoads, UNTIMED_FILE_MS, unitPart } from "./unit-parts"

const files = Array.from({ length: 40 }, (_, i) => `src/f${String(i).padStart(2, "0")}.test.ts`)
const timings = Object.fromEntries(files.map((f, i) => [f, (i % 7) * 10_000 + 1_000]))

describe("unitPart", () => {
  it("puts every file in exactly one part", () => {
    for (const n of [1, 3, 5]) {
      const parts = Array.from({ length: n }, (_, i) => unitPart(files, i + 1, n, timings))
      expect(parts.flat().sort()).toEqual([...files].sort())
    }
  })

  it("is the same split whatever order the files come in", () => {
    const shuffled = [...files].reverse()
    expect(unitPart(shuffled, 2, 3, timings)).toEqual(unitPart(files, 2, 3, timings))
  })

  it("balances the parts by recorded time", () => {
    const loads = partLoads(files, 4, timings)
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(61_000)
  })

  it("gives part 1 less when it has other work, and counts an untimed file at the default", () => {
    const reserve = 200_000
    const loads = partLoads(files, 4, timings, reserve)
    const first = unitPart(files, 1, 4, timings, reserve)
    expect(first.length).toBeLessThan(unitPart(files, 2, 4, timings, reserve).length)
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(61_000)
    expect(partLoads(["src/new.test.ts"], 1, {})).toEqual([UNTIMED_FILE_MS])
  })
})
