#!/usr/bin/env bun
// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * Every iOS bundle that calls a "required reason" API declares it, with a valid reason, in
 * its PrivacyInfo.xcprivacy. App Store Connect refuses an upload whose binaries use one of
 * these APIs without a declaration (ITMS-91053); this check fails first, on the sources.
 *
 * Apple's list (developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api):
 * file timestamps, system boot time, disk space, active keyboards, user defaults.
 *
 * Two modes:
 * - default: scans the Swift sources of each bundle (and the Kotlin core's iOS sources, which
 *   end up in LiaisonCore.framework inside the app) for the APIs, then reads the bundle's
 *   manifest. Fails on a use without a declaration, a declared category without a reason,
 *   or a reason that does not belong to its category. A declared category the sources do
 *   not use is only reported (a linked library may use it).
 * - `--binary <Liaison.app>`: the same check on a built app (macOS only: `nm` and `strings`):
 *   the main executable, each embedded framework (against its own manifest when it has
 *   one, else the app's) and each app extension (against its own manifest). Run it on the
 *   archive before an upload.
 *
 * Usage: bun scripts/native-privacy-manifest.ts [--binary <path/to/App.app>]   (exit 1 on a problem)
 */
import { spawnSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"

export type Category =
  | "UserDefaults"
  | "FileTimestamp"
  | "SystemBootTime"
  | "DiskSpace"
  | "ActiveKeyboards"

/** The approved reasons per category, from Apple's list. */
export const REASONS: Record<Category, readonly string[]> = {
  UserDefaults: ["CA92.1", "1C8F.1", "C56D.1", "AC6B.1"],
  FileTimestamp: ["DDA9.1", "C617.1", "3B52.1", "0A2A.1"],
  SystemBootTime: ["35F9.1", "8FFB.1", "3D61.1"],
  DiskSpace: ["85F4.1", "E174.1", "7D9E.1", "B728.1"],
  ActiveKeyboards: ["3EC4.1", "54BD.1"],
}

const CATEGORIES = Object.keys(REASONS) as Category[]

/**
 * Source patterns, Swift and Kotlin/Native (`platform.Foundation`, `platform.posix`). Kept
 * narrow enough that a model property named `creationDate` does not count: the file APIs
 * are matched through their attribute and resource keys.
 */
export const SOURCE_PATTERNS: Record<Category, readonly RegExp[]> = {
  UserDefaults: [/\bUserDefaults\b/, /\bNSUserDefaults\b/, /@AppStorage\b/],
  FileTimestamp: [
    /\bFileAttributeKey\.(creationDate|modificationDate)\b/,
    /\[\s*\.(creationDate|modificationDate)\s*\]/,
    /\.(creationDate|contentModificationDate|contentAccessDate|attributeModificationDate)Key\b/,
    /\bNS(FileCreationDate|FileModificationDate|URLContentModificationDateKey|URLCreationDateKey|URLContentAccessDateKey)\b/,
    /\bf?getattrlist(bulk|at)?\s*\(/,
    /(^|[^.\w])(l|f)?stat(at)?\s*\(/,
    /\bplatform\.posix\.(l|f)?stat(at)?\b/,
  ],
  SystemBootTime: [/\bsystemUptime\b/, /\bmach_absolute_time\b/],
  DiskSpace: [
    /\bvolume(Available|Total)Capacity(ForImportantUsage|ForOpportunisticUsage)?Key\b/,
    /\bNS(FileSystemFreeSize|FileSystemSize|URLVolumeAvailableCapacityKey|URLVolumeTotalCapacityKey)\b/,
    /\.system(Free)?Size\b/,
    /\battributesOfFileSystem\b/,
    /(^|[^.\w])f?statv?fs\s*\(/,
  ],
  ActiveKeyboards: [/\bactiveInputModes\b/],
}

/** Imported symbols (`nm -u`) and Objective-C selectors (`strings`) per category. */
export const BINARY_SYMBOLS: Record<Category, readonly string[]> = {
  UserDefaults: ["_OBJC_CLASS_$_NSUserDefaults"],
  FileTimestamp: [
    "_stat",
    "_fstat",
    "_lstat",
    "_fstatat",
    "_getattrlist",
    "_getattrlistbulk",
    "_fgetattrlist",
    "_getattrlistat",
    "_NSFileCreationDate",
    "_NSFileModificationDate",
    "_NSURLContentModificationDateKey",
    "_NSURLCreationDateKey",
  ],
  SystemBootTime: ["_mach_absolute_time"],
  DiskSpace: [
    "_statfs",
    "_fstatfs",
    "_statvfs",
    "_fstatvfs",
    "_NSFileSystemFreeSize",
    "_NSFileSystemSize",
    "_NSURLVolumeAvailableCapacityKey",
    "_NSURLVolumeAvailableCapacityForImportantUsageKey",
    "_NSURLVolumeAvailableCapacityForOpportunisticUsageKey",
    "_NSURLVolumeTotalCapacityKey",
  ],
  ActiveKeyboards: [],
}

export const BINARY_SELECTORS: Record<Category, readonly string[]> = {
  UserDefaults: [],
  FileTimestamp: ["fileCreationDate", "fileModificationDate"],
  SystemBootTime: ["systemUptime"],
  DiskSpace: [
    "volumeAvailableCapacityForImportantUsage",
    "volumeAvailableCapacityForOpportunisticUsage",
  ],
  ActiveKeyboards: ["activeInputModes"],
}

export interface BundleSpec {
  name: string
  /** The bundle's PrivacyInfo.xcprivacy, relative to the repo root (may not exist yet). */
  manifest: string
  /** Source folders compiled into the bundle, relative to the repo root. */
  sources: string[]
}

/** The iOS bundles and what is compiled into each (project.pbxproj synchronized folders). */
export const IOS_BUNDLES: BundleSpec[] = [
  {
    name: "Liaison app",
    manifest: "apps/native/ios/Liaison/Resources/PrivacyInfo.xcprivacy",
    sources: [
      "apps/native/ios/Liaison",
      "apps/native/ios/PushShared",
      "apps/native/ios/Packages/LiaisonCalls/Sources",
      "apps/native/core/src/iosMain",
    ],
  },
  {
    name: "Notification service extension",
    manifest: "apps/native/ios/NotificationService/PrivacyInfo.xcprivacy",
    sources: ["apps/native/ios/NotificationService", "apps/native/ios/PushShared"],
  },
  {
    name: "Broadcast upload extension",
    manifest: "apps/native/ios/BroadcastUpload/PrivacyInfo.xcprivacy",
    sources: [
      "apps/native/ios/BroadcastUpload",
      "apps/native/ios/Packages/LiaisonCalls/Sources/LiaisonBroadcast",
    ],
  },
]

export interface Use {
  category: Category
  where: string
}

export type Declared = Map<Category, string[]>

/** `NSPrivacyAccessedAPITypes` of a manifest: category -> reasons. */
export function parseManifest(xml: string): Declared {
  const declared: Declared = new Map()
  const body = xml.replace(/<!--[\s\S]*?-->/g, "")
  const key = /<key>NSPrivacyAccessedAPITypes<\/key>\s*<array>/.exec(body)
  if (!key) return declared
  // The outer array, balanced: each entry nests its own reasons array.
  let depth = 1
  let end = key.index + key[0].length
  const tags = /<(\/?)array>/g
  tags.lastIndex = end
  for (let m = tags.exec(body); m; m = tags.exec(body)) {
    depth += m[1] ? -1 : 1
    if (depth === 0) {
      end = m.index
      break
    }
  }
  const list = body.slice(key.index + key[0].length, end)
  for (const entry of list.split(/<dict>/).slice(1)) {
    const type =
      /<key>NSPrivacyAccessedAPIType<\/key>\s*<string>NSPrivacyAccessedAPICategory(\w+)<\/string>/.exec(
        entry,
      )
    if (!type?.[1]) continue
    const reasonsBlock =
      /<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(entry)
    const reasons = [...(reasonsBlock?.[1] ?? "").matchAll(/<string>([^<]+)<\/string>/g)].map(
      (m) => m[1] as string,
    )
    declared.set(type[1] as Category, reasons)
  }
  return declared
}

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "")
}

/** Required-reason uses in one source file's text. */
export function scanSource(code: string, file: string): Use[] {
  const uses: Use[] = []
  const lines = stripComments(code).split("\n")
  lines.forEach((line, i) => {
    for (const category of CATEGORIES) {
      if (SOURCE_PATTERNS[category].some((re) => re.test(line)))
        uses.push({ category, where: `${file}:${i + 1}` })
    }
  })
  return uses
}

function walk(dir: string, out: string[]): string[] {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) {
      if (/Tests?$|^build$|^Example$/.test(name)) continue
      walk(full, out)
    } else if (/\.(swift|kt)$/.test(name)) out.push(full)
  }
  return out
}

/** Problems for one bundle: uses without a declaration, bad reasons; notes for unused ones. */
export function checkBundle(
  name: string,
  uses: Use[],
  manifest: Declared | null,
): { problems: string[]; notes: string[] } {
  const problems: string[] = []
  const notes: string[] = []
  const used = new Map<Category, string[]>()
  for (const u of uses) used.set(u.category, [...(used.get(u.category) ?? []), u.where])
  if (used.size > 0 && manifest === null) {
    problems.push(`${name}: uses ${[...used.keys()].join(", ")} but has no PrivacyInfo.xcprivacy`)
    return { problems, notes }
  }
  const declared = manifest ?? new Map()
  for (const [category, where] of used) {
    if (!declared.has(category)) {
      problems.push(
        `${name}: ${category} used without a declaration (${where.slice(0, 3).join(", ")}${where.length > 3 ? ", ..." : ""})`,
      )
    }
  }
  for (const [category, reasons] of declared) {
    const allowed = REASONS[category]
    if (!allowed) {
      problems.push(`${name}: unknown category NSPrivacyAccessedAPICategory${category}`)
      continue
    }
    if (reasons.length === 0) problems.push(`${name}: ${category} declared without a reason`)
    for (const r of reasons) {
      if (!allowed.includes(r))
        problems.push(`${name}: ${r} is not a reason for ${category} (${allowed.join(", ")})`)
    }
    if (!used.has(category))
      notes.push(`${name}: ${category} declared, no use found here (a linked library may use it)`)
  }
  return { problems, notes }
}

export function checkSources(
  root: string,
  bundles: BundleSpec[] = IOS_BUNDLES,
): { problems: string[]; notes: string[] } {
  const problems: string[] = []
  const notes: string[] = []
  for (const bundle of bundles) {
    const files = bundle.sources.flatMap((s) => walk(path.join(root, s), []))
    const uses = files.flatMap((f) => scanSource(readFileSync(f, "utf8"), path.relative(root, f)))
    const manifestPath = path.join(root, bundle.manifest)
    const manifest = existsSync(manifestPath)
      ? parseManifest(readFileSync(manifestPath, "utf8"))
      : null
    const r = checkBundle(bundle.name, uses, manifest)
    problems.push(...r.problems)
    notes.push(...r.notes)
  }
  return { problems, notes }
}

/** Categories one Mach-O uses, from its imported symbols and selector names. */
export function categoriesFromBinary(importedSymbols: string[], strings: Set<string>): Category[] {
  const symbols = new Set(importedSymbols.map((s) => s.trim()))
  return CATEGORIES.filter(
    (c) =>
      BINARY_SYMBOLS[c].some((s) => symbols.has(s)) ||
      BINARY_SELECTORS[c].some((s) => strings.has(s)),
  )
}

function binaryUses(file: string): Use[] {
  const nm = spawnSync("nm", ["-u", file], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
  if (nm.status !== 0) throw new Error(`nm -u ${file}: ${nm.stderr}`)
  const str = spawnSync("strings", ["-a", file], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
  })
  const strings = new Set(str.stdout.split("\n"))
  return categoriesFromBinary(nm.stdout.split("\n"), strings).map((category) => ({
    category,
    where: file,
  }))
}

function readManifest(dir: string): Declared | null {
  const p = path.join(dir, "PrivacyInfo.xcprivacy")
  if (!existsSync(p)) return null
  const xml = spawnSync("plutil", ["-convert", "xml1", "-o", "-", p], { encoding: "utf8" })
  return parseManifest(xml.status === 0 ? xml.stdout : readFileSync(p, "utf8"))
}

function executableOf(bundleDir: string): string {
  const info = spawnSync(
    "plutil",
    ["-extract", "CFBundleExecutable", "raw", path.join(bundleDir, "Info.plist")],
    {
      encoding: "utf8",
    },
  )
  if (info.status !== 0) throw new Error(`no CFBundleExecutable in ${bundleDir}/Info.plist`)
  return path.join(bundleDir, info.stdout.trim())
}

/** `--binary`: the app's executable and frameworks against the app's manifest, extensions against theirs. */
export function checkBinary(app: string): { problems: string[]; notes: string[] } {
  const problems: string[] = []
  const notes: string[] = []
  const appManifest = readManifest(app)
  const add = (r: { problems: string[]; notes: string[] }) => {
    problems.push(...r.problems)
    notes.push(...r.notes)
  }
  const exe = executableOf(app)
  // A Debug build keeps the app's code in `<exe>.debug.dylib` beside a stub executable.
  const debugDylib = `${exe}.debug.dylib`
  const appUses = [...binaryUses(exe), ...(existsSync(debugDylib) ? binaryUses(debugDylib) : [])]
  add(checkBundle(path.basename(app), appUses, appManifest))
  const frameworks = path.join(app, "Frameworks")
  if (existsSync(frameworks)) {
    for (const fw of readdirSync(frameworks).filter((n) => n.endsWith(".framework"))) {
      const dir = path.join(frameworks, fw)
      const own = readManifest(dir)
      // A framework without its own manifest is covered by the app's.
      add(
        checkBundle(
          `${path.basename(app)}/Frameworks/${fw}`,
          binaryUses(executableOf(dir)),
          own ?? appManifest,
        ),
      )
    }
  }
  const plugins = path.join(app, "PlugIns")
  if (existsSync(plugins)) {
    for (const ext of readdirSync(plugins).filter((n) => n.endsWith(".appex"))) {
      const dir = path.join(plugins, ext)
      add(
        checkBundle(
          `${path.basename(app)}/PlugIns/${ext}`,
          binaryUses(executableOf(dir)),
          readManifest(dir),
        ),
      )
    }
  }
  return { problems, notes: notes.filter((n) => !n.includes("/Frameworks/")) }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const bin = args.indexOf("--binary")
  const root = path.resolve(import.meta.dir, "..")
  const target = bin >= 0 ? args[bin + 1] : undefined
  if (bin >= 0 && !target) {
    console.error("usage: native-privacy-manifest.ts [--binary <App.app>]")
    process.exit(2)
  }
  const { problems, notes } = target ? checkBinary(path.resolve(target)) : checkSources(root)
  for (const n of notes) console.log(`note: ${n}`)
  if (problems.length > 0) {
    for (const p of problems) console.error(`privacy manifest: ${p}`)
    process.exit(1)
  }
  console.log(`privacy manifests: ok (${target ? "binary" : "sources"})`)
}
