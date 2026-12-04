// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { bunLogFileSeconds } from "./suite-timings"
import table from "./suite-timings.json"

describe("bun test log timings", () => {
  it("takes each file's span to the next file's first log line, or its tests' sum when longer", () => {
    const log = [
      "bun test v1.4.4",
      "src/tests/a.test.ts:",
      '{"level":30,"time":1796319310000,"msg":"boot"}',
      "\u001b[32m✓\u001b[0m a > one [2000.00ms]",
      "src/tests/b.test.ts:",
      '{"level":30,"time":1796319340000,"msg":"boot"}',
      "✓ b > one [12.50s]",
      "✓ b > two [0.40ms]",
      "src/tests/c.test.ts:",
      "✓ c > one [3.00ms]",
    ].join("\n")
    expect(bunLogFileSeconds(log)).toEqual({
      "src/tests/a.test.ts": 30,
      "src/tests/b.test.ts": 13,
      "src/tests/c.test.ts": 1,
    })
  })

  it("the checked-in table names a split suite's files", () => {
    for (const suite of ["cell", "demo-seed", "integration", "integration-extra"]) {
      expect(
        Object.keys((table as Record<string, Record<string, number>>)[suite] ?? {}).length,
      ).toBeGreaterThan(0)
    }
  })
})
