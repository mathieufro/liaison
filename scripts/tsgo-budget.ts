#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `bun run scripts/tsgo-budget.ts [--update] [--project <dir>]...`
//
// The type checker's cost per TypeScript project stays inside a budget. Each project (the ones
// `scripts/ci-scope.ts typecheck` checks) is checked from scratch with one checker
// (`tsgo --noEmit --incremental false --checkers 1 --extendedDiagnostics`, so the counts do not
// depend on the core count) and compared with scripts/tsgo-budget.json:
//   - instantiations: deterministic for a tree; red above the budget by more than 5 %;
//   - peak RSS: red above the budget by more than 15 %, read only on the platform the budget was
//     measured on (the allocator differs between macOS and Linux).
// A new project, or one whose cost went down, only prints a note; `--update` rewrites the file with
// this run's numbers (after a deliberate change, reviewed like code).
//
// Why: one tsgo over apps/api peaked at 7.7 GB with the default four checkers (9,347 files, 13.9M
// instantiations), enough to run a 16 GB development machine out of memory next to other work. A
// generic type that multiplies instantiations (a validator schema inferred through a router chain, a
// query builder type spread over every table) shows here the day it lands.
//
// apps/api is checked as several programs (scripts/typecheck-api.ts): each has a budget of its own,
// `apps/api:<program>`, so one that grows past ~1.5 GB shows by name.
//
// Heavy: it checks every project. It runs in the nightly static lane, not on every change.

import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { projects } from "./ci-scope"

const ROOT = resolve(import.meta.dir, "..")
const BUDGET_FILE = join(ROOT, "scripts", "tsgo-budget.json")

export interface Measure {
  files: number
  instantiations: number
  rssMb: number
  seconds: number
}

export interface BudgetFile {
  platform: string
  projects: Record<string, { instantiations: number; rssMb: number }>
}

export const INSTANTIATION_SLACK = 1.05
export const RSS_SLACK = 1.15

/** The counts tsgo's --extendedDiagnostics prints. */
export function parseDiagnostics(out: string): { files: number; instantiations: number } {
  const num = (label: string) => {
    const m = out.match(new RegExp(`^${label}:\\s+(\\d+)`, "m"))
    if (!m) throw new Error(`tsgo printed no "${label}:" line`)
    return Number(m[1])
  }
  return { files: num("Files"), instantiations: num("Instantiations") }
}

/** Red lines and notes for one project against its budget. */
export function judge(
  dir: string,
  m: Measure,
  budget: BudgetFile["projects"][string] | undefined,
  samePlatform: boolean,
): { red: string[]; notes: string[] } {
  const red: string[] = []
  const notes: string[] = []
  if (!budget) {
    notes.push(
      `${dir}: no budget yet (${m.instantiations} instantiations, ${m.rssMb} MB): run --update`,
    )
    return { red, notes }
  }
  if (m.instantiations > budget.instantiations * INSTANTIATION_SLACK)
    red.push(
      `${dir}: ${m.instantiations} instantiations, budget ${budget.instantiations} (+${Math.round((m.instantiations / budget.instantiations - 1) * 100)} %)`,
    )
  else if (m.instantiations < budget.instantiations * 0.9)
    notes.push(
      `${dir}: ${m.instantiations} instantiations, ${budget.instantiations} budgeted: lower it with --update`,
    )
  if (samePlatform && m.rssMb > budget.rssMb * RSS_SLACK)
    red.push(
      `${dir}: peak ${m.rssMb} MB, budget ${budget.rssMb} MB (+${Math.round((m.rssMb / budget.rssMb - 1) * 100)} %)`,
    )
  return { red, notes }
}

