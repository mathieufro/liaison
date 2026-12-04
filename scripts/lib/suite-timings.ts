// SPDX-License-Identifier: FSL-1.1-ALv2
// Per-file seconds of the `bun test` suites the nightly splits (scripts/lib/suite-timings.json),
// read from a run's suite logs. `test-run.ts <suite> --shard i/n` deals a suite's files by these
// seconds (pickShardByTime), so no shard draws most of the long files.
// `bun run scripts/suite-timings-refresh.ts <nightly run dir>` rewrites the table.

export type SuiteTimings = Record<string, Record<string, number>>

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips the ANSI colours bun prints
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g
const FILE_HEADER = /^([\w./@-]+\.(?:test|spec)\.tsx?):$/
const LOG_TIME = /"time":(\d{13})/
const TEST_LINE = /^\s*[✓✗(].*\[([\d.]+)(ms|s)\]\s*$/

/**
 * Seconds per file of one `bun test` log: the larger of its tests' summed durations and the span
 * from its first log line to the next file's (the span also holds the file's hooks: boots, seeds).
 */
export function bunLogFileSeconds(log: string): Record<string, number> {
  const order: string[] = []
  const firstAt = new Map<string, number>()
  const testSum = new Map<string, number>()
  let current: string | null = null
  for (const raw of log.split("\n")) {
    const line = raw.replace(ANSI, "")
    const header = FILE_HEADER.exec(line)
    if (header) {
      current = header[1] as string
      if (!testSum.has(current)) order.push(current)
      testSum.set(current, testSum.get(current) ?? 0)
      continue
    }
    if (current === null) continue
    const at = LOG_TIME.exec(line)
    if (at) {
      if (!firstAt.has(current)) firstAt.set(current, Number(at[1]))
      continue
    }
    const t = TEST_LINE.exec(line)
    if (t) {
      const s = Number(t[1]) * (t[2] === "s" ? 1 : 0.001)
      testSum.set(current, (testSum.get(current) ?? 0) + s)
    }
  }
  const stamped = order.filter((f) => firstAt.has(f))
  const out: Record<string, number> = {}
  for (const f of order) {
    const i = stamped.indexOf(f)
    const next = i >= 0 ? stamped[i + 1] : undefined
    const span = next ? ((firstAt.get(next) as number) - (firstAt.get(f) as number)) / 1000 : 0
    out[f] = Math.max(1, Math.round(Math.max(span, testSum.get(f) ?? 0)))
  }
  return out
}
