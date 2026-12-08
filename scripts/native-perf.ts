#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * The native apps' performance budgets (S21): runs the measuring tests of one platform,
 * reads their figures and prints each budget with the measured number, pass or fail, and
 * where it was measured. CI-optional: no required job runs it (simulators and emulators
 * never run in the merge queue); run it by hand, nightly, or on a device before a release.
 *
 *   bun scripts/native-perf.ts --ios [--udid <sim>] [--device-name "iPhone 17 Pro"]
 *   bun scripts/native-perf.ts --android [--avd <name> [--gpu host]] [--serial <adb serial>]
 *   bun scripts/native-perf.ts --check <results dir>       (judge figures already measured)
 *
 * Options: `--only <test>` runs one test; `--out <dir>` keeps the results there (default: a new temp dir, printed);
 * `--keep-build` keeps DerivedData / the result bundle. Exit 0 when every budget passed,
 * 1 when one failed, 2 when a figure could not be measured.
 *
 * iOS: the `LiaisonPerf` scheme (LiaisonUITests/NativePerfUITests.swift) on a simulator,
 * built Debug (the stand-in core and probes are Debug-only) but optimised like Release
 * (Swift -O, the Kotlin core's release framework). Android: the `:benchmark` Macrobenchmark
 * module against the app's `benchmark` build on a running emulator or device (`--avd`
 * starts an emulator and stops it after). Only one of a simulator and an emulator may run:
 * the script refuses to start one while the other is up. Take the machine's build lock
 * around the whole run when other builds share the machine.
 *
 * Budgets (S21): cold start to an interactive Home ≤ 1.5 s (warm cache); a 10 s fling of a
 * 500-message thread: iOS hitch ratio < 5 ms/s, Android JankStats janky frames < 1%;
 * memory ≤ 300 MB after a 20-screen walk. Simulator and emulator figures are indicative
 * (shared host, no real GPU or display): a budget is met only by a device run.
 */
import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"

const ROOT = path.resolve(import.meta.dir, "..")
const NATIVE = path.join(ROOT, "apps/native")

export const BUDGETS = {
  coldStartMs: 1500,
  iosHitchMsPerS: 5,
  androidJankPercent: 1,
  memoryMB: 300,
} as const

/** Screens the memory walk must open (both platforms' walks have twenty steps). */
export const WALK_SCREENS = 20

/**
 * The memory budget's pass: the footprint within the budget AND the whole walk done. A walk that
 * stopped short (fewer than twenty screens, or steps not found) fails whatever its footprint: the
 * figure is the memory of a few screens, not of the twenty S21 names.
 */
function walkVerdict(v: Verdict, memory: Record<string, unknown> | undefined): Verdict {
  if (v.value === null) return v
  const screens = numbers(memory?.screens)[0]
  const missing = Array.isArray(memory?.missing) ? memory.missing.length : 0
  if (screens !== undefined && screens >= WALK_SCREENS && missing === 0) return v
  return {
    ...v,
    pass: false,
    detail: `${v.detail}; the walk stopped short of ${WALK_SCREENS} screens, so the figure is not the budget's`,
  }
}

export type Platform = "ios" | "android"

/** One budget's verdict. `value` null: the figure could not be measured. */
export interface Verdict {
  budget: string
  limit: string
  value: number | null
  unit: string
  pass: boolean | null
  detail: string
}

export interface Environment {
  platform: Platform
  target: string
  simulated: boolean
  host: string
  hostLoadBefore: number[]
  hostLoadAfter: number[]
  cpus: number
  toolchain: string
  commit: string
}

/** What the measuring tests produced, in the shapes this script reads. */
export interface Measured {
  platform: Platform
  /** `native-perf-<test>.json` files written by the tests, by test name. */
  app: Record<string, Record<string, unknown>>
  /** iOS: XCTest metrics by test name then metric display name. */
  xctest?: Record<string, Record<string, { unit: string; values: number[] }>>
  /** Android: Macrobenchmark metrics by test name then metric name. */
  macro?: Record<string, MacroBenchmark>
}

