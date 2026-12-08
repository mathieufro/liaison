// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The manifest validates, every handler it names is exported (build round
// trip), the client's hosts are all allowed domains, and the user agent names
// the manifest version.
import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { packageManifestSchema } from "@liaison/app-sdk"
import * as bundle from "../handlers"
import { APP_VERSION, ENVIRONMENTS, hostFor, LWA_TOKEN_URL, REGIONS, SPAPI_AUTH } from "./client"

interface Manifest {
  name: string
  version: string
  tools: Record<
    string,
    { handler: string; readOnly?: boolean; gated?: boolean; params: Record<string, unknown> }
  >
  connections: Record<
    string,
    { allowedDomains: string[]; credentialFields: Array<{ name: string }> }
  >
}

const MANIFEST = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "app.manifest.json"), "utf8"),
) as Manifest

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

describe("amazon-seller app.manifest.json", () => {
  it("validates against packageManifestSchema", () => {
    const r = packageManifestSchema.safeParse(MANIFEST)
    if (!r.success) console.error(JSON.stringify(r.error.issues, null, 2))
    expect(r.success).toBe(true)
  })

  it("every tool handler is exported from the bundle, and the app ships no UI", () => {
    const exported = bundle as Record<string, unknown>
    for (const [name, tool] of Object.entries(MANIFEST.tools)) {
      expect(typeof exported[tool.handler], `${name} -> ${tool.handler}`).toBe("function")
    }
    expect(existsSync(join(import.meta.dir, "..", "ui.tsx"))).toBe(false)
  })

  it("is read-only: every tool readOnly, none gated", () => {
    for (const tool of Object.values(MANIFEST.tools)) {
      expect(tool.readOnly).toBe(true)
      expect(tool.gated).toBeUndefined()
    }
  })

  it("declares no opaque object or array params", () => {
    for (const [name, tool] of Object.entries(MANIFEST.tools)) {
      const props = isObj(tool.params.properties) ? tool.params.properties : {}
      for (const [k, v] of Object.entries(props)) {
        if (isObj(v) && v.type === "array") expect(isObj(v.items), `${name}.${k}`).toBe(true)
        if (isObj(v) && v.type === "object") expect(isObj(v.properties), `${name}.${k}`).toBe(true)
      }
    }
  })

  it("allows exactly the token endpoint and every regional host, live and sandbox", () => {
    const conn = MANIFEST.connections[SPAPI_AUTH.connection]!
    const hosts = [new URL(LWA_TOKEN_URL).host]
    for (const r of REGIONS) for (const e of ENVIRONMENTS) hosts.push(new URL(hostFor(r, e)).host)
    expect([...conn.allowedDomains].sort()).toEqual(hosts.sort())
    const fields = conn.credentialFields.map((f) => f.name)
    for (const f of SPAPI_AUTH.exchange.fields) expect(fields).toContain(f)
  })

  it("the user agent's version is the manifest's", () => {
    expect(APP_VERSION).toBe(MANIFEST.version)
  })
})
