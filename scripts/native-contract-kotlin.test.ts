// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native contract's Kotlin generator: a fixture schema renders to golden
// Kotlin (enum fallback, discriminated union, optional/nullable, nested
// arrays), the output is stable, and --check fails on drift.
import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { drift, generate, loadOpenApi, write } from "./native-contract-kotlin"

const FIXTURES = join(import.meta.dir, "fixtures/native-contract-kotlin")
const GOLDEN = join(FIXTURES, "golden")
const tmp = mkdtempSync(join(tmpdir(), "native-contract-kotlin-"))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

const files = generate(loadOpenApi(join(FIXTURES, "openapi.json"))).files
const goldenName = (rel: string) => join(GOLDEN, rel.replaceAll("/", "__"))

describe("native contract kotlin generator", () => {
  test("matches the golden files", () => {
    if (process.env.UPDATE_GOLDEN === "1") {
      for (const [rel, content] of files) writeFileSync(goldenName(rel), content)
    }
    for (const [rel, content] of files) {
      expect(existsSync(goldenName(rel))).toBe(true)
      expect(content).toBe(readFileSync(goldenName(rel), "utf8"))
    }
  })

  test("maps enums with a fallback, discriminated unions, nullable and nested arrays", () => {
    const widgets = files.get("commonMain/kotlin/sh/liaison/core/contract/Widgets.kt") ?? ""
    expect(widgets).toContain('UNKNOWN("")')
    expect(widgets).toContain('@JsonClassDiscriminator("type")')
    expect(widgets).toContain("sealed interface")
    expect(widgets).toContain("val note: String? = null")
    expect(widgets).toContain("val tags: List<List<Long>>")
    expect(widgets).toContain("val free: JsonElement? = null")
    expect(widgets).toContain(
      "typealias ListWidgetsResponse = PagedEnvelope<List<ListWidgetsDataItem>, PageMeta>",
    )
  })

  test("types a bare body as itself and a refusal body per status", () => {
    const pub =
      generate(loadOpenApi()).files.get("commonMain/kotlin/sh/liaison/core/contract/Public.kt") ??
      ""
    expect(pub).toContain("sealed interface OpenClientActionResponse")
    expect(pub).toContain("data class SendClientActionCodeResponse(")
    expect(pub).not.toContain("typealias SendClientActionCodeResponse = Envelope<")
    expect(pub).toMatch(/typealias SendClientActionCodeError409 = /)
    expect(pub).toMatch(/typealias DecideClientActionError503 = /)
  })

  test("is deterministic", () => {
    const again = generate(loadOpenApi(join(FIXTURES, "openapi.json"))).files
    expect([...again]).toEqual([...files])
  })

  test("--check logic reports drift and passes when current", () => {
    write(files, tmp)
    expect(drift(files, tmp)).toEqual([])
    const first = [...files.keys()][0]
    writeFileSync(join(tmp, first), "// edited\n")
    expect(drift(files, tmp)).toEqual([`${first} is stale`])
    rmSync(join(tmp, first))
    expect(drift(files, tmp)).toEqual([`${first} is missing`])
  })
})
