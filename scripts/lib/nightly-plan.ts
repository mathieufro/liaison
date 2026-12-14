// SPDX-License-Identifier: FSL-1.1-ALv2
// scripts/lib/nightly-plan.ts
//
// `scripts/test-run.ts nightly` (`bun run test:nightly`): every suite of
// `test-run.ts full` but the native builds (the wrapper's nightly runs those under
// the native lock), several at once, as many as the machine's memory allows.
//
// The run is a pool of workers. Each worker is a namespace (`<ns>_n<i>`: its own
// database cloned from the one migrated template, Redis and Meili prefixes, port
// block) that runs one suite after another as a child `test-run.ts <suite>`, so a
// suite always runs exactly as a developer runs it alone.
//
// Memory, not CPU, decides what runs (a 16 GB machine shared with other work):
//   - The pool's size comes from the memory available when the run starts, less
//     what the substrate's containers may still grow into, less the reserve.
//   - A worker starts its next suite only when that suite's measured cost fits
//     the headroom left NOW: available memory, less the reserve and a margin,
//     less what the suites already running have yet to allocate (their cost
//     minus their current RSS). Nothing fits: it waits and samples again. A
//     smaller suite further down the queue may go first (backfill). When nothing
//     at all is running, the head of the queue starts whatever the reading, so
//     the run always progresses.
//   - Inside the unit suite, shards past the first pause between batches while
//     available memory is under the floor (TEST_BACKOFF_FLOOR_MB).
//   - The memory guard stays the last line: under the reserve it kills the run,
//     which then reports INFRA (exit MEM_GUARD_EXIT_CODE), never a test failure.

export const NIGHTLY_EXCLUDED: ReadonlySet<string> = new Set(["native", "native-ios"])

/** The nightly's suites: `full`'s order without the native builds. */
export function nightlySuites(fullOrder: readonly string[]): string[] {
  return fullOrder.filter((s) => !NIGHTLY_EXCLUDED.has(s))
}

/** Default memory reserve of the nightly (MiB): what it always leaves free. */
export const NIGHTLY_RESERVE_MB = 3072

/** Headroom kept above the reserve before a suite or a unit batch may start (MiB). */
export const NIGHTLY_MARGIN_MB = 1024

/** RSS of one unit shard's bun process (a batch of 8 files), measured. */
export const UNIT_SHARD_MB = 1100

export interface SuiteCost {
  /** Peak RSS of the suite's process tree, MiB. */
  mb: number
  /** Wall clock alone, seconds: the queue runs the longest first. */
  seconds: number
}

/** A suite never measured: a single `bun test` process. */
export const DEFAULT_COST: SuiteCost = { mb: 900, seconds: 60 }

/**
 * Measured peaks and wall clocks. Memory: a nightly on a 16 vCPU / 32 GB Linux box,
 * four suites side by side, 2026-12-03 on 2c704eec49 (the unit entry's memory is its
 * shards', suiteCost; the unit run peaked at 7.4 GB on eight). Seconds: each suite's
 * wall clock beside the others on the nightly's ccx43 (16 vCPU), 2026-12-04 on
 * 3168ef0dd6, split suites summed over their shards. The queue starts the longest
 * first, so these are what it orders by: a suite measured alone (web-unit 615 s,
 * demo-seed 915 s) ran 2-3x that beside seven others and started last, the run's tail.
 */
export const SUITE_COSTS: Readonly<Record<string, SuiteCost>> = {
  unit: { mb: 0, seconds: 1744 },
  playwright: { mb: 6000, seconds: 4751 },
  "demo-seed": { mb: 2000, seconds: 1450 },
  cell: { mb: 1700, seconds: 2384 },
  "web-unit": { mb: 2500, seconds: 960 },
  integration: { mb: 2400, seconds: 1404 },
  "e2e-parallel": { mb: 2500, seconds: 400 },
  security: { mb: 1300, seconds: 347 },
  "integration-extra": { mb: 1500, seconds: 3317 },
  relations: { mb: 900, seconds: 357 },
  desktop: { mb: 3400, seconds: 130 },
  "worker-env": { mb: 1000, seconds: 107 },
  "api-guards": { mb: 2300, seconds: 61 },
  guards: { mb: 900, seconds: 42 },
  root: { mb: 1000, seconds: 120 },
  "integration-mocked": { mb: 600, seconds: 29 },
  "desktop-ui": { mb: 1000, seconds: 11 },
}

