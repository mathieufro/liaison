// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The remote `liaison` CLI's server side, through the real app and a real
// device-flow sign-in (client id `liaison-cli`):
//   - the sign-in is capped by the server: no declared scopes = app building and
//     logs only, never kernel:apps:admin; a write scope outside the opt-in list
//     is refused; kernel:apps:admin only when asked for (modules/auth/cli-client.ts);
//   - REST create / update / status of a draft; a preview checks the tool's arguments;
//   - a CLI token never installs by itself: the REST publish parks the same
//     approval card as MCP (a person decides it), and the install, rollback,
//     uninstall and outbound-grant routes refuse it, admin scope or not;
//   - the interface consent from the CLI needs the person's explicit
//     confirmation (the app's name) and kernel:apps:admin in the token.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { app } from "~/app"
import { sql } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import type { UserContext } from "~/db/rls"
import { env } from "~/lib/env"
import { forgetOrgHostCache } from "~/lib/org-host"
import { redis } from "~/lib/redis"
import { activeCustomApp } from "~/modules/app-builder/installed"
import { decideApproval } from "~/modules/approvals/decide"
import { ensureAppsForOrg } from "~/modules/apps/init"
import { resetInstallTrustCache } from "~/modules/apps/install-trust"
import { shutdownWorkerPool } from "~/modules/apps/sandbox/worker-pool"
import { verifyAccessToken } from "~/modules/auth/jwt"
import { purgeOrgCustomApps } from "~/modules/org/purge/purge-org"
import { loadEffectivePermissions } from "~/modules/permissions/permissions"
import * as minimal from "~/seed/tiers/minimal"
import { type AppInstallSnapshot, snapshotAppInstalls } from "~/tests/helpers/app-install-state"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

const CLI = "liaison-cli"
let installs: AppInstallSnapshot | null = null
let orgId = ""
let adminId = ""
let fullToken = ""
let admin: UserContext
let installRoot = ""
const savedAppsDir = process.env.LIAISON_APPS_DIR
const savedCustomApps = env.LIAISON_CUSTOM_APPS

function req(method: string, token: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }
}

/** A response's envelope, typed as the test reads it. */
async function envelope<T>(
  res: Response,
): Promise<{ data: T; error: { message: string; code?: string } }> {
  return (await res.json()) as { data: T; error: { message: string; code?: string } }
}

interface DraftStatus {
  draftId: string
  appName: string
  latestVersion: number
  installed: { version: string; draftVersion: number | null } | null
  publishes: Array<{ version: string; draftId: string; n: number }>
}

async function initiate(scopes?: string[]) {
  return app.request("/api/auth/device-flow/initiate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      clientId: CLI,
      deviceLabel: "test laptop",
      ...(scopes ? { scopes } : {}),
    }),
  })
}

/** A `liaison-cli` sign-in through the whole real flow: initiate, approve, poll. */
async function cliLogin(scopes?: string[]): Promise<string> {
  const res = await initiate(scopes)
  expect(res.status).toBe(200)
  const { userCode, deviceCode } = (await envelope<{ userCode: string; deviceCode: string }>(res))
    .data
  const approved = await app.request(
    `/api/auth/device-flow/approve/${userCode}`,
    req("POST", fullToken, {}),
  )
  expect(approved.status).toBe(200)
  await redis.del(`device-poll:${deviceCode}`)
  const polled = await app.request(`/api/auth/device-flow/poll/${deviceCode}?client_id=${CLI}`)
  const data = (await envelope<{ status: string; accessToken: string }>(polled)).data
  expect(data.status).toBe("approved")
  return data.accessToken as string
}

beforeAll(async () => {
  await acquireTestLock()
  installs = await snapshotAppInstalls()
  env.LIAISON_CUSTOM_APPS = "on"
  installRoot = mkdtempSync(join(tmpdir(), "app-builder-cli-root-"))
  process.env.LIAISON_APPS_DIR = installRoot
  orgId = (await createTestOrg()).id
  adminId = (await minimal.orgAdmin(orgId)).id
  fullToken = await minimal.token(adminId)
  const perms = await withPrivilegedDb(orgId, "app-builder-cli-test-perms", (tx) =>
    loadEffectivePermissions(tx, adminId, orgId),
  )
  admin = {
    actorType: "user",
    userId: adminId,
    orgId,
    scopes: perms.scopes,
    dimensionGrants: perms.dimensionGrants ?? {},
  }
  await ensureAppsForOrg(orgId)
}, 120_000)

afterAll(async () => {
  await purgeOrgCustomApps(orgId).catch(() => undefined)
  await sql`DELETE FROM kernel.approved_handler_executions WHERE org_id = ${orgId}`
  await sql`DELETE FROM kernel.approval_requests WHERE org_id = ${orgId}`
  await shutdownWorkerPool()
  if (savedAppsDir === undefined) delete process.env.LIAISON_APPS_DIR
  else process.env.LIAISON_APPS_DIR = savedAppsDir
  rmSync(installRoot, { recursive: true, force: true })
  env.LIAISON_CUSTOM_APPS = savedCustomApps
  await installs?.restore()
  await releaseTestLock()
}, 120_000)

