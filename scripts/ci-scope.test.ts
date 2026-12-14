// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterAll, describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { suitesFor } from "../.claude/test-map"
import {
  bundledApps,
  checkerArgs,
  classify,
  docsRelevant,
  localChangedFiles,
  nativeContractSources,
  nativeJobsFor,
  parseNameStatus,
  projects,
  resolveBase,
} from "./ci-scope"

const m = (path: string) => ({ status: "M", path })

describe("ci-scope classify", () => {
  it("runs everything outside a pull request", () => {
    const s = classify([], undefined)
    expect(s.full).toBe(true)
    expect(s.docs).toBe(true)
  })

  it.each([
    "package.json",
    "apps/web/package.json",
    "bun.lock",
    "tsconfig.json",
    "packages/shared/tsconfig.json",
    "biome.json",
    ".github/workflows/ci.yml",
    "scripts/ci-scope.ts",
  ])("falls back to a full run when %s changes", (path) => {
    const s = classify([m("apps/web/src/App.tsx"), m(path)], "origin/main")
    expect(s.full).toBe(true)
    expect(s.reason).toContain(path)
  })

  it("scopes a pull request to its changed files", () => {
    const s = classify(
      [
        m("apps/web/src/lib/x.ts"),
        { status: "A", path: "docs/a.md" },
        { status: "D", path: "notes.txt" },
      ],
      "origin/main",
    )
    expect(s.full).toBe(false)
    expect(s.biomeFiles).toEqual(["apps/web/src/lib/x.ts", "docs/a.md"])
    expect(s.typescript).toBe(true)
    expect(s.typescriptAll).toBe(false)
  })

  it("type checks everything when a TypeScript file is deleted", () => {
    const s = classify([{ status: "D", path: "packages/shared/src/csv.ts" }], "origin/main")
    expect(s.typescriptAll).toBe(true)
  })

  it("needs no type check for a docs-only change", () => {
    const s = classify([m("docs/agents/models.md"), m("README.md")], "origin/main")
    expect(s.typescript).toBe(false)
    expect(s.docs).toBe(true)
  })
})

describe("ci-scope nativeJobsFor", () => {
  // The native test tasks a change with `paths` needs.
  const nat = (...paths: string[]) => {
    const n = nativeJobsFor(paths.map(m))
    return { nativeJvm: n.jvm, nativeIos: n.ios, iosCalls: n.iosCalls }
  }

  it("attributes a change under apps/native to the native suites only", () => {
    const paths = [
      "apps/native/core/src/commonMain/kotlin/sh/liaison/core/CoreInfo.kt",
      "apps/native/android/src/main/kotlin/sh/liaison/mobile/MainActivity.kt",
      "apps/native/android-calls/src/main/kotlin/sh/liaison/calls/Engine.kt",
      "apps/native/ios/Liaison/ContentView.swift",
      "apps/native/ios/Liaison.xcodeproj/project.pbxproj",
      "apps/native/gradle/libs.versions.toml",
    ]
    for (const path of paths) {
      const suites = suitesFor(path) ?? []
      expect(suites.length, path).toBeGreaterThan(0)
      expect(
        suites.every((s) => s.startsWith("native")),
        `${path}: ${suites}`,
      ).toBe(true)
    }
    expect(suitesFor("apps/native/ios/Liaison/ContentView.swift")).toEqual(["native-ios"])
    expect(suitesFor("apps/native/android/build.gradle.kts")).toEqual(["native"])
    expect(suitesFor("apps/native/android-calls/build.gradle.kts")).toEqual(["native"])
    expect(suitesFor("scripts/native-toolchain-check.ts")).toEqual(["guards"])
  })

  it("runs only the native job of the platform a change touches", () => {
    expect(
      nat("apps/native/android/src/main/kotlin/sh/liaison/mobile/MainActivity.kt"),
    ).toMatchObject({ nativeJvm: true, nativeIos: false, iosCalls: false })
    expect(nat("apps/native/android-calls/build.gradle.kts")).toMatchObject({
      nativeJvm: true,
      nativeIos: false,
    })
    expect(nat("apps/native/ios/Liaison/ContentView.swift")).toMatchObject({
      nativeJvm: false,
      nativeIos: true,
      iosCalls: false,
    })
    // The shared core and the Gradle build feed both apps.
    for (const path of [
      "apps/native/core/src/commonMain/kotlin/sh/liaison/core/CoreInfo.kt",
      "apps/native/gradle/libs.versions.toml",
      "apps/native/contract/openapi.json",
      "apps/native/strings/keys.json",
    ]) {
      expect(nat(path), path).toMatchObject({ nativeJvm: true, nativeIos: true })
    }
  })

  it("runs the call engine package's tests only when the package changes", () => {
    expect(
      nat("apps/native/ios/Packages/LiaisonCalls/Sources/LiaisonCalls/Engine.swift"),
    ).toMatchObject({ nativeJvm: false, nativeIos: true, iosCalls: true })
    expect(nat("apps/native/ios/Packages/LiaisonCalls/Package.swift")).toMatchObject({
      nativeIos: true,
      iosCalls: true,
    })
    expect(nat("apps/native/ios/Liaison/ContentView.swift").iosCalls).toBe(false)
  })

  it("runs both native jobs for a native input outside apps/native, and neither for a web or api change", () => {
    for (const path of [
      "packages/shared/src/i18n/locales/en/native.json",
      "packages/shared/src/i18n/locales/fr/native.json",
      "scripts/native-i18n.ts",
      "scripts/native-hardcoded-strings.ts",
      "scripts/native-toolchain-check.ts",
      "apps/api/src/lib/native-contract.ts",
    ]) {
      expect(nat(path), path).toMatchObject({ nativeJvm: true, nativeIos: true })
    }
    for (const path of [
      "apps/web/src/ui/Button.tsx",
      "apps/api/src/modules/threads/service.ts",
      "packages/shared/src/i18n/locales/en/common.json",
      "docs/a.md",
      "package.json",
      "bun.lock",
    ]) {
      expect(nat(path), path).toMatchObject({ nativeJvm: false, nativeIos: false })
    }
  })

  it("runs both native jobs when a route registered in the native contract changes", () => {
    expect(nat("apps/api/src/modules/auth/native-contract.ts")).toMatchObject({
      nativeJvm: true,
      nativeIos: true,
    })
    expect(nativeContractSources()).toContain("apps/api/src/modules/auth/native-contract.ts")
    const sources = () => ["apps/api/src/modules/odd/routes.ts"]
    const t = nativeJobsFor([m("apps/api/src/modules/odd/routes.ts")], suitesFor, sources())
    expect(t).toMatchObject({ jvm: true, ios: true })
  })

  it.each([
    ".github/workflows/ci.yml",
    ".claude/test-map.ts",
    "scripts/ci-scope.ts",
    "some/unmapped/file.ts",
  ])(
    "runs both native jobs and the call engine package when %s changes (CI wiring, fail-safe)",
    (path) => {
      expect(nat("docs/a.md", path)).toMatchObject({
        nativeJvm: true,
        nativeIos: true,
        iosCalls: true,
      })
    },
  )
})

