// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { suitesFor } from "../.claude/test-map"
import {
  bundledApps,
  classify,
  docsRelevant,
  integrationFor,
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
  // A merge group whose diff against its base holds `paths`.
  const mg = (...paths: string[]) => testScope("merge_group", paths.map(m), "0123456789ab")

  it("runs no test job on a pull request: the merge queue is the gate", () => {
    for (const paths of [["apps/api/src/modules/threads/service.ts"], ["package.json"], []]) {
      const t = testScope("pull_request", paths.map(m), "origin/main")
      expect(t).toMatchObject({
        unit: false,
        web: false,
        relations: false,
        nativeJvm: false,
        nativeIos: false,
      })
      expect(testOutputs(t)).toMatchObject({ unit: "false", web: "false", native_ios: "false" })
    }
  })

  it("runs the integration and security suites only when the test map attributes them", () => {
    const map = (f: string) =>
      f.startsWith("docs/")
        ? ["docs"]
        : f.startsWith("apps/web/")
          ? ["web-unit"]
          : f.startsWith("apps/api/src/tests/security/")
            ? ["security"]
            : f.startsWith("apps/api/")
              ? ["unit", "integration"]
              : null
    const at = (...paths: string[]) =>
      testScope("merge_group", paths.map(m), "0123456789ab", map, () => []).integration
    expect(at("docs/a.md", "apps/web/src/x.tsx")).toBe(false)
    expect(at("docs/a.md", "apps/api/src/lib/x.ts")).toBe(true)
    expect(at("apps/api/src/tests/security/route.test.ts")).toBe(true)
    // A path the map cannot attribute runs it (fail-safe).
    expect(at("somewhere/new.ts")).toBe(true)
    expect(
      testOutputs(testScope("merge_group", [m("docs/a.md")], "0123456789ab", map, () => [])),
    ).toMatchObject({
      integration: "false",
    })
    expect(testScope("pull_request", [m("apps/api/src/lib/x.ts")], "origin/main").integration).toBe(
      false,
    )
    expect(testScope("push", [], undefined).integration).toBe(false)
    expect(testScope("merge_group", [], undefined).integration).toBe(true)
    // The real map: the security suite's own files and a kernel library run it.
    expect(integrationFor([m("apps/api/src/tests/security/x.test.ts")])).toBe(true)
    expect(integrationFor([m("apps/web/src/modules/mail/MailView.tsx")])).toBe(false)
  })

  it("runs no test job on a push to main: the merge group tested that tree", () => {
    expect(testScope("push", [], undefined)).toMatchObject({ unit: false, web: false })
  })

  it("runs the api unit suite, the relation cells and the web unit suite in full on every merge group", () => {
    for (const t of [mg("docs/a.md"), mg("apps/native/ios/Liaison/ContentView.swift")]) {
      expect(t).toMatchObject({ unit: true, web: true, relations: true })
      expect(testOutputs(t)).toMatchObject({
        unit: "true",
        relations: "true",
        unit_of: "5",
        unit_parts: "[1,2,3,4,5]",
        web: "true",
        web_parts: "[1,2]",
      })
    }
  })

  it("runs everything, both native jobs included, on a merge group it cannot diff or a local run", () => {
    for (const t of [
      testScope("merge_group", [], undefined),
      testScope(undefined, [], undefined),
    ]) {
      expect(t).toMatchObject({
        unit: true,
        web: true,
        relations: true,
        nativeJvm: true,
        nativeIos: true,
        iosCalls: true,
      })
    }
  })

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
      mg("apps/native/android/src/main/kotlin/sh/liaison/mobile/MainActivity.kt"),
    ).toMatchObject({ nativeJvm: true, nativeIos: false, iosCalls: false })
    expect(mg("apps/native/android-calls/build.gradle.kts")).toMatchObject({
      nativeJvm: true,
      nativeIos: false,
    })
    expect(mg("apps/native/ios/Liaison/ContentView.swift")).toMatchObject({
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
      expect(mg(path), path).toMatchObject({ nativeJvm: true, nativeIos: true })
    }
  })

  it("runs the call engine package's tests only when the package changes", () => {
    expect(
      mg("apps/native/ios/Packages/LiaisonCalls/Sources/LiaisonCalls/Engine.swift"),
    ).toMatchObject({ nativeJvm: false, nativeIos: true, iosCalls: true })
    expect(testOutputs(mg("apps/native/ios/Packages/LiaisonCalls/Package.swift"))).toMatchObject({
      native_ios: "true",
      ios_calls: "true",
    })
    expect(mg("apps/native/ios/Liaison/ContentView.swift").iosCalls).toBe(false)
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
      expect(mg(path), path).toMatchObject({ nativeJvm: true, nativeIos: true })
    }
    for (const path of [
      "apps/web/src/ui/Button.tsx",
      "apps/api/src/modules/threads/service.ts",
      "packages/shared/src/i18n/locales/en/common.json",
      "docs/a.md",
      "package.json",
      "bun.lock",
    ]) {
      expect(mg(path), path).toMatchObject({ nativeJvm: false, nativeIos: false })
    }
    expect(testOutputs(mg("apps/web/src/ui/Button.tsx"))).toMatchObject({
      native_jvm: "false",
      native_ios: "false",
    })
  })

  it("runs both native jobs when a route registered in the native contract changes", () => {
    expect(mg("apps/api/src/modules/auth/native-contract.ts")).toMatchObject({
      nativeJvm: true,
      nativeIos: true,
    })
    expect(nativeContractSources()).toContain("apps/api/src/modules/auth/native-contract.ts")
    const sources = () => ["apps/api/src/modules/odd/routes.ts"]
    const t = testScope(
      "merge_group",
      [m("apps/api/src/modules/odd/routes.ts")],
      "0123456789ab",
      suitesFor,
      sources,
    )
    expect(t).toMatchObject({ unit: true, nativeJvm: true, nativeIos: true })
  })

  it.each([
    ".github/workflows/ci.yml",
    ".claude/test-map.ts",
    "scripts/ci-scope.ts",
    "some/unmapped/file.ts",
  ])(
    "runs both native jobs and the call engine package when %s changes (CI wiring, fail-safe)",
    (path) => {
      expect(mg("docs/a.md", path)).toMatchObject({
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
