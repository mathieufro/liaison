// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, test } from "bun:test"
import {
  evaluate,
  exitCode,
  median,
  parseArgs,
  parseMacrobenchmark,
  parseXcresultMetrics,
} from "./native-perf"

describe("native-perf budgets (S21)", () => {
  test("median ignores missing figures", () => {
    expect(median([3, -1, 1, 2])).toBe(2)
    expect(median([4, 1, 3, 2])).toBe(2.5)
    expect(median([])).toBeNull()
  })

  test("iOS: in-app figures against the budgets, XCTest hitch ratio preferred when the platform reports it", () => {
    const xctest = parseXcresultMetrics([
      {
        testIdentifier: "NativePerfUITests/testColdStartToHome()",
        testRuns: [
          {
            metrics: [
              {
                displayName: "Duration (AppLaunch)",
                unitOfMeasurement: "s",
                measurements: [0.4, 0.5, 0.6],
              },
            ],
          },
        ],
      },
      {
        testIdentifier: "NativePerfUITests/testFiveHundredMessageFling()",
        testRuns: [
          {
            metrics: [
              {
                displayName: "Hitch Time Ratio (scrolling)",
                unitOfMeasurement: "ms per s",
                measurements: [2, 3, 4],
              },
            ],
          },
        ],
      },
    ])
    const verdicts = evaluate({
      platform: "ios",
      app: {
        coldStartToHome: { test: "coldStartToHome", homeReadyMs: [900, 1100, 1000] },
        fiveHundredMessageFling: {
          test: "fiveHundredMessageFling",
          hitchMsPerS: [60],
          idleHitchMsPerS: [55],
        },
        memoryAfterTwentyScreens: {
          test: "memoryAfterTwentyScreens",
          footprintMB: [310],
          screens: [20],
        },
      },
      xctest,
    })
    expect(verdicts.map((v) => [v.value, v.pass])).toEqual([
      [1000, true],
      [3, true],
      [310, false],
    ])
    expect(verdicts[0]?.detail).toContain("500 ms")
    expect(exitCode(verdicts)).toBe(1)
  })

  test("iOS: a build without the long thread is not measured, never passed", () => {
    const verdicts = evaluate({
      platform: "ios",
      app: {
        coldStartToHome: { homeReadyMs: [800] },
        memoryAfterTwentyScreens: { footprintMB: [90] },
      },
    })
    expect(verdicts[1]?.pass).toBeNull()
    expect(exitCode(verdicts)).toBe(2)
  })

  test("a memory walk that stopped short of twenty screens fails, whatever its footprint", () => {
    const short = (
      memoryAfterTwentyScreens: Record<string, unknown>,
      platform: "ios" | "android",
    ) =>
      evaluate({
        platform,
        app: { coldStartToHome: { homeReadyMs: [800] }, memoryAfterTwentyScreens },
      })[2]
    // The 2026-12-08 iOS run: two screens, the rest not found, 115 MB.
    const ios = short(
      { footprintMB: [115], screens: [2], missing: ["thread-t-long", "back"] },
      "ios",
    )
    expect([ios?.value, ios?.pass]).toEqual([115, false])
    expect(ios?.detail).toContain("stopped short of 20 screens")
    expect(short({ footprintMB: [115], screens: [20], missing: ["back"] }, "ios")?.pass).toBe(false)
    expect(short({ footprintMB: [115] }, "ios")?.pass).toBe(false)
    expect(short({ footprintMB: [115], screens: [20] }, "ios")?.pass).toBe(true)
    const android = short({ pssKb: [102400], screens: [7], missing: ["tab:you"] }, "android")
    expect([android?.value, android?.pass]).toEqual([100, false])
    expect(short({ pssKb: [102400], screens: [20], missing: [] }, "android")?.pass).toBe(true)
  })

  test("Android: full display time, JankStats share over all flings, PSS in MB", () => {
    const macro = parseMacrobenchmark({
      benchmarks: [
        {
          name: "coldStartToHome",
          metrics: {
            timeToFullDisplayMs: { median: 1200 },
            timeToInitialDisplayMs: { median: 700 },
          },
        },
        {
          name: "fiveHundredMessageFling",
          sampledMetrics: { frameOverrunMs: { P99: -2, runs: [[-5, -3, 1], [-4]] } },
        },
      ],
    })
    const verdicts = evaluate({
      platform: "android",
      app: {
        fiveHundredMessageFling: { jankFrames: [1, 0], totalFrames: [300, 300] },
        memoryAfterTwentyScreens: { pssKb: [204800], rssKb: [307200], screens: [20], missing: [] },
      },
      macro,
    })
    expect(verdicts.map((v) => [v.value, v.pass])).toEqual([
      [1200, true],
      [0.17, true],
      [200, true],
    ])
    expect(verdicts[1]?.detail).toContain("25% of 4 frames over deadline")
    expect(exitCode(verdicts)).toBe(0)
  })

  test("arguments", () => {
    expect(parseArgs(["--android", "--avd", "pixel"]).avd).toBe("pixel")
    expect(() => parseArgs([])).toThrow()
    expect(() => parseArgs(["--ios", "--nope"])).toThrow()
  })
})
