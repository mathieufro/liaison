#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
// Runs xcodebuild with UI test selections checked first. xcodebuild ignores an
// `-only-testing:` that names no test (wrong class, a typo, a method in another class of the
// same file) and reports success with the test never run; this refuses such a selection.
//
//   bun apps/native/ios/scripts/ui-tests.ts <xcodebuild args...>
//
// Every `-only-testing:LiaisonUITests/<Class>[/<method>]` (and `-skip-testing:`) must name a
// class of LiaisonUITests/*.swift, and the method a `func test...` declared inside that class.
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"

const UI_TESTS = path.join(import.meta.dir, "..", "LiaisonUITests")
const TARGET = "LiaisonUITests"

/** Test methods per XCTestCase subclass, read from the sources (class body = up to the next top-level class). */
export function uiTestIndex(dir = UI_TESTS): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>()
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".swift"))) {
    const source = readFileSync(path.join(dir, file), "utf8")
    let current: Set<string> | null = null
    for (const line of source.split("\n")) {
      const cls = /^(?:final\s+)?class\s+(\w+)\s*:\s*XCTestCase\b/.exec(line)
      if (cls) {
        current = index.get(cls[1]) ?? new Set()
        index.set(cls[1], current)
        continue
      }
      if (/^(?:final\s+)?(?:class|struct|enum|extension)\s/.test(line)) current = null
      const fn = /^\s+func\s+(test\w*)\s*\(\s*\)/.exec(line)
      if (fn && current) current.add(fn[1])
    }
  }
  return index
}

/** The selections that name no UI test, with why. */
export function unknownSelections(args: string[], index = uiTestIndex()): string[] {
  const bad: string[] = []
  for (const arg of args) {
    const m = /^-(?:only|skip)-testing:(.+)$/.exec(arg)
    if (!m) continue
    const [target, cls, method] = m[1].split("/")
    if (target !== TARGET) continue
    if (!cls) continue
    const methods = index.get(cls)
    if (!methods) bad.push(`${arg}: no XCTestCase class ${cls} in ${TARGET}`)
    else if (method && !methods.has(method)) {
      const owner = [...index].find(([, ms]) => ms.has(method))?.[0]
      bad.push(`${arg}: ${cls} has no ${method}${owner ? ` (it is in ${owner})` : ""}`)
    }
  }
  return bad
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const bad = unknownSelections(args)
  if (bad.length) {
    for (const b of bad) console.error(`ui-tests: ${b}`)
    process.exit(2)
  }
  const run = Bun.spawnSync(["xcodebuild", ...args], { stdio: ["inherit", "inherit", "inherit"] })
  process.exit(run.exitCode ?? 1)
}
