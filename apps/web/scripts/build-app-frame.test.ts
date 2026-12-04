// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The mobile shell's frame document (app-frame.html in the native build): the
// same runtime the desktop shell serves, under the same policy, written as a
// file because the phone serves its page from local files.

import { appFrameDocument, appFramePolicy } from "@liaison/shared"
import { describe, expect, it } from "vitest"
import { compileFrameStylesheet, frameDocumentNonce, frameStylesheet } from "./build-app-frame"

const directive = (policy: string, name: string) =>
  policy
    .split(";")
    .map((d) => d.trim())
    .find((d) => d.startsWith(`${name} `))

describe("the mobile frame document", () => {
  it("runs only its nonced runtime and the blobs it makes, and reaches no network", () => {
    const policy = appFramePolicy("n0nce")
    expect(directive(policy, "default-src")).toBe("default-src 'none'")
    expect(directive(policy, "script-src")).toBe("script-src 'nonce-n0nce' blob:")
    expect(directive(policy, "connect-src")).toBe("connect-src 'none'")
    expect(directive(policy, "img-src")).toBe("img-src data: blob:")
    expect(directive(policy, "frame-src")).toBe("frame-src 'none'")
    expect(directive(policy, "form-action")).toBe("form-action 'none'")
    expect(policy).not.toContain("'self'")
    expect(policy).not.toContain("unsafe-eval")
  })

  it("puts the policy before the runtime, which cannot close its own script element", () => {
    const html = appFrameDocument("a('</script><script>b()')", "n0nce")
    const meta = html.indexOf('http-equiv="Content-Security-Policy"')
    const script = html.indexOf('<script nonce="n0nce">')
    expect(meta).toBeGreaterThan(-1)
    expect(script).toBeGreaterThan(meta)
    expect(html).not.toContain("a('</script>")
    expect(html).toContain('<meta name="referrer" content="no-referrer" />')
    expect(html).toContain('<div id="app"></div>')
  })

  it("matches the desktop shell's frame policy", async () => {
    const { readFileSync } = await import("node:fs")
    const path = await import("node:path")
    // Run from apps/web, as every web unit test is.
    const rust = readFileSync(
      path.resolve(process.cwd(), "../desktop/src-tauri/src/app_frame.rs"),
      "utf8",
    )
    for (const d of appFramePolicy("x").split("; ")) {
      // The nonce is per response there; frame-ancestors is a header only.
      if (d.startsWith("script-src")) continue
      expect(rust).toContain(`"${d}"`)
    }
  })
})

describe("the frame document's nonce", () => {
  // Two builds of one commit must emit the same bytes (signed shell builds are
  // compared file by file), so the nonce comes from the runtime, not from chance.
  it("is the same for the same runtime and differs for another", () => {
    const a = frameDocumentNonce("(()=>{})()")
    expect(a).toMatch(/^[0-9a-f]{36}$/)
    expect(frameDocumentNonce("(()=>{})()")).toBe(a)
    expect(frameDocumentNonce("(()=>{1})()")).not.toBe(a)
  })
})

describe("the native frame stylesheet", () => {
  it("is the web app's own CSS: both themes' variables, the base text, no font faces", async () => {
    const css = await compileFrameStylesheet()
    // Dark is the root's; light is data-theme's, which the frame runtime sets from appearance.
    expect(css).toMatch(/:root[^{]*\{[^}]*--color-bg:#111113/)
    expect(css).toMatch(
      /\[data-theme=["']?light["']?\]\{[^}]*color-scheme:light[^}]*--color-bg:#fafafa/,
    )
    expect(css).toContain("color-scheme:dark")
    expect(css).toMatch(/body\{[^}]*color:var\(--color-text\)/)
    expect(css).not.toContain("@font-face")
    expect(css).not.toMatch(/url\(["']?\/?assets\//)
  }, 60_000)

  it("drops font faces and keeps every other rule", () => {
    expect(
      frameStylesheet('@font-face{font-family:"G";src:url(/a.woff2)}a{color:red}@font-face {x:y}'),
    ).toBe("a{color:red}")
  })
})
