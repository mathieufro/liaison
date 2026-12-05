// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native conformance fixture (apps/native/parity/fixture-app): a real app package
// the runtime would register, covering what the parity gate needs (three tab types,
// a detail view, a slot contribution, a custom settings block, a page, every
// declarative block kind), its N+1 variants, and recorded expectations for every
// host method and control message of the frame protocol, plus the hostile cases.
// Never in the catalogue.
import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { SETTINGS_SCHEMA_VERSION, validateManifest } from "@liaison/app-sdk"
import { firstPartyOnlyToolKeyErrors, validateAppManifest } from "~/modules/apps/contract"
import { settingsNamedTools } from "~/modules/apps/settings-routes"
import { type LoadCall, loadPhases } from "../../../../../apps/native/parity/fixture-app/load-order"

const ROOT = join(import.meta.dir, "..", "..", "..", "..", "..")
const FIXTURE = join(ROOT, "apps/native/parity/fixture-app")
const read = (rel: string) => readFileSync(join(FIXTURE, rel), "utf8")
type Json = any
const manifest = JSON.parse(read("app.manifest.json")) as Json
const expectations = JSON.parse(read("expectations.json")) as {
  calls: Array<{ method: string; view: string }>
  controls: Array<{ kind: string }>
  legacy: Array<{ type: string }>
  hostile: Array<{ id: string; guard: string }>
}
const ui = read("ui.tsx")
const protocol = readFileSync(join(ROOT, "apps/web/src/app-frame/protocol.ts"), "utf8")

function registrationErrors(m: unknown): string[] {
  const result = validateAppManifest(m)
  return [
    ...(result.success ? [] : [result.error ?? "invalid manifest"]),
    ...firstPartyOnlyToolKeyErrors(m),
  ]
}

/** FRAME_METHODS, read from the protocol file (the web code is not imported here). */
function frameMethods(): string[] {
  const body = /export const FRAME_METHODS = \[([\s\S]*?)\] as const/.exec(protocol)?.[1] ?? ""
  return [...body.matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1] as string)
}

/** Every `kind` of the frame protocol's two unions. */
function messageKinds(): string[] {
  return [...new Set([...protocol.matchAll(/kind: "([A-Za-z]+)"/g)].map((m) => m[1] as string))]
}

