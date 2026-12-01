// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `/api/app-catalog/*` and `/api/mcp-manager/*` (app-catalog-routes.ts): the native
// apps' path to the kernel catalogue reads and to mcp-manager answers exactly what
// the `/api/apps` originals answer, refuses the same way, follows the app's Off
// state the same way, serves nothing else, and the P5 creates take an Idempotency-Key.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { app } from "~/app"
import { mcpManagerAuditRoutes } from "~/apps/mcp-manager/audit-routes"
import { mcpManagerOAuthRoutes } from "~/apps/mcp-manager/oauth-routes"
import { mcpManagerRoutes } from "~/apps/mcp-manager/routes"
import {
  APP_STORE_MIRRORED_ROUTES,
  isMirroredAppStoreRoute,
  isMirroredMcpManagerRoute,
  MCP_MANAGER_LANDINGS,
  MCP_MANAGER_MIRRORED_ROUTES,
} from "~/modules/apps/app-catalog-routes"
import { installRoutes } from "~/modules/apps/install-routes"
import { setOrgAppStatus } from "~/modules/apps/org-app-service"
import { createSession } from "~/modules/auth/auth"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

let admin: minimal.Session
let member: minimal.Session

function call(
  path: string,
  bearer: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  return app.request(path, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${bearer}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  })
}

async function answer(res: Response): Promise<{ status: number; body: unknown }> {
  const text = await res.text()
  return { status: res.status, body: text === "" ? null : JSON.parse(text) }
}

/** Both paths, same caller: the same status and the same body. */
async function expectSame(
  original: string,
  mirror: string,
  bearer: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ status: number; body: unknown }> {
  const a = await answer(await call(original, bearer, init))
  const b = await answer(await call(mirror, bearer, init))
  expect({ path: mirror, ...b }).toEqual({ path: mirror, ...a })
  return b
}

async function remint(): Promise<void> {
  admin = { ...admin, bearer: await minimal.token(admin.userId) }
  member = { ...member, bearer: await minimal.token(member.userId) }
}

beforeAll(async () => {
  await acquireTestLock()
  admin = await minimal.adminSession((await createTestOrg()).id)
  member = await minimal.session(admin.orgId, { role: "member" })
}, 120_000)

afterEach(async () => {
  await setOrgAppStatus(admin.orgId, "tickets", "active")
  await setOrgAppStatus(admin.orgId, "mcp-manager", "active")
  await remint()
})

afterAll(releaseTestLock)

const CATALOGUE = [
  ["/api/apps", "/api/app-catalog"],
  ["/api/apps/connections", "/api/app-catalog/connections"],
  ["/api/apps/features", "/api/app-catalog/features"],
  ["/api/apps/dimensions", "/api/app-catalog/dimensions"],
  ["/api/apps/dimensions/mail:inbox/values", "/api/app-catalog/dimensions/mail:inbox/values"],
  ["/api/apps/dimensions/nope:nope/values", "/api/app-catalog/dimensions/nope:nope/values"],
  ["/api/apps/tickets/connections", "/api/app-catalog/tickets/connections"],
  ["/api/apps/tickets/features", "/api/app-catalog/tickets/features"],
  ["/api/apps/no-such-app/connections", "/api/app-catalog/no-such-app/connections"],
  ["/api/apps/no-such-app/features", "/api/app-catalog/no-such-app/features"],
] as const

describe("/api/app-catalog: the catalogue reads of /api/apps", () => {
  it("answers an admin exactly as /api/apps does", async () => {
    for (const [original, mirror] of CATALOGUE) await expectSame(original, mirror, admin.bearer)
    const registry = await answer(await call("/api/app-catalog", admin.bearer))
    expect(registry.status).toBe(200)
  }, 60_000)

  it("answers and refuses a member exactly as /api/apps does", async () => {
    for (const [original, mirror] of CATALOGUE) await expectSame(original, mirror, member.bearer)
    // The admin-only reads are refused to a member on both.
    expect((await call("/api/app-catalog", member.bearer)).status).toBe(403)
    expect((await call("/api/app-catalog/dimensions", member.bearer)).status).toBe(403)
  }, 60_000)

  it("needs a session", async () => {
    expect((await app.request("/api/app-catalog")).status).toBe(401)
    expect((await app.request("/api/app-catalog/tickets/features")).status).toBe(401)
  })

  it("an Off app: 410 to a member on both, the admin keeps its connections read", async () => {
    await setOrgAppStatus(admin.orgId, "tickets", "disabled")
    await remint()
    for (const rest of ["connections", "features"]) {
      const m = await expectSame(
        `/api/apps/tickets/${rest}`,
        `/api/app-catalog/tickets/${rest}`,
        member.bearer,
      )
      expect(m.status).toBe(410)
      await expectSame(
        `/api/apps/tickets/${rest}`,
        `/api/app-catalog/tickets/${rest}`,
        admin.bearer,
      )
    }
    expect((await call("/api/app-catalog/tickets/connections", admin.bearer)).status).toBe(200)
  }, 60_000)

  it("serves no other /api/apps route", async () => {
    // `/manifests` is served (D27, addon-settings-routes.test.ts); what hangs below it is not.
    for (const path of [
      "/api/app-catalog/manifests/attention-axes",
      "/api/app-catalog/tickets/config",
      "/api/app-catalog/tickets/settings/org",
    ]) {
      expect((await call(path, admin.bearer)).status).toBe(404)
    }
    const put = await call("/api/app-catalog/tickets/features/x", admin.bearer, {
      method: "PUT",
      body: { enabled: true },
    })
    expect(put.status).toBe(404)
  })
})

