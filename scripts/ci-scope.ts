#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `bun run scripts/ci-scope.ts scope|tests|biome|typecheck|typecheck-apps [--base <ref>] [--all] [--tool tsgo|tsc]`
//
// What a pull request has to check, and the checks themselves run on that
// scope. A pull request (GITHUB_BASE_REF set, or --base given) is scoped to the
// files it changes against the merge base; anything else (a push to main, a
// local run without --base, --all) checks everything.
//
//   scope      prints the scope; under Actions, writes `docs=true|false` to
//              $GITHUB_OUTPUT so the docs step can be skipped.
//   tests      which of the `ci` workflow's test jobs run ({@link testScope}). The
//              merge queue is the one gate: a pull request runs none, a merge
//              group runs the api unit suite, the relation cells and the web unit
//              suite in full, split over several runners, and the native jobs
//              its diff against the group's base attributes to them through the
//              test map (.claude/test-map.ts): Android paths `native-jvm`, iOS
//              paths `native-ios`, shared inputs and the CI wiring both. A push
//              to main runs none. Writes the outputs of `testOutputs` to
//              $GITHUB_OUTPUT.
//   biome      Biome on the changed files (all files on a full run).
//   typecheck  every TypeScript project whose program contains a changed file.
//              The program is the project's own file list (`tsgo --listFilesOnly`),
//              so imports across packages, path aliases and relative reaches
//              into another package are all followed exactly; no hand-kept graph.
//              --tool tsgo (default) or tsc. Both are incremental: tsc keeps its
//              build info at the path in the project's tsconfig, tsgo beside it in
//              <name>.tsgo.tsbuildinfo (the formats differ, they must not share a file).
//   typecheck-apps  the same for the bundled apps, which are not workspaces: each
//              installs its own dependencies, then runs its own `typecheck` script,
//              the check a default `build-bundled-app.sh` stops on.
//
// Anything that can change every program or every lint result falls back to a
// full run: a package.json, the lockfile, a tsconfig, the Biome config, the CI
// workflow, this script. So does a deleted TypeScript file (resolution may now
// pick a different, unchanged file).

import { spawnSync } from "node:child_process"
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { DOCS_EXEMPT, DOCS_FAILSAFE_ROOTS, DOCS_MAP } from "../.claude/docs-map"
import { NO_CODE_PATHS, suitesFor } from "../.claude/test-map"

const ROOT = resolve(import.meta.dir, "..")

/** Changes that make every check run in full. */
export const FULL_RUN_GLOBS = [
  "package.json",
  "**/package.json",
  "bun.lock",
  "bunfig.toml",
  "tsconfig*.json",
  "**/tsconfig*.json",
  "biome.json",
  "biome.jsonc",
  ".github/workflows/**",
  "scripts/ci-scope.ts",
]

/** Files that can be part of a TypeScript program. */
const TS_LIKE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|json)$/

/** Sources the docs check reads beyond the docs map: its own code, the docs
 * themselves and the generated reference pages' inputs (api sources, app manifests). */
const DOCS_SOURCE_GLOBS = [
  "docs/**",
  "scripts/docs/**",
  "scripts/check-docs.ts",
  ".claude/docs-map.ts",
  "apps/api/src/**",
  "bundled-apps/*/app.manifest.json",
]
const TEST_FILE =
  /(\.test\.tsx?$|\.testutil\.ts$|(^|\/)(tests|__fixtures__|fixtures|__snapshots__|test-support|__test-helpers__)\/)/

export type Change = { status: string; path: string }

export type Scope = {
  full: boolean
  reason: string
  base?: string
  changed: Change[]
  /** Existing changed files for Biome; ignored when `full`. */
  biomeFiles: string[]
  /** True when a changed file can reach a TypeScript program; ignored when `full`. */
  typescript: boolean
  /** Deleted TypeScript files force every project to check. */
  typescriptAll: boolean
  docs: boolean
}

function match(glob: string, file: string): boolean {
  return new Bun.Glob(glob).match(file)
}

export function docsRelevant(file: string): boolean {
  if (DOCS_SOURCE_GLOBS.some((g) => match(g, file))) {
    return !(file.startsWith("apps/api/src/") && TEST_FILE.test(file))
  }
  if (DOCS_MAP.some((e) => match(e.glob, file))) return true
  // A file under a fail-safe root that no entry maps or exempts fails the docs
  // check: the check has to run to say so.
  return (
    DOCS_FAILSAFE_ROOTS.some((r) => file.startsWith(r)) &&
    !DOCS_EXEMPT.some((e) => match(e.glob, file))
  )
}