export interface MacroBenchmark {
  metrics: Record<string, { median?: number; runs?: number[] }>
  sampledMetrics: Record<
    string,
    { P50?: number; P90?: number; P95?: number; P99?: number; runs?: number[][] }
  >
}

export function median(values: number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x) && x >= 0).sort((a, b) => a - b)
  if (v.length === 0) return null
  const mid = Math.floor(v.length / 2)
  return v.length % 2 ? (v[mid] as number) : ((v[mid - 1] as number) + (v[mid] as number)) / 2
}

function numbers(value: unknown): number[] {
  if (Array.isArray(value)) return value.filter((x): x is number => typeof x === "number")
  return typeof value === "number" ? [value] : []
}

function round(n: number, digits = 1): number {
  const f = 10 ** digits
  return Math.round(n * f) / f
}

function verdict(
  budget: string,
  limit: string,
  value: number | null,
  unit: string,
  ok: (v: number) => boolean,
  detail: string,
): Verdict {
  return { budget, limit, value, unit, pass: value === null ? null : ok(value), detail }
}

/** `xcrun xcresulttool get test-results metrics` output, by test name and metric. */
export function parseXcresultMetrics(json: unknown): NonNullable<Measured["xctest"]> {
  const out: NonNullable<Measured["xctest"]> = {}
  const tests = Array.isArray(json) ? json : []
  for (const t of tests as {
    testIdentifier?: string
    testRuns?: {
      metrics?: { displayName?: string; unitOfMeasurement?: string; measurements?: number[] }[]
    }[]
  }[]) {
    const name = (t.testIdentifier ?? "").split("/").pop()?.replace(/\(\)$/, "") ?? ""
    for (const run of t.testRuns ?? []) {
      for (const m of run.metrics ?? []) {
        if (!m.displayName) continue
        out[name] ??= {}
        const test = out[name]
        test[m.displayName] ??= { unit: m.unitOfMeasurement ?? "", values: [] }
        test[m.displayName]?.values.push(...(m.measurements ?? []))
      }
    }
  }
  return out
}

/** Macrobenchmark's `*-benchmarkData.json`, by test name. */
export function parseMacrobenchmark(json: unknown): NonNullable<Measured["macro"]> {
  const out: NonNullable<Measured["macro"]> = {}
  const benchmarks =
    (
      json as {
        benchmarks?: {
          name?: string
          metrics?: MacroBenchmark["metrics"]
          sampledMetrics?: MacroBenchmark["sampledMetrics"]
        }[]
      }
    )?.benchmarks ?? []
  for (const b of benchmarks) {
    if (!b.name) continue
    out[b.name] = { metrics: b.metrics ?? {}, sampledMetrics: b.sampledMetrics ?? {} }
  }
  return out
}

/** The S21 verdicts for what one platform measured. */
export function evaluate(m: Measured): Verdict[] {
  return m.platform === "ios" ? evaluateIos(m) : evaluateAndroid(m)
}

