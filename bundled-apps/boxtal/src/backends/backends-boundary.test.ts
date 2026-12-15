// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The carrier boundary: only the Boxtal backend (`src/backends/boxtal/**`) and the Boxtal
// client modules themselves may import a Boxtal client module or name `BoxtalApiError`.
// Every other app file talks to a `CarrierBackend`. The files still crossing the line are
// pinned EXACTLY below: a new violator fails, and so does a stale entry once a file is clean,
// so the list can only shrink.
import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

/** Files still importing a Boxtal client module outside the backend (shrinks task by task). */
const KNOWN_VIOLATIONS = [
  "src/connection.ts",
  "src/handlers.ts",
  "src/import.ts",
  "src/label-missing.ts",
  "src/label-tracking.ts",
  "src/probe-webhook-upstream.ts",
  "src/reads.ts",
  "src/reconcile-tracking.ts",
  "src/shipment.ts",
  "src/webhooks.ts",
]

const CLIENT_MODULE_SUFFIXES = ["boxtal-v1-client", "boxtal-v3-client", "/hmac", "get-client"]

/** The Boxtal client modules (and their budget helper) live behind the boundary. */
const ALLOWED_FILES = new Set([
  "src/lib/boxtal-v1-client.ts",
  "src/lib/boxtal-v3-client.ts",
  "src/lib/hmac.ts",
  "src/lib/get-client.ts",
  "src/lib/http-budget.ts",
])

function isTestFile(path: string): boolean {
  return /\.test\.tsx?$/.test(path) || /\.testutil\.tsx?$/.test(path)
}

function isAllowed(path: string): boolean {
  return path.startsWith("src/backends/boxtal/") || ALLOWED_FILES.has(path)
}

/**
 * Drop comments. With `blankStrings`, also blank string and template literal contents (the
 * quotes stay), so an identifier inside a message does not count as a use.
 */
function stripComments(source: string, blankStrings: boolean): string {
  let out = ""
  let i = 0
  while (i < source.length) {
    const c = source[i]
    const next = source[i + 1]
    if (c === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++
      continue
    }
    if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2)
      i = end === -1 ? source.length : end + 2
      out += " "
      continue
    }
    if (c === '"' || c === "'" || c === "`") {
      out += c
      i++
      while (i < source.length && source[i] !== c) {
        if (source[i] === "\\") {
          if (!blankStrings) out += source.slice(i, i + 2)
          i += 2
          continue
        }
        if (!blankStrings) out += source[i]
        i++
      }
      out += c
      i++
      continue
    }
    out += c
    i++
  }
  return out
}

const SPECIFIER = /(?:\b(?:import|export)\b[^;]*?\bfrom\s*|\bimport\s*\(?\s*)(["'])([^"']+)\1/g

/** The non-test files outside the backend that cross the Boxtal boundary, sorted. */
export function boundaryViolations(files: Array<{ path: string; source: string }>): string[] {
  const hits: string[] = []
  for (const { path, source } of files) {
    if (!/\.tsx?$/.test(path) || isTestFile(path) || isAllowed(path)) continue
    const code = stripComments(source, false)
    let violates = false
    for (const m of code.matchAll(SPECIFIER)) {
      const spec = m[2] ?? ""
      if (CLIENT_MODULE_SUFFIXES.some((s) => spec.endsWith(s))) violates = true
    }
    if (/\bBoxtalApiError\b/.test(stripComments(source, true))) violates = true
    if (violates) hits.push(path)
  }
  return hits.sort()
}

const APP_ROOT = join(import.meta.dir, "..", "..")

function readTree(): Array<{ path: string; source: string }> {
  const src = join(APP_ROOT, "src")
  const entries = readdirSync(src, { recursive: true, encoding: "utf8" })
  return entries
    .filter((e) => /\.tsx?$/.test(e))
    .map((e) => {
      const abs = join(src, e)
      return {
        path: relative(APP_ROOT, abs).split("\\").join("/"),
        source: readFileSync(abs, "utf8"),
      }
    })
}

describe("carrier boundary guard", () => {
  it("flags a neutral file importing the v3 client", () => {
    expect(
      boundaryViolations([
        { path: "src/foo.ts", source: 'import {x} from "./lib/boxtal-v3-client"' },
      ]),
    ).toEqual(["src/foo.ts"])
  })

  it("flags each client module specifier, export-from and the error class name", () => {
    const files = [
      { path: "src/a.ts", source: 'import { getClient } from "./lib/get-client"' },
      { path: "src/b.ts", source: 'export { boxtalWebhookVerifier } from "./lib/hmac"' },
      { path: "src/c.ts", source: 'import type { Offer } from "../lib/boxtal-v1-client"' },
      { path: "src/d.ts", source: "if (err instanceof BoxtalApiError) throw err" },
      { path: "src/e.ts", source: 'import { quote } from "./shipment"' },
    ]
    expect(boundaryViolations(files)).toEqual(["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"])
  })

  it("ignores BoxtalApiError and client paths in comments and strings", () => {
    const files = [
      { path: "src/a.ts", source: "// a BoxtalApiError surfaces here\nconst x = 1" },
      { path: "src/b.ts", source: "/* see ./lib/get-client and BoxtalApiError */ const y = 2" },
      { path: "src/c.ts", source: 'const msg = "BoxtalApiError (glob src/**/*.ts)"; const z = 3' },
    ]
    expect(boundaryViolations(files)).toEqual([])
  })

  it("allows backends/boxtal, the lib modules and test files", () => {
    const src = 'import { BoxtalApiError } from "../../lib/boxtal-v3-client"'
    const files = [
      { path: "src/backends/boxtal/errors.ts", source: src },
      {
        path: "src/lib/get-client.ts",
        source: 'import { BoxtalV3Client } from "./boxtal-v3-client"',
      },
      { path: "src/lib/http-budget.ts", source: "// BoxtalApiError 504\nexport const x = 1" },
      { path: "src/shipment.test.ts", source: src },
      { path: "src/lib/hmac.testutil.ts", source: 'import { sign } from "./hmac"' },
    ]
    expect(boundaryViolations(files)).toEqual([])
  })

  it("the tree's violations are exactly KNOWN_VIOLATIONS", () => {
    expect(boundaryViolations(readTree())).toEqual(KNOWN_VIOLATIONS)
  })
})
