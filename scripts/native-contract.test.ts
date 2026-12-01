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
    // The signed-out phone's unregister takes the receipt credential, never a session.
    expect(doc.paths["/api/push/unregister"].post.security).toEqual([{ receipt: [] }])
    expect(doc.components.securitySchemes.receipt.scheme).toBe("bearer")
    expect(Object.keys(doc.paths).length).toBe(new Set(list.routes.map((r) => r.path)).size)
  })

  test("a route with two success statuses lists both; meta is declared beside data", () => {
    const doc = JSON.parse(rendered)
    const dm = doc.paths["/api/threads/dm"].post.responses
    expect(Object.keys(dm).sort()).toEqual(["200", "201", "default"])
    const list = doc.paths["/api/threads"].get.responses["200"].content["application/json"].schema
    expect(list.properties.meta.required).toEqual(["cursor", "hasMore"])
  })

  test("a declared refusal lists its status and its error codes (refresh: 409 REFRESH_RACE)", () => {
    const doc = JSON.parse(rendered)
    const refresh = doc.paths["/api/auth/refresh"].post.responses
    expect(Object.keys(refresh).sort()).toEqual(["200", "409", "default"])
    const schema = refresh["409"].content["application/json"].schema
    expect(schema.properties.error.properties.code.enum).toEqual(["REFRESH_RACE"])
    expect(schema.properties.error.required).toEqual(["message", "code"])
  })

  test("a bare route answers its body without the envelope, its refusals with their own bodies", () => {
    const doc = JSON.parse(rendered)
    const code = doc.paths["/api/public/client-actions/code"].post.responses
    expect(code["202"]["x-liaison-bare"]).toBe(true)
    expect(code["202"].content["application/json"].schema.required).toEqual(["sent_to", "next_at"])
    expect(code["409"]["x-liaison-error-body"]).toBe(true)
    expect(code["409"].content["application/json"].schema.properties.error.required).toEqual([
      "code",
    ])
    expect(code["503"].content["application/json"].schema.properties.state.const).toBe("down")
    // JSON or bytes: the page list as JSON, the PDF and page pictures as bytes.
    const doc200 = doc.paths["/api/public/client-actions/document"].post.responses["200"].content
    expect(Object.keys(doc200).sort()).toEqual([
      "application/json",
      "application/pdf",
      "image/webp",
    ])
    expect(doc200["application/pdf"].schema).toEqual({ format: "binary", type: "string" })
  })

  test("an event-stream route names its events and their data", () => {
    const doc = JSON.parse(rendered)
    const ok = doc.paths["/api/agent/turns/{turnId}/events"].get.responses["200"]
    expect(Object.keys(ok.content)).toEqual(["text/event-stream"])
    expect(Object.keys(ok["x-liaison-sse-events"]).sort()).toEqual([
      "attached",
      "done",
      "error",
      "restart",
      "rewind",
      "text-delta",
    ])
  })

  test("publishes the realtime frames as x-liaison-ws components, unions by discriminator", () => {
    const { schemas } = JSON.parse(rendered).components
    expect(schemas.WsClientFrame["x-liaison-ws"]).toBe("client-to-server")
    expect(schemas.WsServerFrame["x-liaison-ws"]).toBe("server-to-client")
    expect(schemas.WsCloseCode["x-liaison-ws-names"].SESSION_INVALIDATED).toBe(4010)
    const delta = schemas.WsAgentStreamEvent.oneOf.find(
      (b: { properties: { action: { const: string } } }) => b.properties.action.const === "delta",
    )
    // D11: seq, or unsequenced: true on a frame Redis failed to record.
    expect(delta.properties.data.required ?? []).not.toContain("seq")
    expect(delta.properties.data.anyOf).toEqual([
      { required: ["seq"] },
      { required: ["unsequenced"] },
    ])
  })

  test("publishes the native push payloads as x-liaison-push components", () => {
    const { schemas } = JSON.parse(rendered).components
    expect(schemas.NativePushFcmData["x-liaison-push"]).toBe("fcm")
    expect(schemas.NativePushFcmData.required).toEqual(
      expect.arrayContaining(["type", "deepLink", "badgeCount", "server", "group"]),
    )
    expect(schemas.NativePushFcmData.required).not.toContain("title")
    expect(schemas.NativePushApns["x-liaison-push"]).toBe("apns")
    expect(schemas.NativePushApns.properties.aps.required).toContain("category")
  })

  test("lists every success status of a route that answers several, the usual one first", () => {
    const doc = JSON.parse(rendered)
    const start = doc.paths["/api/threads/{threadId}/calls"].post
    expect(Object.keys(start.responses)).toEqual(["200", "201", "default"])
    expect(start.responses["201"]).toEqual(start.responses["200"])
  })

  test("declares path parameters, request headers and a raw upload body", () => {
    const doc = JSON.parse(rendered)
    const transcript = doc.paths["/api/agent/routines/{id}/runs/{runId}/messages"].get
    expect(
      transcript.parameters.map((p: { name: string; in: string }) => `${p.in}:${p.name}`),
    ).toEqual(["path:id", "path:runId"])
    expect(transcript.parameters[1].schema.format).toBe("uuid")
    // A Hono `:param{regex}` path renders as a plain OpenAPI parameter.
    expect(doc.paths["/api/settings/ai/models/{key}"].delete).toBeDefined()
    const chunk = doc.paths["/api/calls/{id}/chunks"].post
    const headers = chunk.parameters.filter((p: { in: string }) => p.in === "header")
    expect(headers.map((p: { name: string }) => p.name)).toContain("x-call-seq")
    expect(headers.find((p: { name: string }) => p.name === "x-call-final").required).toBe(false)
    expect(headers.find((p: { name: string }) => p.name === "x-call-device").required).toBe(true)
    expect(Object.keys(chunk.requestBody.content).sort()).toEqual(["audio/mp4", "audio/webm"])
    expect(chunk.requestBody.content["audio/webm"].schema.format).toBe("binary")
    // A static path has no parameters at all.
    expect(doc.paths["/api/users/me"].get.parameters).toBeUndefined()
  })
  test("a route that declares no headers, path or query parameters or raw body renders as before them", () => {
    const doc = JSON.parse(rendered)
    const plain = contracts.filter(
      (c) =>
        !c.headers &&
        !c.pathParams &&
        !c.query &&
        (c.requestBody === undefined || "_zod" in (c.requestBody as object)),
    )
    // Every route of the native apps' first slice (auth, threads, agent, approvals, files, push).
    expect(plain.length).toBeGreaterThanOrEqual(30)
    for (const c of plain) {
      const op = doc.paths[c.path.replace(/:([A-Za-z0-9_]+)/g, "{$1}")][c.method.toLowerCase()]
      expect(op.parameters).toBeUndefined()
      if (op.requestBody) expect(Object.keys(op.requestBody.content)).toEqual(["application/json"])
      // Declaring the new fields adds parameters and nothing else.
      const typed = renderNativeContract(list, [
        { ...c, headers: z.object({ "x-probe": z.string() }) },
      ])
      const typedOp =
        JSON.parse(typed).paths[c.path.replace(/:([A-Za-z0-9_]+)/g, "{$1}")][c.method.toLowerCase()]
      const { parameters, ...rest } = typedOp
      expect(parameters).toEqual([
        { in: "header", name: "x-probe", required: true, schema: { type: "string" } },
      ])
      expect(rest).toEqual(op)
    }
  })
})
