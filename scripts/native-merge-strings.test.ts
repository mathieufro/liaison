// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterEach, describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const SCRIPT = join(import.meta.dir, "native-merge-strings.py")
const EN = "packages/shared/src/i18n/locales/en/native.json"
const KEYS = "apps/native/strings/keys.json"

function git(cwd: string, ...args: string[]) {
  return spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd,
    encoding: "utf8",
  })
}

function write(root: string, rel: string, value: unknown) {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), `${JSON.stringify(value, null, 2)}\n`)
}

describe("native-merge-strings.py", () => {
  let root = ""
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
    root = ""
  })

  /** A repo where `ours` and `theirs` each changed the sources from a shared base. */
  function conflicted(
    base: Record<string, unknown>,
    ours: Record<string, unknown>,
    theirs: Record<string, unknown>,
  ) {
    root = mkdtempSync(join(tmpdir(), "native-merge-"))
    git(root, "init", "-q", "-b", "main")
    write(root, EN, base)
    write(root, KEYS, { keys: Object.keys(base).map((k) => `native.${k}`) })
    git(root, "add", "-A")
    git(root, "commit", "-qm", "base")
    git(root, "checkout", "-qb", "theirs")
    write(root, EN, theirs)
    write(root, KEYS, {
      keys: Object.keys(theirs)
        .map((k) => `native.${k}`)
        .sort(),
    })
    git(root, "commit", "-qam", "theirs")
    git(root, "checkout", "-q", "main")
    write(root, EN, ours)
    write(root, KEYS, {
      keys: Object.keys(ours)
        .map((k) => `native.${k}`)
        .sort(),
    })
    git(root, "commit", "-qam", "ours")
    expect(git(root, "merge", "-q", "theirs").status).not.toBe(0)
    return spawnSync("python3", [SCRIPT], { cwd: root, encoding: "utf8" })
  }

  it("keeps both sides' added keys and drops one side's deletion", () => {
    const run = conflicted(
      { a: "A", gone: "G", z: "Z" },
      { a: "A", b: "B", gone: "G", z: "Z" },
      { a: "A", c: "C", z: "Z" },
    )
    expect(run.status).toBe(0)
    expect(JSON.parse(readFileSync(join(root, EN), "utf8"))).toEqual({
      a: "A",
      b: "B",
      z: "Z",
      c: "C",
    })
    expect(JSON.parse(readFileSync(join(root, KEYS), "utf8")).keys).toEqual([
      "native.a",
      "native.b",
      "native.c",
      "native.z",
    ])
  })

  it("stops on two different values for one key", () => {
    const run = conflicted({ a: "A" }, { a: "Ours" }, { a: "Theirs" })
    expect(run.status).not.toBe(0)
    expect(run.stderr).toContain("value conflict at .a")
  })
})