describe("/api/mcp-manager: mcp-manager's routes outside /api/apps", () => {
  it("every mcp-manager route is either mirrored or a landing", () => {
    const decided = [...MCP_MANAGER_MIRRORED_ROUTES, ...MCP_MANAGER_LANDINGS].map(
      (r) => `${r.method} ${r.path}`,
    )
    const routes = [mcpManagerRoutes, mcpManagerOAuthRoutes, mcpManagerAuditRoutes]
      .flatMap((r) => r.routes)
      .filter((r) => r.method !== "ALL")
      .map((r) => `${r.method} ${r.path}`)
    expect([...new Set(routes)].sort()).toEqual([...new Set(decided)].sort())
    for (const r of MCP_MANAGER_LANDINGS) {
      expect(isMirroredMcpManagerRoute(r.method, r.path)).toBe(false)
    }
  })

  it("reads and creates answer as /api/apps/mcp-manager does", async () => {
    await expectSame(
      "/api/apps/mcp-manager/connections",
      "/api/mcp-manager/connections",
      admin.bearer,
    )
    await expectSame(
      "/api/apps/mcp-manager/connections",
      "/api/mcp-manager/connections",
      member.bearer,
    )
    // A create through the mirror is the same connection the web reads.
    const created = await call("/api/mcp-manager/connections", admin.bearer, {
      method: "POST",
      body: {
        slug: "native-mirror",
        displayName: "Native mirror",
        transport: "http",
        httpUrl: "https://mcp.example.com/mcp",
      },
    })
    expect(created.status).toBe(200)
    const { id } = (await created.json()) as { id: string }
    for (const rest of ["", "/tools", "/access", "/policy", "/audit", "/usage"]) {
      await expectSame(
        `/api/apps/mcp-manager/connections/${id}${rest}`,
        `/api/mcp-manager/connections/${id}${rest}`,
        admin.bearer,
      )
    }
    // An invalid body is refused the same way.
    await expectSame(
      "/api/apps/mcp-manager/connections",
      "/api/mcp-manager/connections",
      admin.bearer,
      {
        method: "POST",
        body: { slug: "BAD SLUG" },
      },
    )
  }, 60_000)

  it("a caller without the scope is refused the same way on both", async () => {
    const device = await createSession(admin.userId, admin.orgId, ["tickets:tickets:read"])
    const r = await expectSame(
      "/api/apps/mcp-manager/connections",
      "/api/mcp-manager/connections",
      device.accessToken,
    )
    expect(r.status).toBe(403)
  })

  it("mcp-manager Off: 410 to a member on both", async () => {
    await setOrgAppStatus(admin.orgId, "mcp-manager", "disabled")
    await remint()
    const r = await expectSame(
      "/api/apps/mcp-manager/connections",
      "/api/mcp-manager/connections",
      member.bearer,
    )
    expect(r.status).toBe(410)
  }, 60_000)

  it("the OAuth landings and any unlisted path are not served", async () => {
    for (const path of [
      "/api/mcp-manager/oauth/callback?state=x&code=y",
      "/api/mcp-manager/oauth/done",
      "/api/mcp-manager/oauth/client-metadata.json",
      "/api/mcp-manager",
      "/api/mcp-manager/settings/org",
    ]) {
      expect({ path, status: (await call(path, admin.bearer)).status }).toEqual({
        path,
        status: 404,
      })
    }
    // Without a session nothing is reached, landings included.
    expect((await app.request("/api/mcp-manager/oauth/callback?state=x")).status).toBe(401)
    expect((await app.request("/api/mcp-manager/connections")).status).toBe(401)
  })
})

const UUID = "00000000-0000-4000-8000-000000000001"

