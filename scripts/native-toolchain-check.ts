#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * The native apps' toolchain pins (apps/native/gradle/libs.versions.toml and the
 * Gradle wrapper) stay inside what the pinned SKIE supports and what JetBrains
 * tests the pinned Kotlin line with. A Kotlin bump waits for SKIE: SKIE hooks the
 * Kotlin/Native compiler, so a Kotlin it does not list breaks the iOS framework.
 *
 * The tables below are copied from their sources, and a SKIE bump fails this
 * check until SKIE_KOTLIN_SUPPORT is refreshed from the new release:
 * - SKIE: touchlab/SKIE common-gradle/gradle.properties, `versionSupport.kotlin`
 *   ("2.3.20(2.3.21)" lists both 2.3.20 and 2.3.21).
 * - Kotlin lines: kotlinlang.org/docs/multiplatform/multiplatform-compatibility-guide.html
 *   (Xcode the line needs, AGP range it is tested with).
 * - AGP: developer.android.com/build/releases/gradle-plugin (minimum Gradle).
 *
 * Usage: bun scripts/native-toolchain-check.ts   (exit 1 on drift)
 */
import { readFileSync } from "node:fs"
import path from "node:path"

export const NATIVE_DIR = "apps/native"

/** The SKIE release the support list below belongs to. */
export const SKIE_VERSION = "0.10.16"

/** SKIE 0.10.16 `versionSupport.kotlin`, expanded. */
export const SKIE_KOTLIN_SUPPORT = [
  "2.0.0",
  "2.0.10",
  "2.0.20",
  "2.0.21",
  "2.1.0",
  "2.1.10",
  "2.1.20",
  "2.1.21",
  "2.2.0",
  "2.2.10",
  "2.2.20",
  "2.2.21",
  "2.3.0",
  "2.3.10",
  "2.3.20",
  "2.3.21",
  "2.4.0",
  "2.4.10",
  "2.4.20",
  "2.4.21",
]

interface KotlinLine {
  kotlin: string[]
  /** The oldest Xcode the line builds Apple targets with. */
  xcodeMin: string
  agpMin: string
  agpMax: string
}

/** The Kotlin lines the native build may sit on. */
export const KOTLIN_LINES: KotlinLine[] = [
  { kotlin: ["2.3.20", "2.3.21"], xcodeMin: "26.0", agpMin: "8.2.2", agpMax: "9.0.0" },
  {
    kotlin: ["2.4.0", "2.4.10", "2.4.20", "2.4.21"],
    xcodeMin: "26.4",
    agpMin: "8.5.2",
    agpMax: "9.3.1",
  },
]

/** AGP major.minor -> the oldest Gradle it runs on. */
export const AGP_MIN_GRADLE: Record<string, string> = {
  "9.0": "9.1.0",
  "9.1": "9.1.0",
  "9.2": "9.1.0",
  "9.3": "9.1.0",
}

/**
 * The Xcode the iOS project is built and tested with (the Mac that ships it).
 * Changing Xcode is a deliberate bump of this line and of the catalog's
 * `xcode` entry together.
 */
export const XCODE_PIN = "26.3"

export interface ToolchainFiles {
  /** gradle/libs.versions.toml */
  catalog: string
  /** gradle/wrapper/gradle-wrapper.properties */
  wrapper: string
}

export function readToolchainFiles(nativeDir: string): ToolchainFiles {
  return {
    catalog: readFileSync(path.join(nativeDir, "gradle/libs.versions.toml"), "utf8"),
    wrapper: readFileSync(path.join(nativeDir, "gradle/wrapper/gradle-wrapper.properties"), "utf8"),
  }
}

/** Compares dotted numeric versions: negative when a < b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number)
  const pb = b.split(".").map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

function catalogVersion(catalog: string, name: string): string | null {
  const versions = catalog.split(/^\[versions\]\s*$/m)[1]?.split(/^\[/m)[0] ?? ""
  const match = versions.match(new RegExp(`^${name}\\s*=\\s*"([^"]+)"`, "m"))
  return match?.[1] ?? null
}

/** Every drift between the pins, as one message each; empty when they agree. */
export function checkToolchain(files: ToolchainFiles): string[] {
  const errors: string[] = []
  const pin = (name: string) => {
    const v = catalogVersion(files.catalog, name)
    if (!v) errors.push(`libs.versions.toml has no [versions] ${name} entry`)
    return v
  }
  const kotlin = pin("kotlin")
  const skie = pin("skie")
  const agp = pin("agp")
  const xcode = pin("xcode")
  const gradle = files.wrapper.match(/gradle-([\d.]+)-(?:bin|all)\.zip/)?.[1] ?? null
  if (!gradle) errors.push("gradle-wrapper.properties names no Gradle distribution")

  if (skie && skie !== SKIE_VERSION) {
    errors.push(
      `SKIE ${skie} is pinned but this check lists SKIE ${SKIE_VERSION}'s Kotlin support: refresh SKIE_VERSION and SKIE_KOTLIN_SUPPORT from SKIE ${skie}'s common-gradle/gradle.properties`,
    )
  }
  if (kotlin && !SKIE_KOTLIN_SUPPORT.includes(kotlin)) {
    errors.push(
      `Kotlin ${kotlin} is not in SKIE ${SKIE_VERSION}'s supported list (${SKIE_KOTLIN_SUPPORT.join(", ")}): a Kotlin bump waits for SKIE`,
    )
  }
  const line = kotlin ? KOTLIN_LINES.find((l) => l.kotlin.includes(kotlin)) : undefined
  if (kotlin && !line) {
    errors.push(`Kotlin ${kotlin} is on no known Kotlin line (add its Xcode and AGP range)`)
  }
  if (xcode && xcode !== XCODE_PIN) {
    errors.push(`the catalog pins Xcode ${xcode} but the build Mac's Xcode pin is ${XCODE_PIN}`)
  }
  if (line && xcode && compareVersions(xcode, line.xcodeMin) < 0) {
    errors.push(
      `Kotlin ${kotlin} needs Xcode ${line.xcodeMin} or newer; the pinned Xcode is ${xcode}`,
    )
  }
  if (line && agp) {
    if (compareVersions(agp, line.agpMin) < 0 || compareVersions(agp, line.agpMax) > 0) {
      errors.push(
        `AGP ${agp} is outside Kotlin ${kotlin}'s tested AGP range ${line.agpMin} to ${line.agpMax}`,
      )
    }
  }
  if (agp && gradle) {
    const minGradle = AGP_MIN_GRADLE[agp.split(".").slice(0, 2).join(".")]
    if (!minGradle) errors.push(`AGP ${agp} has no known minimum Gradle (add it to AGP_MIN_GRADLE)`)
    else if (compareVersions(gradle, minGradle) < 0) {
      errors.push(
        `AGP ${agp} needs Gradle ${minGradle} or newer; the wrapper runs Gradle ${gradle}`,
      )
    }
  }
  return errors
}

if (import.meta.main) {
  const root = path.resolve(import.meta.dir, "..")
  const files = readToolchainFiles(path.join(root, NATIVE_DIR))
  const errors = checkToolchain(files)
  if (errors.length > 0) {
    for (const e of errors) console.error(`native toolchain: ${e}`)
    process.exit(1)
  }
  const v = (name: string) => catalogVersion(files.catalog, name)
  console.log(
    `native toolchain ok: kotlin ${v("kotlin")}, skie ${v("skie")}, agp ${v("agp")}, xcode ${v("xcode")}`,
  )
}
