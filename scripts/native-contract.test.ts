// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native contract generator: the committed document is current, a schema
// edit without regeneration is caught by --check, and the output is stable.
import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import {
  contractDrift,
  loadContracts,
  OPENAPI_FILE,
  readRouteList,
  renderNativeContract,
  sortKeys,
} from "./native-contract"

const ROOT = join(import.meta.dir, "..")
const tmp = mkdtempSync(join(tmpdir(), "native-contract-"))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

const list = readRouteList()
const contracts = await loadContracts(list)

function runCli(args: string[]) {
  const proc = Bun.spawnSync(["bun", "run", "scripts/native-contract.ts", ...args], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  })
  return { code: proc.exitCode, out: `${proc.stdout.toString()}${proc.stderr.toString()}` }
}

describe("native:contract --check", () => {
  test("the committed openapi.json matches the registered schemas", () => {
    expect(
      contractDrift(renderNativeContract(list, contracts), readFileSync(OPENAPI_FILE, "utf8")),
    ).toBeNull()
    const cli = runCli(["--check"])
    expect(cli.out).toContain("is current")
    expect(cli.code).toBe(0)
  })

  test("editing a registered response schema without regenerating fails the check", () => {
    const committed = readFileSync(OPENAPI_FILE, "utf8")
    // The login answer gains a required field; nobody reran the generator.
    const edited = contracts.map((c) =>
      c.operationId === "login"
        ? { ...c, response: z.object({ accessToken: z.string(), expiresIn: z.number() }) }
        : c,
    )
    const drift = contractDrift(renderNativeContract(list, edited), committed)
    expect(drift).toContain("stale")
  })

  test("the CLI check exits 1 on a stale file and names the fix", () => {
    const stale = join(tmp, "stale.json")
    writeFileSync(stale, readFileSync(OPENAPI_FILE, "utf8").replace('"login"', '"signIn"'))
    const cli = runCli(["--check", "--out", stale])
    expect(cli.code).toBe(1)
    expect(cli.out).toContain("bun run native:contract")
    const missing = runCli(["--check", "--out", join(tmp, "absent.json")])
    expect(missing.code).toBe(1)
  })

  test("a listed route with no registration is refused", async () => {
    await expect(
      loadContracts({
        ...list,
        routes: [
          ...list.routes,
          { method: "GET", path: "/api/nowhere", source: list.routes[0].source },
        ],
      }),
    ).rejects.toThrow("listed but not registered: GET /api/nowhere")
  })
})

describe("native:contract output", () => {
  const rendered = renderNativeContract(list, contracts)

  test("is byte-stable across renders and registration order", () => {
    expect(renderNativeContract(list, contracts)).toBe(rendered)
    expect(renderNativeContract(list, [...contracts].reverse())).toBe(rendered)
  })

  test("has its keys sorted at every level", () => {
    expect(`${JSON.stringify(sortKeys(JSON.parse(rendered)), null, 2)}\n`).toBe(rendered)
  })

  test("wraps each answer in the {data} envelope with the declared status", () => {
    const doc = JSON.parse(rendered)
    const login = doc.paths["/api/auth/login"].post
    const schema = login.responses["200"].content["application/json"].schema
    expect(schema.required).toEqual(["data"])
    expect(schema.properties.data.anyOf).toHaveLength(2)
    expect(login.requestBody.content["application/json"].schema.required).toEqual([
      "email",
      "password",
    ])
    expect(Object.keys(doc.paths["/api/push/tokens"].post.responses)).toContain("201")
    expect(doc.paths["/api/push/tokens"].delete.responses["204"].content).toBeUndefined()
    expect(doc.paths["/api/users/me"].get.security).toEqual([{ bearer: [] }])
    expect(Object.keys(doc.paths).length).toBe(10)
  })
})
