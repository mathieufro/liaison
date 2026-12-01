// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  type ExprContext,
  failureReport,
  type GateStep,
  resolveExpressions,
  runSteps,
  staticSteps,
} from "./pre-queue-gate"

const ctx: ExprContext = { base: "b".repeat(40), head: "h".repeat(40), title: "T", body: "B" }
const CI = readFileSync(join(import.meta.dir, "../.github/workflows/ci.yml"), "utf8")

describe("staticSteps", () => {
  const steps = staticSteps(CI, ctx)
  const runs = steps.map((s) => s.run).join("\n")

  test("reads every run step of ci.yml's static job, and no action step", () => {
    for (const guard of [
      "check:raw-insert",
      "check:spdx",
      "check:docs",
      "check:migration-safety",
      "typecheck:changed",
      "test:root",
      "test:guards",
    ])
      expect(runs).toContain(guard)
    expect(steps.some((s) => s.name === "Install xmllint")).toBe(false)
    expect(runs).not.toContain("${{")
  })

  test("scopes Biome and the TypeScript check to the PR's diff", () => {
    expect(steps.find((s) => s.run.includes("ci-scope.ts biome"))?.run).toEndWith(
      `--base ${ctx.base}`,
    )
    expect(steps.find((s) => s.run.includes("typecheck:changed"))?.run).toEndWith(
      `--base ${ctx.base}`,
    )
  })

  test("resolves the merge-group and pull-request expressions to the PR", () => {
    const ai = steps.find((s) => s.run.includes("check:no-ai-coauthor"))
    expect(ai?.env).toEqual({ PR_TITLE: "T", PR_BODY: "B", BASE_SHA: ctx.base, HEAD_SHA: ctx.head })
    expect(steps.find((s) => s.run.includes("check:docs"))?.env.MG_BASE).toBe(ctx.base)
  })

  test("keeps the working directory and env of a step", () => {
    const demo = steps.find((s) => s.name === "Demo reset rules")
    expect(demo?.cwd).toBe("apps/api")
    expect(demo?.env.JWT_SECRET).toBeTruthy()
  })

  test("refuses a workflow without a static job", () => {
    expect(() => staticSteps("jobs:\n  other:\n    steps: []\n", ctx)).toThrow(/jobs.static.steps/)
  })
})

describe("resolveExpressions", () => {
  test("takes the first operand with a value", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a template
    const either = "${{ github.event.pull_request.head.sha || github.sha }}"
    expect(resolveExpressions(either, ctx)).toBe(ctx.head)
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a template
    const unknown = "x${{ github.event.unknown }}y"
    expect(resolveExpressions(unknown, ctx)).toBe("xy")
  })
})

describe("runSteps", () => {
  const step = (name: string): GateStep => ({ name, run: name, env: {} })

  test("runs every step after a failure and reports only the failed ones", () => {
    const ran: string[] = []
    const results = runSteps(
      [step("a"), step("b"), step("c")],
      "/repo",
      (s) => {
        ran.push(s.name)
        return s.name === "b" ? { ok: false, output: "line 1\nboom" } : { ok: true, output: "fine" }
      },
      () => {},
    )
    expect(ran).toEqual(["a", "b", "c"])
    expect(results.filter((r) => !r.ok).map((r) => r.name)).toEqual(["b"])
    const report = failureReport(results)
    expect(report).toContain("--- b ---")
    expect(report).toContain("boom")
    expect(report).not.toContain("fine")
  })

  test("a real shell step's exit code decides", () => {
    const results = runSteps(
      [
        { name: "pass", run: "true", env: {} },
        { name: "fail", run: "echo nope; exit 3", env: {} },
      ],
      import.meta.dir,
      undefined,
      () => {},
    )
    expect(results.map((r) => r.ok)).toEqual([true, false])
    expect(results[1]?.output).toContain("nope")
  })
})