export function suiteCost(suite: string, unitShardCount: number): SuiteCost {
  const c = SUITE_COSTS[suite] ?? DEFAULT_COST
  return suite === "unit" ? { ...c, mb: unitShardCount * UNIT_SHARD_MB } : c
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))

/**
 * Suites the nightly runs as several entries, each `test-run.ts <suite> --shard i/n`
 * in its own worker (namespace, database, port block): alone, any of them is
 * longer than the run's target and would be the run's wall clock. Their files
 * seed and boot their own orgs, so a shard needs nothing from another.
 * TEST_NIGHTLY_SPLITS=demo-seed=3,cell=1 overrides.
 */
export const NIGHTLY_SPLITS: Readonly<Record<string, number>> = {
  "demo-seed": 3,
  // Dealt by measured seconds (scripts/lib/suite-timings.json): each one's longest
  // file (cell 250 s, integration-extra 375 s, integration 290 s) bounds a shard,
  // and beside seven other suites a shard runs about twice its time alone.
  cell: 3,
  "integration-extra": 3,
  integration: 2,
  "web-unit": 2,
  // Its files dealt by measured seconds (test-run.ts --shard); each shard builds, serves and
  // writes its results in its own namespace (pw-lanes.ts, playwright.config.ts).
  playwright: 2,
}

export interface NightlyEntry {
  /** What the run calls it: the suite, or `<suite>.<i>of<n>` for a shard. */
  label: string
  suite: string
  shard: { index: number; total: number } | null
}

/** `demo-seed=3,cell=2` into a split table over the defaults (n=1: whole). */
export function parseNightlySplits(
  text: string | undefined,
  defaults: Readonly<Record<string, number>> = NIGHTLY_SPLITS,
): Record<string, number> {
  const out: Record<string, number> = { ...defaults }
  for (const part of (text ?? "").split(",")) {
    const m = /^\s*([\w-]+)\s*=\s*(\d+)\s*$/.exec(part)
    if (m) out[m[1] as string] = Math.max(1, Number(m[2]))
  }
  return out
}

/** The run's entries: each suite whole, or its shards. */
export function nightlyEntries(
  suites: readonly string[],
  splits: Readonly<Record<string, number>> = NIGHTLY_SPLITS,
): NightlyEntry[] {
  return suites.flatMap((suite): NightlyEntry[] => {
    const n = splits[suite] ?? 1
    if (n <= 1) return [{ label: suite, suite, shard: null }]
    return Array.from({ length: n }, (_, i) => ({
      label: `${suite}.${i + 1}of${n}`,
      suite,
      shard: { index: i + 1, total: n },
    }))
  })
}

/** One entry's cost: a shard holds the suite's peak (one process alike) for its share of the time. */
export function entryCost(
  e: NightlyEntry,
  unitShardCount: number,
  playwrightWorkers = 2,
): SuiteCost {
  const c =
    e.suite === "playwright"
      ? { ...suiteCost(e.suite, unitShardCount), mb: playwrightCostMb(playwrightWorkers) }
      : suiteCost(e.suite, unitShardCount)
  return e.shard ? { mb: c.mb, seconds: Math.ceil(c.seconds / e.shard.total) } : c
}

/**
 * Playwright: one runner plus, per worker, a lane (an API server serving the
 * built web app) and its Chromium. Measured on the nightly: the runner, the
 * mock OIDC and the stubs about 900 MB, each lane about 1300 MB at peak.
 */
export const PLAYWRIGHT_BASE_MB = 900
export const PLAYWRIGHT_LANE_MB = 1300

export function playwrightCostMb(workers: number): number {
  return PLAYWRIGHT_BASE_MB + workers * PLAYWRIGHT_LANE_MB
}

/**
 * Playwright's workers in the nightly: as many lanes as half the budget holds
 * (the suite is the run's longest) and one per three CPUs (a lane is an API
 * server, a browser and the test: four lanes on 8 vCPUs took 2730 s where two
 * took 2310 s beside three other suites), 2..6.
 */
export function nightlyPlaywrightWorkers(budgetMb: number, cpus: number): number {
  const byMemory = Math.floor((budgetMb * 0.5 - PLAYWRIGHT_BASE_MB) / PLAYWRIGHT_LANE_MB)
  return clamp(Math.min(byMemory, Math.floor(cpus / 3)), 2, 6)
}

/**
 * The run's budget (MiB) from what the machine has when it starts: available
 * memory, less what the substrate's containers may still grow into (their limits
 * less their use: memory a lazily filled VM or cgroup has not taken yet), less
 * the reserve.
 */
