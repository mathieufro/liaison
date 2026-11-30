#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Native string catalogs, generated from the shared i18n dictionaries.
 *
 * The native apps read their copy from the same JSON the web reads
 * (packages/shared/src/i18n/locales/{en,fr}/<ns>.json), but only the keys the
 * apps use: `apps/native/strings/keys.json` lists them (`keys`, dotted
 * `<ns>.<path>`), plus the iOS Info.plist usage descriptions (`infoPlist`,
 * plist key to dotted key). `androidOnly` names the `keys` entries only the
 * Android app shows (its signup, its notification channels): the iOS bundle
 * leaves them out, so its strings carry no copy for a route iOS does not have.
 * An `androidOnly` entry ending in `.` is a prefix (`native.signup.` covers every
 * signup key, including ones added later); any other entry is one exact key.
 * The iOS app's own Swift sources (tests aside) must not name an excluded key:
 * the generator fails if one does, since the lookup would show the raw key.
 * This script writes:
 *
 *   apps/native/ios/Liaison/Resources/Localizable.xcstrings   every `keys` entry but `androidOnly`
 *   apps/native/ios/Liaison/Resources/InfoPlist.xcstrings     every `infoPlist` entry
 *   apps/native/android/src/main/res/values/strings.xml       `keys`, English
 *   apps/native/android/src/main/res/values-fr/strings.xml    `keys`, French
 *
 * Naming: the xcstrings key is the dotted key itself; the Android resource name
 * is the dotted key with `.` and `-` turned into `_`.
 * Placeholders: `{{name}}` becomes `%1$@` (iOS) / `%1$s` (Android), numbered by
 * first appearance in the English value; French reuses the English numbers.
 * Plurals: a key listed without suffix whose JSON holds `<key>_one` and
 * `<key>_other` becomes an xcstrings plural variation and an Android
 * `<plurals>`; its count (`{{n}}` or `{{count}}`) is formatted as an integer
 * (`%1$lld` / `%1$d`). JSON `_one` maps to the CLDR `one` category, which in
 * French covers 0 and 1, and `_other` to `other`.
 *
 * French comes from the generated fr dictionaries (scripts/i18n-fr/*.json via
 * `bun run i18n:fr`), never from here.
 *
 * Run: bun run scripts/native-i18n.ts [--check]
 *   --check : exit 1 if any generated file differs from what would be written.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"

export const KEYS_MANIFEST = "apps/native/strings/keys.json"
export const IOS_LOCALIZABLE = "apps/native/ios/Liaison/Resources/Localizable.xcstrings"
export const IOS_INFOPLIST = "apps/native/ios/Liaison/Resources/InfoPlist.xcstrings"
export const ANDROID_STRINGS_EN = "apps/native/android/src/main/res/values/strings.xml"
export const ANDROID_STRINGS_FR = "apps/native/android/src/main/res/values-fr/strings.xml"
export const IOS_SOURCES = "apps/native/ios"
const LOCALES_DIR = "packages/shared/src/i18n/locales"
const LANGS = ["en", "fr"] as const
type Lang = (typeof LANGS)[number]
type Platform = "ios" | "android"

export interface KeysManifest {
  keys: string[]
  infoPlist: Record<string, string>
  /** `keys` entries the iOS catalog leaves out: exact keys, or prefixes ending in `.`. */
  androidOnly?: string[]
}

/** Whether `key` is excluded from the iOS catalog by an `androidOnly` entry (exact or prefix). */
export function isAndroidOnly(key: string, androidOnly: readonly string[]): boolean {
  return androidOnly.some((e) => (e.endsWith(".") ? key.startsWith(e) : key === e))
}

/** Every `keys` entry the iOS catalog leaves out, sorted. */
export function androidOnlyKeys(manifest: KeysManifest): string[] {
  const only = manifest.androidOnly ?? []
  return manifest.keys.filter((k) => isAndroidOnly(k, only)).sort()
}
/** Per language, per namespace, the parsed locale JSON. */
export type NativeDicts = Record<Lang, Record<string, Record<string, unknown>>>

type Entry =
  | { kind: "string"; key: string; values: Record<Lang, string> }
  | { kind: "plural"; key: string; values: Record<Lang, { one: string; other: string }> }

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g
const COUNT_PARAMS = ["n", "count"]

/** The `{{param}}` names of a value, in order of first appearance. */
export function placeholderOrder(value: string): string[] {
  const out: string[] = []
  for (const m of value.matchAll(PLACEHOLDER)) {
    const name = m[1] as string
    if (!out.includes(name)) out.push(name)
  }
  return out
}

