#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `bun run scripts/typecheck-api.ts [--tool tsgo|tsc] [--checkers <n>] [--chunk <name>]... [--list] [--fix-imports] [--diagnostics] [--measure]`
//
// The API's type check as several small programs instead of one large one, covering the same files
// (`src` and `test-support`, tests included).
//
// Why: the API's source is one import cycle of about a thousand files (routers, services, jobs and
// registries import each other), so any program holding one of its files holds all of them, and
// tsgo keeps every type it builds for the whole run: one program over the API peaked at 5.7 GB with
// a single checker (7.7 GB with four), enough to run a 16 GB development machine out of memory next
// to other work. Garbage collector settings do not help: the memory is live.
//
// How:
//   1. declarations: one tsgo run with `--noCheck` writes a `.d.ts` for every non-test file
//      (node_modules/.cache/tsc/dts). It infers only what the declarations need and reports no
//      type errors, so it stays small. Relative module specifiers in the output are rewritten to
//      `~/` ones (or, outside `src`, to the source file), so each chunk below decides where every
//      `~/` name resolves.
//   2. chunks: each chunk is a program over its own files, in which a `~/` import of the chunk's
//      own areas resolves to the source and any other one to the declaration. A chunk checks its
//      files against the other areas' declarations: the same types as the source, without
//      re-checking (or holding) the other areas' bodies. Every file belongs to exactly one chunk;
//      a file no chunk claims is an error, so a new directory cannot silently drop out.
//
// Exit code: 1 when any chunk reports an error or the declarations step fails.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { Glob } from "bun"

const REPO = resolve(import.meta.dir, "..")
const API = join(REPO, "apps/api")
const CACHE = join(API, "node_modules/.cache/tsc")
// The declarations mirror the repository (the API's program also holds workspace packages and a few
// root scripts: with the API as root, tsgo would write theirs beside their sources); the API's own
// are under DTS_API.
const DTS = join(CACHE, "dts")
const DTS_API = join(DTS, "apps/api")

/**
 * The chunks, in order: a file belongs to the first chunk with a matching area. An area is a
 * directory (or file) under apps/api, a trailing `*` matching every directory with that prefix.
 * Sized so that no chunk's tsgo run peaks far above ~1.5 GB with one checker (scripts/tsgo-budget.ts
 * guards it).
 */
export const CHUNKS: { name: string; areas: string[] }[] = [
  { name: "agent", areas: ["src/modules/agent"] },
  { name: "apps-runtime", areas: ["src/modules/apps"] },
  { name: "bundled-apps", areas: ["src/apps/*"] },
  { name: "tests", areas: ["src/tests"] },
  { name: "modules-a-c", areas: ["src/modules/[a-c]*"] },
  { name: "modules-d-l", areas: ["src/modules/[d-l]*"] },
  { name: "modules-m-o", areas: ["src/modules/[m-o]*"] },
  { name: "modules-p-z", areas: ["src/modules/[p-z]*"] },
  {
    name: "core",
    areas: ["src/*.ts", "src/db", "src/lib", "src/infra", "src/middleware", "src/services"],
  },
  { name: "seed-cli", areas: ["src/seed", "src/cli", "test-support"] },
]

const SOURCE = /\.(ts|tsx)$/
const isDecl = (f: string) => f.endsWith(".d.ts")

/** Every file the API's tsconfig.json covers, relative to apps/api. */
export function apiFiles(api = API): string[] {
  const out: string[] = []
  for (const top of ["src", "test-support"])
    for (const f of new Glob(`${top}/**/*.{ts,tsx}`).scanSync({ cwd: api })) out.push(f)
  return out.sort()
}

/** The concrete areas of a chunk: wildcard areas expanded to the directories (or files) they match. */
export function expandAreas(areas: string[], api = API): string[] {
  const out: string[] = []
  for (const a of areas) {
    if (!a.includes("*")) {
      out.push(a)
      continue
    }
    const dir = dirname(a)
    const glob = new Glob(a.slice(dir.length + 1))
    for (const e of readdirSync(join(api, dir)).sort())
      if (glob.match(e) && (statSync(join(api, dir, e)).isDirectory() || SOURCE.test(e)))
        out.push(`${dir}/${e}`)
  }
  return out
}

/** The chunks with their areas expanded; a wildcard never re-claims an earlier chunk's area. */
export function resolveChunks(api = API): { name: string; areas: string[] }[] {
  const claimed = new Set<string>()
  return CHUNKS.map((c) => {
    const areas = expandAreas(c.areas, api).filter((a) => !claimed.has(a))
    for (const a of areas) claimed.add(a)
    return { name: c.name, areas }
  })
}

