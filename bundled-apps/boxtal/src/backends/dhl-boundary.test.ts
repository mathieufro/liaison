// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The DHL boundary: DHL Express code lives in `src/backends/dhl/**`. No other app file names the
// DHL API host or imports the DHL client; DHL code imports only the neutral seam types, the row
// readers, the HTTP budget helper, the carrier labels, its own leaves and the app SDK (never a
// Boxtal client, the Boxtal backend or a neutral module that imports the backends: no bundle
// cycle). Test files are exempt.
import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, posix, relative } from "node:path"

const DHL_DIR = "src/backends/dhl/"
const DHL_HOST = "express.api.dhl.com"

/** What DHL code may import, as app-relative paths without the extension. */
const DHL_MAY_IMPORT = new Set([
  "src/backends/types",
  "src/backends/rows",
  "src/lib/http-budget",
  "src/carriers",
])

function isTestFile(path: string): boolean {
  return /\.test\.tsx?$/.test(path) || /\.testutil\.tsx?$/.test(path)
}

/** Drop comments, keeping string contents (a specifier is a string). */
function stripComments(source: string): string {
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
      const start = i
      i++
      while (i < source.length && source[i] !== c) i += source[i] === "\\" ? 2 : 1
      i++
      out += source.slice(start, i)
      continue
    }
    out += c
    i++
  }
  return out
}

const SPECIFIER = /(?:\b(?:import|export)\b[^;]*?\bfrom\s*|\bimport\s*\(?\s*)(["'])([^"']+)\1/g

/** The specifier as an app-relative path without extension, or null for a package. */
function resolveSpecifier(fromPath: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null
  return posix.normalize(posix.join(posix.dirname(fromPath), spec)).replace(/\.tsx?$/, "")
}

/** Every DHL boundary violation as `path: reason`, sorted. */
export function dhlBoundaryViolations(files: Array<{ path: string; source: string }>): string[] {
  const hits: string[] = []
  for (const { path, source } of files) {
    if (!/\.tsx?$/.test(path) || isTestFile(path)) continue
    const code = stripComments(source)
    const inDhl = path.startsWith(DHL_DIR)
    if (!inDhl && code.includes(DHL_HOST)) hits.push(`${path}: names the DHL API host`)
    for (const m of code.matchAll(SPECIFIER)) {
      const spec = m[2] ?? ""
      const target = resolveSpecifier(path, spec)
      if (!inDhl) {
        if (target === `${DHL_DIR}client`) hits.push(`${path}: imports the DHL client`)
        continue
      }
      if (target === null) {
        if (!spec.startsWith("@liaison/app-sdk")) hits.push(`${path}: imports package ${spec}`)
        continue
      }
      if (target.startsWith(DHL_DIR) || DHL_MAY_IMPORT.has(target)) continue
      hits.push(`${path}: imports ${target}`)
    }
  }
  return hits.sort()
}

const APP_ROOT = join(import.meta.dir, "..", "..")

function readTree(): Array<{ path: string; source: string }> {
  const src = join(APP_ROOT, "src")
  return readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((e) => /\.tsx?$/.test(e))
    .map((e) => {
      const abs = join(src, e)
      return {
        path: relative(APP_ROOT, abs).split("\\").join("/"),
        source: readFileSync(abs, "utf8"),
      }
    })
}

describe("DHL boundary guard", () => {
  it("flags a neutral file naming the DHL host", () => {
    const files = [
      { path: "src/shipment.ts", source: 'const base = "https://express.api.dhl.com/mydhlapi"' },
    ]
    expect(dhlBoundaryViolations(files)).toEqual(["src/shipment.ts: names the DHL API host"])
  })

  it("flags a neutral file importing the DHL client", () => {
    const files = [{ path: "src/pickup.ts", source: 'import { x } from "./backends/dhl/client"' }]
    expect(dhlBoundaryViolations(files)).toEqual(["src/pickup.ts: imports the DHL client"])
  })

  it("allows the host and the client inside backends/dhl, and in test files", () => {
    const files = [
      { path: "src/backends/dhl/x.ts", source: 'export const H = "https://express.api.dhl.com"' },
      { path: "src/backends/dhl/rates.ts", source: 'import { c } from "./client"' },
      { path: "src/shipment.test.ts", source: 'const h = "express.api.dhl.com"' },
      { path: "src/a.ts", source: "// express.api.dhl.com in a comment\nexport const a = 1" },
    ]
    expect(dhlBoundaryViolations(files)).toEqual([])
  })

  it("DHL code imports only the seam, rows, budget, carriers, its own leaves and the SDK", () => {
    const files = [
      {
        path: "src/backends/dhl/ok.ts",
        source: [
          'import type { CarrierCtx } from "../types"',
          'import { backendOf } from "../rows"',
          'import { makeDeadline } from "../../lib/http-budget"',
          'import { carrierBrandOf } from "../../carriers"',
          'import { readConnectionSettings } from "@liaison/app-sdk"',
          'import { x } from "./client"',
        ].join("\n"),
      },
      { path: "src/backends/dhl/a.ts", source: 'import { v } from "../../lib/boxtal-v3-client"' },
      { path: "src/backends/dhl/b.ts", source: 'import { b } from "../boxtal/index"' },
      { path: "src/backends/dhl/c.ts", source: 'import { s } from "../../shipment"' },
      { path: "src/backends/dhl/d.ts", source: 'import { r } from "../index"' },
    ]
    expect(dhlBoundaryViolations(files)).toEqual([
      "src/backends/dhl/a.ts: imports src/lib/boxtal-v3-client",
      "src/backends/dhl/b.ts: imports src/backends/boxtal/index",
      "src/backends/dhl/c.ts: imports src/shipment",
      "src/backends/dhl/d.ts: imports src/backends/index",
    ])
  })

  it("the tree has no violation", () => {
    expect(dhlBoundaryViolations(readTree())).toEqual([])
  })
})
