// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  androidName,
  androidOnlyKeys,
  checkNativeStrings,
  IOS_SOURCES,
  iosReferencesToAndroidOnly,
  isAndroidOnly,
  KEYS_MANIFEST,
  type KeysManifest,
  type NativeDicts,
  placeholderOrder,
  pluralSuffixFor,
  STALE_GENERATED,
  validateSources,
} from "./native-i18n"

// The generation itself (formats, escaping, catalog shapes) is tested with the generator:
// apps/native/build-logic/src/test/kotlin/sh/liaison/build/NativeStringsTest.kt.

const en: Record<string, unknown> = {
  greet: "Hello {{name}}, welcome to {{org}}",
  plain: "Don't panic & <relax>",
  files_one: "{{n}} file from {{who}}",
  files_other: "{{n}} files from {{who}}",
  camera: "Camera use",
}
const fr: Record<string, unknown> = {
  greet: "{{org}} vous souhaite la bienvenue, {{name}}",
  plain: "Pas d'inquiétude & <détente>",
  files_one: "{{n}} fichier de {{who}}",
  files_other: "{{n}} fichiers de {{who}}",
  camera: "Utilisation de l'appareil photo",
}
const dicts: NativeDicts = { en: { native: en }, fr: { native: fr } }

const manifest: KeysManifest = {
  keys: ["native.files", "native.greet", "native.plain"],
  infoPlist: { NSCameraUsageDescription: "native.camera" },
}

const both = (extra: Record<string, unknown>): NativeDicts => ({
  en: { native: { ...en, ...extra } },
  fr: { native: { ...fr, ...extra } },
})
const withFr = (f: Record<string, unknown>): NativeDicts => ({ en: dicts.en, fr: { native: f } })

describe("validateSources", () => {
  it("accepts complete, consistent sources", () => {
    expect(validateSources(manifest, dicts)).toEqual([])
  })

  it("reports a key missing in French (FR completeness)", () => {
    const { plain: _plain, ...rest } = fr
    expect(validateSources(manifest, withFr(rest))).toEqual(["native.plain: missing in fr"])
  })

  it("reports a French plural without both variants", () => {
    const { files_other: _other, ...rest } = fr
    expect(validateSources(manifest, withFr(rest)).join()).toMatch(/native\.files: plural needs/)
  })

  it("reports French placeholders that differ from the English", () => {
    const problems = validateSources(manifest, withFr({ ...fr, greet: "Bonjour {{nom}}" }))
    expect(problems.join()).toMatch(/native\.greet: fr placeholders \{nom\}/)
  })

  it("reports a key missing from English, and every problem at once", () => {
    const problems = validateSources({ ...manifest, keys: ["native.a", "native.b"] }, dicts)
    expect(problems).toHaveLength(2)
    expect(problems[0]).toMatch(/native\.a: not found in en/)
  })

  it("reports an unsorted or duplicated key list", () => {
    const unsorted = validateSources({ ...manifest, keys: ["native.greet", "native.files"] }, dicts)
    expect(unsorted.join()).toMatch(/must stay sorted/)
    const twice = validateSources({ ...manifest, keys: ["native.greet", "native.greet"] }, dicts)
    expect(twice.join()).toMatch(/lists twice: native\.greet/)
  })

  it("reports a plural without a count and an Info.plist text with args", () => {
    const d = both({ x_one: "{{who}}", x_other: "{{who}}s" })
    expect(validateSources({ keys: ["native.x"], infoPlist: {} }, d).join()).toMatch(
      /needs a \{\{n\}\} or \{\{count\}\}/,
    )
    expect(validateSources({ keys: [], infoPlist: { NSX: "native.greet" } }, dicts)).toEqual([
      "NSX: Info.plist text takes no args",
    ])
  })

  it("reports an androidOnly entry that matches no key", () => {
    const elsewhere = validateSources({ ...manifest, androidOnly: ["native.elsewhere"] }, dicts)
    expect(elsewhere.join()).toMatch(/native\.elsewhere/)
    const prefix = validateSources({ ...manifest, androidOnly: ["native.signup."] }, dicts)
    expect(prefix.join()).toMatch(/native\.signup\./)
    expect(validateSources({ ...manifest, androidOnly: ["native."] }, dicts)).toEqual([])
  })

  it("reports two keys that map to one Android resource name", () => {
    const d = both({ "a-b": "x", a_b: "y" })
    expect(validateSources({ keys: ["native.a-b", "native.a_b"], infoPlist: {} }, d)).toEqual([
      "native.a_b and native.a-b map to the same Android name native_a_b",
    ])
  })
})

