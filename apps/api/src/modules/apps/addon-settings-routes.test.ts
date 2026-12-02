// SPDX-License-Identifier: FSL-1.1-ALv2
//
// D28: `/api/app-settings/:app/*` admits an installed add-on the caller can see (a
// bundled app here), and `POST /api/app-settings/:app/ops/:tool` runs only a tool its
// settings page names, exactly as the web's run-tool runs it; any other tool 404. The
// add-on list `GET /api/app-catalog/manifests` lists it as `/api/apps/manifests` does.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { app } from "~/app"
import { reloadInstalledApps } from "~/modules/apps/init"
import { installAppFromTarball } from "~/modules/apps/install-service"
import { setOrgAppAccess, setOrgAppStatus } from "~/modules/apps/org-app-service"
import { settingsNamedTools } from "~/modules/apps/settings-routes"
import * as minimal from "~/seed/tiers/minimal"
import { type AppInstallSnapshot, snapshotAppInstalls } from "~/tests/helpers/app-install-state"
import { createTestOrg } from "~/tests/helpers/org"
import { firstPartyAppTarball } from "~/tests/helpers/test-app-catalog"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

const ADDON = "social"
/** Named by social's settings page: its list block's `ops.list` (read) and `ops.create`. */
const LIST_TOOL = "monitor_terms_list"
const CREATE_TOOL = "monitor_terms_add"
/** A real tool of the app its settings page does not name. */
const UNNAMED_TOOL = "send_dm"

let admin: minimal.Session
let member: minimal.Session
let installs: AppInstallSnapshot | undefined
let installRoot = ""
let prevAppsDir: string | undefined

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

async function answer(res: Response): Promise<{ status: number; body: any }> {
  const text = await res.text()
  return { status: res.status, body: text === "" ? null : JSON.parse(text) }
}

async function remint(): Promise<void> {
  admin = { ...admin, bearer: await minimal.token(admin.userId) }
  member = { ...member, bearer: await minimal.token(member.userId) }
}

beforeAll(async () => {
  await acquireTestLock()
  installs = await snapshotAppInstalls()
  installRoot = mkdtempSync(join(tmpdir(), "addon-settings-apps-"))
  prevAppsDir = process.env.LIAISON_APPS_DIR
  process.env.LIAISON_APPS_DIR = installRoot
  admin = await minimal.adminSession((await createTestOrg()).id)
  member = await minimal.session(admin.orgId, { role: "member" })
  const manifest = JSON.parse(
    readFileSync(
      join(import.meta.dir, `../../../../../bundled-apps/${ADDON}/app.manifest.json`),
      "utf8",
    ),
  ) as { scopes?: string[]; connections?: Record<string, unknown> }
  await installAppFromTarball({
    tarballPath: firstPartyAppTarball(ADDON),
    installedBy: admin.userId,
    grantedScopes: manifest.scopes ?? [],
    grantedConnections: Object.keys(manifest.connections ?? {}),
    requireSignature: false,
    approveUiFullAccess: true,
  })
  await reloadInstalledApps(admin.orgId)
  await setOrgAppStatus(admin.orgId, ADDON, "active")
  await remint()
}, 600_000)

afterEach(async () => {
  await setOrgAppStatus(admin.orgId, ADDON, "active")
  await setOrgAppAccess(admin.orgId, ADDON, { mode: "everyone", roleIds: [], userIds: [] })
  await remint()
})

afterAll(async () => {
  if (prevAppsDir === undefined) delete process.env.LIAISON_APPS_DIR
  else process.env.LIAISON_APPS_DIR = prevAppsDir
  rmSync(installRoot, { recursive: true, force: true })
  await installs?.restore()
  await releaseTestLock()
})

describe("settingsNamedTools", () => {
  it("names every tool a block declares, and nothing else", () => {
    const named = settingsNamedTools([
      {
        blocks: [
          {
            block: "field",
            key: "a",
            optionsTool: "opts",
            source: { tool: { get: "g", set: "s" } },
          },
          { block: "connections", status: { tool: "probe" } },
          {
            block: "list",
            ops: { list: "l", create: "c", rowAction: [{ label: "x", tool: "row" }] },
            createFields: [{ key: "k", optionsTool: "fieldOpts" }],
          },
          {
            block: "tree",
            ops: { list: "tl", create: "tc", update: "tu", reorder: "tr", archive: "ta" },
          },
          { block: "custom", component: "NotATool" },
        ],
      },
    ])
    expect([...named].sort()).toEqual(
      [
        "opts",
        "g",
        "s",
        "probe",
        "l",
        "c",
        "row",
        "fieldOpts",
        "tl",
        "tc",
        "tu",
        "tr",
        "ta",
      ].sort(),
    )
  })
})

