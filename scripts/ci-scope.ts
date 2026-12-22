#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `bun run scripts/ci-scope.ts scope|biome|typecheck|typecheck-apps [--base <ref>] [--local-changes] [--all] [--tool tsgo|tsc]`
//
// What a change has to check, and the checks themselves run on that scope.
//   - A pull request (GITHUB_BASE_REF set, or --base given) is scoped to the
//     files it commits since its merge base with the base.
//   - --local-changes (what `bun run typecheck:changed` passes) scopes a local
//     run to the working tree against its merge base with origin/main: the
//     commits since, staged and unstaged edits, and untracked files that are not
//     ignored. Under GitHub Actions it is ignored, so a push to main still checks
//     everything; an explicit --base wins over it.
//   - Anything else (a push to main, --all, a bare local run) checks everything.
//
//   scope      prints the scope; under Actions, writes `docs=true|false` to
//              $GITHUB_OUTPUT so the docs step can be skipped.
//   biome      Biome on the changed files (all files on a full run).
//   typecheck  every TypeScript project whose program contains a changed file.
//              The program is the project's own file list (`tsgo --listFilesOnly`),
//              so imports across packages, path aliases and relative reaches
//              into another package are all followed exactly; no hand-kept graph.
//              --tool tsgo (default) or tsc. Both are incremental: tsc keeps its
//              build info at the path in the project's tsconfig, tsgo beside it in
//              <name>.tsgo.tsbuildinfo (the formats differ, they must not share a file).
//              LIAISON_TSGO_CHECKERS=<n> sets tsgo's checker count (fewer: less memory, slower).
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
  if (!base)
    return {
      ...empty,
      full: true,
      reason: "no base: not a pull request, no --local-changes",
      docs: true,
    }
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

// ── Native test tasks ─────────────────────────────────────────────────────

/**
 * What the native apps' builds read beyond apps/native: the shared strings they
 * are generated from (namespace `native`), the scripts that generate and check
 * them, and the contract the generated clients follow. A change to one of these,
 * or to a route source routes.json registers ({@link nativeContractSources}),
 * needs the native test tasks of both platforms.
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

function git(args: string[], cwd: string = ROOT): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" })
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr.trim()}`)
  return r.stdout
}

/** Parses `git diff --name-status --no-renames` output. */
export function parseNameStatus(text: string): Change[] {
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status, path] = line.split("\t")
      return { status: status.charAt(0), path }
    })
}

export function changedFiles(base: string, cwd: string = ROOT): Change[] {
  // Three dots: against the merge base, so commits on the base branch since the
  // PR branched are not counted. No rename detection: a rename is a delete and an add.
  return parseNameStatus(git(["diff", "--name-status", "--no-renames", `${base}...HEAD`], cwd))
}

/** The ref a local run compares with: its merge base with this ref. */
export const LOCAL_BASE = "origin/main"

/**
 * What a local working tree changes against its merge base with `base`: the
 * commits since, staged and unstaged edits (one diff of the working tree against
 * the merge base covers all three), and untracked files Git does not ignore.
 */
export function localChangedFiles(
  base: string = LOCAL_BASE,
  cwd: string = ROOT,
): { mergeBase: string; changed: Change[] } {
  const mergeBase = git(["merge-base", base, "HEAD"], cwd).trim()
  const tracked = parseNameStatus(git(["diff", "--name-status", "--no-renames", mergeBase], cwd))
  const seen = new Set(tracked.map((c) => c.path))
  const untracked = git(["ls-files", "--others", "--exclude-standard"], cwd)
    .split("\n")
    .filter((p) => p && !seen.has(p))
    .map((path) => ({ status: "A", path }))
  return { mergeBase, changed: [...tracked, ...untracked] }
}

export type BaseChoice =
  | { kind: "full" }
  | { kind: "commits"; base: string }
  | { kind: "local"; base: string }

export function resolveBase(argv: string[], env: NodeJS.ProcessEnv = process.env): BaseChoice {
  if (argv.includes("--all")) return { kind: "full" }
  const at = argv.indexOf("--base")
  if (at !== -1 && argv[at + 1]) return { kind: "commits", base: argv[at + 1] }
  if (env.GITHUB_EVENT_NAME === "pull_request" && env.GITHUB_BASE_REF)
    return { kind: "commits", base: `origin/${env.GITHUB_BASE_REF}` }
  // In CI, a run that is not a pull request (a push to main) checks everything.
  if (env.GITHUB_ACTIONS === "true") return { kind: "full" }
  if (argv.includes("--local-changes")) return { kind: "local", base: LOCAL_BASE }
  return { kind: "full" }
}

