// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ANDROID_STRINGS_EN,
  ANDROID_STRINGS_FR,
  androidName,
  buildOutputs,
  escapeAndroid,
  IOS_INFOPLIST,
  IOS_LOCALIZABLE,
  KEYS_MANIFEST,
  type NativeDicts,
  pluralSuffixFor,
  runNativeI18n,
  toPlatformFormat,
} from "./native-i18n"

const dicts: NativeDicts = {
  en: {
    native: {
      greet: "Hello {{name}}, welcome to {{org}}",
      plain: "Don't panic & <relax>",
      percent: "{{n}} % done",
      files_one: "{{n}} file from {{who}}",
      files_other: "{{n}} files from {{who}}",
      camera: "Camera use",
    },
  },
  fr: {
    native: {
      greet: "{{org}} vous souhaite la bienvenue, {{name}}",
      plain: "Pas d'inquiétude & <détente>",
      percent: "{{n}} % fait",
      files_one: "{{n}} fichier de {{who}}",
      files_other: "{{n}} fichiers de {{who}}",
      camera: "Utilisation de l'appareil photo",
    },
  },
}

const manifest = {
  keys: ["native.greet", "native.plain", "native.percent", "native.files"],
  infoPlist: { NSCameraUsageDescription: "native.camera" },
}

describe("placeholder mapping", () => {
  it("numbers {{params}} by first appearance in English, on both platforms", () => {
    const order = ["name", "org"]
    expect(toPlatformFormat("Hello {{name}}, welcome to {{org}}", order, "ios")).toBe(
      "Hello %1$@, welcome to %2$@",
    )
    expect(toPlatformFormat("{{org}} vous souhaite la bienvenue, {{name}}", order, "android")).toBe(
      "%2$s vous souhaite la bienvenue, %1$s",
    )
  })

  it("formats the plural count as an integer and doubles a literal percent when there are args", () => {
    expect(toPlatformFormat("{{n}} % done", ["n"], "ios", "n")).toBe("%1$lld %% done")
    expect(toPlatformFormat("{{n}} % done", ["n"], "android", "n")).toBe("%1$d %% done")
    expect(toPlatformFormat("100 % sure", [], "ios")).toBe("100 % sure")
  })

  it("refuses a French string whose placeholders differ from the English", () => {
    const bad: NativeDicts = {
      en: { native: { greet: "Hello {{name}}" } },
      fr: { native: { greet: "Bonjour {{nom}}" } },
    }
    expect(() => buildOutputs({ keys: ["native.greet"], infoPlist: {} }, bad)).toThrow(/nom/)
  })
})

describe("Android escaping", () => {
  it("escapes apostrophes, quotes, XML specials and a leading @ or ?", () => {
    expect(escapeAndroid(`Don't "go" & <x>`)).toBe(`Don\\'t \\"go\\" &amp; &lt;x&gt;`)
    expect(escapeAndroid("@home")).toBe("\\@home")
    expect(escapeAndroid("?why")).toBe("\\?why")
    expect(escapeAndroid("a\\b\nc")).toBe("a\\\\b\\nc")
  })

  it("turns a dotted key into a resource name", () => {
    expect(androidName("native.onboarding.addressPrompt")).toBe("native_onboarding_addressPrompt")
    expect(androidName("cloud-billing.x")).toBe("cloud_billing_x")
  })

  it("writes escaped values into strings.xml", () => {
    const out = buildOutputs(manifest, dicts)
    const fr = out[ANDROID_STRINGS_FR]
    expect(fr).toContain(
      `<string name="native_plain">Pas d\\'inquiétude &amp; &lt;détente&gt;</string>`,
    )
    expect(fr).toContain(
      `<string name="native_greet">%2$s vous souhaite la bienvenue, %1$s</string>`,
    )
  })
})

describe("plural mapping", () => {
  it("French 0 takes the _one variant (CLDR), English 0 takes _other", () => {
    expect(pluralSuffixFor("fr", 0)).toBe("one")
    expect(pluralSuffixFor("fr", 1)).toBe("one")
    expect(pluralSuffixFor("fr", 2)).toBe("other")
    expect(pluralSuffixFor("en", 0)).toBe("other")
    expect(pluralSuffixFor("en", 1)).toBe("one")
  })

  it("maps _one/_other to Android <plurals> and xcstrings plural variations", () => {
    const out = buildOutputs(manifest, dicts)
    const fr = out[ANDROID_STRINGS_FR]
    expect(fr).toContain(`<plurals name="native_files">`)
    expect(fr).toContain(`<item quantity="one">%1$d fichier de %2$s</item>`)
    expect(fr).toContain(`<item quantity="other">%1$d fichiers de %2$s</item>`)
    const cat = JSON.parse(out[IOS_LOCALIZABLE])
    const plural = cat.strings["native.files"].localizations.fr.variations.plural
    expect(plural.one.stringUnit.value).toBe("%1$lld fichier de %2$@")
    expect(plural.other.stringUnit.value).toBe("%1$lld fichiers de %2$@")
    // The variant French 0 selects is the _one text.
    expect(plural[pluralSuffixFor("fr", 0)].stringUnit.value).toContain("fichier de")
    expect(plural[pluralSuffixFor("fr", 0)].stringUnit.value).not.toContain("fichiers")
  })
})

describe("catalog shapes", () => {
  it("puts usage descriptions in InfoPlist.xcstrings under the plist key", () => {
    const out = buildOutputs(manifest, dicts)
    const info = JSON.parse(out[IOS_INFOPLIST])
    expect(info.sourceLanguage).toBe("en")
    expect(info.strings.NSCameraUsageDescription.localizations.fr.stringUnit.value).toBe(
      "Utilisation de l'appareil photo",
    )
    expect(out[ANDROID_STRINGS_EN]).not.toContain("Camera use")
  })

  it("refuses a manifest key missing from English", () => {
    expect(() => buildOutputs({ keys: ["native.nope"], infoPlist: {} }, dicts)).toThrow(
      /native\.nope/,
    )
  })
})

describe("--check", () => {
  let root = ""
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
    root = ""
  })

  function fixture(): string {
    const dir = mkdtempSync(join(tmpdir(), "native-i18n-"))
    for (const lang of ["en", "fr"] as const) {
      const p = join(dir, "packages/shared/src/i18n/locales", lang)
      mkdirSync(p, { recursive: true })
      writeFileSync(join(p, "native.json"), JSON.stringify(dicts[lang].native, null, 2))
    }
    mkdirSync(join(dir, "apps/native/strings"), { recursive: true })
    writeFileSync(join(dir, KEYS_MANIFEST), JSON.stringify(manifest, null, 2))
    return dir
  }

  it("passes after generating, fails after an English edit without regenerating", () => {
    root = fixture()
    expect(runNativeI18n(root, { check: true }).ok).toBe(false)
    expect(runNativeI18n(root, { check: false }).ok).toBe(true)
    expect(runNativeI18n(root, { check: true }).ok).toBe(true)

    const enPath = join(root, "packages/shared/src/i18n/locales/en/native.json")
    const en = JSON.parse(readFileSync(enPath, "utf8"))
    en.plain = "Keep calm"
    writeFileSync(enPath, JSON.stringify(en, null, 2))
    const res = runNativeI18n(root, { check: true })
    expect(res.ok).toBe(false)
    expect(res.drift).toContain(IOS_LOCALIZABLE)
    expect(res.drift).toContain(ANDROID_STRINGS_EN)
  })
})
