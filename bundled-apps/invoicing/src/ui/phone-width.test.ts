// SPDX-License-Identifier: FSL-1.1-ALv2
//
// P8 phone sweep (~390 px): rows stack instead of squeezing their words into a sliver beside an
// action, and the received table scrolls inside its container instead of crushing its columns.
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const read = (f: string) => readFileSync(join(import.meta.dir, f), "utf8")

describe("invoicing views at phone width", () => {
  it("a readiness row stacks its blocker above its action below sm", () => {
    expect(read("readiness/Readiness.tsx")).toContain(
      'class="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3"',
    )
  })

  it("a deferred row stacks its subject above its reason below sm", () => {
    expect(read("DeferredList.tsx")).toContain(
      'class="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-2"',
    )
  })

  it("the received table keeps a readable width and scrolls in its container", () => {
    const src = read("received/ReceivedList.tsx")
    expect(src).toContain('<div class="min-h-0 flex-1 overflow-auto">')
    expect(src).toContain('class="w-full min-w-[640px] border-collapse"')
  })
})
