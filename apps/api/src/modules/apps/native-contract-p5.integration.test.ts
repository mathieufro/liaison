// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The settings routes the native apps call for connectors and MCP servers (the app
// catalogue, the workspace's apps, app connections, mcp-manager at
// /api/mcp-manager) and a parent's files, asked as a native app asks them: under
// test every answer of a registered route is checked against its declared
// contract (lib/native-contract.ts), so a 2xx here is a contract-shaped answer and
// a declared refusal carries a declared code.
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test"
import { app } from "~/app"
import * as minimal from "~/seed/tiers/minimal"
import { nativeRequest } from "~/tests/helpers/native-request"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

setDefaultTimeout(120_000)

let admin: minimal.Session

async function ask(method: string, path: string, json?: unknown) {
  const res = await nativeRequest(app, `/api${path}`, {
    method,
    token: admin.bearer,
    ...(json !== undefined ? { json } : {}),
  })
  const text = await res.text()
  return {
    status: res.status,
    body:
      text === "" ? null : (JSON.parse(text) as { data?: any; error?: any } & Record<string, any>),
  }
}

/** A 2xx answer: its `data`, or the whole body of a route that answers bare. */
async function ok(method: string, path: string, json?: unknown, status = 200): Promise<any> {
  const a = await ask(method, path, json)
  expect({ route: `${method} ${path}`, status: a.status, error: a.body?.error }).toEqual({
    route: `${method} ${path}`,
    status,
    error: undefined,
  })
  return a.body && "data" in a.body ? a.body.data : a.body
}

async function refresh(): Promise<void> {
  admin = await minimal.sessionOf({ id: admin.userId, orgId: admin.orgId })
}

beforeAll(async () => {
  await acquireTestLock()
  admin = await minimal.adminSession((await createTestOrg()).id)
})
afterAll(releaseTestLock)