describe("ci-scope docsRelevant", () => {
  it.each([
    ["docs/agents/models.md", true],
    ["scripts/docs/gen-reference.ts", true],
    [".claude/docs-map.ts", true],
    // Generated reference pages read api sources, exempt modules included.
    ["apps/api/src/modules/admin/routes.ts", true],
    ["bundled-apps/shopify/app.manifest.json", true],
    ["apps/web/src/modules/agent/AgentPanel.tsx", true],
    // Exempt, or outside every docs input.
    ["apps/api/src/modules/admin/routes.test.ts", false],
    ["apps/web/src/ui/Button.tsx", false],
    ["packages/test-helpers/src/x.ts", false],
    ["scripts/lib/deploy-counters.ts", false],
    ["qa/notifications/run.ts", false],
  ])("%s → %p", (file, expected) => {
    expect(docsRelevant(file)).toBe(expected)
  })
})

describe("ci-scope projects", () => {
  it("lists every typechecked workspace package and scripts/", () => {
    const dirs = projects().map((p) => p.dir)
    expect(dirs).toContain("apps/api")
    expect(dirs).toContain("apps/web")
    expect(dirs).toContain("apps/desktop/sidecar")
    expect(dirs).toContain("packages/shared")
    expect(dirs.at(-1)).toBe("scripts")
  })

  it("lists the bundled apps apart: the workspace projects never reach them", () => {
    const apps = bundledApps().map((p) => p.dir)
    expect(apps).toContain("bundled-apps/invoicing")
    expect(apps).toContain("bundled-apps/shopify")
    const workspace = new Set(projects().map((p) => p.dir))
    expect(apps.filter((dir) => workspace.has(dir))).toEqual([])
  })
})

