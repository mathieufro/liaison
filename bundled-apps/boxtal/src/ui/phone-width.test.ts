// SPDX-License-Identifier: FSL-1.1-ALv2
//
// P8-F28: on a 390 px phone the worklist's Ship sat half past the edge: the 150 px staff note,
// the client column and a one-line actions cell did not fit. Below md the note and client are
// narrower and the actions wrap in a narrow column; from md up the row is as before.
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const grid = readFileSync(join(import.meta.dir, "PrepGrid.tsx"), "utf8")

describe("worklist row at phone width", () => {
  it("the staff note is 112 px below md, 150 px from md", () => {
    expect(grid).toContain("!w-[112px] min-w-[112px]")
    expect(grid).toContain("md:!w-[150px] md:min-w-[150px]")
    expect(grid).not.toContain('"mt-1 !w-[150px] min-w-[150px]')
  })

  it("the actions wrap in a narrow column below md, one line from md", () => {
    expect(grid).toContain(
      'class="flex max-w-[136px] flex-wrap items-start justify-end gap-0.5 md:max-w-none md:flex-nowrap"',
    )
    expect(grid).not.toContain('<div class="flex items-start justify-end gap-0.5">')
  })

  it("the client column is narrower below md", () => {
    expect(grid).toContain("flex max-w-[80px] flex-col md:max-w-[92px]")
  })
})

describe("ready-to-ship row at phone width", () => {
  const ready = readFileSync(join(import.meta.dir, "ReadyRows.tsx"), "utf8")
  it("both action lines wrap in a narrow column below md, stay one line from md", () => {
    const cls =
      'class="flex max-w-[136px] flex-wrap items-center justify-end gap-1 md:max-w-none md:flex-nowrap md:whitespace-nowrap"'
    expect(ready.split(cls).length - 1).toBe(2)
    expect(ready).not.toContain(
      'class="flex flex-nowrap items-center justify-end gap-1 whitespace-nowrap"',
    )
  })
  it("the recipient is narrower below md", () => {
    expect(ready).toContain("block max-w-[80px] truncate text-text md:max-w-[92px]")
  })
})