describe("connector and MCP settings routes answer their native contract", () => {
  it("the app catalogue and the workspace's apps", async () => {
    const registry = await ok("GET", "/app-catalog")
    expect(registry.length).toBeGreaterThan(0)
    const connections = await ok("GET", "/app-catalog/connections")
    await ok("GET", "/app-catalog/features")
    await ok("GET", "/app-catalog/dimensions")
    expect((await ask("GET", "/app-catalog/dimensions/nope:none/values")).status).toBe(404)
    const appWithConnections = Object.keys(connections)[0]
    if (appWithConnections) {
      await ok("GET", `/app-catalog/${appWithConnections}/connections`)
      await ok("GET", `/app-catalog/${appWithConnections}/features`)
    }

    const apps = await ok("GET", "/org/apps")
    const switchable = (apps as Array<{ name: string; canDisable: boolean; status: string }>).find(
      (a) => a.canDisable && a.status === "active",
    )
    expect(switchable).toBeDefined()
    // Turning an app off or on, or changing who may use it, bumps everyone's
    // permissions: each next call takes a fresh token.
    const off = await ok("POST", `/org/apps/${switchable!.name}/disable`)
    expect(off?.name).toBe(switchable!.name)
    await refresh()
    await ok("POST", `/org/apps/${switchable!.name}/enable`)
    await refresh()
    await ok("PUT", `/org/apps/${switchable!.name}/access`, { mode: "everyone" })
    await refresh()
  })

  it("an app's OAuth connection: its client, connecting, re-running its setup", async () => {
    const connections = (await ok("GET", "/app-catalog/connections")) as Record<
      string,
      Array<{ name: string; type: string }>
    >
    const oauth = Object.entries(connections).flatMap(([appName, list]) =>
      list.filter((c) => c.type === "oauth2").map((c) => ({ appName, name: c.name })),
    )[0]
    expect(oauth).toBeDefined()
    const base = `/connections/${oauth!.appName}/${oauth!.name}`
    await ok("GET", `${base}/oauth-client`)
    const saved = await ok("PUT", `${base}/oauth-client`, {
      clientId: "native-contract-client",
      clientSecret: "native-contract-secret",
    })
    expect(saved?.clientId).toBe("native-contract-client")
    expect(JSON.stringify(saved)).not.toContain("native-contract-secret")
    const authorize = await ask("POST", `${base}/authorize`, { mode: "org" })
    expect(authorize.status).not.toBe(500)
    if (authorize.status === 200) expect(authorize.body?.data?.redirectUrl).toBeString()
    expect((await ask("POST", `${base}/reconcile`)).status).toBe(404)
    const handoff = await ask("POST", "/connections/oauth-handoff", {
      code: "not-a-code",
      code_verifier: "not-a-verifier",
    })
    expect(handoff.status).toBe(400)
  })

  it("an MCP server: add, read, change, decide per tool, who may use it, remove", async () => {
    const created = await ok("POST", "/mcp-manager/connections", {
      slug: `contract-${crypto.randomUUID().slice(0, 8)}`,
      displayName: "Contract server",
      transport: "http",
      httpUrl: "https://mcp.example.com/mcp",
      authFlavor: "bearer",
      bearerToken: "secret-token",
      customHeaders: { "X-Team": "ops" },
    })
    const id = created.id as string
    const list = await ok("GET", "/mcp-manager/connections")
    expect(list.map((c: { id: string }) => c.id)).toContain(id)
    expect(JSON.stringify(list)).not.toContain("secret-token")
    const one = await ok("GET", `/mcp-manager/connections/${id}`)
    expect(one.customHeaderNames).toEqual(["X-Team"])
    await ok("PATCH", `/mcp-manager/connections/${id}`, {
      displayName: "Contract server 2",
      toolsReviewed: true,
    })
    await ok("GET", `/mcp-manager/connections/${id}/tools`)
    await ok("GET", `/mcp-manager/connections/${id}/access`)
    await ok("PUT", `/mcp-manager/connections/${id}/access`, { mode: "everyone" })
    await refresh()
    await ok("PUT", `/mcp-manager/connections/${id}/policy`, {
      toolName: "search",
      overrideDecision: "gate",
    })
    await ok("PUT", `/mcp-manager/connections/${id}/policy/bulk`, {
      decisions: [{ toolName: "search", overrideDecision: "auto" }],
    })
    const policies = await ok("GET", `/mcp-manager/connections/${id}/policy`)
    expect(policies.length).toBe(1)
    await ok("GET", `/mcp-manager/connections/${id}/audit?limit=10`)
    await ok("GET", `/mcp-manager/connections/${id}/usage?window=24h`)
    const tested = await ask("POST", `/mcp-manager/connections/${id}/test`)
    expect([200, 503]).toContain(tested.status)
    if (tested.status === 200) expect(tested.body?.ok).toBe(false)
    await ok("POST", `/mcp-manager/connections/${id}/disable`)
    await ok("POST", `/mcp-manager/connections/${id}/enable`)
    // A bearer server signs in with no OAuth flow.
    expect((await ask("POST", `/mcp-manager/connections/${id}/oauth/start`, {})).status).toBe(400)
    expect((await ask("POST", "/mcp-manager/probe", { url: "not a url" })).status).toBe(400)
    const handoff = await ask("POST", "/mcp-manager/oauth/handoff", {
      code: "not-a-code",
      code_verifier: "not-a-verifier",
    })
    expect(handoff.status).toBe(400)
    await ok("DELETE", `/mcp-manager/connections/${id}`)
  })

  it("a parent's files and how bytes are delivered", async () => {
    const delivery = await ok("GET", "/files/delivery")
    expect(["direct", "relay"]).toContain(delivery.delivery)
    const threadId = await minimal.thread(admin.orgId, admin.userId)
    const files = await ok("GET", `/files?app=kernel&entityType=thread&entityId=${threadId}`)
    expect(files).toEqual([])
    const moved = await ask("POST", "/files/move-to-parent", {
      sourceSessionId: crypto.randomUUID(),
      target: { app: "kernel", entityType: "thread", entityId: threadId },
      fileIds: [crypto.randomUUID()],
    })
    expect(moved.status).toBeGreaterThanOrEqual(400)
    expect(moved.status).toBeLessThan(500)
  })
})