/** The P5 creates a person may send again after a lost answer. */
const KEYED_CREATES = [
  "/api/knowledge/documents",
  "/api/knowledge/collections",
  "/api/knowledge/source-links",
  "/api/knowledge/synced-sources",
  `/api/knowledge/synced-sources/${UUID}/run-now`,
  "/api/agent/routines",
  `/api/agent/routines/${UUID}/run-now`,
  "/api/agent/skills",
  "/api/agent/memories",
  "/api/agents",
  `/api/dashboards/${UUID}/duplicate`,
  "/api/dashboards/tables",
  `/api/dashboards/tables/${UUID}/rows`,
  "/api/admin/invites",
  "/api/admin/roles",
  "/api/imports",
  `/api/imports/previews/${UUID}/start`,
  "/api/imports/uploads",
  "/api/org/export",
  "/api/settings/ai/keys",
  "/api/settings/ai/servers",
  "/api/apps/mcp-manager/connections",
  "/api/mcp-manager/connections",
  "/api/connections/tickets/api/credentials",
]

describe("Idempotency-Key on the P5 creates", () => {
  it("each one reads the key before anything else runs", async () => {
    for (const path of KEYED_CREATES) {
      const res = await call(path, admin.bearer, {
        method: "POST",
        body: {},
        headers: { "Idempotency-Key": "not-a-uuid" },
      })
      const body = (await res.json()) as { error?: { code?: string } }
      expect({ path, status: res.status, code: body.error?.code }).toEqual({
        path,
        status: 400,
        code: "invalid_idempotency_key",
      })
    }
  }, 60_000)

  it("a collection sent twice with one key is created once", async () => {
    const key = crypto.randomUUID()
    const body = { name: `Keyed ${key.slice(0, 8)}` }
    const headers = { "Idempotency-Key": key }
    const first = await call("/api/knowledge/collections", admin.bearer, {
      method: "POST",
      body,
      headers,
    })
    expect(first.status).toBe(201)
    const created = (await first.json()) as { data: { id: string } }
    const again = await call("/api/knowledge/collections", admin.bearer, {
      method: "POST",
      body,
      headers,
    })
    expect(again.status).toBe(201)
    expect(again.headers.get("Idempotent-Replay")).toBe("true")
    expect(((await again.json()) as { data: { id: string } }).data.id).toBe(created.data.id)
    const other = await call("/api/knowledge/collections", admin.bearer, {
      method: "POST",
      body: { name: "Another body" },
      headers,
    })
    expect(other.status).toBe(422)
  }, 60_000)
})

/** The web store's calls (apps-store.ts) and their `/api/app-catalog` mirrors. */
const STORE: ReadonlyArray<{ method: string; original: string; mirror: string; body?: unknown }> = [
  { method: "GET", original: "/api/apps/catalog", mirror: "/api/app-catalog/catalog" },
  {
    method: "GET",
    original: "/api/apps/install-permission",
    mirror: "/api/app-catalog/install-permission",
  },
  {
    method: "POST",
    original: "/api/apps/catalog/no-such-app/install",
    mirror: "/api/app-catalog/catalog/no-such-app/install",
  },
  {
    method: "POST",
    original: "/api/apps/no-such-app/upgrade/preview",
    mirror: "/api/app-catalog/no-such-app/upgrade/preview",
  },
  {
    method: "POST",
    original: "/api/apps/no-such-app/upgrade/apply",
    mirror: "/api/app-catalog/no-such-app/upgrade/apply",
    body: {},
  },
  {
    method: "POST",
    original: "/api/apps/no-such-app/rollback",
    mirror: "/api/app-catalog/no-such-app/rollback",
  },
  {
    method: "GET",
    original: "/api/apps/no-such-app/outbound",
    mirror: "/api/app-catalog/no-such-app/outbound",
  },
  {
    method: "POST",
    original: "/api/apps/no-such-app/outbound",
    mirror: "/api/app-catalog/no-such-app/outbound",
    body: { grant: ["example.com"] },
  },
  {
    method: "POST",
    original: "/api/apps/no-such-app/ui-approval",
    mirror: "/api/app-catalog/no-such-app/ui-approval",
    body: { approved: false },
  },
]

