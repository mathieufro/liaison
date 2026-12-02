// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * GUARD: every refusal for missing access names it and the way to ask for it, through ONE helper
 * (missing-access.ts). Owner rule, 2026-12-01: no tool-call refusal for a reason the person cannot
 * understand. It fails when:
 *  - a refusal leaving the server stops passing through `explainRefusal`, which applies
 *    `withAccessRoute` (the tool exit in `executeTool`, the REST exit in `errorHandler`, the
 *    agent's rewrite in `tool-bridge`);
 *  - a source file phrases the request route or builds request details itself;
 *  - a literal "missing scope" refusal in the source names scopes the helper cannot read.
 */
import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import {
  accessRouteSentence,
  missingAccessError,
  REQUEST_ACCESS_TOOL,
  scopesNamedInRefusal,
  withAccessRoute,
} from "~/modules/permissions/missing-access"

const API_SRC = path.resolve(import.meta.dir, "../..")
const REPO = path.resolve(API_SRC, "../../..")
const HELPER = path.join(API_SRC, "modules/permissions/missing-access.ts")

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) sourceFiles(full, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !/\.d\.ts$/.test(name))
      out.push(full)
  }
  return out
}

const files = [
  ...sourceFiles(API_SRC),
  ...readdirSync(path.join(REPO, "bundled-apps"))
    .map((app) => path.join(REPO, "bundled-apps", app, "src"))
    .filter((dir) => {
      try {
        return statSync(dir).isDirectory()
      } catch {
        return false
      }
    })
    .flatMap((dir) => sourceFiles(dir)),
]

describe("a refusal for missing access: one shape", () => {
  it("names the scopes and the route, with details the web's Request access reads", () => {
    const err = missingAccessError({ scopes: ["projects:capacity:write"] })
    expect(err.status).toBe(403)
    expect(err.message).toContain("projects:capacity:write")
    expect(err.message).toContain(REQUEST_ACCESS_TOOL)
    expect(err.details).toEqual({
      missingScope: "projects:capacity:write",
      missingScopes: ["projects:capacity:write"],
      requestable: true,
      requestWith: REQUEST_ACCESS_TOOL,
    })
  })

  it("routes a handler's own 403 that names a scope, in a marker or in its words", () => {
    const marked = withAccessRoute({
      message: "missing scope: test:locked:thing",
      code: "forbidden",
      status: 403,
    })
    expect(marked.details?.missingScopes).toEqual(["test:locked:thing"])
    expect(marked.message).toContain(REQUEST_ACCESS_TOOL)
    const thrown = withAccessRoute({ message: "forbidden: missing scope mail:accounts:admin" })
    expect(thrown.details).toBeUndefined() // no status, no refusal code: not judged a refusal
    const prose = withAccessRoute({
      message:
        "Hours in a day and the shared calendar need projects:settings:admin. Nothing was changed.",
      code: "not_allowed",
      status: 403,
    })
    expect(prose.details?.missingScopes).toEqual(["projects:settings:admin"])
    expect(prose.message).toEndWith(accessRouteSentence(["projects:settings:admin"]))
  })

  it("is said once, and leaves alone what names no scope or is no refusal", () => {
    const once = withAccessRoute(missingAccessError({ scopes: ["kernel:users:admin"] }))
    expect(once.message.split(REQUEST_ACCESS_TOOL)).toHaveLength(2)
    const owner = { message: "Only its owner can delete this table.", status: 403 }
    expect(withAccessRoute(owner)).toEqual(owner)
    const invalid = { message: "missing scope: a:b", status: 422 }
    expect(withAccessRoute(invalid)).toEqual(invalid)
    // A refusal with a code of its own (the turn's taint) is not access to ask for.
    const taint = {
      message: "NOT EXECUTED: this conversation has read data that requires a:b:read",
      code: "E_SCOPE_TAINT_BLOCKED",
      status: 403,
    }
    expect(withAccessRoute(taint)).toEqual(taint)
  })

  it("leaves the server through withAccessRoute at every exit", () => {
    const read = (rel: string) => readFileSync(path.join(API_SRC, rel), "utf8")
    // Every exit applies explainRefusal (refusal.ts, its own guard), which routes missing access.
    expect(read("modules/permissions/refusal.ts")).toContain("const routed = withAccessRoute(err)")
    const executeTool = read("modules/apps/execute-tool.ts")
    const exit = executeTool.slice(executeTool.indexOf("export async function executeTool<"))
    expect(exit).toContain("envelope.error = explainRefusal(envelope.error)")
    expect(read("middleware/error-handler.ts").match(/explainRefusal\(/g)?.length).toBe(2)
    expect(read("modules/agent/tools/tool-bridge.ts")).toContain("explainRefusal(")
    expect(read("modules/permissions/errors.ts")).toContain("missingAccessError(")
  })

  it("no source phrases the request route or builds request details by hand", () => {
    const adHoc = [
      /Ask an admin to grant it/,
      /request_scope tool to ask/,
      /requestable:\s*true/,
      /requestWith:/,
    ]
    const offenders: string[] = []
    for (const file of files) {
      if (file === HELPER) continue
      const text = readFileSync(file, "utf8")
      for (const re of adHoc) {
        if (re.test(text)) offenders.push(`${path.relative(REPO, file)}: ${re.source}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it("every literal 'missing scope' refusal in the source names scopes the helper reads", () => {
    // A literal with concrete scopes (no interpolation): the exit must be able to route it.
    const literal =
      /["'`]((?:forbidden: missing scope |missing scope(?:\(s\)|s)?: )[a-z][^"'`$]*)["'`]/g
    const unread: string[] = []
    let seen = 0
    for (const file of files) {
      const text = readFileSync(file, "utf8")
      for (const m of text.matchAll(literal)) {
        seen += 1
        if (scopesNamedInRefusal(m[1] ?? "").length === 0)
          unread.push(`${path.relative(REPO, file)}: ${m[1]}`)
      }
    }
    expect(seen).toBeGreaterThan(0)
    expect(unread).toEqual([])
  })
})
