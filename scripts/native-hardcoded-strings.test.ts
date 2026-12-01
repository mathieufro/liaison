// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { scanSource } from "./native-hardcoded-strings"

const keys = new Set(["native.onboarding.connectAction"])

describe("native hard-coded strings lint", () => {
  it('flags Text("Hello") in Swift', () => {
    const src = `struct V: View {\n  var body: some View {\n    Text("Hello")\n  }\n}\n`
    const found = scanSource("V.swift", src, keys)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ line: 3, literal: "Hello" })
  })

  it("flags other SwiftUI copy sites and verbatim text", () => {
    const src = [
      `Button("Save") { }`,
      `.navigationTitle("Inbox")`,
      `Label("Mail", systemImage: "envelope")`,
      `Text(verbatim: "Hi there")`,
      `.accessibilityLabel("Close")`,
    ].join("\n")
    expect(scanSource("V.swift", src, keys).map((f) => f.literal)).toEqual([
      "Save",
      "Inbox",
      "Mail",
      "Hi there",
      "Close",
    ])
  })

  it("accepts generated-key usage in Swift", () => {
    const src = [
      `Text("native.onboarding.connectAction")`,
      `Text(String(localized: "native.onboarding.connectAction"))`,
      `Text(.nativeOnboardingConnectAction)`,
      `Text(L10n.connect)`,
      `Image(systemName: "envelope")`,
      `Text("")`,
      `Text("42")`,
    ].join("\n")
    expect(scanSource("V.swift", src, keys)).toEqual([])
  })

  it('flags Text("Hello") and Text(text = "Hello") in Kotlin', () => {
    const src = `@Composable\nfun S() {\n  Text("Hello")\n  Text(text = "Hello")\n}\n`
    const found = scanSource("S.kt", src, keys)
    expect(found.map((f) => [f.line, f.literal])).toEqual([
      [3, "Hello"],
      [4, "Hello"],
    ])
  })

  it("flags Compose content descriptions and labels", () => {
    const src = `Icon(Icons.Default.Close, contentDescription = "Close")\nOutlinedTextField(value = v, onValueChange = {}, label = { Text("Email") })`
    expect(scanSource("S.kt", src, keys).map((f) => f.literal)).toEqual(["Close", "Email"])
  })

  it("accepts generated-key usage in Kotlin", () => {
    const src = [
      `Text(stringResource(R.string.native_onboarding_connectAction))`,
      `Text(text = stringResource(R.string.native_onboarding_connectAction))`,
      `Text(pluralStringResource(R.plurals.native_files, n, n))`,
      `Icon(Icons.Default.Close, contentDescription = null)`,
      `Modifier.testTag("connect")`,
    ].join("\n")
    expect(scanSource("S.kt", src, keys)).toEqual([])
  })

  it("accepts a literal whose only letters are interpolated code, and still flags copy around it", () => {
    const keys = new Set<string>()
    expect(scanSource("a.swift", 'Text(verbatim: "\\(day.day)")', keys)).toEqual([])
    expect(scanSource("a.kt", 'Text(text = "${count}")', keys)).toEqual([])
    expect(
      scanSource("a.swift", 'Text(verbatim: "Day \\(day.day)")', keys).map((f) => f.literal),
    ).toEqual(["Day \\(day.day)"])
  })

  it("skips a line marked native-i18n-ignore and comments", () => {
    const src = `Text("Debug") // native-i18n-ignore: developer screen\n// Text("Old")\n`
    expect(scanSource("S.kt", src, keys)).toEqual([])
  })

  it("flags a Swift copy literal on the line after the call", () => {
    const src = `Button(\n  "Save",\n  action: save\n)\nText(\n  verbatim:\n    "Hi there"\n)\n`
    expect(scanSource("V.swift", src, keys).map((f) => [f.line, f.literal])).toEqual([
      [2, "Save"],
      [7, "Hi there"],
    ])
  })

  it("flags a Kotlin copy literal on the line after the call", () => {
    const src = `Text(\n    text = "Hello",\n    modifier = Modifier.padding(8.dp),\n)\nIcon(\n  Icons.Default.Close,\n  contentDescription =\n    "Close",\n)\n`
    expect(scanSource("S.kt", src, keys).map((f) => [f.line, f.literal])).toEqual([
      [2, "Hello"],
      [8, "Close"],
    ])
  })

  it("skips block comments spanning lines", () => {
    const src = `/*\n Text("Old")\n*/\nText(stringResource(R.string.native_x))\n`
    expect(scanSource("S.kt", src, keys)).toEqual([])
  })
})
