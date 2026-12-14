// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import {
  cpuBusyPercent,
  cpuTotals,
  entryCost,
  failedBunTestFiles,
  failedFilesFor,
  failedPlaywrightFiles,
  headroomMb,
  NIGHTLY_EXCLUDED,
  nightlyBudgetMb,
  nightlyEntries,
  nightlyEntryQueue,
  nightlyPlaywrightWorkers,
  nightlyQueue,
  nightlySuites,
  parseDockerHeadroomMb,
  parseNightlySplits,
  pickNext,
  playwrightCostMb,
  poolSize,
  shouldPauseBatch,
  suiteCost,
  UNIT_SHARD_MB,
  unitShards,
  unknownNightlySuites,
  vitestWorkers,
} from "./nightly-plan"

const FULL = [
  "unit",
  "shared",
  "integration",
  "web-unit",
  "playwright",
  "root",
  "native",
  "native-ios",
]

describe("the nightly suites", () => {
  it("are full's order without the native builds", () => {
    expect(nightlySuites(FULL)).toEqual([
      "unit",
      "shared",
      "integration",
      "web-unit",
      "playwright",
      "root",
    ])
    for (const s of NIGHTLY_EXCLUDED) expect(nightlySuites(FULL)).not.toContain(s)
  })

  it("queue the longest measured first, an unmeasured suite at the default", () => {
    const q = nightlyQueue(nightlySuites(FULL), 4)
    expect(q).toEqual(["playwright", "unit", "integration", "web-unit", "root", "shared"])
  })

  it("refuse an unknown name", () => {
    expect(unknownNightlySuites(["unit", "unti"], nightlySuites(FULL))).toEqual(["unti"])
  })
})

describe("the nightly's sizing from the memory at start", () => {
  it("takes the substrate's growth room and the reserve off what is available", () => {
    expect(
      nightlyBudgetMb({ availableMb: 10_000, substrateHeadroomMb: 2_000, reserveMb: 3_072 }),
    ).toBe(4_928)
    expect(
      nightlyBudgetMb({ availableMb: 3_000, substrateHeadroomMb: 2_000, reserveMb: 3_072 }),
    ).toBe(0)
  })

  it("sizes unit shards by CPUs and memory, within 1..6, and prices unit by them", () => {
    expect(unitShards(10, 20_000)).toBe(6)
    expect(unitShards(8, 9_000)).toBe(4)
    expect(unitShards(10, 1_000)).toBe(1)
    expect(suiteCost("unit", 3).mb).toBe(3 * UNIT_SHARD_MB)
    expect(suiteCost("never-measured", 3)).toEqual({ mb: 900, seconds: 60 })
    expect(vitestWorkers(10)).toBe(3)
    expect(vitestWorkers(4)).toBe(2)
  })

  it("sizes the pool by memory first, CPUs second, 1..6", () => {
    expect(poolSize(10, 20_000)).toBe(6)
    expect(poolSize(10, 4_000)).toBe(3)
    expect(poolSize(10, 0)).toBe(1)
    expect(poolSize(4, 20_000)).toBe(2)
  })

  it("reads the containers' growth room from docker stats, up to their measured peak, ignoring one with no limit", () => {
    const out = ["512MiB / 3GiB", "10.5MiB / 256MiB", "1.2GiB / 7.6GiB", "garbage"].join("\n")
    // Room to the limits: 2560 + 245.5; to the measured peak: 3500 - (512 + 10.5 + 1228.8).
    expect(parseDockerHeadroomMb(out, 7782)).toBe(1748)
    expect(parseDockerHeadroomMb(out, 7782, 10_000)).toBe(2805)
    expect(parseDockerHeadroomMb("")).toBe(0)
  })
})

describe("starting the next suite", () => {
  const sizes: Record<string, number> = { big: 3_000, mid: 1_500, small: 500 }
  const cost = (s: string) => sizes[s] ?? 900
  const h = (
    availableMb: number,
    running: { estMb: number; rssMb: number }[] = [],
    pressureWarn = false,
  ) => ({
    availableMb,
    pressureWarn,
    reserveMb: 3_000,
    marginMb: 1_000,
    running: running.map((r, i) => ({ suite: `r${i}`, ...r })),
  })

  it("starts the head when nothing runs, whatever the reading (the run always progresses)", () => {
    expect(pickNext(["big"], cost, h(100, [], true))).toBe(0)
  })

  it("counts what the running suites have yet to allocate", () => {
    expect(headroomMb(h(10_000, [{ estMb: 3_000, rssMb: 1_000 }]))).toBe(4_000)
    expect(headroomMb(h(10_000, [{ estMb: 1_000, rssMb: 2_000 }]))).toBe(6_000)
  })

  it("starts the first suite that fits, a smaller one going ahead of a big one", () => {
    const running = [{ estMb: 3_000, rssMb: 1_000 }]
    expect(pickNext(["big", "small"], cost, h(10_000, running))).toBe(0)
    expect(pickNext(["big", "mid", "small"], cost, h(7_000, running))).toBe(2)
  })

  it("waits while nothing fits, and under kernel pressure", () => {
    const running = [{ estMb: 3_000, rssMb: 3_000 }]
    expect(pickNext(["mid"], cost, h(5_000, running))).toBeNull()
    expect(pickNext(["small"], cost, h(20_000, running, true))).toBeNull()
  })

  it("pauses a unit batch under the floor or under pressure", () => {
    expect(shouldPauseBatch(3_000, false, 4_000)).toBe(true)
    expect(shouldPauseBatch(5_000, true, 4_000)).toBe(true)
    expect(shouldPauseBatch(5_000, false, 4_000)).toBe(false)
  })
})