function evaluateIos(m: Measured): Verdict[] {
  const start = m.app.coldStartToHome
  const launch = Object.entries(m.xctest?.testColdStartToHome ?? {}).find(([name]) =>
    /AppLaunch|FirstFrame/i.test(name),
  )?.[1]
  const home = median(numbers(start?.homeReadyMs))
  const launchMedian = launch ? median(launch.values) : null
  const launchMs =
    launchMedian === null ? null : launch?.unit === "s" ? launchMedian * 1000 : launchMedian
  const coldStart = verdict(
    "cold start to interactive Home",
    `≤ ${BUDGETS.coldStartMs} ms`,
    home,
    "ms",
    (v) => v <= BUDGETS.coldStartMs,
    `median of ${numbers(start?.homeReadyMs).length} cold launches, process start to Home's rows drawn` +
      (launchMs === null
        ? ""
        : `; XCTest launch metric (to first responsive frame) median ${round(launchMs, 0)} ms`),
  )

  const fling = m.app.fiveHundredMessageFling
  const hitch = numbers(fling?.hitchMsPerS)[0] ?? null
  const idle = numbers(fling?.idleHitchMsPerS)[0] ?? null
  const signposts = m.xctest?.testFiveHundredMessageFling ?? {}
  const platformHitch = Object.entries(signposts).find(([name]) => /hitch time ratio/i.test(name))
  const platformRatio = platformHitch ? median(platformHitch[1].values) : null
  const scroll = verdict(
    "500-message fling, hitch ratio",
    `< ${BUDGETS.iosHitchMsPerS} ms/s`,
    platformRatio ?? hitch,
    "ms/s",
    (v) => v < BUDGETS.iosHitchMsPerS,
    fling === undefined
      ? "not measured (the build has no conversation screen with the 500-message stand-in thread)"
      : platformRatio !== null
        ? `XCTest scroll signposts (hitch time ratio, median); in-app probe ${hitch} ms/s, at rest ${idle} ms/s`
        : `in-app display-link probe over 10 s (the platform reports no hitch ratio here); at rest ${idle} ms/s, added by scrolling ${hitch !== null && idle !== null ? round(hitch - idle) : "?"} ms/s`,
  )

  const memory = m.app.memoryAfterTwentyScreens
  const footprint = numbers(memory?.footprintMB)[0] ?? null
  const screens = numbers(memory?.screens)[0]
  const peak = Object.entries(m.xctest?.testMemoryAfterTwentyScreens ?? {}).find(([name]) =>
    /peak physical/i.test(name),
  )
  const missing = Array.isArray(memory?.missing)
    ? ` (not found: ${(memory.missing as string[]).join(", ")})`
    : ""
  const mem = verdict(
    "memory after the 20-screen walk",
    `≤ ${BUDGETS.memoryMB} MB`,
    footprint === null ? null : round(footprint),
    "MB",
    (v) => v <= BUDGETS.memoryMB,
    `physical footprint after ${screens ?? "?"} screens${missing}` +
      (peak ? `; XCTest peak physical ${round(median(peak[1].values) ?? 0)} ${peak[1].unit}` : ""),
  )
  return [coldStart, scroll, walkVerdict(mem, memory)]
}

function evaluateAndroid(m: Measured): Verdict[] {
  const startup = m.macro?.coldStartToHome?.metrics
  const full = startup?.timeToFullDisplayMs?.median ?? null
  const initial = startup?.timeToInitialDisplayMs?.median ?? null
  const appHome = median(numbers(m.app.coldStartToHome?.homeReadyMs))
  const coldStart = verdict(
    "cold start to interactive Home",
    `≤ ${BUDGETS.coldStartMs} ms`,
    full === null ? appHome : round(full, 0),
    "ms",
    (v) => v <= BUDGETS.coldStartMs,
    full !== null
      ? `Macrobenchmark time to full display (reportFullyDrawn when Home's rows are drawn), median; initial display ${initial === null ? "?" : round(initial, 0)} ms; in-app ${appHome === null ? "?" : round(appHome, 0)} ms`
      : "in-app process start to Home's rows drawn, median (no Macrobenchmark figure)",
  )

  const fling = m.app.fiveHundredMessageFling
  const jank = numbers(fling?.jankFrames).reduce((a, b) => a + b, 0)
  const total = numbers(fling?.totalFrames).reduce((a, b) => a + b, 0)
  const overrun = m.macro?.fiveHundredMessageFling?.sampledMetrics?.frameOverrunMs
  const frames = overrun?.runs?.flat() ?? []
  const late = frames.filter((f) => f > 0).length
  const platformLate = frames.length
    ? `; FrameTimingMetric: ${round((late / frames.length) * 100, 2)}% of ${frames.length} frames over deadline, overrun P99 ${overrun?.P99 ?? "?"} ms`
    : ""
  const scroll = verdict(
    "500-message fling, JankStats janky frames",
    `< ${BUDGETS.androidJankPercent}%`,
    total > 0 ? round((jank / total) * 100, 2) : null,
    "%",
    (v) => v < BUDGETS.androidJankPercent,
    `${jank} janky of ${total} frames over ${numbers(fling?.totalFrames).length} runs of 10 s (warm-up runs included; FrameTimingMetric counts the measured runs only)${platformLate}`,
  )

  const memory = m.app.memoryAfterTwentyScreens
  const pss = numbers(memory?.pssKb)[0]
  const rss = numbers(memory?.rssKb)[0]
  const missing =
    Array.isArray(memory?.missing) && (memory.missing as unknown[]).length
      ? ` (not found: ${(memory.missing as string[]).join(", ")})`
      : ""
  const mem = verdict(
    "memory after the 20-screen walk",
    `≤ ${BUDGETS.memoryMB} MB`,
    pss !== undefined && pss > 0 ? round(pss / 1024) : null,
    "MB",
    (v) => v <= BUDGETS.memoryMB,
    `dumpsys meminfo total PSS after ${numbers(memory?.screens)[0] ?? "?"} screens${missing}; RSS ${rss !== undefined && rss > 0 ? round(rss / 1024) : "?"} MB`,
  )
  return [coldStart, scroll, walkVerdict(mem, memory)]
}