export function classify(changed: Change[], base?: string): Scope {
  const empty = { changed, biomeFiles: [], typescript: false, typescriptAll: false }
  if (!base) return { ...empty, full: true, reason: "not a pull request", docs: true }
  const trigger = changed.find((c) => FULL_RUN_GLOBS.some((g) => match(g, c.path)))
  if (trigger) {
    return { ...empty, base, full: true, reason: `${trigger.path} changed`, docs: true }
  }
  const live = changed.filter((c) => c.status !== "D")
  return {
    full: false,
    reason: `${changed.length} changed files`,
    base,
    changed,
    biomeFiles: live.map((c) => c.path),
    typescript: live.some((c) => TS_LIKE.test(c.path)),
    typescriptAll: changed.some((c) => c.status === "D" && TS_LIKE.test(c.path)),
    docs: changed.some((c) => docsRelevant(c.path)),
  }
}

// ── Test jobs ─────────────────────────────────────────────────────────────

/**
 * What the native apps' builds read beyond apps/native: the shared strings they
 * are generated from (namespace `native`), the scripts that generate and check
 * them, and the contract the generated clients follow. A change to one of these,
 * or to a route source routes.json registers ({@link nativeContractSources}),
 * runs the `native-jvm` and `native-ios` jobs.
 */
export const NATIVE_INPUT_GLOBS = [
  "apps/native/**",
  "scripts/native-*",
  "packages/shared/src/i18n/locales/*/native.json",
  "scripts/i18n-fr/native.json",
  "apps/api/src/lib/native-contract.ts",
  "apps/api/src/modules/*/native-contract.ts",
]

/**
 * Full-run triggers that also run the native jobs: the CI wiring itself. A
 * package.json, lockfile, tsconfig or Biome change does not: Gradle and Xcode
 * read none of them.
 */
export const NATIVE_FULL_RUN_GLOBS = [
  ".github/workflows/**",
  "scripts/ci-scope.ts",
  ".claude/test-map.ts",
]

/** The route sources apps/native/contract/routes.json registers (empty if it is absent). */
export function nativeContractSources(): string[] {
  const file = join(ROOT, "apps/native/contract/routes.json")
  if (!existsSync(file)) return []
  const list = JSON.parse(readFileSync(file, "utf8")) as { routes?: { source?: string }[] }
  return [...new Set((list.routes ?? []).flatMap((r) => (r.source ? [r.source] : [])))]
}

/** True when a change to `file` can change what the native apps build or run. */
export function isNativeInput(
  file: string,
  mapped: string[] | null,
  contractSources: string[],
): boolean {
  return (
    NATIVE_INPUT_GLOBS.some((g) => match(g, file)) ||
    contractSources.includes(file) ||
    (mapped ?? []).some((s) => s === "native" || s === "native-ios")
  )
}

/** The path prefix of the call engine's SwiftPM package, whose own tests are a step of `native-ios`. */
export const IOS_CALLS_PACKAGE = "apps/native/ios/Packages/LiaisonCalls/"

export type TestScope = {
  /** The api unit suite (the `unit` jobs). */
  unit: boolean
  /** The web unit suite (the `web-unit` jobs). */
  web: boolean
  /** The relation cells: a step of the first `unit` job. */
  relations: boolean
  /** The Android and shared-core job (`native-jvm`). */
  nativeJvm: boolean
  /** The iOS job (`native-ios`). */
  nativeIos: boolean
  /** The call engine package's tests, a step of `native-ios`. */
  iosCalls: boolean
  /**
   * The integration and security suites (the `integration` job): when the test
   * map attributes either to a changed file, or cannot attribute one.
   */
  integration: boolean
  reason: string
}

/** Runners each suite is split over (TEST_UNIT_PART, vitest --shard). */
export const GATE_PARTS = { unit: 5, web: 2 }

/** The `ci` workflow's view of a {@link TestScope}, written to $GITHUB_OUTPUT. */
export function testOutputs(t: TestScope): Record<string, string> {
  const parts = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => i + 1))
  return {
    unit: String(t.unit),
    relations: String(t.relations),
    native_jvm: String(t.nativeJvm),
    native_ios: String(t.nativeIos),
    ios_calls: String(t.iosCalls),
    integration: String(t.integration),
    unit_of: String(GATE_PARTS.unit),
    unit_parts: parts(GATE_PARTS.unit),
    web: String(t.web),
    web_of: String(GATE_PARTS.web),
    web_parts: parts(GATE_PARTS.web),
  }
}