export function nightlyBudgetMb(opts: {
  availableMb: number
  substrateHeadroomMb: number
  reserveMb: number
}): number {
  return Math.max(0, Math.floor(opts.availableMb - opts.substrateHeadroomMb - opts.reserveMb))
}

/** Unit shards: three per four CPUs, at most 60% of the budget (the long pole), 1..6. */
export function unitShards(cpus: number, budgetMb: number): number {
  const byMemory = Math.floor((budgetMb * 0.6) / UNIT_SHARD_MB)
  return clamp(Math.min(Math.floor((cpus * 3) / 4), byMemory), 1, 6)
}

export function vitestWorkers(cpus: number): number {
  return clamp(Math.floor(cpus / 3), 2, 4)
}

/** Workers (suites at once): one per 1.2 GB of budget, at most 6 and 60% of the CPUs. */
export function poolSize(cpus: number, budgetMb: number): number {
  return clamp(Math.min(Math.floor(cpus * 0.6), Math.floor(budgetMb / 1200)), 1, 6)
}

/** The queue: longest first (the run ends with its slowest suite), ties in `full`'s order. */
export function nightlyQueue(suites: readonly string[], unitShardCount: number): string[] {
  return suites
    .map((s, i) => ({ s, i, sec: suiteCost(s, unitShardCount).seconds }))
    .sort((a, b) => b.sec - a.sec || a.i - b.i)
    .map((x) => x.s)
}

/** The entries' queue: longest first, ties in the given order. */
export function nightlyEntryQueue(
  entries: readonly NightlyEntry[],
  seconds: (e: NightlyEntry) => number,
): NightlyEntry[] {
  return entries
    .map((e, i) => ({ e, i, sec: seconds(e) }))
    .sort((a, b) => b.sec - a.sec || a.i - b.i)
    .map((x) => x.e)
}

export interface RunningSuite {
  suite: string
  /** Its planned cost, MiB. */
  estMb: number
  /** Its process tree's RSS now, MiB. */
  rssMb: number
}

export interface Headroom {
  availableMb: number
  /** macOS kernel pressure at warn or worse. */
  pressureWarn: boolean
  reserveMb: number
  marginMb: number
  running: readonly RunningSuite[]
}

/** MiB a new suite may take now (negative: over). */
export function headroomMb(h: Headroom): number {
  const pending = h.running.reduce((sum, r) => sum + Math.max(0, r.estMb - r.rssMb), 0)
  return h.availableMb - h.reserveMb - h.marginMb - pending
}

/**
 * Index in `queue` of the suite to start now, or null to wait. Nothing running:
 * the head, whatever the reading (progress). Kernel pressure: nothing. Else the
 * first suite whose cost fits the headroom.
 */
export function pickNext(
  queue: readonly string[],
  costMb: (suite: string) => number,
  h: Headroom,
): number | null {
  if (queue.length === 0) return null
  if (h.running.length === 0) return 0
  if (h.pressureWarn) return null
  const room = headroomMb(h)
  const i = queue.findIndex((s) => costMb(s) <= room)
  return i >= 0 ? i : null
}

/** Whether a unit shard past the first waits before its next batch. */
export function shouldPauseBatch(
  availableMb: number,
  pressureWarn: boolean,
  floorMb: number,
): boolean {
  return pressureWarn || availableMb < floorMb
}

/**
 * Peak RSS of the substrate's containers together under a nightly, MiB (Postgres
 * with every worker's backends, Redis, Meili, the object store): their limits sum
 * to 5 GiB, a nightly does not take them all.
 */
export const SUBSTRATE_PEAK_MB = 3500

/**
 * What the substrate's containers may still grow into, MiB, from
 * `docker stats --no-stream --format '{{.MemUsage}}'` ("1.2GiB / 3GiB" per line):
 * their measured peak less what they use now, never more than their limits
 * allow. A container without a limit (the VM's total shown) counts no room.
 */