export function report(verdicts: Verdict[], env: Environment): string {
  const lines = [
    `S21 performance budgets — ${env.platform} on ${env.target}${env.simulated ? " (simulated: indicative only, the device run counts)" : ""}`,
    `host ${env.host}, ${env.cpus} CPUs, load ${env.hostLoadBefore.map((l) => round(l, 2)).join("/")} before, ${env.hostLoadAfter.map((l) => round(l, 2)).join("/")} after; ${env.toolchain}; commit ${env.commit}`,
    "",
  ]
  for (const v of verdicts) {
    const status = v.pass === null ? "NOT MEASURED" : v.pass ? "PASS" : "FAIL"
    lines.push(
      `${status.padEnd(12)} ${v.budget}: ${v.value === null ? "-" : `${v.value} ${v.unit}`} (budget ${v.limit})`,
    )
    lines.push(`${"".padEnd(13)}${v.detail}`)
  }
  return lines.join("\n")
}

export function exitCode(verdicts: Verdict[]): number {
  if (verdicts.some((v) => v.pass === null)) return 2
  return verdicts.every((v) => v.pass) ? 0 : 1
}

// ---- running ----------------------------------------------------------------------------

function run(
  cmd: string[],
  opts: { cwd?: string; env?: Record<string, string>; quiet?: boolean; timeoutMs?: number } = {},
): { status: number; out: string } {
  const r = spawnSync(cmd[0] as string, cmd.slice(1), {
    cwd: opts.cwd ?? ROOT,
    env: { ...process.env, ...opts.env },
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
    timeout: opts.timeoutMs,
    stdio: opts.quiet ? ["ignore", "pipe", "pipe"] : ["ignore", "pipe", "inherit"],
  })
  const out = r.stdout ?? ""
  if (!opts.quiet) {
    // The build's own log is long: show its tail and every NATIVE_PERF line.
    const lines = out.split("\n")
    for (const l of lines.filter((l) => l.includes("NATIVE_PERF") || /\*\* (TEST|BUILD) /.test(l)))
      console.log(l)
  }
  return { status: r.status ?? 1, out }
}

function text(cmd: string[]): string {
  return run(cmd, { quiet: true }).out.trim()
}

function readJsonFiles(dir: string, match: RegExp): { file: string; json: unknown }[] {
  if (!existsSync(dir)) return []
  const out: { file: string; json: unknown }[] = []
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) out.push(...readJsonFiles(p, match))
    else if (match.test(name)) out.push({ file: p, json: JSON.parse(readFileSync(p, "utf8")) })
  }
  return out
}