/** `{{param}}` to positional platform specifiers; a literal `%` doubles when the string has args. */
export function toPlatformFormat(
  value: string,
  order: string[],
  platform: Platform,
  countParam?: string,
): string {
  const hasArgs = placeholderOrder(value).length > 0
  let out = ""
  let last = 0
  for (const m of value.matchAll(PLACEHOLDER)) {
    const name = m[1] as string
    const idx = order.indexOf(name)
    if (idx < 0) throw new Error(`placeholder {{${name}}} not in ${JSON.stringify(order)}`)
    const literal = value.slice(last, m.index)
    out += hasArgs ? literal.replaceAll("%", "%%") : literal
    const pos = idx + 1
    if (name === countParam) out += platform === "ios" ? `%${pos}$lld` : `%${pos}$d`
    else out += platform === "ios" ? `%${pos}$@` : `%${pos}$s`
    last = (m.index ?? 0) + m[0].length
  }
  const tail = value.slice(last)
  return out + (hasArgs ? tail.replaceAll("%", "%%") : tail)
}

/** Escape a value for an Android string resource (aapt rules + XML). */
export function escapeAndroid(value: string): string {
  let s = value
    .replaceAll("\\", "\\\\")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("'", "\\'")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\t", "\\t")
  if (s.startsWith("@") || s.startsWith("?")) s = `\\${s}`
  return s
}

/** Dotted key to Android resource name. */
export function androidName(key: string): string {
  const name = key.replace(/[.-]/g, "_")
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`${key}: not a valid Android resource name once mapped (${name})`)
  }
  return name
}

/** Which JSON plural suffix (`one` / `other`) a count selects in a language (CLDR via Intl). */
export function pluralSuffixFor(lang: string, n: number): "one" | "other" {
  return new Intl.PluralRules(lang).select(n) === "one" ? "one" : "other"
}

function lookup(dicts: NativeDicts, lang: Lang, dotted: string): unknown {
  const [ns, ...path] = dotted.split(".")
  if (!ns || path.length === 0) throw new Error(`${dotted}: key must be <namespace>.<path>`)
  let node: unknown = dicts[lang][ns]
  for (const part of path) {
    if (!node || typeof node !== "object") return undefined
    node = (node as Record<string, unknown>)[part]
  }
  return node
}

function resolveEntry(dicts: NativeDicts, key: string): Entry {
  const read = (lang: Lang, k: string): string | undefined => {
    const v = lookup(dicts, lang, k)
    return typeof v === "string" ? v : undefined
  }
  if (read("en", key) !== undefined) {
    const values = {} as Record<Lang, string>
    for (const lang of LANGS) {
      const v = read(lang, key)
      if (v === undefined) throw new Error(`${key}: missing in ${lang}`)
      values[lang] = v
    }
    return { kind: "string", key, values }
  }
  if (read("en", `${key}_one`) !== undefined || read("en", `${key}_other`) !== undefined) {
    const values = {} as Record<Lang, { one: string; other: string }>
    for (const lang of LANGS) {
      const one = read(lang, `${key}_one`)
      const other = read(lang, `${key}_other`)
      if (one === undefined || other === undefined) {
        throw new Error(`${key}: plural needs ${key}_one and ${key}_other in ${lang}`)
      }
      values[lang] = { one, other }
    }
    return { kind: "plural", key, values }
  }
  throw new Error(`${key}: not found in en (neither a string nor _one/_other)`)
}

/** All the English texts of an entry, the source of the placeholder order. */
function texts(entry: Entry, lang: Lang): string[] {
  return entry.kind === "string"
    ? [entry.values[lang]]
    : [entry.values[lang].one, entry.values[lang].other]
}

function orderFor(entry: Entry): { order: string[]; countParam?: string } {
  const order: string[] = []
  for (const t of texts(entry, "en"))
    for (const p of placeholderOrder(t)) if (!order.includes(p)) order.push(p)
  const enSet = [...order].sort().join(",")
  for (const lang of LANGS) {
    const set = new Set<string>()
    for (const t of texts(entry, lang)) for (const p of placeholderOrder(t)) set.add(p)
    const got = [...set].sort().join(",")
    if (got !== enSet) {
      throw new Error(`${entry.key}: ${lang} placeholders {${got}} differ from en {${enSet}}`)
    }
  }
  if (entry.kind === "plural") {
    const countParam = COUNT_PARAMS.find((p) => order.includes(p))
    if (!countParam) throw new Error(`${entry.key}: a plural needs a {{n}} or {{count}} count`)
    return { order, countParam }
  }
  return { order }
}