describe("what a liaison-cli sign-in carries", () => {
  it("declaring nothing gets app building and logs only, never kernel:apps:admin, even for an admin", async () => {
    const token = await cliLogin()
    const claims = await verifyAccessToken(token, env.JWT_SECRET)
    expect(claims.restricted).toBe(true)
    expect([...(claims.scopes ?? [])].sort()).toEqual(["kernel:apps:build", "kernel:apps:logs"])
    expect(claims.scopes).not.toContain("kernel:apps:admin")
  })

  it("a write scope outside the opt-in list is refused at initiate; read scopes and kernel:apps:admin when asked for", async () => {
    const refused = await initiate(["kernel:apps:build", "tickets:reply"])
    expect(refused.status).toBe(400)
    expect((await envelope<unknown>(refused)).error.message).toContain("tickets:reply")

    const token = await cliLogin(["kernel:apps:build", "kernel:apps:admin", "kernel:skills:read"])
    const claims = await verifyAccessToken(token, env.JWT_SECRET)
    expect([...(claims.scopes ?? [])].sort()).toEqual([
      "kernel:apps:admin",
      "kernel:apps:build",
      "kernel:skills:read",
    ])
  })
})

describe("a CLI token builds, but never installs by itself", () => {
  let draftId = ""
  let appName = ""
  let adminCli = ""

  it("creates a draft, pushes files and reads its status over REST", async () => {
    const token = await cliLogin()
    const created = await app.request(
      "/api/apps/builder/drafts",
      req("POST", token, { base_name: "cli-notes", title: "CLI notes", template: "store-crud" }),
    )
    expect(created.status).toBe(201)
    const c = (
      await envelope<{ draftId: string; appName: string; files: Record<string, string> }>(created)
    ).data
    draftId = c.draftId
    appName = c.appName
    expect(appName.startsWith("cli-notes-o")).toBe(true)
    expect(Object.keys(c.files)).toContain("app.manifest.json")

    const readme = "# CLI notes\n"
    const pushed = await app.request(
      `/api/apps/builder/drafts/${draftId}/files`,
      req("PUT", token, { files: { "README.md": readme }, message: "readme" }),
    )
    expect(pushed.status).toBe(200)
    expect((await envelope<{ n: number }>(pushed)).data.n).toBe(2)

    const status = await app.request(
      `/api/apps/builder/drafts/${draftId}/status`,
      req("GET", token),
    )
    expect(status.status).toBe(200)
    const s = (await envelope<DraftStatus>(status)).data
    expect(s).toMatchObject({ draftId, appName, latestVersion: 2, installed: null, publishes: [] })
  })

  it("a try refuses the arguments a real call would refuse", async () => {
    const token = await cliLogin()
    const preview = async (params: Record<string, unknown>) => {
      const res = await app.request(
        `/api/apps/builder/drafts/${draftId}/preview`,
        req("POST", token, { entry: { kind: "tool", name: "items_add" }, params }),
      )
      expect(res.status).toBe(200)
      return (await envelope<{ ok: boolean; error?: { code: string; message: string } }>(res)).data
    }
    const missing = await preview({})
    expect(missing.ok).toBe(false)
    expect(missing.error?.code).toBe("invalid_params")
    expect(missing.error?.message).toContain("title")
    const unknownField = await preview({ title: "a", colour: "red" })
    expect(unknownField.error?.code).toBe("invalid_params")
    expect((await preview({ title: "milk" })).ok).toBe(true)
  }, 120_000)

  it("a publish from a CLI token, admin scope included, parks an approval card and installs nothing until a person approves", async () => {
    adminCli = await cliLogin(["kernel:apps:build", "kernel:apps:admin"])
    const res = await app.request(
      `/api/apps/builder/drafts/${draftId}/publish`,
      req("POST", adminCli, {}),
    )
    const body = (
      await envelope<{ status: string; approvalId: string; summary: { lines: string[] } }>(res)
    ).data
    expect(res.status).toBe(202)
    expect(body.status).toBe("pending_approval")
    const approvalId = body.approvalId
    expect(body.summary.lines.join("\n")).toContain(`Installs ${appName} 0.1.0`)
    expect(await activeCustomApp(orgId, appName)).toBeNull()
    const [row] = await sql<{ status: string; tool_name: string }[]>`
      SELECT status, tool_name FROM kernel.approval_requests WHERE id = ${approvalId}`
    expect(row).toMatchObject({ status: "pending" })
    expect(row!.tool_name).toContain("apps_build_publish")

    // The CLI follows the card with its own token.
    const followed = await app.request(`/api/approvals/${approvalId}/result`, req("GET", adminCli))
    expect(followed.status).toBe(200)
    expect((await envelope<{ status: string }>(followed)).data.status).toBe("pending")

    // The CLI cannot decide it: deciding is a person's act in their own session.
    const selfDecide = await app.request(
      `/api/approvals/${approvalId}/decide`,
      req("POST", adminCli, { decision: "approve" }),
    )
    expect(selfDecide.status).toBe(403)

    const decided = await decideApproval({
      orgId,
      requestId: approvalId,
      actor: admin,
      decision: "approve",
    })
    expect(decided.status).toBe("approved")
    expect((await activeCustomApp(orgId, appName))?.version).toBe("0.1.0")
    resetInstallTrustCache(appName)

    const status = await app.request(
      `/api/apps/builder/drafts/${draftId}/status`,
      req("GET", adminCli),
    )
    const s = (await envelope<DraftStatus>(status)).data
    expect(s.installed).toMatchObject({ version: "0.1.0", draftVersion: 2 })
    expect(s.publishes[0]).toMatchObject({ version: "0.1.0", draftId, n: 2 })
  }, 120_000)

  it("a publish from a CLI token without kernel:apps:admin still only asks", async () => {
    const token = await cliLogin()
    const res = await app.request(
      `/api/apps/builder/drafts/${draftId}/publish`,
      req("POST", token, {}),
    )
    expect(res.status).toBe(202)
  }, 120_000)

  it("the install routes refuse a CLI token, admin scope or not, and so do rollback, uninstall and outbound grants", async () => {
    const calls: Array<[string, string, unknown]> = [
      ["POST", "/api/apps/custom/install", { url: "https://example.com/x.liaisonapp" }],
      ["POST", "/api/apps/install", { url: "https://example.com/x.liaisonapp" }],
      ["POST", `/api/apps/${appName}/rollback`, {}],
      ["POST", `/api/apps/${appName}/outbound`, { grantedDomains: ["example.com"] }],
      ["DELETE", `/api/apps/${appName}`, undefined],
    ]
    for (const [method, path, body] of calls) {
      const res = await app.request(path, req(method, adminCli, body))
      expect({ path, status: res.status }).toEqual({ path, status: 403 })
      expect((await envelope<unknown>(res)).error.message).toContain("cannot install or change")
    }
    expect((await activeCustomApp(orgId, appName))?.version).toBe("0.1.0")
  })

  it("the interface consent from the CLI needs the person's typed confirmation and kernel:apps:admin", async () => {
    const path = `/api/apps/${appName}/ui-approval`
    const noAdmin = await cliLogin()
    const savedTemplate = env.LIAISON_ORG_HOST_TEMPLATE
    try {
      // Without an address per organization, an organization's own app has no page to
      // consent to: the approval is refused with the reason, not recorded for nothing.
      env.LIAISON_ORG_HOST_TEMPLATE = undefined
      forgetOrgHostCache()
      const nowhere = await app.request(
        path,
        req("POST", adminCli, { approved: true, confirm: appName }),
      )
      expect(nowhere.status).toBe(409)

      // With one, the org's own address serves the app's page, and the consent is taken there.
      env.LIAISON_ORG_HOST_TEMPLATE = "https://{slug}.example.com"
      forgetOrgHostCache()
      const [org] = await sql<{ slug: string }[]>`
        SELECT slug FROM kernel.organizations WHERE id = ${orgId}`
      const host = `${org!.slug}.example.com`
      const atOrg = (init: RequestInit) => {
        const headers = new Headers(init.headers)
        headers.set("host", host)
        return app.request(`http://${host}${path}`, { ...init, headers })
      }

      const bare = await atOrg(req("POST", adminCli, { approved: true }))
      expect(bare.status).toBe(400)
      const wrong = await atOrg(req("POST", adminCli, { approved: true, confirm: "other" }))
      expect(wrong.status).toBe(400)

      const denied = await atOrg(req("POST", noAdmin, { approved: true, confirm: appName }))
      expect(denied.status).toBe(403)

      const ok = await atOrg(req("POST", adminCli, { approved: true, confirm: appName }))
      expect(ok.status).toBe(200)
      const [audit] = await sql<{ metadata: Record<string, unknown> }[]>`
        SELECT metadata FROM kernel.audit_log
        WHERE org_id = ${orgId} AND app = ${appName} AND action = 'app.ui_full_access.approved'`
      expect(audit?.metadata).toMatchObject({ via: "device-session" })

      // Withdrawing needs no confirmation.
      const withdrawn = await atOrg(req("POST", adminCli, { approved: false }))
      expect(withdrawn.status).toBe(200)
    } finally {
      env.LIAISON_ORG_HOST_TEMPLATE = savedTemplate
      forgetOrgHostCache()
    }
  })
})
