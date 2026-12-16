// SPDX-License-Identifier: FSL-1.1-ALv2
// The app id is `shipping` everywhere the app names itself: manifest name, scopes, schema, routes, the
// app-id arguments its agent text tells the model to pass, and the record types / approval tool its code
// emits. The connection named `boxtal` (the Boxtal seller) keeps its name; only the app id moved.
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { DHL_PLUGIN_VERSION } from "./backends/dhl"
import { ORDER_RECORD_TYPE } from "./customs-documents"
import { SHIPMENT_RECORD_TYPE } from "./needed-documents"
import { CREATE_SHIPMENT_TOOL } from "./ui/ship-approval"

const MANIFEST_PATH = join(import.meta.dir, "..", "app.manifest.json")
const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as Record<string, unknown>

function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v)
  else if (Array.isArray(v)) for (const x of v) strings(x, out)
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
    out.push(k)
    strings(x, out)
  }
  return out
}

describe("app id", () => {
  it("is shipping", () => {
    expect(manifest.name).toBe("shipping")
  })

  it("no manifest string names the old app id", () => {
    const stale = strings(manifest).filter(
      (s) =>
        s.startsWith("boxtal:") ||
        s.includes("app_boxtal") ||
        s.includes("/boxtal/") ||
        s.includes("boxtal__") ||
        s.includes("app='boxtal'") ||
        s.includes('app="boxtal"') ||
        s.includes("kernel.appSettings.boxtal."),
    )
    expect(stale).toEqual([])
  })

  it("every connection is administered under a shipping scope", () => {
    const connections = (manifest.connections ?? {}) as Record<string, { adminScope?: string }>
    const names = Object.keys(connections)
    expect(names).toContain("boxtal")
    expect(names).toContain("dhl_express")
    for (const name of names) expect(connections[name]?.adminScope ?? "").toStartWith("shipping:")
  })

  it("the DHL plugin version follows the manifest version", () => {
    expect(manifest.version).toBe(DHL_PLUGIN_VERSION)
  })

  it("record types and the approval tool carry the app id", () => {
    expect(SHIPMENT_RECORD_TYPE).toBe("shipping:shipment")
    expect(ORDER_RECORD_TYPE).toBe("shipping:order")
    expect(CREATE_SHIPMENT_TOOL).toBe("shipping:create_shipment")
  })
})