describe("ci-scope resolveBase", () => {
  it("keeps --all, --base and a pull request's base as before", () => {
    expect(resolveBase(["typecheck", "--all", "--local-changes"], {})).toEqual({ kind: "full" })
    expect(resolveBase(["typecheck", "--local-changes", "--base", "origin/x"], {})).toEqual({
      kind: "commits",
      base: "origin/x",
    })
    const pr = {
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_BASE_REF: "main",
    }
    expect(resolveBase(["typecheck", "--local-changes"], pr)).toEqual({
      kind: "commits",
      base: "origin/main",
    })
  })

  it("ignores --local-changes in CI outside a pull request, so a push to main checks everything", () => {
    const push = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "push" }
    expect(resolveBase(["typecheck", "--local-changes"], push)).toEqual({ kind: "full" })
  })

  it("scopes a local run to the working tree against origin/main", () => {
    expect(resolveBase(["typecheck", "--local-changes"], {})).toEqual({
      kind: "local",
      base: "origin/main",
    })
    expect(resolveBase(["typecheck"], {})).toEqual({ kind: "full" })
  })

  it("parses name-status lines", () => {
    expect(parseNameStatus("M\ta.ts\nD\tb.ts\n")).toEqual([
      { status: "M", path: "a.ts" },
      { status: "D", path: "b.ts" },
    ])
  })
})

describe("ci-scope localChangedFiles", () => {
  const dirs: string[] = []
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true })
  })
  /** A temp repo with one commit on `main` and a `topic` branch checked out. */
  function repo() {
    const dir = mkdtempSync(join(tmpdir(), "ci-scope-local-"))
    dirs.push(dir)
    const git = (...args: string[]) => {
      const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd: dir,
        encoding: "utf8",
      })
      if (r.status !== 0) throw new Error(r.stderr)
      return r.stdout.trim()
    }
    const write = (path: string, text: string) => {
      mkdirSync(join(dir, path, ".."), { recursive: true })
      writeFileSync(join(dir, path), text)
    }
    git("init", "-q", "-b", "main")
    write(".gitignore", "ignored/\n")
    for (const f of ["base.ts", "staged.ts", "unstaged.ts", "gone.ts", "upstream.ts"])
      write(f, "1\n")
    git("add", ".")
    git("commit", "-q", "-m", "base")
    git("switch", "-q", "-c", "topic")
    return { dir, git, write }
  }

  it("counts commits since the merge base, staged, unstaged and untracked files, not ignored ones", () => {
    const { dir, git, write } = repo()
    write("committed.ts", "1\n")
    git("add", "committed.ts")
    git("commit", "-q", "-m", "topic")
    // The base moves on after the branch: its change is not the branch's.
    git("switch", "-q", "main")
    write("upstream.ts", "2\n")
    git("commit", "-q", "-am", "upstream")
    git("switch", "-q", "topic")
    write("staged.ts", "2\n")
    git("add", "staged.ts")
    write("unstaged.ts", "2\n")
    unlinkSync(join(dir, "gone.ts"))
    write("src/new.ts", "1\n")
    write("ignored/build.js", "1\n")

    const { mergeBase, changed } = localChangedFiles("main", dir)
    expect(mergeBase).toBe(git("rev-parse", "HEAD~1"))
    expect(Object.fromEntries(changed.map((c) => [c.path, c.status]))).toEqual({
      "committed.ts": "A",
      "gone.ts": "D",
      "src/new.ts": "A",
      "staged.ts": "M",
      "unstaged.ts": "M",
    })
    const s = classify(changed, "main + working tree")
    expect(s.full).toBe(false)
    expect(s.typescriptAll).toBe(true)
  })

  it("finds nothing to check on a clean tree at the merge base", () => {
    const { dir } = repo()
    const { changed } = localChangedFiles("main", dir)
    expect(changed).toEqual([])
    const s = classify(changed, "main + working tree")
    expect(s.full || s.typescript || s.typescriptAll).toBe(false)
  })

  it("still runs everything when a package.json changed, and says so", () => {
    const { dir, write } = repo()
    write("src/a.ts", "1\n")
    write("package.json", "{}\n")
    const s = classify(localChangedFiles("main", dir).changed, "main + working tree")
    expect(s.full).toBe(true)
    expect(s.reason).toBe("package.json changed")
  })
})

describe("ci-scope checkerArgs", () => {
  it("passes LIAISON_TSGO_CHECKERS to tsgo only, and refuses anything but a count", () => {
    expect(checkerArgs("tsgo", {})).toEqual([])
    expect(checkerArgs("tsgo", { LIAISON_TSGO_CHECKERS: "2" })).toEqual(["--checkers", "2"])
    expect(checkerArgs("tsc", { LIAISON_TSGO_CHECKERS: "2" })).toEqual([])
    expect(() => checkerArgs("tsgo", { LIAISON_TSGO_CHECKERS: "0" })).toThrow("count from 1 to 99")
    expect(() => checkerArgs("tsgo", { LIAISON_TSGO_CHECKERS: "2; rm" })).toThrow(
      "count from 1 to 99",
    )
  })
})
