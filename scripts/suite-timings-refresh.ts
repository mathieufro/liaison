#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `bun run scripts/suite-timings-refresh.ts <nightly run dir> [suite...]`: rewrites
// scripts/lib/suite-timings.json, the per-file seconds that the nightly's `bun test` splits
// (`test-run.ts <suite> --shard i/n`) are dealt by, from a run's suite logs (`<suite>.log` and
// `<suite>.<i>of<n>.log`). Suites the run did not log keep their table. Commit the result when
// a split's shards drift apart in the nightly summary.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { bunLogFileSeconds, type SuiteTimings } from "./lib/suite-timings"

const TABLE = path.join(import.meta.dir, "lib/suite-timings.json")
const DEFAULT_SUITES = ["cell", "demo-seed", "integration", "integration-extra"]

const [runDir, ...named] = process.argv.slice(2)
if (!runDir || !existsSync(runDir)) {
  console.error("usage: bun run scripts/suite-timings-refresh.ts <nightly run dir> [suite...]")
  process.exit(2)
}
const suites = named.length > 0 ? named : DEFAULT_SUITES
const table = JSON.parse(readFileSync(TABLE, "utf8")) as SuiteTimings
const logs = readdirSync(runDir)
for (const suite of suites) {
  const mine = logs.filter(
    (f) => f === `${suite}.log` || new RegExp(`^${suite}\\.\\d+of\\d+\\.log$`).test(f),
  )
  if (mine.length === 0) {
    console.log(`${suite}: no log in ${runDir}, table kept`)
    continue
  }
  const seconds: Record<string, number> = {}
  for (const f of mine)
    Object.assign(seconds, bunLogFileSeconds(readFileSync(path.join(runDir, f), "utf8")))
  const sorted = Object.fromEntries(Object.entries(seconds).sort(([a], [b]) => a.localeCompare(b)))
  table[suite] = sorted
  const total = Object.values(seconds).reduce((a, b) => a + b, 0)
  console.log(`${suite}: ${Object.keys(seconds).length} files, ${total} s from ${mine.join(", ")}`)
}
writeFileSync(TABLE, `${JSON.stringify(table, null, 2)}\n`)
