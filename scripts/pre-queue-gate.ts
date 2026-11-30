// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `bun run scripts/pre-queue-gate.ts --head <sha> --base <ref> [--title <t>] [--body-file <f>]`
//
// The local pre-queue gate: the `static` job of .github/workflows/ci.yml, run on
// this machine on a pull request's head before pr:land adds it to the merge
// queue. A pull request runs no test job in CI, so without this a PR that fails
// lint, typecheck or a guard reaches the queue, fails its merge group, and every
// group queued behind it is rebuilt.
//
// The step list is read from ci.yml itself (jobs.static.steps), never copied:
// a guard added to the CI job runs here on the next pr:land. Steps that use an
// action (`uses:`) are skipped; the machine provides their tools (xmllint).
// `${{ ... }}` expressions resolve to the PR's base, head, title and body. The
// Biome and TypeScript steps are scoped to the PR's diff (`--base`), as they
// were for pull requests before the PR checks moved into the queue.
//
// It runs in a temporary worktree at the head commit (removed at the end), so
// the caller's checkout and its uncommitted files are never touched. Every step
// runs even after one fails; the exit code is 1 when any failed. pr:land runs
// it inside a machine slot (with-test-lock.ts --slot-only).
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export interface GateStep {
  name: string
  run: string
  cwd?: string
  env: Record<string, string>
}

export interface ExprContext {
  base: string
  head: string
  title: string
  body: string
}

/** The GitHub expression paths the static job reads, and what each means locally. */
const BASE_PATHS = new Set([
  "github.event.merge_group.base_sha",
  "github.event.pull_request.base.sha",
  "github.event.before",
])
const HEAD_PATHS = new Set([
  "github.event.merge_group.head_sha",
  "github.event.pull_request.head.sha",
  "github.sha",
])

function exprValue(path: string, ctx: ExprContext): string {
  const p = path.trim()
  if (BASE_PATHS.has(p)) return ctx.base
  if (HEAD_PATHS.has(p)) return ctx.head
  if (p === "github.event.pull_request.title") return ctx.title
  if (p === "github.event.pull_request.body") return ctx.body
  return ""
}

/** Replaces each `${{ a || b }}` with the first of its operands that has a value. */
export function resolveExpressions(text: string, ctx: ExprContext): string {
  return text.replace(/\$\{\{([^}]*)\}\}/g, (_, expr: string) => {
    for (const operand of expr.split("||")) {
      const v = exprValue(operand, ctx)
      if (v) return v
    }
    return ""
  })
}

/** Commands scoped to the PR's diff when run here (the whole repo in a merge group). */
const SCOPED = [/scripts\/ci-scope\.ts biome\b/, /\btypecheck:changed\b/]

interface RawStep {
  name?: string
  run?: string
  uses?: string
  "working-directory"?: string
  env?: Record<string, string | number | boolean>
}

/** The static job's `run` steps, with expressions resolved for a local run. */
export function staticSteps(ciYaml: string, ctx: ExprContext): GateStep[] {
  const doc = Bun.YAML.parse(ciYaml) as { jobs?: { static?: { steps?: RawStep[] } } }
  const steps = doc.jobs?.static?.steps
  if (!Array.isArray(steps) || steps.length === 0)
    throw new Error("ci.yml has no jobs.static.steps: the pre-queue gate has nothing to run")
  return steps
    .filter((s) => typeof s.run === "string")
    .map((s) => {
      let run = resolveExpressions(s.run as string, ctx).trim()
      if (SCOPED.some((re) => re.test(run))) run = `${run} --base ${ctx.base}`
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(s.env ?? {})) env[k] = resolveExpressions(String(v), ctx)
      return { name: s.name ?? run.split("\n")[0], run, cwd: s["working-directory"], env }
    })
}

export interface StepResult {
  name: string
  ok: boolean
  seconds: number
  output: string
}

export type StepRunner = (step: GateStep, root: string) => { ok: boolean; output: string }

const STEP_TIMEOUT_MS = 10 * 60_000

export const shellRunner: StepRunner = (step, root) => {
  const r = spawnSync("bash", ["-eo", "pipefail", "-c", step.run], {
    cwd: step.cwd ? join(root, step.cwd) : root,
    env: { ...process.env, ...step.env },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: STEP_TIMEOUT_MS,
  })
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`
  return { ok: r.status === 0, output }
}

/** Runs every step (a failure does not stop the next) and returns each result. */
export function runSteps(
  steps: GateStep[],
  root: string,
  runner: StepRunner = shellRunner,
  log: (line: string) => void = (l) => console.error(l),
): StepResult[] {
  const results: StepResult[] = []
  for (const step of steps) {
    const t0 = Date.now()
    const { ok, output } = runner(step, root)
    const seconds = Math.round((Date.now() - t0) / 1000)
    log(`pre-queue gate: ${ok ? "ok  " : "FAIL"} ${String(seconds).padStart(4)} s  ${step.name}`)
    results.push({ name: step.name, ok, seconds, output })
  }
  return results
}

/** The refusal text: each failed step with the tail of its output. */
export function failureReport(results: StepResult[], tailLines = 40): string {
  return results
    .filter((r) => !r.ok)
    .map((r) => {
      const tail = r.output.trimEnd().split("\n").slice(-tailLines).join("\n")
      return `--- ${r.name} ---\n${tail}`
    })
    .join("\n\n")
}

function git(args: string[], cwd?: string): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" })
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${(r.stderr ?? "").trim()}`)
  return (r.stdout ?? "").trim()
}

function arg(argv: string[], name: string): string | undefined {
  const at = argv.indexOf(name)
  return at === -1 ? undefined : argv[at + 1]
}

function main(argv: string[]): number {
  const head = arg(argv, "--head")
  const baseRef = arg(argv, "--base") ?? "origin/main"
  if (!head) {
    console.error(
      "usage: bun run scripts/pre-queue-gate.ts --head <sha> [--base <ref>] [--title <t>] [--body-file <f>]",
    )
    return 2
  }
  const bodyFile = arg(argv, "--body-file")
  const repo = git(["rev-parse", "--show-toplevel"])
  // The base the scoped steps diff against: the merge base, a full sha so it
  // resolves in the temporary worktree too.
  const base = git(["merge-base", baseRef, head], repo)
  const ctx: ExprContext = {
    base,
    head,
    title: arg(argv, "--title") ?? "",
    body: bodyFile ? readFileSync(bodyFile, "utf8") : "",
  }
  const tmpRoot = process.env.TMPDIR || tmpdir()
  const dir = join(mkdtempSync(join(tmpRoot, "pre-queue-gate-")), "tree")
  git(["worktree", "add", "--detach", dir, head], repo)
  try {
    const steps = staticSteps(readFileSync(join(dir, ".github/workflows/ci.yml"), "utf8"), ctx)
    console.error(
      `pre-queue gate: ${steps.length} static steps of ci.yml on ${head.slice(0, 9)} (base ${base.slice(0, 9)})`,
    )
    const results = runSteps(steps, dir)
    const failed = results.filter((r) => !r.ok)
    if (failed.length === 0) {
      console.error("pre-queue gate: passed")
      return 0
    }
    console.log(failureReport(results))
    console.error(
      `pre-queue gate: ${failed.length} step(s) failed: ${failed.map((r) => r.name).join(", ")}`,
    )
    return 1
  } finally {
    spawnSync("git", ["worktree", "remove", "--force", dir], { cwd: repo })
    spawnSync("git", ["worktree", "prune"], { cwd: repo })
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)))