/**
 * Which native jobs a change needs. The test map says which platform a path
 * under apps/native belongs to (`native`: Android and the shared core on the
 * JVM; `native-ios`: the Swift app); a native input outside it (the shared
 * strings, the generators, a route the contract registers) and the CI wiring
 * run both, and so does a path the map does not cover (fail-safe).
 */
export function nativeJobsFor(
  changed: Change[],
  mapFor: (file: string) => string[] | null = suitesFor,
  sources: string[] = nativeContractSources(),
): { jvm: boolean; ios: boolean; iosCalls: boolean } {
  let jvm = false
  let ios = false
  let iosCalls = false
  for (const c of changed) {
    const mapped = mapFor(c.path)
    const wiring = NATIVE_FULL_RUN_GLOBS.some((g) => match(g, c.path))
    const unmapped = !mapped && !NO_CODE_PATHS.some((re) => re.test(c.path))
    if (wiring) return { jvm: true, ios: true, iosCalls: true }
    // A package.json, lockfile, tsconfig or Biome change: Gradle and Xcode read none of it.
    if (FULL_RUN_GLOBS.some((g) => match(g, c.path))) continue
    if (unmapped) return { jvm: true, ios: true, iosCalls: true }
    if (c.path.startsWith(IOS_CALLS_PACKAGE)) iosCalls = true
    const toJvm = (mapped ?? []).includes("native")
    const toIos = (mapped ?? []).includes("native-ios")
    if (toJvm) jvm = true
    if (toIos) ios = true
    if (!toJvm && !toIos && isNativeInput(c.path, mapped, sources)) {
      jvm = true
      ios = true
    }
  }
  return { jvm, ios, iosCalls }
}

/** Suites the `integration` job runs, as the test map names them. */
export const INTEGRATION_SUITES = ["integration", "security"]

/**
 * Whether a merge group runs the integration and security suites: a changed
 * file the test map attributes to either, or one it cannot attribute (the
 * fail-safe), runs both, whole.
 */
export function integrationFor(
  changed: Change[],
  mapFor: (file: string) => string[] | null = suitesFor,
): boolean {
  return changed.some((c) => {
    const suites = mapFor(c.path)
    return suites === null || suites.some((s) => INTEGRATION_SUITES.includes(s))
  })
}

/**
 * Which test jobs a run needs. `event` is GITHUB_EVENT_NAME; `base` is the
 * merge group's base commit (or `--base` on a local run).
 *
 * The merge queue is the one gate: a pull request runs no test job (its
 * author ran the targeted tests before pushing; `gitleaks` and `checks` still
 * report), a merge group runs the api unit suite, the relation cells and the
 * web unit suite in full, and the native jobs its diff attributes to them. A
 * push to main runs none: the merge group tested that tree. Anything else (a
 * local run) runs everything.
 */
export function testScope(
  event: string | undefined,
  changed: Change[],
  base: string | undefined,
  mapFor: (file: string) => string[] | null = suitesFor,
  contractSources: () => string[] = nativeContractSources,
): TestScope {
  const none = { unit: false, web: false, relations: false }
  const noNative = { nativeJvm: false, nativeIos: false, iosCalls: false, integration: false }
  if (event === "push") {
    return { ...none, ...noNative, reason: "push: the merge queue tested this tree" }
  }
  if (event === "pull_request") {
    return { ...none, ...noNative, reason: "pull request: the merge queue is the gate" }
  }
  const all = { unit: true, web: true, relations: true }
  if (!base) {
    return {
      ...all,
      nativeJvm: true,
      nativeIos: true,
      iosCalls: true,
      integration: true,
      reason:
        event === "merge_group" ? "merge group with no base: everything" : "not CI: everything",
    }
  }
  const n = nativeJobsFor(changed, mapFor, contractSources())
  return {
    ...all,
    nativeJvm: n.jvm,
    nativeIos: n.ios,
    iosCalls: n.iosCalls,
    integration: integrationFor(changed, mapFor),
    reason: `${changed.length} changed files vs ${base.slice(0, 12)}`,
  }
}

/**
 * The base the `tests` command diffs against: a merge group's base commit
 * (MERGE_GROUP_BASE_SHA, set by the workflow), or `--base` on a local run.
 */
export function testBase(argv: string[], env = process.env): string | undefined {
  const at = argv.indexOf("--base")
  if (at !== -1 && argv[at + 1]) return argv[at + 1]
  return env.GITHUB_EVENT_NAME === "merge_group" ? env.MERGE_GROUP_BASE_SHA || undefined : undefined
}