describe("helpers", () => {
  it("orders placeholders by first appearance and names Android resources", () => {
    expect(placeholderOrder("{{b}} {{a}} {{b}}")).toEqual(["b", "a"])
    expect(androidName("cloud-billing.x")).toBe("cloud_billing_x")
  })

  it("French 0 takes the _one variant (CLDR), English 0 takes _other", () => {
    expect(pluralSuffixFor("fr", 0)).toBe("one")
    expect(pluralSuffixFor("en", 0)).toBe("other")
  })

  it("treats an androidOnly entry ending in a dot as a prefix", () => {
    expect(isAndroidOnly("native.plain", ["native.p"])).toBe(false)
    expect(isAndroidOnly("native.signup.later", ["native.signup."])).toBe(true)
    expect(isAndroidOnly("native.signupLater", ["native.signup."])).toBe(false)
  })

  it("finds the iOS sources' literals that name an Android-only key", () => {
    const only = ["native.signup.", "native.signIn.createWorkspace"]
    const src =
      'Text("native.signup.intro")\nText("native.signIn.chooseWorkspace")\nlet a = "native.signIn.createWorkspace"'
    expect(iosReferencesToAndroidOnly("A.swift", src, only)).toEqual([
      "A.swift: native.signup.intro",
      "A.swift: native.signIn.createWorkspace",
    ])
  })
})

describe("checkNativeStrings", () => {
  let root = ""
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
    root = ""
  })

  function fixture(m: KeysManifest = manifest): string {
    const dir = mkdtempSync(join(tmpdir(), "native-i18n-"))
    for (const [lang, dict] of [
      ["en", en],
      ["fr", fr],
    ] as const) {
      const p = join(dir, "packages/shared/src/i18n/locales", lang)
      mkdirSync(p, { recursive: true })
      writeFileSync(join(p, "native.json"), JSON.stringify(dict, null, 2))
    }
    mkdirSync(join(dir, "apps/native/strings"), { recursive: true })
    writeFileSync(join(dir, KEYS_MANIFEST), JSON.stringify(m, null, 2))
    return dir
  }

  it("passes on good sources and writes nothing", () => {
    root = fixture()
    expect(checkNativeStrings(root)).toEqual({ ok: true, problems: [], count: 4 })
    for (const rel of STALE_GENERATED) expect(() => readFileSync(join(root, rel))).toThrow()
  })

  it("fails when the iOS app names a key androidOnly leaves out, tests aside", () => {
    root = fixture({ ...manifest, androidOnly: ["native.plain"] })
    mkdirSync(join(root, IOS_SOURCES, "LiaisonTests"), { recursive: true })
    writeFileSync(join(root, IOS_SOURCES, "LiaisonTests/T.swift"), 'XCTAssert("native.plain")')
    expect(checkNativeStrings(root).ok).toBe(true)
    mkdirSync(join(root, IOS_SOURCES, "Liaison"), { recursive: true })
    writeFileSync(join(root, IOS_SOURCES, "Liaison/V.swift"), 'Text("native.plain")')
    expect(checkNativeStrings(root).problems.join()).toMatch(/Liaison\/V\.swift: native\.plain/)
  })

  it("fails on a stale generated catalog left in the source tree", () => {
    root = fixture()
    const stale = STALE_GENERATED[2] as string
    mkdirSync(dirname(join(root, stale)), { recursive: true })
    writeFileSync(join(root, stale), "<resources/>")
    expect(checkNativeStrings(root).problems).toEqual([
      `${stale}: a stale generated catalog (the native builds generate it now): delete it`,
    ])
  })

  it("fails after an English edit that drops a key", () => {
    root = fixture()
    const enPath = join(root, "packages/shared/src/i18n/locales/en/native.json")
    const edited = JSON.parse(readFileSync(enPath, "utf8"))
    delete edited.plain
    writeFileSync(enPath, JSON.stringify(edited, null, 2))
    expect(checkNativeStrings(root).problems.join()).toMatch(/native\.plain: not found in en/)
  })
})

describe("the repo's own sources", () => {
  const repo = join(import.meta.dir, "..")
  const real = JSON.parse(readFileSync(join(repo, KEYS_MANIFEST), "utf8")) as KeysManifest

  it("check clean", () => {
    expect(checkNativeStrings(repo).problems).toEqual([])
  })

  it("cover every signup and Android channel key with an androidOnly prefix", () => {
    const only = real.androidOnly ?? []
    for (const family of ["native.signup.", "native.push.android."]) {
      expect(only).toContain(family)
      expect(real.keys.filter((k) => k.startsWith(family)).length).toBeGreaterThan(0)
    }
    expect(androidOnlyKeys(real)).toContain("native.signIn.createWorkspace")
  })
})