describe("an add-on's settings on the native path (D28)", () => {
  it("reads its sections and org values as /api/apps/:app/settings answers them", async () => {
    const sections = await answer(
      await call(`/api/app-settings/${ADDON}/sections`, admin.bearer, { method: "GET" }),
    )
    expect(sections.status).toBe(200)
    expect(sections.body.data.sections.length).toBeGreaterThan(0)
    for (const scope of ["org", "user"]) {
      const a = await answer(
        await call(`/api/apps/${ADDON}/settings/${scope}`, admin.bearer, { method: "GET" }),
      )
      const b = await answer(
        await call(`/api/app-settings/${ADDON}/${scope}`, admin.bearer, { method: "GET" }),
      )
      expect({ scope, ...b }).toEqual({ scope, ...a })
    }
  }, 60_000)

  it("runs a named tool as run-tool does; any other tool of the app answers 404", async () => {
    const web = await answer(
      await call("/api/apps/run-tool", admin.bearer, {
        body: { toolName: `${ADDON}:${LIST_TOOL}`, params: {} },
      }),
    )
    const native = await answer(
      await call(`/api/app-settings/${ADDON}/ops/${LIST_TOOL}`, admin.bearer, {
        body: { params: {} },
      }),
    )
    expect(native).toEqual(web)
    for (const tool of [UNNAMED_TOOL, "no_such_tool", `${ADDON}:${LIST_TOOL}`]) {
      const refused = await answer(
        await call(`/api/app-settings/${ADDON}/ops/${encodeURIComponent(tool)}`, admin.bearer, {
          body: { params: {} },
        }),
      )
      expect({ tool, status: refused.status, code: refused.body.error?.code }).toEqual({
        tool,
        status: 404,
        code: "unknown_settings_tool",
      })
    }
  }, 60_000)

  it("a read refuses an Idempotency-Key; a write reads it before anything runs", async () => {
    const read = await answer(
      await call(`/api/app-settings/${ADDON}/ops/${LIST_TOOL}`, admin.bearer, {
        body: { params: {} },
        headers: { "Idempotency-Key": crypto.randomUUID() },
      }),
    )
    expect(read.status).toBe(400)
    expect(read.body.error?.code).toBe("idempotency_not_supported")
    const write = await answer(
      await call(`/api/app-settings/${ADDON}/ops/${CREATE_TOOL}`, admin.bearer, {
        body: { params: {} },
        headers: { "Idempotency-Key": "not-a-uuid" },
      }),
    )
    expect(write.status).toBe(400)
    expect(write.body.error?.code).toBe("invalid_idempotency_key")
  }, 60_000)

  it("Off: 410 on the tools to everyone; restricted away: 403", async () => {
    await setOrgAppStatus(admin.orgId, ADDON, "disabled")
    await remint()
    const off = await answer(
      await call(`/api/app-settings/${ADDON}/ops/${LIST_TOOL}`, admin.bearer, { body: {} }),
    )
    expect(off.status).toBe(410)
    expect(off.body.error?.code).toBe("app_disabled")
    await setOrgAppStatus(admin.orgId, ADDON, "active")
    await setOrgAppAccess(admin.orgId, ADDON, {
      mode: "restricted",
      roleIds: [],
      userIds: [admin.userId],
    })
    await remint()
    const restricted = await answer(
      await call(`/api/app-settings/${ADDON}/ops/${LIST_TOOL}`, member.bearer, { body: {} }),
    )
    expect(restricted.status).toBe(403)
    expect(restricted.body.error?.code).toBe("app_restricted")
  }, 60_000)

  it("an app the caller cannot see, or not installed here, has no settings on this path", async () => {
    // A member holds none of the add-on's scopes: the app list hides it, so does this path.
    const list = await answer(
      await call("/api/app-catalog/manifests", member.bearer, { method: "GET" }),
    )
    const listed = (list.body.data as Array<{ name: string }>).some((a) => a.name === ADDON)
    const res = await answer(
      await call(`/api/app-settings/${ADDON}/sections`, member.bearer, { method: "GET" }),
    )
    if (listed) expect(res.status).toBe(200)
    else
      expect({ status: res.status, code: res.body.error?.code }).toEqual({
        status: 404,
        code: "no_settings",
      })
    const absent = await answer(
      await call("/api/app-settings/invoicing/ops/settings_shop_mapping_list", admin.bearer, {
        body: {},
      }),
    )
    expect({ status: absent.status, code: absent.body.error?.code }).toEqual({
      status: 404,
      code: "no_settings",
    })
  }, 60_000)
})

describe("GET /api/app-catalog/manifests (D27)", () => {
  it("answers each caller exactly as GET /api/apps/manifests does, the add-on included", async () => {
    for (const bearer of [admin.bearer, member.bearer]) {
      const a = await answer(await call("/api/apps/manifests", bearer, { method: "GET" }))
      const b = await answer(await call("/api/app-catalog/manifests", bearer, { method: "GET" }))
      expect(b.status).toBe(200)
      // Bundle tokens are minted per call: compare without the `?t=` value.
      const strip = (v: any) =>
        JSON.parse(JSON.stringify(v).replace(/([?&]t=)[^"&]*/g, "$1<token>"))
      expect(strip(b)).toEqual(strip(a))
    }
    const admins = await answer(
      await call("/api/app-catalog/manifests", admin.bearer, { method: "GET" }),
    )
    expect((admins.body.data as Array<{ name: string }>).map((e) => e.name)).toContain(ADDON)
    // S30: the host API range the interface needs reaches a native client (it compares it).
    const entry = (admins.body.data as Array<{ name: string; manifest: { host?: string } }>).find(
      (e) => e.name === ADDON,
    )
    expect(entry?.manifest.host).toBe("^1")
  }, 60_000)
})
