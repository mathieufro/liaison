#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Checks the sources of the native string catalogs; writes nothing.
 *
 * The native apps read their copy from the same JSON the web reads
 * (packages/shared/src/i18n/locales/{en,fr}/<ns>.json), but only the keys the
 * apps use: `apps/native/strings/keys.json` lists them (`keys`, dotted
 * `<ns>.<path>`, sorted), plus the iOS Info.plist usage descriptions
 * (`infoPlist`, plist key to dotted key). `androidOnly` names the `keys` entries
 * only the Android app shows (its signup, its notification channels): the iOS
 * catalog leaves them out. An `androidOnly` entry ending in `.` is a prefix
 * (`native.signup.` covers every signup key, including ones added later); any
 * other entry is one exact key.
 *
 * The catalogs themselves (Localizable.xcstrings, InfoPlist.xcstrings, the
 * Android values/strings.xml and values-fr/strings.xml) are generated at build
 * time by the native builds (apps/native/build-logic, NativeStrings.kt: the
 * Android app per variant, the iOS app in its "Compile string catalogs" phase)
 * and never committed. This check fails fast, before any native build, on what
 * would make that generation fail or ship a raw key:
 *
 *   - keys.json is well formed, sorted, without duplicates;
 *   - every key resolves in English (a string, or `_one` + `_other` for a
 *     plural) and in French (FR completeness), with the same `{{params}}`;
 *   - a plural has a `{{n}}` or `{{count}}` count; an Info.plist text is a plain
 *     string without params;
 *   - every key maps to a valid, unique Android resource name;
 *   - every `androidOnly` entry matches a key, and the iOS app's own Swift
 *     sources (tests aside) name no Android-only key;
 *   - no stale generated catalog sits in the source tree.
 *
 * Run: bun run native:i18n:check   (`--check` is accepted and changes nothing)
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

export const KEYS_MANIFEST = "apps/native/strings/keys.json"
export const IOS_SOURCES = "apps/native/ios"
/** Where the catalogs lived when they were committed: a copy left there is stale. */
export const STALE_GENERATED = [
  "apps/native/ios/Liaison/Resources/Localizable.xcstrings",
  "apps/native/ios/Liaison/Resources/InfoPlist.xcstrings",
  "apps/native/android/src/main/res/values/strings.xml",
  "apps/native/android/src/main/res/values-fr/strings.xml",
]
const LOCALES_DIR = "packages/shared/src/i18n/locales"
const LANGS = ["en", "fr"] as const
type Lang = (typeof LANGS)[number]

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

/**
 * Every problem of the sources, one line each (empty when they would generate cleanly):
 * the same rules the build-time generator (apps/native/build-logic NativeStrings.kt) enforces.
 */
export function validateSources(manifest: KeysManifest, dicts: NativeDicts): string[] {
  const problems: string[] = []
  const dupes = [...new Set(manifest.keys.filter((k, i) => manifest.keys.indexOf(k) !== i))]
  if (dupes.length > 0) problems.push(`keys.json lists twice: ${dupes.join(", ")}`)
  const unsorted = manifest.keys.findIndex((k, i) => i > 0 && (manifest.keys[i - 1] as string) > k)
  if (unsorted > 0) {
    problems.push(
      `keys.json "keys" must stay sorted (git merges it line by line): ${manifest.keys[unsorted]} comes after ${manifest.keys[unsorted - 1]}`,
    )
  }
  const only = manifest.androidOnly ?? []
  const unlisted = only.filter((e) => !manifest.keys.some((k) => isAndroidOnly(k, [e])))
  if (unlisted.length > 0)
    problems.push(`androidOnly names keys not in keys: ${unlisted.join(", ")}`)
  const names = new Map<string, string>()
  for (const key of manifest.keys) {
    try {
      orderFor(resolveEntry(dicts, key))
      const name = androidName(key)
      const clash = names.get(name)
      if (clash) problems.push(`${key} and ${clash} map to the same Android name ${name}`)
      names.set(name, key)
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err))
    }
  }
  for (const [plistKey, key] of Object.entries(manifest.infoPlist)) {
    try {
      const e = resolveEntry(dicts, key)
      if (e.kind !== "string") problems.push(`${plistKey}: a usage description cannot be a plural`)
      else if (orderFor(e).order.length > 0)
        problems.push(`${plistKey}: Info.plist text takes no args`)
    } catch (err) {
      problems.push(`${plistKey}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return problems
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

export interface CheckResult {
  ok: boolean
  problems: string[]
  count: number
}

/** Check the native string sources under `root`. */
export function checkNativeStrings(root: string): CheckResult {
  const manifest = loadManifest(root)
  const only = manifest.androidOnly ?? []
  const problems = validateSources(manifest, loadDicts(root, manifest))
  const refs = swiftSources(join(root, IOS_SOURCES)).flatMap((abs) =>
    iosReferencesToAndroidOnly(relative(root, abs), readFileSync(abs, "utf8"), only),
  )
  if (refs.length > 0) {
    problems.push(
      `the iOS app names keys androidOnly leaves out of its catalog: ${refs.join("; ")}`,
    )
  }
  for (const rel of STALE_GENERATED) {
    if (existsSync(join(root, rel))) {
      problems.push(
        `${rel}: a stale generated catalog (the native builds generate it now): delete it`,
      )
    }
  }
  const count = manifest.keys.length + Object.keys(manifest.infoPlist).length
  return { ok: problems.length === 0, problems, count }
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..")
  try {
    const res = checkNativeStrings(root)
    if (!res.ok) {
      console.error("native-i18n: the native string sources have problems:")
      for (const p of res.problems) console.error(`  ${p}`)
      process.exit(1)
    }
    console.log(`native-i18n: ${res.count} keys, sources OK (the builds generate the catalogs).`)
  } catch (err) {
    console.error(`native-i18n: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