export function parseDockerHeadroomMb(
  text: string,
  vmTotalMb?: number,
  peakMb = SUBSTRATE_PEAK_MB,
): number {
  const unit: Record<string, number> = {
    B: 1 / 1048576,
    KiB: 1 / 1024,
    MiB: 1,
    GiB: 1024,
    kB: 1 / 1024,
    MB: 1,
    GB: 1024,
  }
  const toMb = (v: string): number | null => {
    const m = /^([\d.]+)\s*([KMG]i?B|kB|B)$/.exec(v.trim())
    if (!m) return null
    const f = unit[m[2] as string]
    return f === undefined ? null : Number(m[1]) * f
  }
  let used = 0
  let room = 0
  let seen = false
  for (const line of text.split("\n")) {
    const [u, l] = line.split("/").map((x) => x.trim())
    if (!u || !l) continue
    const um = toMb(u)
    const lm = toMb(l)
    if (um === null || lm === null) continue
    seen = true
    used += um
    if (vmTotalMb !== undefined && Math.abs(lm - vmTotalMb) < 64) continue
    room += Math.max(0, lm - um)
  }
  if (!seen) return 0
  return Math.floor(Math.min(room, Math.max(0, peakMb - used)))
}

/** Unknown names among `only` (a typo must not silently run nothing). */
export function unknownNightlySuites(only: readonly string[], suites: readonly string[]): string[] {
  const known = new Set<string>(suites)
  return only.filter((s) => !known.has(s))
}

/**
 * A failing suite's failing files run once more, alone, once every lane is done (the box is
 * quiet then): fail twice is RED, fail then pass is FLAKY, printed by name under the suite and
 * never hidden. Every suite whose failing files can be named is retried (`bun test` suites and
 * Playwright): a timing-bound test the lanes' shared CPUs pushed over its bound, or a page a
 * loaded browser never painted, otherwise turned a whole 50-minute run red (2026-12-14).
 */
export function failedFilesFor(suite: string, output: string): string[] {
  return suite === "playwright" ? failedPlaywrightFiles(output) : failedBunTestFiles(output)
}

const PLAYWRIGHT_FAILURE = /^\s*\d+\) \[[^\]]+\] › (\S+?\.(?:test|spec)\.[cm]?[jt]sx?):\d+:\d+ ›/

/** The spec files of a Playwright run's failures (`  1) [chromium] › src/x.test.ts:38:1 › ...`). */
export function failedPlaywrightFiles(output: string): string[] {
  const failed = new Set<string>()
  for (const raw of output.split("\n")) {
    const m = PLAYWRIGHT_FAILURE.exec(raw.replace(ANSI, ""))
    if (m) failed.add(m[1] as string)
  }
  return [...failed]
}

/** At most this many files are rerun: more means the suite is broken, not loaded. */
export const QUIET_RETRY_MAX_FILES = 8

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI colour codes in bun output
const ANSI = /\x1b\[[0-9;]*[a-zA-Z]/g
const FILE_HEADER = /^(\S+\.(?:test|spec)\.[cm]?[jt]sx?):$/
const FAILED_TEST = /^(?:✗|\(fail\)) /
const SUMMARY = /^\d+ tests? (?:failed|skipped|todo):$/

/**
 * The test files with a failing test in a `bun test` run's output: bun prints
 * each file's path on its own line (`path:`) before that file's results.
 * Paths are as bun printed them (relative to the suite's directory, or absolute
 * for a file outside it).
 */
export function failedBunTestFiles(output: string): string[] {
  const failed = new Set<string>()
  let current: string | null = null
  for (const raw of output.split("\n")) {
    const line = raw.replace(ANSI, "").trimEnd()
    // bun's closing lists ("3 tests failed:") repeat failures under no file.
    if (SUMMARY.test(line)) {
      current = null
      continue
    }
    const header = FILE_HEADER.exec(line)
    if (header) {
      current = header[1] as string
      continue
    }
    if (current && FAILED_TEST.test(line.trimStart())) failed.add(current)
  }
  return [...failed]
}

/** One core's times as `os.cpus()` gives them, milliseconds. */
export interface CpuTimes {
  times: { user: number; nice: number; sys: number; idle: number; irq: number }
}

/** All cores' CPU time so far, milliseconds: busy (everything but idle) and in all. */
export function cpuTotals(cpus: readonly CpuTimes[]): { busyMs: number; totalMs: number } {
  let busyMs = 0
  let totalMs = 0
  for (const { times: t } of cpus) {
    const all = t.user + t.nice + t.sys + t.idle + t.irq
    busyMs += all - t.idle
    totalMs += all
  }
  return { busyMs, totalMs }
}

/** How busy the cores were between two readings, percent of their capacity (0..100). */
export function cpuBusyPercent(
  from: { busyMs: number; totalMs: number },
  to: { busyMs: number; totalMs: number },
): number {
  const total = to.totalMs - from.totalMs
  if (!(total > 0)) return 0
  return Math.round((100 * (to.busyMs - from.busyMs)) / total)
}
