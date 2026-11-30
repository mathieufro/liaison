#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `bun run scripts/unit-timings-refresh.ts [<run id>]`: rewrites
// scripts/unit-timings.json, the per-file wall times the `ci` workflow's unit
// jobs are balanced by (scripts/lib/unit-parts.ts), from a merge-group run of
// the `ci` workflow (the newest successful one by default). Each unit job
// uploads its files' times as an artifact `unit-timings-<part>`; the relation
// cells' time comes from the run's "Relation cells" step. Commit the result
// when the parts' wall times drift apart.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { checkedInTimingsPath, RELATIONS_KEY } from "./lib/unit-parts"

const ROOT = path.resolve(import.meta.dir, "..")

function gh(args: string[]): string {
  const r = Bun.spawnSync(["gh", ...args], { cwd: ROOT, stdout: "pipe", stderr: "pipe" })
  if (r.exitCode !== 0) throw new Error(`gh ${args.join(" ")}: ${r.stderr.toString().trim()}`)
  return r.stdout.toString()
}

const runId =
  process.argv[2] ??
  gh([
    "run",
    "list",
    "--workflow",
    "ci.yml",
    "--event",
    "merge_group",
    "--status",
    "success",
    "-L",
    "1",
    "--json",
    "databaseId",
    "--jq",
    ".[0].databaseId",
  ]).trim()
if (!/^\d+$/.test(runId)) throw new Error(`no merge-group run found (got "${runId}")`)

const dir = mkdtempSync(path.join(tmpdir(), "unit-timings-"))
try {
  gh(["run", "download", runId, "--pattern", "unit-timings-*", "--dir", dir])
  const out: Record<string, number> = {}
  for (const sub of readdirSync(dir)) {
    for (const f of readdirSync(path.join(dir, sub))) {
      const t = JSON.parse(readFileSync(path.join(dir, sub, f), "utf8")) as Record<string, number>
      for (const [file, ms] of Object.entries(t)) out[file] = Math.round(ms / 100) * 100
    }
  }
  if (Object.keys(out).length === 0) throw new Error(`run ${runId} has no unit-timings artifact`)
  const steps = JSON.parse(
    gh(["api", `repos/{owner}/{repo}/actions/runs/${runId}/jobs?per_page=100`]),
  ) as { jobs: { steps?: { name: string; started_at: string; completed_at: string }[] }[] }
  for (const job of steps.jobs) {
    const s = job.steps?.find((x) => x.name === "Relation cells" && x.completed_at)
    if (s) out[RELATIONS_KEY] = Date.parse(s.completed_at) - Date.parse(s.started_at)
  }
  const sorted = Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)))
  writeFileSync(checkedInTimingsPath(ROOT), `${JSON.stringify(sorted, null, 1)}\n`)
  console.log(`scripts/unit-timings.json: ${Object.keys(sorted).length} entries from run ${runId}`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