// Xcode writes String Catalogs as JSON with `" : "` separators, two-space
// indentation and sorted keys; emitting the same keeps a save from Xcode a no-op.
function xcodeJson(value: unknown, indent = ""): string {
  const next = `${indent}  `
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const keys = Object.keys(value).sort()
    if (keys.length === 0) return "{\n\n}"
    const body = keys
      .map(
        (k) =>
          `${next}${JSON.stringify(k)} : ${xcodeJson((value as Record<string, unknown>)[k], next)}`,
      )
      .join(",\n")
    return `{\n${body}\n${indent}}`
  }
  return JSON.stringify(value)
}

const unit = (value: string) => ({ stringUnit: { state: "translated", value } })

function xcstringsEntry(entry: Entry): Record<string, unknown> {
  const { order, countParam } = orderFor(entry)
  const localizations: Record<string, unknown> = {}
  for (const lang of LANGS) {
    if (entry.kind === "string") {
      localizations[lang] = unit(toPlatformFormat(entry.values[lang], order, "ios"))
    } else {
      const v = entry.values[lang]
      localizations[lang] = {
        variations: {
          plural: {
            one: unit(toPlatformFormat(v.one, order, "ios", countParam)),
            other: unit(toPlatformFormat(v.other, order, "ios", countParam)),
          },
        },
      }
    }
  }
  return { extractionState: "manual", localizations }
}

function xcstrings(strings: Record<string, Record<string, unknown>>): string {
  return `${xcodeJson({ sourceLanguage: "en", strings, version: "1.0" })}\n`
}

function androidXml(entries: Entry[], lang: Lang): string {
  const lines = [
    `<?xml version="1.0" encoding="utf-8"?>`,
    `<!-- GENERATED by scripts/native-i18n.ts from packages/shared/src/i18n/locales/${lang}. Do not edit: change the JSON, then run bun run native:i18n. -->`,
    "<resources>",
  ]
  const seen = new Map<string, string>()
  for (const entry of entries) {
    const name = androidName(entry.key)
    const clash = seen.get(name)
    if (clash) throw new Error(`${entry.key} and ${clash} map to the same Android name ${name}`)
    seen.set(name, entry.key)
    const { order, countParam } = orderFor(entry)
    if (entry.kind === "string") {
      const v = escapeAndroid(toPlatformFormat(entry.values[lang], order, "android"))
      lines.push(`    <string name="${name}">${v}</string>`)
    } else {
      const v = entry.values[lang]
      lines.push(`    <plurals name="${name}">`)
      for (const q of ["one", "other"] as const) {
        const text = escapeAndroid(toPlatformFormat(v[q], order, "android", countParam))
        lines.push(`        <item quantity="${q}">${text}</item>`)
      }
      lines.push("    </plurals>")
    }
  }
  lines.push("</resources>", "")
  return lines.join("\n")
}

/** Every generated file's content, by repo-relative path. */
export function buildOutputs(manifest: KeysManifest, dicts: NativeDicts): Record<string, string> {
  const dupes = manifest.keys.filter((k, i) => manifest.keys.indexOf(k) !== i)
  if (dupes.length > 0) throw new Error(`keys.json lists twice: ${dupes.join(", ")}`)
  const only = manifest.androidOnly ?? []
  const unlisted = only.filter((e) => !manifest.keys.some((k) => isAndroidOnly(k, [e])))
  if (unlisted.length > 0)
    throw new Error(`androidOnly names keys not in keys: ${unlisted.join(", ")}`)
  const entries = [...manifest.keys].sort().map((k) => resolveEntry(dicts, k))
  const localizable: Record<string, Record<string, unknown>> = {}
  for (const e of entries) if (!isAndroidOnly(e.key, only)) localizable[e.key] = xcstringsEntry(e)
  const info: Record<string, Record<string, unknown>> = {}
  for (const [plistKey, key] of Object.entries(manifest.infoPlist)) {
    const e = resolveEntry(dicts, key)
    if (e.kind !== "string") throw new Error(`${plistKey}: a usage description cannot be a plural`)
    if (orderFor(e).order.length > 0) throw new Error(`${plistKey}: Info.plist text takes no args`)
    info[plistKey] = xcstringsEntry(e)
  }
  return {
    [IOS_LOCALIZABLE]: xcstrings(localizable),
    [IOS_INFOPLIST]: xcstrings(info),
    [ANDROID_STRINGS_EN]: androidXml(entries, "en"),
    [ANDROID_STRINGS_FR]: androidXml(entries, "fr"),
  }
}

