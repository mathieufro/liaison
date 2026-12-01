// SPDX-License-Identifier: FSL-1.1-ALv2
//
// `POST /api/app-tools/<app>/<tool>` and `/api/app-settings/:app/<scope>`
// (app-tool-routes.ts, settings-routes.ts): the native apps' path to the built-in
// apps' tools and settings answers exactly what the web's run-tool and
// /api/apps/:app/settings answer, refuses every other tool and path, follows the
// app's Off / restricted state, and runs a write once per Idempotency-Key.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { and, eq, sql } from "drizzle-orm"
import { app } from "~/app"
import { extractRows } from "~/db"
import { withSystemDb } from "~/db/privileged"
import { approvalRequests, clientRequestKeys } from "~/db/schema/kernel"
import { minimalReplay, pruneClientRequestKeys } from "~/lib/client-request-key"
import { setOrgAppAccess, setOrgAppStatus } from "~/modules/apps/org-app-service"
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
    method: init.method ?? "POST",
    headers: {
      Authorization: `Bearer ${bearer}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  })
}

async function json(res: Response): Promise<{ data?: any; error?: { code?: string } }> {
  return (await res.json()) as { data?: any; error?: { code?: string } }
}

const runTool = (bearer: string, toolName: string, params: object) =>
  call("/api/apps/run-tool", bearer, { body: { toolName, params } })

const appTool = (bearer: string, path: string, params: object, headers?: Record<string, string>) =>
  call(`/api/app-tools/${path}`, bearer, { body: { params }, ...(headers ? { headers } : {}) })

/** Every On/Off or access change bumps permission_version: re-mint both tokens. */
async function remint(): Promise<void> {
  admin = { ...admin, bearer: await minimal.token(admin.userId) }
  member = { ...member, bearer: await minimal.token(member.userId) }
}

async function categoryNames(bearer: string): Promise<string[]> {
  const res = await appTool(bearer, "tickets/categories.list", {})
  expect(res.status).toBe(200)
  const data = (await json(res)).data
  const rows = (Array.isArray(data) ? data : (data?.categories ?? data?.items ?? [])) as Array<{
    name: string
  }>
  return rows.map((r) => r.name)
}

beforeAll(async () => {
  await acquireTestLock()
  admin = await minimal.adminSession((await createTestOrg()).id)
  member = await minimal.session(admin.orgId, { role: "member" })
}, 120_000)

afterEach(async () => {
  await setOrgAppStatus(admin.orgId, "tickets", "active")
  await setOrgAppAccess(admin.orgId, "tickets", { mode: "everyone", roleIds: [], userIds: [] })
  await remint()
})

afterAll(releaseTestLock)

describe("same execution path as run-tool", () => {
  it("a read answers the same data on both routes", async () => {
    await call("/api/app-tools/tickets/categories.create", admin.bearer, {
      body: { params: { name: "Billing" } },
    })
    for (const [tool, params] of [
      ["categories.list", {}],
      ["teams.list", {}],
      ["inboxes.list", {}],
    ] as const) {
      const viaRunTool = await runTool(admin.bearer, `tickets:${tool}`, params)
      const viaNative = await appTool(admin.bearer, `tickets/${tool}`, params)
      expect(viaNative.status).toBe(viaRunTool.status)
      expect((await json(viaNative)).data).toEqual((await json(viaRunTool)).data)
    }
  }, 60_000)

  it("a gated call from a device session parks on both: { blocked } and nothing ran", async () => {
    const device = await createSession(admin.userId, admin.orgId, ["tickets:inboxes:admin"])
    const params = { name: "Partners", kind: "api" }
    const viaRunTool = await json(
      await runTool(device.accessToken, "tickets:inboxes.create", params),
    )
    const viaNative = await json(
      await appTool(device.accessToken, "tickets/inboxes.create", params),
    )
    expect(Object.keys(viaNative.data ?? {})).toEqual(["blocked"])
    expect(Object.keys(viaRunTool.data ?? {})).toEqual(["blocked"])
    expect(typeof viaNative.data.blocked.approvalRequestId).toBe("string")
    const listed = await json(await appTool(admin.bearer, "tickets/inboxes.list", {}))
    expect(JSON.stringify(listed.data)).not.toContain("Partners")
  }, 60_000)

  it("a missing scope is refused the same way on both", async () => {
    const viaRunTool = await runTool(member.bearer, "tickets:categories.create", { name: "X" })
    const viaNative = await appTool(member.bearer, "tickets/categories.create", { name: "X" })
    expect(viaNative.status).toBe(viaRunTool.status)
    expect(viaNative.status).toBe(403)
    expect((await json(viaNative)).error?.code).toBe((await json(viaRunTool)).error?.code)
  }, 60_000)
})

describe("only the listed built-in tools", () => {
  it("a bundled app's tool, an unlisted tool and traversal vectors answer 404", async () => {
    const vectors = [
      "invoicing/documents_search",
      "shopify/orders_search",
      "tickets/activity_read",
      "tickets/tickets:get",
      "tickets/tickets%3Aget",
      "kernel/companies_read",
      "contacts/contacts_write",
      "tickets/get/",
      "tickets/get%2F..%2F..%2Fauth%2Frefresh",
      "tickets/..%2F..%2Fapps%2Frun-tool",
      "TICKETS/get",
      "tickets",
      "",
    ]
    for (const v of vectors) {
      const res = await call(`/api/app-tools/${v}`, admin.bearer, {
        body: { params: {}, toolName: "tickets:get" },
      })
      expect({ v, status: res.status }).toEqual({ v, status: 404 })
    }
    // Encoded dot segments are resolved by the URL parser before routing: the request
    // leaves /api/app-tools altogether (here for the refresh route) and runs no tool.
    const dots = await call("/api/app-tools/tickets/%2e%2e/%2e%2e/auth/refresh", admin.bearer, {
      body: { params: {} },
    })
    expect(dots.status).not.toBe(200)
  }, 60_000)

  it("a body naming another tool runs the route's own tool", async () => {
    const before = await categoryNames(admin.bearer)
    const res = await call("/api/app-tools/tickets/teams.list", admin.bearer, {
      body: { toolName: "tickets:categories.create", params: { name: "Smuggled" } },
    })
    expect(res.status).toBe(200)
    expect(await categoryNames(admin.bearer)).toEqual(before)
  }, 60_000)

  it("needs a session", async () => {
    const res = await app.request("/api/app-tools/tickets/teams.list", {
      method: "POST",
      body: "{}",
    })
    expect(res.status).toBe(401)
  })
})

describe("the app's state", () => {
  it("an Off app answers 410 app_disabled, to an admin too", async () => {
    await setOrgAppStatus(admin.orgId, "tickets", "disabled")
    await remint()
    for (const bearer of [admin.bearer, member.bearer]) {
      const res = await appTool(bearer, "tickets/teams.list", {})
      expect(res.status).toBe(410)
      expect((await json(res)).error?.code).toBe("app_disabled")
    }
  }, 60_000)

  it("a person a restricted app is restricted away from gets 403 app_restricted", async () => {
    await setOrgAppAccess(admin.orgId, "tickets", {
      mode: "restricted",
      roleIds: [],
      userIds: [admin.userId],
    })
    await remint()
    const refused = await appTool(member.bearer, "tickets/teams.list", {})
    expect(refused.status).toBe(403)
    expect((await json(refused)).error?.code).toBe("app_restricted")
    expect((await appTool(admin.bearer, "tickets/teams.list", {})).status).toBe(200)
    const settings = await call("/api/app-settings/tickets/user", member.bearer, { method: "GET" })
    expect(settings.status).toBe(403)
  }, 60_000)

  it("settings of an Off app: 410 to a member, the admin keeps the read", async () => {
    await setOrgAppStatus(admin.orgId, "tickets", "disabled")
    await remint()
    const memberRead = await call("/api/app-settings/tickets/org", member.bearer, { method: "GET" })
    expect(memberRead.status).toBe(410)
    const adminRead = await call("/api/app-settings/tickets/org", admin.bearer, { method: "GET" })
    expect(adminRead.status).toBe(200)
    const adminWrite = await call("/api/app-settings/tickets/org", admin.bearer, {
      method: "PATCH",
      body: { path: "emailTemplate.headerName", value: "Support" },
    })
    expect(adminWrite.status).toBe(410)
  }, 60_000)
})

describe("settings: the same handlers as /api/apps/:app/settings", () => {
  it("reads match for an admin and a member", async () => {
    for (const s of [admin, member]) {
      for (const scope of ["org", "user"]) {
        const alias = await call(`/api/app-settings/tickets/${scope}`, s.bearer, { method: "GET" })
        const web = await call(`/api/apps/tickets/settings/${scope}`, s.bearer, { method: "GET" })
        expect(alias.status).toBe(200)
        expect(await json(alias)).toEqual(await json(web))
      }
    }
  }, 60_000)

  it("an admin-only section: a member is refused, its holder saves", async () => {
    const write = { path: "emailTemplate.headerName", value: "Help desk" }
    const refused = await call("/api/app-settings/tickets/org", member.bearer, {
      method: "PATCH",
      body: write,
    })
    expect(refused.status).toBe(403)
    expect((await json(refused)).error?.code).toBe("forbidden")
    const saved = await call("/api/app-settings/tickets/org", admin.bearer, {
      method: "PATCH",
      body: write,
    })
    expect(saved.status).toBe(200)
    expect((await json(saved)).data).toEqual(write)
    const read = await json(
      await call("/api/apps/tickets/settings/org", member.bearer, { method: "GET" }),
    )
    expect(read.data.values["emailTemplate.headerName"]).toBe("Help desk")
  }, 60_000)

  it("a person's own setting, and an unknown field", async () => {
    const write = { path: "signature.text", value: "Thanks, Ana" }
    const saved = await call("/api/app-settings/tickets/user", member.bearer, {
      method: "PATCH",
      body: write,
    })
    expect(saved.status).toBe(200)
    const unknown = await call("/api/app-settings/tickets/user", member.bearer, {
      method: "PATCH",
      body: { path: "nope", value: 1 },
    })
    expect(unknown.status).toBe(404)
    expect((await json(unknown)).error?.code).toBe("unknown_field")
    const noApp = await call("/api/app-settings/no-such-app/user", member.bearer, { method: "GET" })
    expect(noApp.status).toBe(404)
    // An app not installed in this workspace answers 404 (an installed add-on the
    // caller can see is served: addon-settings-routes.test.ts).
    for (const other of ["invoicing", "shopify"]) {
      for (const method of ["GET", "PATCH"]) {
        const res = await call(`/api/app-settings/${other}/org`, admin.bearer, {
          method,
          ...(method === "PATCH" ? { body: { path: "x", value: 1 } } : {}),
        })
        expect({ other, method, status: res.status }).toEqual({ other, method, status: 404 })
        expect((await json(res)).error?.code).toBe("no_settings")
      }
    }
  }, 60_000)
})

describe("settings sections: what the native page draws", () => {
  it("a member sees the user sections, an admin also the org ones, in manifest order", async () => {
    const ids = async (bearer: string) => {
      const res = await call("/api/app-settings/tickets/sections", bearer, { method: "GET" })
      expect(res.status).toBe(200)
      const data = (await json(res)).data as { sections: Array<{ id: string; scope: string }> }
      return data.sections.map((s) => `${s.scope}:${s.id}`)
    }
    expect(await ids(member.bearer)).toEqual(["user:signature"])
    expect(await ids(admin.bearer)).toEqual([
      "user:signature",
      "org:inboxes",
      "org:categories",
      "org:response-times",
      "org:id-segments",
      "org:api-keys",
    ])
    const page = (await json(
      await call("/api/app-settings/tickets/sections", admin.bearer, { method: "GET" }),
    )) as { data: { sections: Array<{ id: string; adminScope?: string; blocks: unknown[] }> } }
    const ids2 = page.data.sections.find((s) => s.id === "id-segments")
    expect(ids2?.adminScope).toBe("tickets:settings:admin")
    expect(ids2?.blocks).toEqual([
      expect.objectContaining({ block: "custom", component: "TicketsIdSegments" }),
    ])
  }, 60_000)

  it("another built-in app's page; an uninstalled or unknown app's sections answer 404", async () => {
    const res = await call("/api/app-settings/projects/sections", admin.bearer, { method: "GET" })
    expect(res.status).toBe(200)
    const sections = ((await json(res)).data as { sections: Array<{ id: string }> }).sections
    expect(sections.map((s) => s.id)).toEqual(expect.arrayContaining(["ci", "labels"]))
    for (const other of ["invoicing", "no-such-app"]) {
      const refused = await call(`/api/app-settings/${other}/sections`, admin.bearer, {
        method: "GET",
      })
      expect(refused.status).toBe(404)
      expect((await json(refused)).error?.code).toBe("no_settings")
    }
  }, 60_000)
})

describe("Idempotency-Key", () => {
  const keyRows = (key: string) =>
    withSystemDb("t40a-keys", (db) =>
      db.select().from(clientRequestKeys).where(eq(clientRequestKeys.clientKey, key)),
    )

  it("the same key replays ids only and runs nothing; another body is 422", async () => {
    const key = crypto.randomUUID()
    const headers = { "Idempotency-Key": key }
    const first = await appTool(
      admin.bearer,
      "tickets/categories.create",
      { name: "Once" },
      headers,
    )
    expect(first.status).toBe(200)
    const created = (await json(first)).data as { id?: string; name?: string }
    const again = await appTool(
      admin.bearer,
      "tickets/categories.create",
      { name: "Once" },
      headers,
    )
    expect(again.status).toBe(200)
    expect(again.headers.get("Idempotent-Replay")).toBe("true")
    expect((await json(again)).data).toEqual(created.id ? { id: created.id } : {})
    expect((await categoryNames(admin.bearer)).filter((n) => n === "Once")).toHaveLength(1)

    const other = await appTool(
      admin.bearer,
      "tickets/categories.create",
      { name: "Twice" },
      headers,
    )
    expect(other.status).toBe(422)
    expect((await json(other)).error?.code).toBe("idempotency_conflict")
    expect(await categoryNames(admin.bearer)).not.toContain("Twice")
    const [row] = await keyRows(key)
    expect(row?.subject).toBe(`user:${admin.userId}`)
    expect(row?.userId).toBe(admin.userId)
    expect(row?.route).toBe("POST /api/app-tools/tickets/categories.create")
    expect(JSON.stringify(row?.replay)).not.toContain("Once")
  }, 60_000)

  it("a settings save sent again with its key answers the first; a parked one keeps its approval id", async () => {
    const key = crypto.randomUUID()
    const write = { path: "emailTemplate.headerName", value: "Keyed desk" }
    const save = () =>
      call("/api/app-settings/tickets/org", admin.bearer, {
        method: "PATCH",
        body: write,
        headers: { "Idempotency-Key": key },
      })
    const first = await save()
    expect(first.status).toBe(200)
    const again = await save()
    expect(again.status).toBe(200)
    expect(again.headers.get("Idempotent-Replay")).toBe("true")
    const [row] = await keyRows(key)
    expect(row?.route).toBe("PATCH /api/app-settings/tickets/org")
    expect(JSON.stringify(row?.replay)).not.toContain("Keyed desk")
    // A gated save's 202 answer keeps the approval's id, so a replay still reads "waiting".
    expect(
      minimalReplay({
        data: { path: "x", pending: { approvalRequestId: "ap1" }, value: "secret" },
      }),
    ).toEqual({ data: { pending: { approvalRequestId: "ap1" } } })
  }, 60_000)

  it("a created API key is never kept: the replay carries no secret", async () => {
    const key = crypto.randomUUID()
    const headers = { "Idempotency-Key": key }
    const params = { label: "Native test" }
    const first = await json(await appTool(admin.bearer, "tickets/apiKeys.create", params, headers))
    const again = await appTool(admin.bearer, "tickets/apiKeys.create", params, headers)
    expect(again.status).toBe(200)
    const secret = (first.data as { key?: string } | undefined)?.key
    const [row] = await keyRows(key)
    const kept = JSON.stringify(row?.replay)
    expect(kept).not.toContain('"key"')
    expect(JSON.stringify(await json(again))).not.toContain('"key"')
    if (secret) expect(kept).not.toContain(secret)
  }, 60_000)

  it("a key is the person's own: another person's same key runs as theirs", async () => {
    const other = await minimal.session(admin.orgId, { role: "admin" })
    const key = crypto.randomUUID()
    const params = { name: "Per person" }
    await appTool(admin.bearer, "tickets/categories.create", params, { "Idempotency-Key": key })
    const theirs = await appTool(other.bearer, "tickets/categories.create", params, {
      "Idempotency-Key": key,
    })
    expect(theirs.status).toBe(200)
    expect(theirs.headers.get("Idempotent-Replay")).toBeNull()
  }, 60_000)

  it("a replay after the caller's access changed is refused, not replayed", async () => {
    const lead = await minimal.person(admin.orgId, { role: "admin" })
    const before = await minimal.token(lead.id)
    const headers = { "Idempotency-Key": crypto.randomUUID() }
    const params = { name: "Scoped" }
    const first = await appTool(before, "tickets/categories.create", params, headers)
    expect(first.status).toBe(200)
    // A grant added since the first request changes what the caller may do.
    await minimal.grantScope(lead.id, "kernel:native-test:read")
    const after = await minimal.token(lead.id)
    const changed = await appTool(after, "tickets/categories.create", params, headers)
    expect(changed.status).toBe(409)
    expect((await json(changed)).error?.code).toBe("idempotency_permissions_changed")
    expect((await categoryNames(admin.bearer)).filter((n) => n === "Scoped")).toHaveLength(1)
  }, 60_000)

  it("a parked call sent again replays the same approval, and parks once", async () => {
    const device = await createSession(admin.userId, admin.orgId, ["tickets:inboxes:admin"])
    const headers = { "Idempotency-Key": crypto.randomUUID() }
    const params = { name: "Resellers", kind: "api" }
    const first = await json(
      await appTool(device.accessToken, "tickets/inboxes.create", params, headers),
    )
    const again = await json(
      await appTool(device.accessToken, "tickets/inboxes.create", params, headers),
    )
    const id = first.data.blocked.approvalRequestId as string
    expect(again.data).toEqual({ blocked: { approvalRequestId: id } })
    const rows = await withSystemDb("t40a-approvals", (db) =>
      db
        .select({ id: approvalRequests.id })
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.orgId, admin.orgId),
            eq(approvalRequests.toolName, "tickets:inboxes.create"),
          ),
        ),
    )
    expect(rows.filter((r) => r.id === id)).toHaveLength(1)
  }, 60_000)

  it("two first uses at once: one runs, the other waits (409) or replays", async () => {
    const headers = { "Idempotency-Key": crypto.randomUUID() }
    const params = { name: "Concurrent" }
    const answers = await Promise.all([
      appTool(admin.bearer, "tickets/categories.create", params, headers),
      appTool(admin.bearer, "tickets/categories.create", params, headers),
    ])
    const statuses = answers.map((a) => a.status).sort()
    expect([
      [200, 409],
      [200, 200],
    ]).toContainEqual(statuses)
    expect((await categoryNames(admin.bearer)).filter((n) => n === "Concurrent")).toHaveLength(1)
  }, 60_000)

  it("a crashed run's claim is taken over after its lease", async () => {
    const key = crypto.randomUUID()
    await withSystemDb("t40a-stale-claim", (db) =>
      db.insert(clientRequestKeys).values({
        orgId: admin.orgId,
        userId: admin.userId,
        subject: `user:${admin.userId}`,
        route: "POST /api/app-tools/tickets/categories.create",
        clientKey: key,
        requestHash: "stale",
        createdAt: new Date(Date.now() - 10 * 60_000),
      }),
    )
    const res = await appTool(
      admin.bearer,
      "tickets/categories.create",
      { name: "Recovered" },
      {
        "Idempotency-Key": key,
      },
    )
    expect(res.status).toBe(200)
    expect(await categoryNames(admin.bearer)).toContain("Recovered")
  }, 60_000)

  it("refusals: a read takes no key, a malformed key is 400, a refused write frees its key", async () => {
    const read = await appTool(
      admin.bearer,
      "tickets/teams.list",
      {},
      {
        "Idempotency-Key": crypto.randomUUID(),
      },
    )
    expect(read.status).toBe(400)
    expect((await json(read)).error?.code).toBe("idempotency_not_supported")
    const bad = await appTool(
      admin.bearer,
      "tickets/categories.create",
      { name: "B" },
      {
        "Idempotency-Key": "nope",
      },
    )
    expect(bad.status).toBe(400)
    expect((await json(bad)).error?.code).toBe("invalid_idempotency_key")
    expect(bad.headers.get("cache-control")).toBe("no-store")
    const key = crypto.randomUUID()
    const refused = await appTool(
      member.bearer,
      "tickets/categories.create",
      { name: "Z" },
      {
        "Idempotency-Key": key,
      },
    )
    expect(refused.status).toBe(403)
    expect(await keyRows(key)).toHaveLength(0)
  }, 60_000)

  it("a key is bound to the concrete path: the same key on another project's tasks runs there", async () => {
    const project = async (name: string) =>
      (await json(await call("/api/projects", admin.bearer, { body: { name } }))).data.id as string
    const a = await project(`A ${crypto.randomUUID().slice(0, 6)}`)
    const b = await project(`B ${crypto.randomUUID().slice(0, 6)}`)
    const headers = { "Idempotency-Key": crypto.randomUUID() }
    const body = { title: "Same task" }
    const inA = await call(`/api/projects/${a}/tasks`, admin.bearer, { body, headers })
    const inB = await call(`/api/projects/${b}/tasks`, admin.bearer, { body, headers })
    expect(inA.status).toBe(200)
    expect(inB.status).toBe(200)
    expect(inB.headers.get("Idempotent-Replay")).toBeNull()
    expect((await json(inB)).data.id).not.toBe((await json(inA)).data.id)
  }, 60_000)

  it("REST creates: a project and a company are created once per key", async () => {
    const headers = { "Idempotency-Key": crypto.randomUUID() }
    const body = { name: `Native ${crypto.randomUUID().slice(0, 6)}` }
    const p1 = await call("/api/projects", admin.bearer, { body, headers })
    const p2 = await call("/api/projects", admin.bearer, { body, headers })
    expect(p1.status).toBe(200)
    expect((await json(p2)).data).toEqual({ id: (await json(p1)).data.id })

    const cHeaders = { "Idempotency-Key": crypto.randomUUID() }
    const cBody = { name: `Acme ${crypto.randomUUID().slice(0, 6)}` }
    const c1 = await call("/api/contacts/companies", admin.bearer, {
      body: cBody,
      headers: cHeaders,
    })
    const c2 = await call("/api/contacts/companies", admin.bearer, {
      body: cBody,
      headers: cHeaders,
    })
    expect(c2.status).toBe(c1.status)
    expect(c2.headers.get("Idempotent-Replay")).toBe("true")
  }, 60_000)

  it("retention: the sweep deletes keys past 7 days and keeps fresh ones", async () => {
    const old = crypto.randomUUID()
    const fresh = crypto.randomUUID()
    await withSystemDb("t40a-retention", (db) =>
      db.insert(clientRequestKeys).values(
        [old, fresh].map((k, i) => ({
          orgId: admin.orgId,
          userId: admin.userId,
          subject: `user:${admin.userId}`,
          route: "POST /api/app-tools/tickets/categories.create",
          clientKey: k,
          requestHash: "h",
          status: 200,
          replay: {},
          createdAt: new Date(Date.now() - (i === 0 ? 8 : 1) * 24 * 3600_000),
        })),
      ),
    )
    const { deleted } = await pruneClientRequestKeys()
    expect(deleted).toBeGreaterThanOrEqual(1)
    expect(await keyRows(old)).toHaveLength(0)
    expect(await keyRows(fresh)).toHaveLength(1)
  }, 60_000)

  it("a person's keys go with them: user_id cascades and erasure deletes them", async () => {
    const rows = await withSystemDb("t40a-fk", (db) =>
      db.execute(sql`
        SELECT confdeltype FROM pg_constraint
        WHERE conrelid = 'kernel.client_request_keys'::regclass AND contype = 'f'
          AND confrelid = 'kernel.users'::regclass`),
    )
    expect(extractRows<{ confdeltype: string }>(rows).map((r) => r.confdeltype)).toEqual(["c"])
    const eraser = readFileSync(join(import.meta.dir, "..", "erasure", "erase-user.ts"), "utf8")
    expect(eraser).toMatch(/DELETE FROM \$\{K\}\.client_request_keys WHERE user_id = \$\{userId\}/)
  }, 60_000)
})