const inArea = (f: string, area: string) => f === area || f.startsWith(`${area}/`)

/** Each file's chunk; files no chunk claims under `unclaimed`. */
export function assign(
  files: string[],
  chunks: { name: string; areas: string[] }[],
): { byChunk: Map<string, string[]>; unclaimed: string[] } {
  const byChunk = new Map<string, string[]>(chunks.map((c) => [c.name, []]))
  const unclaimed: string[] = []
  for (const f of files) {
    const c = chunks.find((c) => c.areas.some((a) => inArea(f, a)))
    if (c) byChunk.get(c.name)?.push(f)
    else unclaimed.push(f)
  }
  return { byChunk, unclaimed }
}

/**
 * A relative specifier in a declaration file, rewritten: into `src` as `~/<path>`, elsewhere as a
 * path from the declaration to the source file (outside `src` the source is always checked as is).
 * `dtsFile` and the result are relative to the declarations root, which mirrors apps/api.
 */
export function rewriteSpecifier(dtsFile: string, spec: string): string {
  if (!spec.startsWith("./") && !spec.startsWith("../")) return spec
  const target = join(dirname(dtsFile), spec)
    .split(sep)
    .join("/")
    .replace(/\.(ts|tsx|js)$/, "")
  if (target.startsWith("src/")) return `~/${target.slice(4)}`
  const fromDts = relative(dirname(join(DTS_API, dtsFile)), join(API, target))
    .split(sep)
    .join("/")
  return fromDts.startsWith(".") ? fromDts : `./${fromDts}`
}