function loadManifest(root: string): KeysManifest {
  const raw = JSON.parse(readFileSync(join(root, KEYS_MANIFEST), "utf8")) as Partial<KeysManifest>
  if (!Array.isArray(raw.keys) || raw.keys.some((k) => typeof k !== "string")) {
    throw new Error(`${KEYS_MANIFEST}: "keys" must be an array of strings`)
  }
  if (
    raw.androidOnly !== undefined &&
    (!Array.isArray(raw.androidOnly) || raw.androidOnly.some((k) => typeof k !== "string"))
  ) {
    throw new Error(`${KEYS_MANIFEST}: "androidOnly" must be an array of strings`)
  }
  return { keys: raw.keys, infoPlist: raw.infoPlist ?? {}, androidOnly: raw.androidOnly }
}

function loadDicts(root: string, manifest: KeysManifest): NativeDicts {
  const namespaces = new Set(
    [...manifest.keys, ...Object.values(manifest.infoPlist)].map((k) => k.split(".")[0] as string),
  )
  const dicts = { en: {}, fr: {} } as NativeDicts
  for (const lang of LANGS) {
    for (const ns of namespaces) {
      const p = join(root, LOCALES_DIR, lang, `${ns}.json`)
      if (!existsSync(p)) throw new Error(`${LOCALES_DIR}/${lang}/${ns}.json does not exist`)
      dicts[lang][ns] = JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>
    }
  }
  return dicts
}

const IOS_SKIP_DIRS = new Set(["LiaisonTests", "LiaisonUITests", "DerivedData", "build"])

function swiftSources(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".") || IOS_SKIP_DIRS.has(name)) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...swiftSources(p))
    else if (name.endsWith(".swift")) out.push(p)
  }
  return out
}

/** The string literals of a Swift source that name an Android-only key, as `file: key`. */
export function iosReferencesToAndroidOnly(
  file: string,
  source: string,
  androidOnly: readonly string[],
): string[] {
  const out: string[] = []
  for (const m of source.matchAll(/"([A-Za-z][A-Za-z0-9_.-]*)"/g)) {
    const literal = m[1] as string
    if (literal.includes(".") && isAndroidOnly(literal, androidOnly))
      out.push(`${file}: ${literal}`)
  }
  return out
}

export interface RunResult {
  ok: boolean
  drift: string[]
  wrote: string[]
  count: number
}

/** Generate (or, with `check`, compare) the native catalogs under `root`. */
export function runNativeI18n(root: string, opts: { check: boolean }): RunResult {
  const manifest = loadManifest(root)
  const only = manifest.androidOnly ?? []
  const refs = swiftSources(join(root, IOS_SOURCES)).flatMap((abs) =>
    iosReferencesToAndroidOnly(relative(root, abs), readFileSync(abs, "utf8"), only),
  )
  if (refs.length > 0) {
    throw new Error(
      `the iOS app names keys androidOnly leaves out of its catalog: ${refs.join("; ")}`,
    )
  }
  const outputs = buildOutputs(manifest, loadDicts(root, manifest))
  const drift: string[] = []
  const wrote: string[] = []
  for (const [rel, content] of Object.entries(outputs)) {
    const abs = join(root, rel)
    const current = existsSync(abs) ? readFileSync(abs, "utf8") : undefined
    if (current === content) continue
    if (opts.check) drift.push(rel)
    else {
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, content)
      wrote.push(rel)
    }
  }
  const count = manifest.keys.length + Object.keys(manifest.infoPlist).length
  return { ok: drift.length === 0, drift, wrote, count }
}

if (import.meta.main) {
  const check = process.argv.includes("--check")
  const root = join(import.meta.dir, "..")
  try {
    const res = runNativeI18n(root, { check })
    if (!res.ok) {
      console.error("native-i18n: generated catalogs are STALE:")
      for (const d of res.drift) console.error(`  ${d}`)
      console.error("Run `bun run native:i18n` and commit the result.")
      process.exit(1)
    }
    console.log(
      check
        ? `native-i18n: ${res.count} keys, catalogs up to date.`
        : `native-i18n: ${res.count} keys, wrote ${res.wrote.length} file(s).`,
    )
  } catch (err) {
    console.error(`native-i18n: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
