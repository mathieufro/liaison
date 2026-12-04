// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Renders the desktop app icons from the web favicon (apps/web/public/favicon.svg),
// so the shell carries the same mark and a change to the mark is one command away.
//
//   bun scripts/render-app-icons.ts
//
// Needs `rsvg-convert` (Homebrew: `brew install librsvg`) and the Tauri CLI
// already in apps/desktop's dependencies.
// scripts/render-app-icons.test.ts samples every PNG this writes.

import { spawnSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

const ROOT = path.resolve(import.meta.dir, "..")
const FAVICON = path.join(ROOT, "apps/web/public/favicon.svg")

export const BACKGROUND = "#1f2937"
export const MARK = "#f3f4f6"

const DESKTOP_ICONS = "apps/desktop/src-tauri/icons"

/** The desktop files the repo ships (tauri.conf.json lists five, the other two are kept in step). */
export const DESKTOP_FILES = [
  "32x32.png",
  "64x64.png",
  "128x128.png",
  "128x128@2x.png",
  "icon.png",
  "icon.icns",
  "icon.ico",
]

function findRsvg(): string {
  for (const candidate of [
    "/opt/homebrew/bin/rsvg-convert",
    "/usr/local/bin/rsvg-convert",
    "/usr/bin/rsvg-convert",
  ]) {
    if (existsSync(candidate)) return candidate
  }
  const which = spawnSync("which", ["rsvg-convert"], { encoding: "utf8" })
  if (which.status === 0 && which.stdout.trim()) return which.stdout.trim()
  throw new Error(
    "rsvg-convert not found. Install librsvg (macOS: brew install librsvg) and run again.",
  )
}

function run(cmd: string, args: string[], cwd = ROOT): void {
  const result = spawnSync(cmd, args, { cwd, stdio: "inherit" })
  if (result.status !== 0) throw new Error(`${cmd} ${args.join(" ")} exited with ${result.status}`)
}

function render(rsvg: string, svg: string, size: number, out: string, background?: string): void {
  const work = mkdtempSync(path.join(tmpdir(), "app-icon-"))
  try {
    const source = path.join(work, "source.svg")
    writeFileSync(source, svg)
    mkdirSync(path.dirname(out), { recursive: true })
    const args = ["-w", String(size), "-h", String(size)]
    if (background) args.push("--background-color", background)
    run(rsvg, [...args, source, "-o", out])
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

function main(): void {
  const rsvg = findRsvg()
  const favicon = readFileSync(FAVICON, "utf8")

  // Desktop: `tauri icon` from a 1024 render of the favicon, into a scratch
  // directory, then only the files the repo ships are copied over.
  const work = mkdtempSync(path.join(tmpdir(), "app-icon-desktop-"))
  try {
    const source = path.join(work, "source.png")
    render(rsvg, favicon, 1024, source)
    const out = path.join(work, "icons")
    run("bunx", ["tauri", "icon", source, "--output", out], path.join(ROOT, "apps/desktop"))
    for (const name of DESKTOP_FILES) {
      copyFileSync(path.join(out, name), path.join(ROOT, DESKTOP_ICONS, name))
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }

  console.log("Desktop app icons rendered from apps/web/public/favicon.svg")
}

if (import.meta.main) main()
