// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The admin routes the native apps call (people, invitations, roles, scope and
// dimension grants, the catalogues; native-contract.ts), asked as a native app
// asks them: under test every answer of a registered route is checked against
// its declared contract (lib/native-contract.ts).
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test"
import { app } from "~/app"
import * as minimal from "~/seed/tiers/minimal"
import { nativeRequest } from "~/tests/helpers/native-request"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

setDefaultTimeout(120_000)

let admin: minimal.Session
let memberId: string
const PROBE = process.env.ADMIN_CONTRACT_PROBE === "1"

async function ask(method: string, path: string, json?: unknown) {
  const res = await nativeRequest(app, `/api${path}`, {
    method,
    token: admin.bearer,
    ...(json !== undefined ? { json } : {}),
  })
  const text = await res.text()
  if (PROBE) console.log(`PROBE ${method} ${path} ${res.status} ${text}`)
  return {
    status: res.status,
    body: text === "" ? null : (JSON.parse(text) as { data?: any; error?: unknown }),
  }
}

async function ok(method: string, path: string, json?: unknown, status = 200): Promise<any> {
  const a = await ask(method, path, json)
  if (PROBE) return a.body?.data
  expect({ route: `${method} ${path}`, status: a.status, error: a.body?.error }).toEqual({
    route: `${method} ${path}`,
    status,
    error: undefined,
  })
  return a.body?.data
}

beforeAll(async () => {
  await acquireTestLock()
  admin = await minimal.adminSession((await createTestOrg()).id)
  memberId = (await minimal.person(admin.orgId, { name: "Ana Member" })).id
})
afterAll(releaseTestLock)

describe("admin routes answer their native contract", () => {
  it("people, invitations, roles, grants, catalogues", async () => {
    await ok("GET", "/admin/users")
    await ok("GET", `/admin/users/${memberId}`)
    await ok("GET", `/admin/users/${memberId}/hidden-apps`)
    await ok("PUT", `/admin/users/${memberId}/hidden-apps`, { hiddenSidebarApps: ["tickets"] })
    await ok("POST", `/admin/users/${memberId}/deactivate`)
    await ok("POST", `/admin/users/${memberId}/reactivate`)

    await ok("GET", "/admin/scope-catalog")
    await ok("GET", "/admin/dimension-catalog")
    const roles = await ok("GET", "/admin/roles")
    const role = await ok(
      "POST",
      "/admin/roles",
      { name: "Field team", description: "On site" },
      201,
    )
    await ok("GET", `/admin/roles/${role.id}`)
    await ok("POST", `/admin/roles/${role.id}/scopes`, { scope: "tickets:tickets:read" }, 201)
    await ok(
      "POST",
      `/admin/roles/${role.id}/dimensions`,
      { dimension: "team", values: ["ops"] },
      201,
    )
    await ok("POST", `/admin/roles/${role.id}/users`, { userId: memberId }, 201)
    await ok("GET", `/admin/roles/${role.id}`)
    await ok("DELETE", `/admin/roles/${role.id}/users/${memberId}`)
    await ok("DELETE", `/admin/roles/${role.id}/dimensions/team`)
    await ok(
      "DELETE",
      `/admin/roles/${role.id}/scopes/${encodeURIComponent("tickets:tickets:read")}`,
    )
    await ok("GET", `/admin/roles/users/${memberId}/dimensions`)
    await ok(
      "POST",
      `/admin/roles/users/${memberId}/scopes`,
      { scope: "tickets:tickets:read" },
      201,
    )
    await ok(
      "DELETE",
      `/admin/roles/users/${memberId}/scopes/${encodeURIComponent("tickets:tickets:read")}`,
    )
    await ok(
      "POST",
      `/admin/roles/users/${memberId}/dimensions`,
      { dimension: "team", values: ["ops"] },
      201,
    )
    await ok("DELETE", `/admin/roles/users/${memberId}/dimensions/team`)
    await ok("DELETE", `/admin/roles/${role.id}`)

    const memberRole = (roles as Array<{ id: string; name: string }>).find(
      (r) => r.name === "Member",
    )
    await ok(
      "POST",
      "/admin/invites",
      { email: "new.person@example.com", roleId: memberRole?.id ?? roles[0].id },
      201,
    )
    await ok("GET", "/org")
    await ok("GET", "/org/settings/media-analysis")
    await ok("GET", "/admin/version-check")
  })
})