export function computeScope(argv: string[]): Scope {
  const choice = resolveBase(argv)
  if (choice.kind === "full") return classify([], undefined)
  if (choice.kind === "commits") return classify(changedFiles(choice.base), choice.base)
  const { mergeBase, changed } = localChangedFiles(choice.base)
  return classify(changed, `${choice.base} (merge base ${mergeBase.slice(0, 10)}) + working tree`)
}

// ── TypeScript projects ───────────────────────────────────────────────────

/**
 * A TypeScript project. `chunked`: its `typecheck` script is scripts/typecheck-api.ts, which checks
 * it as several small programs (one tsgo over the whole API held 5.7 GB); run that, not tsgo -p.
 */
export type Project = { dir: string; tsconfig: string; chunked?: boolean }

const CHUNKED_RUNNER = "scripts/typecheck-api.ts"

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
    if (scripts.typecheck)
      out.push({
        dir,
        tsconfig: `${dir}/tsconfig.json`,
        ...(scripts.typecheck.includes(CHUNKED_RUNNER) ? { chunked: true } : {}),
      })
  }
  return out
}

function bin(name: string): string {
  return join(ROOT, "node_modules/.bin", name)
}

/**
 * tsgo's type-checker count from LIAISON_TSGO_CHECKERS (unset: tsgo's default, 4). Each checker holds
 * its own copy of the types it creates, so fewer checkers trade time for memory: on apps/api, 4 peak
 * at 7.7 GB in 21 s, 2 at 6.4 GB in 28 s, 1 at 5.7 GB in 46 s (an 8-vCPU Linux box).
 */
export function checkerArgs(
  tool: "tsc" | "tsgo",
  env: Record<string, string | undefined> = process.env,
): string[] {
  const n = env.LIAISON_TSGO_CHECKERS
  if (tool !== "tsgo" || !n) return []
  if (!/^[1-9]\d?$/.test(n))
    throw new Error(`LIAISON_TSGO_CHECKERS must be a count from 1 to 99, not ${n}`)
  return ["--checkers", n]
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

/**
 * The files whose change can affect a chunked project, without listing its program (which would
 * resolve all of it): its own tree, the workspace packages and the shared script helpers it imports.
 */
export function chunkedAffects(p: Project, file: string): boolean {
  return [`${p.dir}/`, "packages/", "scripts/lib/", CHUNKED_RUNNER].some((pre) =>
    file.startsWith(pre),
  )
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
    if (p.chunked) return touched.some((f) => chunkedAffects(p, f))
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

/** Why a scoped typecheck still checks every project, if it does. */
function everyProjectReason(scope: Scope): string | undefined {
  if (scope.full) return undefined
  const deleted = scope.changed.find((c) => c.status === "D" && TS_LIKE.test(c.path))
  return deleted ? `${deleted.path} deleted: resolution may now pick another file` : undefined
}

async function main(argv: string[]): Promise<number> {
  const [command] = argv
  const scope = computeScope(argv)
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
    if (!scope.full && !scope.typescript && !scope.typescriptAll) {
      console.log(`typecheck (${tool}): no TypeScript-like file changed (${describe(scope)})`)
      return 0
    }
    const all = projects()
    const selected = selectProjects(scope, all)
    const skipped = all.filter((p) => !selected.includes(p)).map((p) => p.dir)
    const why = everyProjectReason(scope)
    if (scope.typescriptAll && why) console.log(`typecheck: every project, ${why}`)
    console.log(
      `typecheck (${tool}): ${selected.length}/${all.length} projects (${describe(scope)})` +
        (skipped.length > 0
          ? `; skipped, no changed file in their program: ${skipped.join(", ")}`
          : ""),
    )
    let failed = 0
    for (const p of selected) {
      if (p.chunked) {
        if (run(["bun", join(ROOT, CHUNKED_RUNNER), "--tool", tool]) !== 0) failed++
        continue
      }
      const cmd = [
        bin(tool),
        "--noEmit",
        "-p",
        join(ROOT, p.tsconfig),
        ...buildInfoArgs(p, tool),
        ...checkerArgs(tool),
      ]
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
    // An app's program lists its dependencies, so they come first, installed
    // from the app's committed lock (scripts/install-bundled-app-deps.sh).
    for (const p of all) {
      const install = [
        "bash",
        join(ROOT, "scripts", "install-bundled-app-deps.sh"),
        join(ROOT, p.dir),
      ]
      if (run(install, ROOT) !== 0) return 1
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
    "Usage: bun run scripts/ci-scope.ts scope|biome|typecheck|typecheck-apps [--base <ref>] [--local-changes] [--all] [--tool tsgo|tsc]",
  )
  return 2
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