function appFigures(dir: string): Measured["app"] {
  const app: Measured["app"] = {}
  for (const { json } of readJsonFiles(dir, /^native-perf-.*\.json$/)) {
    const entry = json as Record<string, unknown>
    if (typeof entry.test === "string") app[entry.test] = entry
  }
  return app
}

function bootedSimulators(): string[] {
  const out = text(["xcrun", "simctl", "list", "devices", "booted", "--json"])
  try {
    const devices =
      (JSON.parse(out) as { devices?: Record<string, { udid: string; state: string }[]> })
        .devices ?? {}
    return Object.values(devices)
      .flat()
      .filter((d) => d.state === "Booted")
      .map((d) => d.udid)
  } catch {
    return []
  }
}

function adb(): string {
  const home = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
  return home ? path.join(home, "platform-tools/adb") : "adb"
}

function runningEmulators(): string[] {
  return text([adb(), "devices"])
    .split("\n")
    .map((l) => l.split(/\s+/))
    .filter(([serial, state]) => serial?.startsWith("emulator-") && state === "device")
    .map(([serial]) => serial as string)
}

function simulatorUdid(name: string): { udid: string; runtime: string } | null {
  const parsed = JSON.parse(
    text(["xcrun", "simctl", "list", "devices", "available", "--json"]),
  ) as { devices: Record<string, { udid: string; name: string }[]> }
  const candidates = Object.entries(parsed.devices)
    .filter(([runtime]) => runtime.includes("iOS"))
    .flatMap(([runtime, list]) =>
      list
        .filter((d) => d.name === name)
        .map((d) => ({ udid: d.udid, runtime: runtime.replace(/.*SimRuntime\./, "") })),
    )
  return (
    candidates.sort((a, b) =>
      b.runtime.localeCompare(a.runtime, undefined, { numeric: true }),
    )[0] ?? null
  )
}

function measureIos(args: Args, out: string, env: Environment): Measured {
  if (runningEmulators().length && !args.allowBoth)
    throw new Error(
      "an Android emulator is running: one simulator or emulator at a time (stop it, or --allow-both)",
    )
  const name = args.deviceName ?? "iPhone 17 Pro"
  const sim = args.udid ? { udid: args.udid, runtime: "?" } : simulatorUdid(name)
  if (!sim) throw new Error(`no available simulator named ${name} (--udid or --device-name)`)
  env.target = `${name} simulator, ${sim.runtime} (${sim.udid})`
  env.toolchain = text(["xcodebuild", "-version"]).replace(/\n/g, " ")
  const wasBooted = bootedSimulators().includes(sim.udid)
  const bundle = path.join(out, "perf.xcresult")
  const derived = path.join(out, "DerivedData")
  rmSync(bundle, { recursive: true, force: true })
  try {
    const result = run(
      [
        "xcodebuild",
        "test",
        "-project",
        "ios/Liaison.xcodeproj",
        "-scheme",
        "LiaisonPerf",
        "-destination",
        `id=${sim.udid}`,
        "-derivedDataPath",
        derived,
        "-resultBundlePath",
        bundle,
        // Debug keeps the stand-in core and the probes; the code is optimised like Release.
        "SWIFT_OPTIMIZATION_LEVEL=-O",
        "SWIFT_COMPILATION_MODE=wholemodule",
        "GCC_OPTIMIZATION_LEVEL=s",
        "KOTLIN_FRAMEWORK_BUILD_TYPE=release",
        ...(args.only ? [`-only-testing:LiaisonUITests/NativePerfUITests/${args.only}`] : []),
      ],
      { cwd: NATIVE, env: { TEST_RUNNER_LIAISON_PERF_OUT: out } },
    )
    writeFileSync(path.join(out, "xcodebuild.log"), result.out)
    if (result.status !== 0)
      console.error(
        `xcodebuild exited ${result.status} (figures still read; log: ${out}/xcodebuild.log)`,
      )
    // The runner's JSON files, else the NATIVE_PERF lines of the log.
    const app = appFigures(out)
    for (const line of result.out.split("\n")) {
      const m = /NATIVE_PERF (\{.*\})/.exec(line)
      if (!m) continue
      const entry = JSON.parse(m[1] as string) as Record<string, unknown>
      if (typeof entry.test === "string") app[entry.test] ??= entry
    }
    const metrics = existsSync(bundle)
      ? text([
          "xcrun",
          "xcresulttool",
          "get",
          "test-results",
          "metrics",
          "--path",
          bundle,
          "--compact",
        ])
      : ""
    return {
      platform: "ios",
      app,
      xctest: metrics ? parseXcresultMetrics(JSON.parse(metrics)) : {},
    }
  } finally {
    if (!wasBooted) spawnSync("xcrun", ["simctl", "shutdown", sim.udid])
    if (!args.keepBuild) rmSync(derived, { recursive: true, force: true })
  }
}