describe("the files a bun test run failed", () => {
  it("are the file headers above a failing test, colours and summary repeats included", () => {
    const out = [
      "\x1b[0msrc/tests/a.test.ts:\x1b[0m",
      "\x1b[32m✓\x1b[0m passes [1ms]",
      "src/tests/integration/b.integration.test.ts:",
      "\x1b[31m✗\x1b[0m bound > answers at once [2619ms]",
      "(fail) bound > answers at once [2619ms]",
      "/abs/scripts/c.test.ts:",
      "✓ fine",
      "3 tests failed:",
      "✗ bound > answers at once [2619ms]",
    ].join("\n")
    expect(failedBunTestFiles(out)).toEqual(["src/tests/integration/b.integration.test.ts"])
  })
})

describe("a long suite split into shards", () => {
  it("runs each shard as its own entry, the rest whole", () => {
    const e = nightlyEntries(["unit", "cell", "root"], { cell: 2 })
    expect(e.map((x) => x.label)).toEqual(["unit", "cell.1of2", "cell.2of2", "root"])
    expect(e[2]).toEqual({ label: "cell.2of2", suite: "cell", shard: { index: 2, total: 2 } })
  })

  it("reads an override over the defaults, n=1 running a suite whole", () => {
    expect(parseNightlySplits("cell=1, demo-seed=4,junk", { cell: 2, "demo-seed": 3 })).toEqual({
      cell: 1,
      "demo-seed": 4,
    })
    expect(nightlyEntries(["cell"], { cell: 1 }).map((x) => x.label)).toEqual(["cell"])
  })

  it("prices a shard at the suite's peak for its share of the time, and queues by it", () => {
    const [one] = nightlyEntries(["demo-seed"], { "demo-seed": 3 })
    const whole = entryCost({ label: "demo-seed", suite: "demo-seed", shard: null }, 4)
    const shard = entryCost(one as never, 4)
    expect(shard.mb).toBe(whole.mb)
    expect(shard.seconds).toBe(Math.ceil(whole.seconds / 3))
    const q = nightlyEntryQueue(
      nightlyEntries(["root", "demo-seed"], { "demo-seed": 3 }),
      (x) => entryCost(x, 4).seconds,
    )
    expect(q.map((x) => x.label)).toEqual([
      "demo-seed.1of3",
      "demo-seed.2of3",
      "demo-seed.3of3",
      "root",
    ])
  })

  it("prices playwright by its lanes and gives it as many as half the budget and a third of the CPUs hold, 2..6", () => {
    expect(entryCost({ label: "playwright", suite: "playwright", shard: null }, 4, 3).mb).toBe(
      playwrightCostMb(3),
    )
    expect(nightlyPlaywrightWorkers(2_000, 16)).toBe(2)
    expect(nightlyPlaywrightWorkers(11_000, 16)).toBe(3)
    expect(nightlyPlaywrightWorkers(40_000, 10)).toBe(3)
    expect(nightlyPlaywrightWorkers(40_000, 32)).toBe(6)
  })
})

describe("the machine's CPU", () => {
  const core = (user: number, sys: number, idle: number) => ({
    times: { user, nice: 0, sys, idle, irq: 0 },
  })

  it("adds every core's busy and whole time", () => {
    expect(cpuTotals([core(300, 100, 600), core(50, 50, 900)])).toEqual({
      busyMs: 500,
      totalMs: 2000,
    })
  })

  it("says how busy the cores were between two readings", () => {
    const a = cpuTotals([core(0, 0, 0), core(0, 0, 0)])
    const b = cpuTotals([core(900, 100, 0), core(400, 100, 500)])
    expect(cpuBusyPercent(a, b)).toBe(75)
    expect(cpuBusyPercent(b, b)).toBe(0)
  })
})

describe("failing files of a Playwright run", () => {
  it("names each failing spec once, from the numbered failure list", () => {
    const out = [
      "[58/272] [chromium] › src/tests/e2e/chat.scenario.test.ts:26:1 › passes",
      "  1) [chromium] › src/tests/e2e/api-connector.scenario.test.ts:38:1 › [API connector] settings, scope gate ",
      "    Error: expect(locator).toBeVisible() failed",
      "\x1b[31m  2) [iphone] › src/tests/e2e/monitoring-phone.phone.scenario.test.ts:49:3 › board\x1b[39m",
      "  3) [chromium] › src/tests/e2e/api-connector.scenario.test.ts:90:1 › another test in the same file",
      "  2 failed",
    ].join("\n")
    expect(failedPlaywrightFiles(out)).toEqual([
      "src/tests/e2e/api-connector.scenario.test.ts",
      "src/tests/e2e/monitoring-phone.phone.scenario.test.ts",
    ])
    expect(failedFilesFor("playwright", out)).toEqual(failedPlaywrightFiles(out))
    expect(failedPlaywrightFiles("  250 passed (16.7m)")).toEqual([])
  })

  it("reads a bun test suite's failures from its file headers", () => {
    const out = ["src/a.test.ts:", "✓ fine", "src/b.test.ts:", "✗ (unnamed) [376.84ms]"].join("\n")
    expect(failedFilesFor("demo-seed", out)).toEqual(["src/b.test.ts"])
  })
})