function git(args: string[]): string {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" })
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr.trim()}`)
  return r.stdout
}

export function changedFiles(base: string): Change[] {
  // Three dots: against the merge base, so commits on the base branch since the
  // PR branched are not counted. No rename detection: a rename is a delete and an add.
  return git(["diff", "--name-status", "--no-renames", `${base}...HEAD`])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status, path] = line.split("\t")
      return { status: status.charAt(0), path }
    })
}

function resolveBase(argv: string[], env = process.env): string | undefined {
  if (argv.includes("--all")) return undefined
  const at = argv.indexOf("--base")
  if (at !== -1 && argv[at + 1]) return argv[at + 1]
  return env.GITHUB_EVENT_NAME === "pull_request" && env.GITHUB_BASE_REF
    ? `origin/${env.GITHUB_BASE_REF}`
    : undefined
}

export function computeScope(argv: string[]): Scope {
  const base = resolveBase(argv)
  return classify(base ? changedFiles(base) : [], base)
}

// ── TypeScript projects ───────────────────────────────────────────────────

export type Project = { dir: string; tsconfig: string }

/** Every workspace package with a `typecheck` script, plus scripts/. */
export function projects(root: string = ROOT): Project[] {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    workspaces: string[]
  }
  const dirs: string[] = []
  for (const pattern of pkg.workspaces) {
    if (pattern.endsWith("/*")) {
      const parent = pattern.slice(0, -2)
      for (const d of readdirSync(join(root, parent)).sort()) dirs.push(`${parent}/${d}`)
    } else dirs.push(pattern)
  }
  const out = typecheckedDirs(root, [...new Set(dirs)].sort())
  out.push({ dir: "scripts", tsconfig: "scripts/tsconfig.json" })
  return out
}

/** Every bundled app with a `typecheck` script. */
export function bundledApps(root: string = ROOT): Project[] {
  const parent = "bundled-apps"
  const dirs = readdirSync(join(root, parent)).map((d) => `${parent}/${d}`)
  return typecheckedDirs(root, dirs.sort())
}

function typecheckedDirs(root: string, dirs: string[]): Project[] {
  const out: Project[] = []
  for (const dir of dirs) {
    const manifest = join(root, dir, "package.json")
    if (!existsSync(manifest) || !existsSync(join(root, dir, "tsconfig.json"))) continue
    const scripts = (JSON.parse(readFileSync(manifest, "utf8")).scripts ?? {}) as Record<
      string,
      string
    >
    if (scripts.typecheck) out.push({ dir, tsconfig: `${dir}/tsconfig.json` })
  }
  return out
}

function bin(name: string): string {
  return join(ROOT, "node_modules/.bin", name)
}

/** The project's buildinfo for `tool`: tsc's from its tsconfig, tsgo's beside it. */
function buildInfoArgs(p: Project, tool: "tsc" | "tsgo"): string[] {
  if (tool === "tsc") return []
  const config = readFileSync(join(ROOT, p.tsconfig), "utf8")
  const m = config.match(/"tsBuildInfoFile"\s*:\s*"([^"]+)\.tsbuildinfo"/)
  if (!m)
    throw new Error(`${p.tsconfig} sets no tsBuildInfoFile: typecheck is incremental everywhere`)
  return ["--incremental", "--tsBuildInfoFile", resolve(ROOT, p.dir, `${m[1]}.tsgo.tsbuildinfo`)]
}

export function programFiles(p: Project): Set<string> {
  const r = spawnSync(bin("tsgo"), ["-p", join(ROOT, p.tsconfig), "--listFilesOnly"], {
    cwd: join(ROOT, p.dir),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
  if (r.status !== 0) throw new Error(`listing ${p.tsconfig} failed: ${r.stderr || r.stdout}`)
  return new Set(
    r.stdout
      .split("\n")
      .filter((f) => f && !f.includes("/node_modules/"))
      .map((f) => relative(ROOT, resolve(ROOT, p.dir, f))),
  )
}

export function selectProjects(scope: Scope, all: Project[] = projects()): Project[] {
  if (scope.full || scope.typescriptAll) return all
  if (!scope.typescript) return []
  const touched = scope.changed.filter((c) => c.status !== "D").map((c) => c.path)
  return all.filter((p) => {
    const files = programFiles(p)
    return touched.some((f) => files.has(f))
  })
}

function run(cmd: string[], cwd = ROOT): number {
  console.log(
    `$ ${cmd.map((c) => relative(ROOT, c) || c).join(" ")}  (in ${relative(ROOT, cwd) || "."})`,
  )
  return spawnSync(cmd[0], cmd.slice(1), { cwd, stdio: "inherit" }).status ?? 1
}

function describe(scope: Scope): string {
  if (scope.full) return `full run (${scope.reason})`
  return `${scope.reason} vs ${scope.base}`
}

async function main(argv: string[]): Promise<number> {
  const [command] = argv
  const scope = computeScope(argv)
  if (command === "tests") {
    const event = process.env.GITHUB_EVENT_NAME
    const base = testBase(argv)
    let changed: Change[] = []
    let effectiveBase = base
    if (base) {
      try {
        changed = changedFiles(base)
      } catch (e) {
        // No diff, no attribution: the full gate (fail-safe).
        console.log(`could not diff against ${base} (${(e as Error).message}); running everything`)
        effectiveBase = undefined
      }
    }
    const t = testScope(event, changed, effectiveBase)
    const out = testOutputs(t)
    console.log(
      `api unit: ${t.unit ? `runs on ${out.unit_of} runner(s)` : "skipped"}; web unit: ${t.web ? `runs on ${out.web_of} runner(s)` : "skipped"}; relations: ${t.relations ? "runs" : "skipped"}; native-jvm: ${t.nativeJvm}; native-ios: ${t.nativeIos} (call engine package: ${t.iosCalls}); integration+security: ${t.integration} (${t.reason})`,
    )
    if (process.env.GITHUB_OUTPUT) {
      const lines = Object.entries(out).map(([k, v]) => `${k}=${v}\n`)
      appendFileSync(process.env.GITHUB_OUTPUT, lines.join(""))
    }
    return 0
  }
  if (command === "scope") {
    console.log(`scope: ${describe(scope)}`)
    console.log(
      `docs check: ${scope.docs ? "runs" : "skipped (no file the docs check reads changed)"}`,
    )
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `docs=${scope.docs}\n`)
    }
    return 0
  }
  if (command === "biome") {
    if (scope.full) return run([bin("biome"), "check", "."])
    if (scope.biomeFiles.length === 0) {
      console.log(`biome: no changed files (${describe(scope)})`)
      return 0
    }
    console.log(`biome: ${scope.biomeFiles.length} changed files (${describe(scope)})`)
    return run([
      bin("biome"),
      "check",
      "--files-ignore-unknown=true",
      "--no-errors-on-unmatched",
      ...scope.biomeFiles,
    ])
  }
  if (command === "typecheck") {
    const at = argv.indexOf("--tool")
    const tool = (at !== -1 ? argv[at + 1] : "tsgo") as "tsc" | "tsgo"
    if (tool !== "tsc" && tool !== "tsgo")
      throw new Error(`--tool must be tsc or tsgo, not ${tool}`)
    const all = projects()
    const selected = selectProjects(scope, all)
    const skipped = all.filter((p) => !selected.includes(p)).map((p) => p.dir)
    console.log(
      `typecheck (${tool}): ${selected.length}/${all.length} projects (${describe(scope)})` +
        (skipped.length > 0
          ? `; skipped, no changed file in their program: ${skipped.join(", ")}`
          : ""),
    )
    let failed = 0
    for (const p of selected) {
      const cmd = [bin(tool), "--noEmit", "-p", join(ROOT, p.tsconfig), ...buildInfoArgs(p, tool)]
      if (run(cmd, join(ROOT, p.dir)) !== 0) failed++
    }
    return failed === 0 ? 0 : 1
  }
  if (command === "typecheck-apps") {
    if (!scope.full && !scope.typescript && !scope.typescriptAll) {
      console.log(`typecheck-apps: no TypeScript file changed (${describe(scope)})`)
      return 0
    }
    const all = bundledApps()
    // An app's program lists its dependencies, so they come first.
    for (const p of all) {
      if (run(["bun", "install"], join(ROOT, p.dir)) !== 0) return 1
    }
    const selected = selectProjects(scope, all)
    console.log(`typecheck-apps: ${selected.length}/${all.length} apps (${describe(scope)})`)
    let failed = 0
    for (const p of selected) {
      if (run(["bun", "run", "typecheck"], join(ROOT, p.dir)) !== 0) failed++
    }
    return failed === 0 ? 0 : 1
  }
  console.error(
    "Usage: bun run scripts/ci-scope.ts scope|tests|biome|typecheck|typecheck-apps [--base <ref>] [--all] [--tool tsgo|tsc]",
  )
  return 2
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
