// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  type BundleSpec,
  categoriesFromBinary,
  checkBundle,
  checkSources,
  parseManifest,
  scanSource,
} from "./native-privacy-manifest"

const ROOT = path.resolve(import.meta.dir, "..")

function manifest(entries: Record<string, string[]>): string {
  const dicts = Object.entries(entries)
    .map(
      ([cat, reasons]) =>
        `<dict><key>NSPrivacyAccessedAPIType</key><string>NSPrivacyAccessedAPICategory${cat}</string>` +
        `<key>NSPrivacyAccessedAPITypeReasons</key><array>${reasons.map((r) => `<string>${r}</string>`).join("")}</array></dict>`,
    )
    .join("")
  return `<?xml version="1.0"?><plist version="1.0"><dict><key>NSPrivacyTracking</key><false/><!-- <key>NSPrivacyAccessedAPITypes</key> --><key>NSPrivacyAccessedAPITypes</key><array>${dicts}</array><key>NSPrivacyCollectedDataTypes</key><array/></dict></plist>`
}

const temps: string[] = []
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true })
})

describe("native privacy manifest check", () => {
  it("the repo's iOS bundles pass", () => {
    const { problems } = checkSources(ROOT)
    expect(problems).toEqual([])
  })

  it("finds each category in Swift and Kotlin/Native sources", () => {
    expect(scanSource("let d = UserDefaults.standard", "a.swift").map((u) => u.category)).toEqual([
      "UserDefaults",
    ])
    expect(scanSource("let t = ProcessInfo.processInfo.systemUptime", "a.swift")[0]?.category).toBe(
      "SystemBootTime",
    )
    expect(
      scanSource("let a = try fm.attributesOfItem(atPath: p)[.modificationDate]", "a.swift")[0]
        ?.category,
    ).toBe("FileTimestamp")
    expect(
      scanSource(
        "let v = try url.resourceValues(forKeys: [.contentModificationDateKey])",
        "a.swift",
      )[0]?.category,
    ).toBe("FileTimestamp")
    expect(scanSource("import platform.posix.stat", "a.kt")[0]?.category).toBe("FileTimestamp")
    expect(scanSource("val k = NSFileSystemFreeSize", "a.kt")[0]?.category).toBe("DiskSpace")
    expect(scanSource("let m = UITextInputMode.activeInputModes", "a.swift")[0]?.category).toBe(
      "ActiveKeyboards",
    )
  })

  it("ignores comments, model properties named like the keys and plain sizes", () => {
    expect(scanSource("// UserDefaults is not used here\n/* systemUptime */", "a.swift")).toEqual(
      [],
    )
    expect(scanSource("let d = event.creationDate", "a.swift")).toEqual([])
    expect(scanSource("let s = attrs[.size] as? NSNumber", "a.swift")).toEqual([])
    expect(scanSource("let x = model.stat(for: id)", "a.swift")).toEqual([])
  })

  it("fails a use without a declaration and a manifest that is missing", () => {
    const uses = [{ category: "SystemBootTime" as const, where: "a.swift:1" }]
    expect(
      checkBundle("app", uses, parseManifest(manifest({ UserDefaults: ["CA92.1"] }))).problems[0],
    ).toContain("SystemBootTime used without a declaration")
    expect(checkBundle("ext", uses, null).problems[0]).toContain("has no PrivacyInfo.xcprivacy")
    expect(checkBundle("ext", [], null).problems).toEqual([])
  })

  it("fails a reason from another category or no reason at all; notes an unused declaration", () => {
    const r = checkBundle(
      "app",
      [],
      parseManifest(manifest({ UserDefaults: ["35F9.1"], DiskSpace: [] })),
    )
    expect(r.problems).toContain(
      "app: 35F9.1 is not a reason for UserDefaults (CA92.1, 1C8F.1, C56D.1, AC6B.1)",
    )
    expect(r.problems).toContain("app: DiskSpace declared without a reason")
    expect(r.notes.length).toBe(2)
  })

  it("an extension's source use needs the extension's own manifest", () => {
    const root = mkdtempSync(path.join(tmpdir(), "privacy-manifest-"))
    temps.push(root)
    mkdirSync(path.join(root, "Ext"), { recursive: true })
    writeFileSync(
      path.join(root, "Ext/Service.swift"),
      'let d = UserDefaults(suiteName: "group.x")\n',
    )
    const bundles: BundleSpec[] = [
      { name: "ext", manifest: "Ext/PrivacyInfo.xcprivacy", sources: ["Ext"] },
    ]
    expect(checkSources(root, bundles).problems[0]).toContain("has no PrivacyInfo.xcprivacy")
    writeFileSync(
      path.join(root, "Ext/PrivacyInfo.xcprivacy"),
      manifest({ UserDefaults: ["1C8F.1"] }),
    )
    expect(checkSources(root, bundles).problems).toEqual([])
  })

  it("reads a binary's imported symbols and selectors", () => {
    expect(
      categoriesFromBinary(
        ["_stat", "_OBJC_CLASS_$_NSUserDefaults", "_clock_gettime"],
        new Set(["systemUptime", "attributesOfItemAtPath:error:"]),
      ),
    ).toEqual(["UserDefaults", "FileTimestamp", "SystemBootTime"])
    expect(categoriesFromBinary(["_clock_gettime", "_open"], new Set(["creationDate"]))).toEqual([])
  })
})
