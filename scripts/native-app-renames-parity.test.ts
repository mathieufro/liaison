// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native router's rename map (KMP core, `AppRenames.kt`) must name exactly
// the renames of the shared registry the API and the web read
// (`packages/shared/src/app-renames.ts`): a link to a renamed app's old id must
// open the same app on every client.
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { APP_RENAMES } from "../packages/shared/src/app-renames"

const KOTLIN = join(
  import.meta.dir,
  "../apps/native/core/src/commonMain/kotlin/sh/liaison/core/routing/AppRenames.kt",
)

/** The `"<from>" to "<to>"` pairs of `PAIRS = mapOf(...)`, comments ignored. */
export function kotlinRenamePairs(source: string): [string, string][] {
  const block = /val PAIRS: Map<String, String> = mapOf\(([\s\S]*?)\n\s*\)/.exec(source)
  if (!block) throw new Error("AppRenames.kt: PAIRS = mapOf(...) not found")
  const body = (block[1] ?? "")
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n")
  return [...body.matchAll(/"([^"]+)"\s+to\s+"([^"]+)"/g)].map((m) => [m[1] ?? "", m[2] ?? ""])
}

describe("native app-rename map", () => {
  it("names exactly the shared registry's renames", () => {
    const kotlin = kotlinRenamePairs(readFileSync(KOTLIN, "utf8"))
    const shared = APP_RENAMES.map((r): [string, string] => [r.from, r.to])
    expect(kotlin.sort()).toEqual(shared.sort())
  })

  it("reads pairs, and ignores commented ones", () => {
    const src = `object AppRenames {
    val PAIRS: Map<String, String> = mapOf(
        "rename-alpha" to "rename-beta",
        // "rename-gamma" to "rename-delta",
    )
}`
    expect(kotlinRenamePairs(src)).toEqual([["rename-alpha", "rename-beta"]])
  })
})