const SPECIFIER = /(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"']*)\2/g

/** A declaration file's text with its relative specifiers rewritten. */
export function rewriteDeclaration(dtsFile: string, text: string): string {
  return text.replace(
    SPECIFIER,
    (_m, lead: string, q: string, spec: string) =>
      `${lead}${q}${rewriteSpecifier(dtsFile, spec)}${q}`,
  )
}

const TILDE_SPECIFIER = /(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(["'])~\//

/**
 * Whether a source file reaches nothing of the API but through relative imports of other such files
 * (a small self-contained group: a worker's dependency-free helpers, a font table).
 */
function isLeaf(path: string, seen = new Set<string>()): boolean {
  if (seen.has(path)) return true
  seen.add(path)
  if (!SOURCE.test(path)) return true
  const text = readFileSync(path, "utf8")
  if (TILDE_SPECIFIER.test(text)) return false
  for (const m of text.matchAll(SPECIFIER)) {
    const base = join(dirname(path), m[3] as string).replace(/\.(ts|tsx|js)$/, "")
    const next = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((c) => existsSync(c))
    if (next && !isLeaf(next, seen)) return false
  }
  return true
}

/**
 * A source file's relative imports that leave its area for another area of `src`, with their `~/`
 * form. A chunk must reach other areas through `~/` (so through their declarations): a relative
 * import would pull the other area's source, and every file it imports, into the chunk.
 */
export function crossAreaImports(
  file: string,
  text: string,
  areas: string[],
): { spec: string; fixed: string }[] {
  const own = areas.find((a) => inArea(file, a))
  const out: { spec: string; fixed: string }[] = []
  for (const m of text.matchAll(SPECIFIER)) {
    const spec = m[3] as string
    const target = join(dirname(file), spec).split(sep).join("/")
    if (!target.startsWith("src/")) continue
    const base = target.replace(/\.(ts|tsx|js)$/, "")
    const resolved = [target, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((c) =>
      existsSync(join(API, c)),
    )
    if (!resolved) continue
    // A leaf (JSON, or a module importing nothing of the API) costs nothing as source: some
    // processes import such files relatively on purpose (sandbox-worker.ts).
    if (!SOURCE.test(resolved) || isLeaf(join(API, resolved))) continue
    const targetArea = areas.find((a) => inArea(target, a) || inArea(`${target}.ts`, a))
    if (targetArea === own) continue
    out.push({ spec, fixed: `~/${target.slice(4).replace(/\.(ts|tsx|js)$/, "")}` })
  }
  return out
}

/**
 * The `paths` of a chunk's program: its own areas to the source, everything else under `~/` to the
 * declarations (falling back to the source for what has none, such as JSON).
 */
export function chunkPaths(areas: string[], configDir: string): Record<string, string[]> {
  const rel = (p: string) => {
    const r = relative(configDir, p).split(sep).join("/")
    return r.startsWith(".") ? r : `./${r}`
  }
  const paths: Record<string, string[]> = {}
  for (const a of areas) {
    if (!a.startsWith("src/")) continue
    const name = `~/${a.slice(4).replace(SOURCE, "")}`
    if (SOURCE.test(a)) paths[name] = [rel(join(API, a))]
    else {
      paths[name] = [rel(join(API, a))]
      paths[`${name}/*`] = [rel(join(API, a, "*"))]
    }
  }
  paths["~/*"] = [rel(join(DTS_API, "src/*")), rel(join(API, "src/*"))]
  return paths
}

function tsgoBin(tool: "tsgo" | "tsc"): string {
  return join(REPO, "node_modules/.bin", tool)
}

/** One step's outcome: exit status, peak RSS, and with --measure the counts tsgo printed. */
interface Step {
  status: number
  rssMb: number
  files?: number
  instantiations?: number
}

let measuring = false

/**
 * Runs one tool invocation, echoing it and its peak memory. tsgo's garbage collector runs at
 * GOGC=25 unless the caller sets GOGC: its heap otherwise grows to twice the live data between
 * collections (on the declarations step, 2.0 GB of peak for 1.3 GB live; at 25, 1.6 GB, same time).
 */
function run(cmd: string[]): Step {
  console.log(`$ ${cmd.map((c) => (c.startsWith("/") ? relative(REPO, c) : c)).join(" ")}`)
  const r = Bun.spawnSync(cmd, {
    cwd: API,
    env: { ...process.env, GOGC: process.env.GOGC ?? "25" },
    stdout: measuring ? "pipe" : "inherit",
    stderr: "inherit",
  })
  const step: Step = {
    status: r.exitCode ?? 1,
    rssMb: Math.round(Number(r.resourceUsage?.maxRSS ?? 0) / 1024 / 1024),
  }
  if (measuring) {
    const out = r.stdout.toString()
    const num = (label: string) => Number(out.match(new RegExp(`^${label}:\\s+(\\d+)`, "m"))?.[1])
    step.files = num("Files")
    step.instantiations = num("Instantiations")
    if (step.status !== 0) console.log(out.slice(-4000))
  }
  console.log(`typecheck-api: peak ${step.rssMb} MB`)
  return step
}

/** Step 1: the declarations of every non-test file, specifiers rewritten. */
function writeDeclarations(tool: "tsgo" | "tsc", extra: string[]): Step {
  const config = join(CACHE, "tsconfig.dts.json")
  mkdirSync(CACHE, { recursive: true })
  writeFileSync(
    config,
    `${JSON.stringify(
      {
        extends: relative(CACHE, join(API, "tsconfig.json")),
        compilerOptions: {
          noEmit: false,
          declaration: true,
          emitDeclarationOnly: true,
          noCheck: true,
          incremental: true,
          // Inside the output directory: deleting the declarations forgets that they were written.
          tsBuildInfoFile: join(DTS, `dts.${tool}.tsbuildinfo`),
          rootDir: relative(CACHE, REPO),
          outDir: relative(CACHE, DTS),
        },
        include: ["../../../src", "../../../test-support"],
        exclude: ["../../../src/**/*.test.ts", "../../../src/**/*.test.tsx", "../../../src/tests"],
      },
      null,
      2,
    )}\n`,
  )
  const step = run([tsgoBin(tool), "-p", config, ...extra])
  if (step.status !== 0) return step
  // Rewrite the relative specifiers once per emitted file version (a marker line records it).
  const MARK = "// typecheck-api: specifiers rewritten\n"
  for (const f of new Glob("**/*.d.ts").scanSync({ cwd: DTS_API })) {
    const path = join(DTS_API, f)
    const text = readFileSync(path, "utf8")
    if (text.startsWith(MARK)) continue
    writeFileSync(path, MARK + rewriteDeclaration(f, text))
  }
  return step
}

/** Step 2: one chunk's program. */
function checkChunk(name: string, areas: string[], tool: "tsgo" | "tsc", extra: string[]): Step {
  const config = join(CACHE, `tsconfig.chunk-${name}.json`)
  const ambient = apiFiles().filter(isDecl)
  const include = [
    ...areas.map((a) => {
      const p = relative(CACHE, join(API, a)).split(sep).join("/")
      return SOURCE.test(a) ? p : `${p}/**/*`
    }),
    ...ambient.map((f) => relative(CACHE, join(API, f)).split(sep).join("/")),
  ]
  writeFileSync(
    config,
    `${JSON.stringify(
      {
        extends: relative(CACHE, join(API, "tsconfig.json")),
        compilerOptions: {
          incremental: true,
          tsBuildInfoFile: join(CACHE, `chunk-${name}.${tool}.tsbuildinfo`),
          paths: chunkPaths(areas, CACHE),
        },
        include,
      },
      null,
      2,
    )}\n`,
  )
  return run([tsgoBin(tool), "--noEmit", "-p", config, ...extra])
}

function main(argv: string[]): number {
  const at = argv.indexOf("--tool")
  const tool = (at !== -1 ? argv[at + 1] : "tsgo") as "tsgo" | "tsc"
  if (tool !== "tsgo" && tool !== "tsc") throw new Error(`--tool must be tsgo or tsc, not ${tool}`)
  const only = argv.flatMap((a, i) => (argv[i - 1] === "--chunk" ? [a] : []))
  // tsgo's checker count (each checker holds its own types): --checkers, else LIAISON_TSGO_CHECKERS.
  const ck = argv.indexOf("--checkers")
  // One by default: each chunk is small, so the time a second checker saves is a few seconds.
  const checkers = ck !== -1 ? argv[ck + 1] : (process.env.LIAISON_TSGO_CHECKERS ?? "1")
  if (checkers !== undefined && !/^[1-9]\d?$/.test(checkers))
    throw new Error(`--checkers must be a count from 1 to 99, not ${checkers}`)
  const extra = [
    ...(tool === "tsgo" && checkers ? ["--checkers", checkers] : []),
    ...(argv.includes("--diagnostics") || argv.includes("--measure")
      ? ["--extendedDiagnostics"]
      : []),
  ]
  // --measure: a cold run (no build info, no declarations) whose costs scripts/tsgo-budget.ts reads.
  measuring = argv.includes("--measure")
  if (measuring) rmSync(CACHE, { recursive: true, force: true })
  const chunks = resolveChunks()
  const files = apiFiles().filter((f) => !isDecl(f))
  const { byChunk, unclaimed } = assign(files, chunks)
  if (unclaimed.length > 0) {
    console.error(
      `typecheck-api: ${unclaimed.length} file(s) in no chunk (add their directory to CHUNKS): ${unclaimed.slice(0, 10).join(", ")}`,
    )
    return 1
  }
  const allAreas = chunks.flatMap((c) => c.areas)
  const crossing: string[] = []
  for (const f of files) {
    const path = join(API, f)
    const text = readFileSync(path, "utf8")
    const found = crossAreaImports(f, text, allAreas)
    if (found.length === 0) continue
    if (argv.includes("--fix-imports")) {
      let next = text
      for (const { spec, fixed } of found)
        next = next.replace(
          new RegExp(`(["'])${spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\1`, "g"),
          `$1${fixed}$1`,
        )
      writeFileSync(path, next)
    } else crossing.push(...found.map((x) => `${f}: "${x.spec}" (write "${x.fixed}")`))
  }
  if (crossing.length > 0) {
    console.error(
      `typecheck-api: ${crossing.length} relative import(s) leave their area; import another area by \`~/\` (--fix-imports rewrites them):\n  ${crossing.slice(0, 20).join("\n  ")}`,
    )
    return 1
  }
  if (argv.includes("--list")) {
    for (const c of chunks) console.log(`${c.name}: ${byChunk.get(c.name)?.length ?? 0} files`)
    return 0
  }
  const results: Record<string, Step> = {}
  const t0 = Date.now()
  const decl = writeDeclarations(tool, extra)
  results.declarations = decl
  if (decl.status !== 0) {
    console.error("typecheck-api: writing the declarations failed")
    return 1
  }
  console.log(`typecheck-api: declarations in ${Math.round((Date.now() - t0) / 1000)} s`)
  let failed = 0
  for (const c of chunks) {
    if (only.length > 0 && !only.includes(c.name)) continue
    if ((byChunk.get(c.name)?.length ?? 0) === 0) continue
    const t = Date.now()
    const step = checkChunk(c.name, c.areas, tool, extra)
    results[c.name] = step
    console.log(
      `typecheck-api: ${c.name} ${step.status === 0 ? "ok" : "FAILED"} in ${Math.round((Date.now() - t) / 1000)} s`,
    )
    if (step.status !== 0) failed++
  }
  if (measuring) console.log(`MEASURE ${JSON.stringify(results)}`)
  return failed === 0 ? 0 : 1
}

if (import.meta.main) process.exit(main(process.argv.slice(2)))
