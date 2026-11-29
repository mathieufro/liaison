// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { suitesFor } from "../.claude/test-map"
import {
  bundledApps,
  classify,
  docsRelevant,
  nativeContractSources,
  projects,
  testOutputs,
  testScope,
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

describe("ci-scope testScope", () => {
  const pr = (...paths: string[]) => testScope("pull_request", paths.map(m), "origin/main")

  it("runs every test job on a merge group: it is the full gate", () => {
    const t = testScope("merge_group", [], undefined)
    expect(t).toMatchObject({ unit: true, web: true, gate: true })
    expect(testOutputs(t)).toMatchObject({
      unit: "true",
      unit_of: "3",
      unit_parts: "[1,2,3]",
      web: "shards",
      web_parts: "[1,2]",
    })
  })

  it("runs a pull request's suites in as few jobs as possible", () => {
    const t = pr("packages/shared/src/csv.ts")
    expect(t.gate).toBe(false)
    expect(testOutputs(t)).toMatchObject({ unit_of: "2", unit_parts: "[1,2]", web: "inline" })
    expect(testOutputs(pr("docs/a.md"))).toMatchObject({ unit: "false", web: "none" })
  })

  it("runs no test job on a push to main: the merge group tested that tree", () => {
    expect(testScope("push", [], undefined)).toMatchObject({ unit: false, web: false })
  })

  it("runs only the jobs the test map attributes to the change", () => {
    expect(pr("apps/web/src/ui/Button.tsx")).toMatchObject({ unit: false, web: true })
    expect(pr("apps/api/src/modules/threads/service.ts")).toMatchObject({ unit: true, web: false })
    expect(pr("apps/api/src/tests/e2e/a.scenario.test.ts")).toMatchObject({
      unit: false,
      web: false,
    })
    expect(pr("packages/shared/src/csv.ts")).toMatchObject({ unit: true, web: true })
  })

  it("runs the relation cells for a path a relation link names, and on a merge group", () => {
    const t = pr("apps/api/src/tests/relations/classes.ts")
    expect(t).toMatchObject({ unit: false, web: false, relations: true })
    expect(testOutputs(t)).toMatchObject({ unit: "false", relations: "true", unit_parts: "[1]" })
    expect(pr("apps/api/src/apps/tickets/merge.ts")).toMatchObject({ unit: true, relations: true })
    expect(pr("apps/web/src/ui/Button.tsx")).toMatchObject({ relations: false })
    expect(testScope("merge_group", [], undefined)).toMatchObject({ relations: true })
    expect(testScope("push", [], undefined)).toMatchObject({ relations: false })
  })

  it("attributes a change under apps/native to the native suites only, never the api or web jobs", () => {
    const paths = [
      "apps/native/core/src/commonMain/kotlin/sh/liaison/core/CoreInfo.kt",
      "apps/native/android/src/main/kotlin/sh/liaison/mobile/MainActivity.kt",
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
    expect(pr(...paths)).toMatchObject({ unit: false, web: false, relations: false, native: true })
    expect(testOutputs(pr(...paths))).toMatchObject({ unit: "false", web: "none", native: "true" })
    expect(suitesFor("scripts/native-toolchain-check.ts")).toEqual(["guards"])
  })

  it("runs the native jobs for a native input outside apps/native, and never for a web or api change", () => {
    for (const path of [
      "apps/native/ios/Liaison/ContentView.swift",
      "apps/native/contract/routes.json",
      "apps/native/parity/surfaces.json",
      "apps/native/strings/keys.json",
      "packages/shared/src/i18n/locales/en/native.json",
      "packages/shared/src/i18n/locales/fr/native.json",
      "scripts/native-i18n.ts",
      "scripts/native-hardcoded-strings.ts",
      "scripts/native-toolchain-check.ts",
      "apps/api/src/lib/native-contract.ts",
    ]) {
      const t = pr(path)
      expect(t.native, path).toBe(true)
      expect(t.web, path).toBe(false)
    }
    expect(pr("packages/shared/src/i18n/locales/en/native.json")).toMatchObject({ unit: false })
    expect(pr("apps/web/src/ui/Button.tsx")).toMatchObject({ web: true, native: false })
    expect(pr("apps/api/src/modules/threads/service.ts")).toMatchObject({
      unit: true,
      native: false,
    })
    expect(pr("packages/shared/src/i18n/locales/en/common.json").native).toBe(false)
    expect(testOutputs(pr("apps/web/src/ui/Button.tsx"))).toMatchObject({ native: "false" })
  })

  it("runs the native jobs when a route registered in the native contract changes", () => {
    // Every route source routes.json names, whatever the file is called.
    expect(pr("apps/api/src/modules/auth/native-contract.ts")).toMatchObject({ native: true })
    expect(nativeContractSources()).toContain("apps/api/src/modules/auth/native-contract.ts")
    const sources = () => ["apps/api/src/modules/odd/routes.ts"]
    const t = testScope(
      "pull_request",
      [m("apps/api/src/modules/odd/routes.ts")],
      "origin/main",
      suitesFor,
      sources,
    )
    expect(t).toMatchObject({ unit: true, native: true })
  })

  it("runs the native jobs on every merge group and never on a push to main", () => {
    expect(testScope("merge_group", [], undefined)).toMatchObject({ native: true })
    expect(testOutputs(testScope("merge_group", [], undefined))).toMatchObject({ native: "true" })
    expect(testScope("push", [], undefined)).toMatchObject({ native: false })
  })

  it.each([
    ".github/workflows/ci.yml",
    ".claude/test-map.ts",
    "scripts/ci-scope.ts",
    "some/unmapped/file.ts",
  ])("runs the native jobs when %s changes (CI wiring, fail-safe)", (path) => {
    expect(pr("docs/a.md", path)).toMatchObject({ native: true })
  })

  it.each(["package.json", "bun.lock", "apps/web/tsconfig.json", "biome.json"])(
    "a %s change runs the bun suites in full but not the native jobs, which read none of it",
    (path) => {
      expect(pr(path)).toMatchObject({ unit: true, web: true, native: false })
      expect(pr(path, "apps/native/android/build.gradle.kts")).toMatchObject({ native: true })
    },
  )

  it("runs nothing for a docs-only change", () => {
    expect(pr("docs/agents/models.md", "README.md")).toMatchObject({ unit: false, web: false })
  })

  it.each([
    "some/unmapped/file.ts",
    "package.json",
    "bun.lock",
    "apps/web/tsconfig.json",
    ".github/workflows/ci.yml",
    ".claude/test-map.ts",
  ])("runs everything when %s changes (fail-safe)", (path) => {
    const t = pr("docs/a.md", path)
    expect(t).toMatchObject({ unit: true, web: true })
    expect(t.reason).toContain(path)
  })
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
