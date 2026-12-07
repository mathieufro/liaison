// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { modelProviderNamedBy, parseSecretTarget } from "./targets"

describe("an api_key request that names a model provider", () => {
  // A walk: asked for "our OpenRouter key", the agent posted an api_key card (it mints a new
  // Liaison API key) labelled "OpenRouter API key". The person meant to paste a provider key.
  it("is refused, naming the byok request to make instead", () => {
    const r = parseSecretTarget({ kind: "api_key", target: { label: "OpenRouter API key" } })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain("kind byok, provider openrouter")
    const g = parseSecretTarget({ kind: "api_key", target: { label: "Google Gemini API key" } })
    expect(g.ok).toBe(false)
    if (!g.ok) expect(g.error).toContain("provider google")
  })

  it("names each provider by its usual words", () => {
    expect(modelProviderNamedBy("Claude key")).toBe("anthropic")
    expect(modelProviderNamedBy("OpenAI")).toBe("openai")
    expect(modelProviderNamedBy("Mistral API key")).toBe("mistral")
    expect(modelProviderNamedBy("Open Router")).toBe("openrouter")
  })

  it("keeps a Liaison key for anything else, a Google Sheets script included", () => {
    for (const label of ["Website form", "Google Sheets script", "Zapier"]) {
      expect(modelProviderNamedBy(label)).toBeNull()
      expect(parseSecretTarget({ kind: "api_key", target: { label } }).ok).toBe(true)
    }
  })
})