/** One project's cost: a cold single-checker run, in a child of its own so its peak RSS is tsgo's alone. */
function measure(tsconfig: string): Measure {
  const t0 = Date.now()
  const r = spawnSync("bun", [import.meta.path, "--one", tsconfig], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
  const line = (r.stdout ?? "").split("\n").find((l) => l.startsWith("{"))
  if (!line) throw new Error(`measuring ${tsconfig} failed: ${(r.stderr ?? "").slice(-2000)}`)
  return {
    ...(JSON.parse(line) as Omit<Measure, "seconds">),
    seconds: Math.round((Date.now() - t0) / 100) / 10,
  }
}

/**
 * A chunked project's costs: scripts/typecheck-api.ts --measure runs its programs cold with one
 * checker and prints each one's counts and peak RSS on a `MEASURE {...}` line.
 */
function measureChunked(): Record<string, Measure> {
  const t0 = Date.now()
  const r = spawnSync(
    "bun",
    [join(ROOT, "scripts/typecheck-api.ts"), "--measure", "--checkers", "1"],
    {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  )
  const line = (r.stdout ?? "").split("\n").find((l) => l.startsWith("MEASURE "))
  if (!line || r.status !== 0)
    throw new Error(
      `measuring the API's chunks failed: ${(r.stdout ?? "").slice(-3000)}${(r.stderr ?? "").slice(-2000)}`,
    )
  const steps = JSON.parse(line.slice("MEASURE ".length)) as Record<
    string,
    { rssMb: number; files?: number; instantiations?: number }
  >
  const seconds = Math.round((Date.now() - t0) / 100) / 10
  return Object.fromEntries(
    Object.entries(steps).map(([k, v]) => [
      k,
      { files: v.files ?? 0, instantiations: v.instantiations ?? 0, rssMb: v.rssMb, seconds },
    ]),
  )
}

/** tsgo's native binary: run directly, so the child's peak RSS is the checker's own (no launcher). */
export function tsgoBinary(root = ROOT, plat = process.platform, arch = process.arch): string {
  // The platform package is a dependency of @typescript/native-preview (bun's isolated installs keep
  // it beside that package, not at the top of node_modules).
  try {
    const preview = dirname(Bun.resolveSync("@typescript/native-preview/package.json", root))
    const native = join(
      dirname(Bun.resolveSync(`@typescript/native-preview-${plat}-${arch}/package.json`, preview)),
      "lib/tsgo",
    )
    if (existsSync(native)) return native
  } catch {}
  return join(root, "node_modules/.bin/tsgo")
}

/** `--one <tsconfig>`: runs tsgo, prints its counts and its peak RSS. */
function measureOne(tsconfig: string): void {
  const r = Bun.spawnSync(
    [
      tsgoBinary(),
      "--noEmit",
      "--incremental",
      "false",
      "--checkers",
      "1",
      "--extendedDiagnostics",
      "-p",
      join(ROOT, tsconfig),
    ],
    { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
  )
  const out = `${r.stdout.toString()}${r.stderr.toString()}`
  if (!/^Instantiations:/m.test(out)) {
    console.error(
      `tsgo on ${tsconfig} printed no diagnostics (exit ${r.exitCode}): ${out.slice(-2000)}`,
    )
    process.exit(1)
  }
  console.log(
    JSON.stringify({
      ...parseDiagnostics(out),
      rssMb: Math.round(Number(r.resourceUsage?.maxRSS ?? 0) / 1024 / 1024),
    }),
  )
}

const platform = () => `${process.platform}-${process.arch}`

if (import.meta.main && process.argv[2] === "--one") {
  measureOne(process.argv[3] as string)
} else if (import.meta.main) {
  const argv = process.argv.slice(2)
  const update = argv.includes("--update")
  const only = argv.flatMap((a, i) => (argv[i - 1] === "--project" ? [a] : []))
  const budget = JSON.parse(readFileSync(BUDGET_FILE, "utf8")) as BudgetFile
  const samePlatform = budget.platform === platform()
  if (!samePlatform)
    console.log(
      `tsgo-budget: RSS budgets were measured on ${budget.platform}, this is ${platform()}: instantiations only`,
    )
  const all = projects().filter((p) => only.length === 0 || only.includes(p.dir))
  const red: string[] = []
  const notes: string[] = []
  const next: BudgetFile = { platform: platform(), projects: { ...budget.projects } }
  for (const p of all) {
    // A chunked project (apps/api) is several programs: each one has its own budget, `<dir>:<step>`.
    const measured: [string, Measure][] = p.chunked
      ? Object.entries(measureChunked()).map(([step, m]) => [`${p.dir}:${step}`, m])
      : [[p.dir, measure(p.tsconfig)]]
    if (p.chunked) delete next.projects[p.dir]
    for (const [name, m] of measured) {
      console.log(
        `tsgo-budget: ${name}: ${m.files} files, ${m.instantiations} instantiations, peak ${m.rssMb} MB, ${m.seconds} s`,
      )
      const j = judge(name, m, budget.projects[name], samePlatform)
      red.push(...j.red)
      notes.push(...j.notes)
      next.projects[name] = { instantiations: m.instantiations, rssMb: m.rssMb }
    }
  }
  for (const n of notes) console.log(`note: ${n}`)
  if (update) {
    writeFileSync(BUDGET_FILE, `${JSON.stringify(next, null, 2)}\n`)
    console.log(`tsgo-budget: ${BUDGET_FILE} updated`)
    process.exit(0)
  }
  for (const r of red) console.log(`OVER BUDGET: ${r}`)
  console.log(
    red.length
      ? `tsgo-budget: ${red.length} over budget`
      : `tsgo-budget: ${all.length} project(s) within budget`,
  )
  process.exit(red.length ? 1 : 0)
}
