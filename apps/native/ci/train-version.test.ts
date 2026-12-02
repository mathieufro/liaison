// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The release train's stamp (train-version.ts): every build names its server
// tag, and build numbers only grow.
import { describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  androidVersionName,
  buildNumber,
  githubOutput,
  iosMarketingVersion,
  MAX_VERSION_CODE,
  stamp,
  tagKind,
} from "./train-version"

function tree(ios: string[], android: string, desktop: string): string {
  const root = mkdtempSync(path.join(tmpdir(), "liaison-train-"))
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    writeFileSync(path.join(root, rel), text)
  }
  write(
    "apps/native/ios/Liaison.xcodeproj/project.pbxproj",
    ios.map((v) => `\t\t\t\tMARKETING_VERSION = ${v};\n`).join(""),
  )
  write("apps/native/android/build.gradle.kts", `        versionName = "${android}"\n`)
  write("apps/desktop/src-tauri/tauri.conf.json", JSON.stringify({ version: desktop }))
  return root
}

describe("train tags", () => {
  it("accepts a nightly or a release tag and nothing else", () => {
    expect(tagKind("nightly-20261202")).toBe("nightly")
    expect(tagKind("v2.0.0")).toBe("release")
    for (const bad of ["nightly-2026120", "nightly-20261202x", "v2.0", "2.0.0", "desktop-v0.1.44", "", " v2.0.0"]) {
      expect(() => tagKind(bad), bad).toThrow()
    }
  })
})

describe("build numbers", () => {
  it("is the nightly's date then the attempt", () => {
    expect(buildNumber("nightly-20261202", 1, "20261209")).toBe(2026120201)
    expect(buildNumber("nightly-20261202", 2, "20261209")).toBe(2026120202)
  })

  it("puts a release above every nightly of its build day", () => {
    expect(buildNumber("v2.0.0", 1, "20261202")).toBe(2026120251)
    expect(buildNumber("v2.0.0", 1, "20261202")).toBeGreaterThan(buildNumber("nightly-20261202", 49, "x"))
    // And the next day's nightly is above the release.
    expect(buildNumber("nightly-20261203", 1, "x")).toBeGreaterThan(buildNumber("v2.0.0", 49, "20261202"))
  })

  it("grows with every later nightly, across months and years", () => {
    const tags = ["nightly-20261130", "nightly-20261201", "nightly-20261231", "nightly-20270101"]
    const numbers = tags.map((tag) => buildNumber(tag, 1, "x"))
    expect([...numbers].sort((a, b) => a - b)).toEqual(numbers)
  })

  it("refuses an attempt outside 1-49, a date that is no day, and the Android ceiling", () => {
    expect(() => buildNumber("nightly-20261202", 0, "x")).toThrow()
    expect(() => buildNumber("nightly-20261202", 50, "x")).toThrow()
    expect(() => buildNumber("nightly-20261302", 1, "x")).toThrow()
    expect(() => buildNumber("nightly-20260230", 1, "x")).toThrow()
    expect(() => buildNumber("v2.0.0", 1, "2026-12-02")).toThrow()
    expect(buildNumber("nightly-20991231", 49, "x")).toBeLessThanOrEqual(MAX_VERSION_CODE)
    expect(() => buildNumber("nightly-21010101", 1, "x")).toThrow(/ceiling/)
  })
})

describe("the stamp read from the tree", () => {
  it("reads one marketing version for both apps and the desktop nightly version", () => {
    const root = tree(["2.0.0", "2.0.0"], "2.0.0", "0.1.44")
    const s = stamp("nightly-20261202", { attempt: 1, today: "20261202", root })
    expect(s).toEqual({
      tag: "nightly-20261202",
      kind: "nightly",
      buildNumber: 2026120201,
      marketingVersion: "2.0.0",
      desktopVersion: "0.1.44-nightly.20261202",
    })
    // A release tag stamps no desktop nightly.
    expect(stamp("v2.0.0", { attempt: 1, today: "20261202", root }).desktopVersion).toBe("")
    expect(githubOutput(s)).toBe(
      "tag=nightly-20261202\nkind=nightly\nbuild_number=2026120201\nmarketing_version=2.0.0\ndesktop_version=0.1.44-nightly.20261202\n",
    )
  })

  it("refuses targets or apps that disagree", () => {
    expect(() => iosMarketingVersion("MARKETING_VERSION = 2.0.0;\nMARKETING_VERSION = 2.0.1;")).toThrow()
    expect(() => iosMarketingVersion("")).toThrow()
    expect(() => androidVersionName("versionCode = 1")).toThrow()
    const root = tree(["2.0.0"], "2.0.1", "0.1.44")
    expect(() => stamp("nightly-20261202", { attempt: 1, today: "20261202", root })).toThrow(/one marketing version/)
  })

  it("reads the real tree", () => {
    const s = stamp("nightly-20261202", { attempt: 1, today: "20261202" })
    expect(s.marketingVersion).toMatch(/^\d+\.\d+\.\d+$/)
    expect(s.desktopVersion).toMatch(/^\d+\.\d+\.\d+-nightly\.20261202$/)
  })
})