describe("/api/app-catalog: the App store's routes for the Android store", () => {
  it("every mirrored route is an /api/apps install route, and the test covers each one", () => {
    const originals = new Set(installRoutes.routes.map((r) => `${r.method} ${r.path}`))
    for (const r of APP_STORE_MIRRORED_ROUTES) {
      expect({ route: r, twin: originals.has(`${r.method} ${r.path}`) }).toEqual({
        route: r,
        twin: true,
      })
      const covered = STORE.some(
        (s) =>
          s.method === r.method &&
          isMirroredAppStoreRoute(s.method, s.mirror.slice("/api/app-catalog".length)) &&
          new RegExp(`^${r.path.replace(/:[A-Za-z]+/g, "[^/]+")}$`).test(
            s.mirror.slice("/api/app-catalog".length),
          ),
      )
      expect({ route: r, covered }).toEqual({ route: r, covered: true })
    }
  })

  it("answers an admin and a member exactly as /api/apps does", async () => {
    for (const bearer of [admin.bearer, member.bearer]) {
      for (const s of STORE) {
        await expectSame(s.original, s.mirror, bearer, {
          method: s.method,
          ...(s.body !== undefined ? { body: s.body } : {}),
        })
      }
    }
    // The catalogue is an admin read: 200 to the admin, 403 to a member, on both.
    expect((await call("/api/app-catalog/catalog", admin.bearer)).status).toBe(200)
    expect((await call("/api/app-catalog/catalog", member.bearer)).status).toBe(403)
  }, 120_000)

  it("an Off app: its per-app store actions follow the /api/apps state gate", async () => {
    await setOrgAppStatus(admin.orgId, "tickets", "disabled")
    await remint()
    for (const bearer of [admin.bearer, member.bearer]) {
      for (const [method, rest, body] of [
        ["POST", "rollback", undefined],
        ["GET", "outbound", undefined],
        ["POST", "ui-approval", { approved: false }],
      ] as const) {
        await expectSame(`/api/apps/tickets/${rest}`, `/api/app-catalog/tickets/${rest}`, bearer, {
          method,
          ...(body ? { body } : {}),
        })
      }
    }
    const m = await answer(
      await call("/api/app-catalog/tickets/rollback", member.bearer, { method: "POST" }),
    )
    expect(m.status).toBe(410)
  }, 60_000)

  it("serves nothing else of the install routes", async () => {
    for (const [method, path] of [
      ["POST", "/api/app-catalog/install"],
      ["POST", "/api/app-catalog/preflight"],
      ["POST", "/api/app-catalog/custom/install"],
      ["GET", "/api/app-catalog/custom/namespace"],
      ["DELETE", "/api/app-catalog/tickets"],
      ["POST", "/api/app-catalog/tickets/upgrade/nope"],
    ] as const) {
      const res = await answer(await call(path, admin.bearer, { method, body: {} }))
      expect({ method, path, status: res.status }).toEqual({ method, path, status: 404 })
    }
  }, 60_000)

  it("the store's writes read an Idempotency-Key before anything runs", async () => {
    for (const s of STORE.filter((x) => x.method === "POST")) {
      const res = await answer(
        await call(s.mirror, admin.bearer, {
          method: "POST",
          body: s.body ?? {},
          headers: { "Idempotency-Key": "not-a-uuid" },
        }),
      )
      expect({ path: s.mirror, status: res.status, code: (res.body as any)?.error?.code }).toEqual({
        path: s.mirror,
        status: 400,
        code: "invalid_idempotency_key",
      })
    }
  }, 60_000)
})

describe("the native apps' marker on /api/apps/* (S29)", () => {
  const MARKED = { "X-Liaison-Native": "1" }
  const PATHS = [
    "/api/apps/manifests",
    "/api/apps/x/tools/y",
    "/api/apps/tickets/1.0.0/ui.js",
    "/api/apps",
    "/api/APPS/manifests",
    "/api//apps/manifests",
  ]

  it("is refused 403 native_mode_refused before any auth, with or without a bearer", async () => {
    for (const path of PATHS) {
      for (const headers of [
        { ...MARKED, Authorization: `Bearer ${admin.bearer}` },
        MARKED,
        // The marker with a browser signal (refused native mode) is refused all the same.
        { ...MARKED, Origin: "https://example.com", Authorization: `Bearer ${admin.bearer}` },
        { "X-Liaison-Native": "0" },
      ]) {
        const res = await app.request(path, { method: "GET", headers })
        const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null
        expect({ path, headers, status: res.status, code: body?.error?.code }).toEqual({
          path,
          headers,
          status: 403,
          code: "native_mode_refused",
        })
      }
    }
  }, 60_000)

  it("without the marker the same calls pass; the marker passes outside /api/apps", async () => {
    expect((await call("/api/apps/manifests", admin.bearer)).status).toBe(200)
    expect(
      (await call("/api/app-catalog/manifests", admin.bearer, { headers: MARKED })).status,
    ).toBe(200)
    expect(
      (await call("/api/app-catalog/features", admin.bearer, { headers: MARKED })).status,
    ).toBe(200)
  }, 60_000)
})
