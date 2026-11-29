// SPDX-License-Identifier: FSL-1.1-ALv2
// The native toolchain pins (apps/native/gradle/libs.versions.toml) stay inside
// what the pinned SKIE supports and what the pinned Kotlin line is tested with.

import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { checkToolchain, NATIVE_DIR, readToolchainFiles } from "./native-toolchain-check"

const ROOT = path.resolve(import.meta.dir, "..")
const files = readToolchainFiles(path.join(ROOT, NATIVE_DIR))

/** The repo's catalog with one `name = "x"` version line replaced. */
function withVersion(name: string, value: string) {
  const line = new RegExp(`^${name}\\s*=\\s*"[^"]*"`, "m")
  expect(files.catalog).toMatch(line)
  return { ...files, catalog: files.catalog.replace(line, `${name} = "${value}"`) }
}

describe("native toolchain check", () => {
  it("passes on the pins the repo carries", () => {
    expect(checkToolchain(files)).toEqual([])
  })

  it("fails a Kotlin the pinned Xcode cannot build (2.4.0 needs Xcode 26.4)", () => {
    const errors = checkToolchain(withVersion("kotlin", "2.4.0"))
    expect(errors.join("\n")).toContain("Xcode")
  })

  it("fails a Kotlin the pinned SKIE does not support", () => {
    const errors = checkToolchain(withVersion("kotlin", "2.5.0"))
    expect(errors.join("\n")).toContain("SKIE")
  })

  it("fails a SKIE bump until the script's support list is refreshed for it", () => {
    const errors = checkToolchain(withVersion("skie", "0.10.17"))
    expect(errors.join("\n")).toContain("0.10.17")
  })

  it("fails an AGP outside the pinned Kotlin line's tested range", () => {
    const errors = checkToolchain(withVersion("agp", "9.1.0"))
    expect(errors.join("\n")).toContain("AGP")
  })

  it("fails a Gradle wrapper older than the pinned AGP needs", () => {
    const wrapper = files.wrapper.replace(/gradle-[\d.]+-bin\.zip/, "gradle-8.14-bin.zip")
    const errors = checkToolchain({ ...files, wrapper })
    expect(errors.join("\n")).toContain("Gradle")
  })

  it("fails an iOS project built against an Xcode other than the pinned one", () => {
    const errors = checkToolchain(withVersion("xcode", "26.4"))
    expect(errors.join("\n")).toContain("Xcode")
  })

  it("exits 0 on the repo and names the checked pins", () => {
    const proc = Bun.spawnSync(["bun", path.join(ROOT, "scripts/native-toolchain-check.ts")], {
      cwd: ROOT,
    })
    expect(proc.exitCode).toBe(0)
    expect(proc.stdout.toString()).toContain("kotlin")
  })

  it("reads the catalog the Gradle build reads", () => {
    const catalog = readFileSync(path.join(ROOT, NATIVE_DIR, "gradle/libs.versions.toml"), "utf8")
    expect(files.catalog).toBe(catalog)
  })
})
