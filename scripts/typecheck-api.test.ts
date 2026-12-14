// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The API's chunked type check: every file in exactly one chunk, no chunk reaching another area's
// source, and the module specifiers of the declarations rewritten so each chunk picks source or
// declaration per area. Pure functions over the tree; no type checker runs.

import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  apiFiles,
  assign,
  chunkPaths,
  crossAreaImports,
  resolveChunks,
  rewriteDeclaration,
  rewriteSpecifier,
} from "./typecheck-api"

const API = resolve(import.meta.dir, "../apps/api")

describe("typecheck-api chunks", () => {
  const chunks = resolveChunks()
  const files = apiFiles().filter((f) => !f.endsWith(".d.ts"))

  it("puts every file of the API's tsconfig in exactly one chunk", () => {
    const { byChunk, unclaimed } = assign(files, chunks)
    expect(unclaimed).toEqual([])
    const total = [...byChunk.values()].reduce((n, f) => n + f.length, 0)
    expect(total).toBe(files.length)
  })

  it("never lets a wildcard re-claim an area an earlier chunk names", () => {
    const areas = chunks.flatMap((c) => c.areas)
    expect(new Set(areas).size).toBe(areas.length)
    expect(chunks.find((c) => c.name === "modules-a-c")?.areas).not.toContain("src/modules/agent")
  })

  it("finds no relative import into another area's source", () => {
    const areas = chunks.flatMap((c) => c.areas)
    const crossing = files.flatMap((f) =>
      crossAreaImports(f, readFileSync(join(API, f), "utf8"), areas).map((x) => `${f}: ${x.spec}`),
    )
    expect(crossing).toEqual([])
  })
})

describe("typecheck-api crossAreaImports", () => {
  const areas = ["src/modules/cloud", "src/modules/billing-managed", "src/lib"]

  it("reports a relative import into another area with its ~/ form", () => {
    const found = crossAreaImports(
      "src/modules/cloud/mail-sender-routes.ts",
      'import { x } from "../billing-managed/control-client"\nimport { y } from "./attention"',
      areas,
    )
    expect(found).toEqual([
      {
        spec: "../billing-managed/control-client",
        fixed: "~/modules/billing-managed/control-client",
      },
    ])
  })

  it("lets a self-contained helper be imported relatively (a worker's dependency-free files)", () => {
    expect(
      crossAreaImports(
        "src/modules/cloud/mail-sender-routes.ts",
        'import { exitWhenOrphaned } from "../../lib/orphan-exit"',
        areas,
      ),
    ).toEqual([])
  })
})

describe("typecheck-api declaration specifiers", () => {
  it("rewrites a relative specifier into src as ~/", () => {
    expect(rewriteSpecifier("src/modules/apps/x.d.ts", "../agent/runtime/run-context")).toBe(
      "~/modules/agent/runtime/run-context",
    )
    expect(rewriteSpecifier("src/modules/apps/x.d.ts", "./y.ts")).toBe("~/modules/apps/y")
  })

  it("points a specifier outside src at the source file and leaves packages alone", () => {
    expect(rewriteSpecifier("src/seed/x.d.ts", "../../test-support/seed/mail")).toMatch(
      /^(\.\.\/)+test-support\/seed\/mail$/,
    )
    expect(rewriteSpecifier("src/seed/x.d.ts", "hono")).toBe("hono")
  })

  it("rewrites imports, re-exports and import types in a declaration", () => {
    const text = [
      'import type { A } from "./a";',
      'export { B } from "../b";',
      'export declare const c: import("./c").C;',
      'import { Hono } from "hono";',
    ].join("\n")
    expect(rewriteDeclaration("src/lib/x.d.ts", text)).toBe(
      [
        'import type { A } from "~/lib/a";',
        'export { B } from "~/b";',
        'export declare const c: import("~/lib/c").C;',
        'import { Hono } from "hono";',
      ].join("\n"),
    )
  })
})

describe("typecheck-api chunkPaths", () => {
  it("sends the chunk's own areas to the source and the rest to the declarations", () => {
    const paths = chunkPaths(
      ["src/modules/agent", "src/app.ts"],
      join(API, "node_modules/.cache/tsc"),
    )
    expect(paths["~/modules/agent/*"]).toEqual(["../../../src/modules/agent/*"])
    expect(paths["~/app"]).toEqual(["../../../src/app.ts"])
    expect(paths["~/*"]).toEqual(["./dts/apps/api/src/*", "../../../src/*"])
  })
})
