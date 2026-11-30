// SPDX-License-Identifier: FSL-1.1-ALv2
// The split of the api unit suite over CI jobs (TEST_UNIT_PART=k/n). Every job
// computes the same split from the same inputs: the sorted file list and the
// checked-in timings (scripts/unit-timings.json, wall times measured on CI
// runners), never a runner's own history. Files are dealt longest first to the
// part with the least estimated time (LPT), so the parts end close together; a
// file with no recorded time counts as UNTIMED_FILE_MS. `reserveFirstMs` is
// time part 1 spends on something else (the relation cells run there), so it
// takes fewer files.
import { readFileSync } from "node:fs"
import path from "node:path"

export const UNTIMED_FILE_MS = 3_000
/** The relation cells' time when the timings file has none (CI, 2026-11-30: 191 s). */
export const RELATIONS_FALLBACK_MS = 190_000
/** The key that holds the relation cells' wall time in the timings file. */
export const RELATIONS_KEY = "@relations"
/**
 * Files a CI unit job runs at once, on average: the per-file times add up to
 * this many times the job's wall clock (CI, 2026-11-30: 1944 s of files in a
 * 752 s run). The relation cells run alone after the files, so their wall time
 * weighs this much in file time.
 */
export const JOB_PARALLELISM = 2.5

/** Part 1's head start in file time when it also runs the relation cells. */
export function relationsReserveMs(timings: PartTimings): number {
  return (timings[RELATIONS_KEY] ?? RELATIONS_FALLBACK_MS) * JOB_PARALLELISM
}

export type PartTimings = Record<string, number>

export function checkedInTimingsPath(root: string): string {
  return path.join(root, "scripts/unit-timings.json")
}

export function readPartTimings(file: string): PartTimings {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as PartTimings
  } catch {
    return {}
  }
}

/** The files of part `k` (1-based) of `n`: every file in exactly one part. */
export function unitPart(
  files: string[],
  k: number,
  n: number,
  timings: PartTimings,
  reserveFirstMs = 0,
): string[] {
  const estimate = (f: string) => timings[f] ?? UNTIMED_FILE_MS
  const ordered = [...new Set(files)].sort((a, b) => estimate(b) - estimate(a) || (a < b ? -1 : 1))
  const load = Array.from({ length: n }, (_, i) => (i === 0 ? reserveFirstMs : 0))
  const mine: string[] = []
  for (const f of ordered) {
    let best = 0
    for (let i = 1; i < n; i++) if (load[i] < load[best]) best = i
    load[best] += estimate(f)
    if (best === k - 1) mine.push(f)
  }
  return mine.sort()
}

/** Estimated time of each part, for the log. */
export function partLoads(
  files: string[],
  n: number,
  timings: PartTimings,
  reserveFirstMs = 0,
): number[] {
  return Array.from({ length: n }, (_, i) =>
    unitPart(files, i + 1, n, timings, reserveFirstMs).reduce(
      (s, f) => s + (timings[f] ?? UNTIMED_FILE_MS),
      i === 0 ? reserveFirstMs : 0,
    ),
  )
}
