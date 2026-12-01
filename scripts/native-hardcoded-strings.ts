#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * No user-visible string literal in the native apps' Swift and Kotlin code.
 *
 * Android lint's HardcodedText covers XML layouts only, and SwiftUI turns any
 * `Text("…")` literal into a lookup that silently falls back to English. Copy
 * belongs in packages/shared/src/i18n (namespace `native`), listed in
 * apps/native/strings/keys.json and generated into the platform catalogs at
 * build time (apps/native/build-logic, NativeStrings.kt).
 *
 * Flagged: a string literal with a letter in it as the text argument of a
 * SwiftUI or Compose copy site (Text, Button, Label, Toggle, TextField,
 * navigationTitle, accessibilityLabel, contentDescription = …, Text(text = …),
 * Text(verbatim: …), …). Accepted: a Swift literal that is exactly a key of
 * keys.json (a catalog lookup), `stringResource(R.string.…)`, generated symbols,
 * literals without letters outside their interpolations (`"\(day.day)"`, `"${n}"`), comments, and a line ending in
 * `// native-i18n-ignore: <reason>`. Test sources are not scanned.
 * Allowlist: apps/native/strings/hardcoded-allowlist.json
 *   { "entries": [{ "file": "<repo path>", "literal": "<text>", "reason": "…" }] }
 *
 * Run: bun run scripts/native-hardcoded-strings.ts
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

const SWIFT_SITES = [
  "Text",
  "Button",
  "Label",
  "Toggle",
  "TextField",
  "SecureField",
  "Section",
  "NavigationLink",
  "Link",
  "Picker",
  "Menu",
  "LabeledContent",
  "ContentUnavailableView",
  "navigationTitle",
  "alert",
  "confirmationDialog",
  "help",
  "accessibilityLabel",
  "accessibilityHint",
  "accessibilityValue",
]
const KOTLIN_SITES = ["Text", "Button", "TextButton", "OutlinedButton", "Tab", "Snackbar"]

const STRING = `"((?:[^"\\\\\\n]|\\\\.)*)"`
const SWIFT_RE = new RegExp(
  `(?:\\b|\\.)(?:${SWIFT_SITES.join("|")})\\s*\\(\\s*(?:verbatim:\\s*)?${STRING}`,
  "g",
)
const KOTLIN_RE = new RegExp(
  `(?:\\b(?:${KOTLIN_SITES.join("|")})\\s*\\(\\s*(?:text\\s*=\\s*)?|\\b(?:contentDescription|title|label|placeholder)\\s*=\\s*)${STRING}`,
  "g",
)

export interface Finding {
  file: string
  line: number
  literal: string
}

/**
 * The source with every line comment and block comment outside a string
 * literal blanked to spaces (newlines kept), so match offsets still map to lines.
 */
function blankComments(source: string): string {
  const out = source.split("")
  let inStr = false
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (inStr) {
      if (c === "\\") i++
      else if (c === '"' || c === "\n") inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") out[i++] = " "
    } else if (c === "/" && source[i + 1] === "*") {
      const close = source.indexOf("*/", i + 2)
      const stop = close === -1 ? source.length : close + 2
      for (; i < stop; i++) if (source[i] !== "\n") out[i] = " "
      i--
    }
  }
  return out.join("")
}

/**
 * The hard-coded copy literals in one Swift or Kotlin source. The pattern runs
 * over the whole text, so a call split over lines (`Text(\n  text = "Hi",`,
 * `Button(\n  "Save"`) is caught; a finding's line is its literal's line.
 */
export function scanSource(file: string, source: string, keys: ReadonlySet<string>): Finding[] {
  const swift = file.endsWith(".swift")
  const re = swift ? SWIFT_RE : KOTLIN_RE
  const lines = source.split("\n")
  const out: Finding[] = []
  for (const m of blankComments(source).matchAll(re)) {
    const literal = m[1] as string
    // Interpolated code (`\(day.day)`, `${count}`) is not copy: only the literal's own text counts.
    const text = swift
      ? literal.replace(/\\\([^)]*\)/g, "")
      : literal.replace(/\$\{[^}]*\}|\$[A-Za-z_]\w*/g, "")
    if (!/\p{L}/u.test(text)) continue
    if (swift && keys.has(literal)) continue
    // The literal is the match's last part (the closing quote ends it).
    const offset = (m.index ?? 0) + m[0].length - literal.length - 1
    const line = source.slice(0, offset).split("\n").length
    if (lines[line - 1]?.includes("native-i18n-ignore")) continue
    out.push({ file, line, literal })
  }
  return out
}

const SKIP_DIRS = new Set([
  "build",
  ".gradle",
  "DerivedData",
  "test",
  "androidTest",
  "commonTest",
  "jvmTest",
  "iosTest",
  "LiaisonTests",
  "LiaisonUITests",
])

function sources(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".") || SKIP_DIRS.has(name)) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sources(p))
    else if (/\.(swift|kt)$/.test(name) && !/Tests?\.(swift|kt)$/.test(name)) out.push(p)
  }
  return out
}

interface AllowEntry {
  file: string
  literal: string
  reason: string
}

/** Every finding under apps/native that no allowlist entry covers. */
export function scanRepo(root: string): Finding[] {
  const keysPath = join(root, "apps/native/strings/keys.json")
  const keys = new Set<string>(
    existsSync(keysPath)
      ? ((JSON.parse(readFileSync(keysPath, "utf8")) as { keys?: string[] }).keys ?? [])
      : [],
  )
  const allowPath = join(root, "apps/native/strings/hardcoded-allowlist.json")
  const allow: AllowEntry[] = existsSync(allowPath)
    ? ((JSON.parse(readFileSync(allowPath, "utf8")) as { entries?: AllowEntry[] }).entries ?? [])
    : []
  const findings: Finding[] = []
  for (const abs of sources(join(root, "apps/native"))) {
    const rel = relative(root, abs)
    for (const f of scanSource(rel, readFileSync(abs, "utf8"), keys)) {
      if (!allow.some((a) => a.file === f.file && a.literal === f.literal)) findings.push(f)
    }
  }
  return findings
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..")
  const findings = scanRepo(root)
  if (findings.length > 0) {
    console.error(`native-hardcoded-strings: ${findings.length} hard-coded string(s):`)
    for (const f of findings) console.error(`  ${f.file}:${f.line}  ${JSON.stringify(f.literal)}`)
    console.error(
      "Move the copy to packages/shared/src/i18n/locales/en/native.json, list it in apps/native/strings/keys.json (the builds generate the catalogs).",
    )
    process.exit(1)
  }
  console.log("native-hardcoded-strings: no hard-coded copy in apps/native.")
}