function startEmulator(avd: string, gpu: string): { serial: string; stop: () => void } {
  if (bootedSimulators().length)
    throw new Error("an iOS simulator is booted: one simulator or emulator at a time")
  const home = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
  if (!home) throw new Error("ANDROID_HOME is not set")
  const before = new Set(runningEmulators())
  const proc = Bun.spawn(
    [
      path.join(home, "emulator/emulator"),
      "-avd",
      avd,
      "-no-window",
      "-no-audio",
      "-no-boot-anim",
      "-no-snapshot-save",
      "-gpu",
      gpu,
    ],
    {
      stdout: "ignore",
      stderr: "ignore",
    },
  )
  const deadline = Date.now() + 300_000
  let serial = ""
  while (Date.now() < deadline) {
    serial = runningEmulators().find((s) => !before.has(s)) ?? ""
    if (serial && text([adb(), "-s", serial, "shell", "getprop", "sys.boot_completed"]) === "1")
      break
    Bun.sleepSync(3000)
  }
  if (!serial) {
    proc.kill()
    throw new Error(`emulator ${avd} did not boot in 5 min`)
  }
  return {
    serial,
    stop: () => {
      spawnSync(adb(), ["-s", serial, "emu", "kill"])
      proc.kill()
    },
  }
}

function measureAndroid(args: Args, out: string, env: Environment): Measured {
  const emulator = args.avd ? startEmulator(args.avd, args.gpu) : null
  try {
    const serial = emulator?.serial ?? args.serial ?? runningEmulators()[0] ?? ""
    if (!serial)
      throw new Error("no device: start an emulator (--avd <name>) or connect a device (--serial)")
    const model = text([adb(), "-s", serial, "shell", "getprop", "ro.product.model"])
    const sdk = text([adb(), "-s", serial, "shell", "getprop", "ro.build.version.sdk"])
    const qemu =
      text([adb(), "-s", serial, "shell", "getprop", "ro.kernel.qemu"]) === "1" ||
      serial.startsWith("emulator-")
    env.simulated = qemu
    env.target = `${model} (API ${sdk}${qemu ? `, emulator${emulator ? `, gpu ${args.gpu}` : ""}` : ""}, ${serial})`
    env.toolchain = `AGP ${/agp = "([^"]+)"/.exec(readFileSync(path.join(NATIVE, "gradle/libs.versions.toml"), "utf8"))?.[1] ?? "?"}`
    const outputs = path.join(
      NATIVE,
      "android-benchmark/build/outputs/connected_android_test_additional_output",
    )
    rmSync(outputs, { recursive: true, force: true })
    const result = run(
      [
        "./gradlew",
        "--console=plain",
        ":benchmark:connectedBenchmarkAndroidTest",
        ...(args.only
          ? [
              `-Pandroid.testInstrumentationRunnerArguments.class=sh.liaison.benchmark.NativePerfBenchmark#${args.only}`,
            ]
          : []),
      ],
      { cwd: NATIVE, env: { ANDROID_SERIAL: serial } },
    )
    writeFileSync(path.join(out, "gradle.log"), result.out)
    if (result.status !== 0)
      console.error(`gradle exited ${result.status} (figures still read; log: ${out}/gradle.log)`)
    const app = appFigures(outputs)
    const macro: NonNullable<Measured["macro"]> = {}
    for (const { json } of readJsonFiles(outputs, /benchmarkData\.json$/))
      Object.assign(macro, parseMacrobenchmark(json))
    return { platform: "android", app, macro }
  } finally {
    emulator?.stop()
    if (!args.keepBuild)
      rmSync(path.join(NATIVE, "android-benchmark/build"), { recursive: true, force: true })
  }
}

