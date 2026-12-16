// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A renamed app's recorded contract fixtures moved with it and changed only where they name the
// app's id. For every fixture of the renamed app (and the other apps' fixtures that call it),
// the old recording at RENAME_DIFF_BASE with the rename rules applied (rename-diff.ts) must equal
// today's file byte for byte, so a recording cannot be edited under cover of the rename. A
// fixture with no old recording fails too. Off unless RENAME_DIFF_BASE names a git revision: it
// checks one rename's pull request, not every later change to the fixtures.
import { describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { applyRenameRules, type RenameRule, renameRules, ruleCounts } from "./rename-diff"

const FROM = "boxtal"
const TO = "shipping"
const FIXTURES = join(import.meta.dir, "fixtures")
const REPO = join(import.meta.dir, "../../../../../..")
/** Other apps' fixtures whose recordings call the renamed app. */
const CALLERS = ["invoicing/job__link-shipments.json"]

/** The files a renamed app's diff covers: its fixtures and the callers, with their old paths. */
function covered(): Array<{ head: string; base: string }> {
  const out: Array<{ head: string; base: string }> = []
  for (const name of readdirSync(join(FIXTURES, TO)).sort()) {
    if (!name.endsWith(".json")) continue
    out.push({ head: `${TO}/${name}`, base: `${FROM}/${name}` })
  }
  for (const c of CALLERS) out.push({ head: c, base: c })
  return out
}

/** One mismatch per file whose head bytes differ from its renamed base, or that has no base. */
export function renameDiff(
  files: ReadonlyArray<{ head: string; base: string }>,
  readHead: (path: string) => string,
  readBase: (path: string) => string | null,
  rules: readonly RenameRule[],
): string[] {
  const bad: string[] = []
  for (const f of files) {
    const old = readBase(f.base)
    if (old === null) {
      bad.push(`${f.head}: no recording at the base`)
      continue
    }
    if (applyRenameRules(old, rules) !== readHead(f.head))
      bad.push(`${f.head}: differs beyond the rename`)
  }
  return bad
}

describe("rename rules", () => {
  const rules = renameRules("acme", "parcel")
  const toy = [
    '{"recordedFrom":"record-acme.recorder.test.ts",',
    '"calls":[{"method":"hasScope","args":["acme:catalog:write"]},',
    '{"method":"connections_getSettings","args":["acme"]},',
    '{"method":"fetch","args":["https://api.acme.test/acme/v1"]},',
    '{"method":"executeTool","args":["acme:search","{\\"recordType\\":\\"acme:order\\",\\"targetApp\\":\\"acme\\",\\"acme_order_id\\":\\"1\\"}"],',
    '"reply":"{\\"message\\":\\"tool acme:search not registered\\"}"}]}',
  ].join("\n")

  it("rewrites the id forms and leaves the connection name, hosts, paths and columns", () => {
    const out = applyRenameRules(toy, rules)
    expect(out).toContain("record-parcel.recorder.test.ts")
    expect(out).toContain('"parcel:catalog:write"')
    expect(out).toContain('"parcel:search"')
    expect(out).toContain('\\"recordType\\":\\"parcel:order\\"')
    expect(out).toContain('\\"targetApp\\":\\"parcel\\"')
    expect(out).toContain("tool parcel:search")
    expect(out).toContain('"args":["acme"]')
    expect(out).toContain("https://api.acme.test/acme/v1")
    expect(out).toContain('\\"acme_order_id\\"')
    expect(ruleCounts(toy, rules)).toEqual([1, 1, 1, 2, 1])
  })

  it("a changed connection value beside the rename fails", () => {
    const head = applyRenameRules(toy, rules).replace('"args":["acme"]', '"args":["other"]')
    const bad = renameDiff(
      [{ head: "parcel/x.json", base: "acme/x.json" }],
      () => head,
      () => toy,
      rules,
    )
    expect(bad).toEqual(["parcel/x.json: differs beyond the rename"])
  })

  it("a forgotten rewrite fails, and so does a fixture with no old recording", () => {
    const head = applyRenameRules(toy, rules).replace('"parcel:search"', '"acme:search"')
    const bad = renameDiff(
      [
        { head: "parcel/x.json", base: "acme/x.json" },
        { head: "parcel/new.json", base: "acme/new.json" },
      ],
      () => head,
      (p) => (p === "acme/x.json" ? toy : null),
      rules,
    )
    expect(bad).toEqual([
      "parcel/x.json: differs beyond the rename",
      "parcel/new.json: no recording at the base",
    ])
  })
})

const BASE = process.env.RENAME_DIFF_BASE

describe.skipIf(!BASE)(`the ${FROM} -> ${TO} fixtures against ${BASE ?? "(no base)"}`, () => {
  it("each fixture is its old recording with only the rename applied", () => {
    const rel = relative(REPO, FIXTURES)
    const readBase = (p: string): string | null => {
      const r = spawnSync("git", ["show", `${BASE}:${rel}/${p}`], { cwd: REPO, encoding: "utf8" })
      return r.status === 0 ? r.stdout : null
    }
    const readHead = (p: string) => readFileSync(join(FIXTURES, p), "utf8")
    expect(existsSync(join(FIXTURES, FROM))).toBe(false)
    expect(renameDiff(covered(), readHead, readBase, renameRules(FROM, TO))).toEqual([])
  })
})