describe("the parity fixture app", () => {
  it("registers: the runtime's manifest schema and the package format accept it", () => {
    expect(registrationErrors(manifest)).toEqual([])
    expect(() => validateManifest(manifest)).not.toThrow()
  })

  it("is never in the catalogue", () => {
    const catalog = join(ROOT, "app-catalog/catalog.json")
    if (existsSync(catalog)) expect(readFileSync(catalog, "utf8")).not.toContain(manifest.name)
    expect(existsSync(join(ROOT, "bundled-apps", manifest.name))).toBe(false)
  })

  it("declares what the gate needs: 3 tabs, 1 detail, 1 slot, 1 custom block, 1 page", () => {
    expect(Object.keys(manifest.views.tabTypes)).toHaveLength(3)
    expect(Object.keys(manifest.views.detail)).toHaveLength(1)
    expect(Object.keys(manifest.contributions)).toHaveLength(1)
    expect(Object.keys(manifest.pages)).toHaveLength(1)
    const blocks = manifest.settings.sections.flatMap((s: { blocks: unknown[] }) => s.blocks)
    expect(blocks.filter((b: { block: string }) => b.block === "custom")).toHaveLength(1)
    expect(new Set(blocks.map((b: { block: string }) => b.block))).toEqual(
      new Set(["field", "list", "tree", "custom", "connections", "appSecrets"]),
    )
    // Every field source kind: settings, config and a tool pair; options and optionsTool.
    const fields = blocks.filter((b: { block: string }) => b.block === "field")
    expect(fields.some((f: Json) => f.source === undefined)).toBe(true)
    expect(fields.some((f: Json) => f.source === "config")).toBe(true)
    expect(fields.some((f: Json) => typeof f.source === "object")).toBe(true)
    expect(fields.some((f: Json) => f.optionsTool)).toBe(true)
  })

  it("every tool its settings page names exists, with a handler the package exports", () => {
    const handlers = read("handlers.ts")
    const named = settingsNamedTools(manifest.settings.sections)
    for (const tool of named) {
      const decl = manifest.tools[tool]
      expect({ tool, declared: decl !== undefined }).toEqual({ tool, declared: true })
      expect(handlers).toContain(`export async function ${decl.handler}(`)
    }
  })

  it("exports every component its manifest names", () => {
    const components = [
      ...Object.values<{ component: string }>(manifest.views.tabTypes).map((t) => t.component),
      ...Object.values<{ component: string }>(manifest.views.detail).map((t) => t.component),
      ...Object.values<{ component: string }>(manifest.contributions).map((t) => t.component),
      manifest.views.activityBar.icon,
      ...manifest.settings.sections
        .flatMap((s: { blocks: Array<{ block: string; component?: string }> }) => s.blocks)
        .filter((b: { block: string }) => b.block === "custom")
        .map((b: { component: string }) => b.component),
    ]
    for (const c of components) expect(ui).toContain(`export function ${c}(`)
  })

  it("records an expectation for every host method and every control message", () => {
    const methods = frameMethods()
    expect(methods.length).toBeGreaterThan(15)
    expect(expectations.calls.map((c) => c.method).sort()).toEqual([...methods].sort())
    expect(expectations.controls.map((c) => c.kind).sort()).toEqual(messageKinds().sort())
    expect(expectations.legacy.map((l) => l.type).sort()).toEqual(["closeTab", "openTab", "toast"])
    for (const c of expectations.calls) {
      expect(ui).toContain(c.view)
    }
  })

  it("runs the calls that open another screen last, once every other call is answered", () => {
    // A phone pushes the opened screen over the calls view and closes its frame: an answer
    // still on its way (invokeTool, fetchBlob, approvals) would be lost and the gate red.
    const leaving = ["navigate", "openTab", "openRecord", "openApprovals"]
    const calls = expectations.calls as LoadCall[]
    expect(
      calls
        .filter((c) => c.leavesView)
        .map((c) => c.method)
        .sort(),
    ).toEqual([...leaving].sort())
    const phases = loadPhases(calls, "FixtureCalls")
    expect(phases).toHaveLength(2)
    expect([...(phases[1] ?? [])].sort()).toEqual([...leaving].sort())
    for (const m of [
      "invokeTool",
      "fetchBlob",
      "listDocumentTemplates",
      "printDocuments",
      "listMyApprovals",
    ]) {
      expect(phases[0]).toContain(m)
    }
    const onLoad = calls
      .filter((c) => c.view === "FixtureCalls" && c.onLoad !== false)
      .map((c) => c.method)
    expect(phases.flat().sort()).toEqual(onLoad.sort())
    expect(ui).toContain('loadPhases(expectations.calls, "FixtureCalls")')
  })

  it("the hostile view tries every 4.7.2 guard case", () => {
    const guards = new Set(expectations.hostile.map((h) => h.guard))
    for (const g of ["4.7.2-1", "4.7.2-2", "4.7.2-4", "4.7.2-5", "4.7.2-6", "4.7.2-7"]) {
      expect({ guard: g, covered: guards.has(g) }).toEqual({ guard: g, covered: true })
    }
    for (const h of expectations.hostile) expect(ui).toContain(`"${h.id}"`)
  })

  it("its N+1 variants differ only in what they need, and stay valid manifests", () => {
    const schemaNext = JSON.parse(read("variants/requires-settings-schema-next.json"))
    expect(schemaNext.requires.settingsSchema).toBe(SETTINGS_SCHEMA_VERSION + 1)
    const hostNext = JSON.parse(read("variants/host-range-next.json"))
    expect(hostNext.host).toBe(`^${Number(/\^(\d+)/.exec(manifest.host)?.[1]) + 1}`)
    for (const overlay of [schemaNext, hostNext]) {
      const { $comment: _c, ...rest } = overlay
      expect(registrationErrors({ ...manifest, ...rest })).toEqual([])
    }
  })
})