interface Args {
  platform?: Platform
  check?: string
  out?: string
  udid?: string
  deviceName?: string
  avd?: string
  serial?: string
  keepBuild: boolean
  allowBoth: boolean
  /** One test only (`testMemoryAfterTwentyScreens` on iOS, `memoryAfterTwentyScreens` on Android). */
  only?: string
  /** The emulator's renderer (`-gpu`): the host GPU by default, as the walk runs it. */
  gpu: string
}

export function parseArgs(argv: string[]): Args {
  const args: Args = { keepBuild: false, allowBoth: false, gpu: "host" }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${a} needs a value`)
      return v
    }
    if (a === "--ios") args.platform = "ios"
    else if (a === "--android") args.platform = "android"
    else if (a === "--check") args.check = next()
    else if (a === "--out") args.out = next()
    else if (a === "--udid") args.udid = next()
    else if (a === "--device-name") args.deviceName = next()
    else if (a === "--avd") args.avd = next()
    else if (a === "--serial") args.serial = next()
    else if (a === "--gpu") args.gpu = next()
    else if (a === "--only") args.only = next()
    else if (a === "--keep-build") args.keepBuild = true
    else if (a === "--allow-both") args.allowBoth = true
    else throw new Error(`unknown argument ${a}`)
  }
  if (!args.platform && !args.check) throw new Error("--ios, --android or --check <dir>")
  return args
}

function main(): number {
  const args = parseArgs(process.argv.slice(2))
  if (args.check) {
    const measured = JSON.parse(
      readFileSync(path.join(args.check, "native-perf-measured.json"), "utf8"),
    ) as Measured
    const env = JSON.parse(
      readFileSync(path.join(args.check, "native-perf-environment.json"), "utf8"),
    ) as Environment
    const verdicts = evaluate(measured)
    console.log(report(verdicts, env))
    return exitCode(verdicts)
  }
  const platform = args.platform as Platform
  const out = args.out ?? mkdtempSync(path.join(os.tmpdir(), `liaison-native-perf-${platform}-`))
  mkdirSync(out, { recursive: true })
  const env: Environment = {
    platform,
    target: "?",
    simulated: platform === "ios",
    host: `${text(["sysctl", "-n", "hw.model"]) || os.hostname()} ${os.arch()}`,
    hostLoadBefore: os.loadavg(),
    hostLoadAfter: [],
    cpus: os.cpus().length,
    toolchain: "?",
    commit: text(["git", "-C", ROOT, "rev-parse", "--short", "HEAD"]),
  }
  const measured = platform === "ios" ? measureIos(args, out, env) : measureAndroid(args, out, env)
  env.hostLoadAfter = os.loadavg()
  writeFileSync(path.join(out, "native-perf-measured.json"), JSON.stringify(measured, null, 2))
  writeFileSync(path.join(out, "native-perf-environment.json"), JSON.stringify(env, null, 2))
  const verdicts = evaluate(measured)
  writeFileSync(
    path.join(out, "native-perf-summary.json"),
    JSON.stringify({ environment: env, verdicts }, null, 2),
  )
  if (!args.keepBuild) rmSync(path.join(out, "perf.xcresult"), { recursive: true, force: true })
  console.log(`\n${report(verdicts, env)}\n\nresults: ${out}`)
  return exitCode(verdicts)
}

if (import.meta.main) {
  try {
    process.exit(main())
  } catch (e) {
    console.error(`native-perf: ${e instanceof Error ? e.message : String(e)}`)
    process.exit(2)
  }
}
