// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A bundled app builds only from its committed bun.lock
// (scripts/install-bundled-app-deps.sh, called by scripts/build-bundled-app.sh and
// CI). Two image builds of one commit once inlined different solid-js code under
// one app version because the app installed with a plain `bun install` and no
// lock, and the server then refused the new files for that version on every boot.
// No network: the temp apps depend only on local `file:` packages.
import { afterEach, describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const SCRIPT = join(ROOT, "scripts", "install-bundled-app-deps.sh")

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

/** A temp app depending on local packages `deps`; returns the app dir. */
function app(deps: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "bundled-install-"))
  dirs.push(root)
  for (const name of ["one", "two"]) {
    write(join(root, name, "package.json"), JSON.stringify({ name, version: "1.0.0" }))
    write(join(root, name, "index.js"), "export const x = 1\n")
  }
  setDeps(join(root, "app"), deps)
  return join(root, "app")
}

function setDeps(appDir: string, deps: string[]): void {
  const dependencies = Object.fromEntries(deps.map((d) => [d, `file:../${d}`]))
  write(join(appDir, "package.json"), JSON.stringify({ name: "app", private: true, dependencies }))
}

function run(cmd: string, args: string[], cwd: string) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" })
  return { status: r.status, out: `${r.stdout}${r.stderr}` }
}

describe("install-bundled-app-deps.sh", () => {
  it("refuses an app without a bun.lock, and installs nothing", () => {
    const dir = app(["one"])
    const r = run("bash", [SCRIPT, dir], ROOT)
    expect(r.status).toBe(1)
    expect(r.out).toContain("has no bun.lock")
    expect(r.out).toContain("commit its bun.lock")
    expect(existsSync(join(dir, "node_modules"))).toBe(false)
  })

  it("refuses a lock that no longer matches package.json", () => {
    const dir = app(["one"])
    expect(run("bun", ["install"], dir).status).toBe(0)
    setDeps(dir, ["one", "two"])
    const r = run("bash", [SCRIPT, dir], ROOT)
    expect(r.status).toBe(1)
    expect(r.out).toContain("does not match the app's package.json")
  })

  it("installs from a matching lock", () => {
    const dir = app(["one"])
    expect(run("bun", ["install"], dir).status).toBe(0)
    rmSync(join(dir, "node_modules"), { recursive: true, force: true })
    const r = run("bash", [SCRIPT, dir], ROOT)
    expect(r.status).toBe(0)
    expect(existsSync(join(dir, "node_modules", "one", "index.js"))).toBe(true)
  })

  it("every bundled app commits its bun.lock", () => {
    const apps = readdirSync(join(ROOT, "bundled-apps")).filter((d) =>
      existsSync(join(ROOT, "bundled-apps", d, "package.json")),
    )
    expect(apps.length).toBeGreaterThan(0)
    const tracked = run("git", ["ls-files", "bundled-apps/*/bun.lock"], ROOT)
      .out.split("\n")
      .filter(Boolean)
    expect(apps.filter((a) => !tracked.includes(`bundled-apps/${a}/bun.lock`))).toEqual([])
  })
})
