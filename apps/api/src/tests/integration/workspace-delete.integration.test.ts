// SPDX-License-Identifier: FSL-1.1-ALv2
//
// "Delete this workspace and my account" (spec S15), through the real app.
//
// Pinned here:
//   * the SOLE_MEMBER refusal says when a workspace deletion takes effect on this server
//     (`workspaceDeletion`, from the edition: deferred 30 days when managed, immediate when not),
//   * the last admin is refused only while other active members remain (409 LAST_ADMIN, which
//     names both ways out); the sole member's plain account deletion is refused with
//     409 SOLE_MEMBER, pointing at the workspace deletion,
//   * the workspace deletion is for the admin who is the only active member: anyone else gets
//     409 NOT_SOLE_MEMBER before the emailed code is spent,
//   * self-hosted: the org's own deletion path starts (the org is marked deleting, the ledger row
//     records who asked and the waivers), and the server's operator org is refused while other
//     orgs exist,
//   * managed: one signed `org.close_now` message goes to the control plane and its
//     `deleteAfter` comes back; a control plane that cannot act answers 503 with nothing deleted.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { sql as drizzleSql } from "drizzle-orm"
import { app } from "~/app"
import { extractRows } from "~/db"
import { withSystemDb } from "~/db/privileged"
import { hashToken } from "~/lib/crypto"
import { _setEdition } from "~/lib/edition"
import { env } from "~/lib/env"
import { redis } from "~/lib/redis"
import { resetOperatorOrgCache, resolveOperatorOrgId } from "~/modules/apps/operator-org"
import { stepUpCodeKey } from "~/modules/auth/step-up"
import { BillingClientTestAccess } from "~/modules/billing-managed/control-client"
import {
  deleteIdentity,
  encryptInstanceKey,
  mintIdentity,
  writeIdentity,
} from "~/modules/liaison-team/identity"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

const ENDPOINT = "https://control.test/webhooks/x/control"
const mutableEnv = env as {
  LIAISON_TEAM_ENDPOINT: string
  LIAISON_OPERATOR_ORG_ID?: string
  LIAISON_ORG_HOST_TEMPLATE?: string
}
const saved = { ...mutableEnv }

interface Sent {
  url: string
  body: { type: string; data: Record<string, unknown> }
}
let sent: Sent[] = []

function control(reply: unknown) {
  BillingClientTestAccess.setFetch((async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body ?? "")) })
    return new Response(JSON.stringify({ data: reply }), { status: 200 })
  }) as typeof fetch)
}

function headers(bearer: string): Record<string, string> {
  return { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" }
}

async function post(path: string, bearer: string, body: unknown): Promise<Response> {
  return app.request(`/api/auth/account/${path}`, {
    method: "POST",
    headers: headers(bearer),
    body: JSON.stringify(body),
  })
}

async function plantCode(userId: string): Promise<string> {
  const code = String(100000 + Math.floor(Math.random() * 900000))
  await redis.set(stepUpCodeKey(userId, "account_delete"), hashToken(code), "EX", 600)
  return code
}

async function errorOf(res: Response): Promise<{ message: string; code?: string }> {
  return ((await res.json()) as { error: { message: string; code?: string } }).error
}

async function soleAdmin(): Promise<minimal.Session> {
  return minimal.adminSession((await createTestOrg()).id)
}

async function orgDeletingAt(orgId: string): Promise<string | null> {
  const rows = await withSystemDb("workspace-delete-test-org", async (tx) =>
    extractRows<{ deleting_at: string | null }>(
      await tx.execute(
        drizzleSql`SELECT deleting_at::text FROM kernel.organizations WHERE id = ${orgId}::uuid`,
      ),
    ),
  )
  return rows[0]?.deleting_at ?? null
}

async function ledgerOf(orgId: string) {
  return withSystemDb("workspace-delete-test-ledger", async (tx) =>
    extractRows<{ operator: string; waivers: Array<{ kind: string }> }>(
      await tx.execute(
        drizzleSql`SELECT operator, waivers FROM kernel.org_deletions
                   WHERE deleted_org_id = ${orgId}::uuid ORDER BY created_at DESC LIMIT 1`,
      ),
    ),
  )
}

beforeAll(async () => {
  await acquireTestLock()
  mutableEnv.LIAISON_ORG_HOST_TEMPLATE = undefined
})

afterAll(async () => {
  Object.assign(mutableEnv, saved)
  _setEdition(null)
  resetOperatorOrgCache()
  BillingClientTestAccess.setFetch(null)
  await releaseTestLock()
})

beforeEach(() => {
  sent = []
  _setEdition("self_hosted")
  mutableEnv.LIAISON_OPERATOR_ORG_ID = saved.LIAISON_OPERATOR_ORG_ID
  resetOperatorOrgCache()
})

afterEach(() => {
  BillingClientTestAccess.setFetch(null)
})

describe("POST /api/auth/account/delete: the last admin", () => {
  test("with other active members: 409 LAST_ADMIN, naming both ways out", async () => {
    const admin = await soleAdmin()
    await minimal.person(admin.orgId, { role: "member" })
    const res = await post("delete", admin.bearer, { stepUpCode: await plantCode(admin.userId) })
    expect(res.status).toBe(409)
    const error = await errorOf(res)
    expect(error.code).toBe("LAST_ADMIN")
    expect(error.message).toMatch(/make another member an admin/i)
    expect(error.message).toMatch(/delete the workspace/i)
    expect(await redis.get(stepUpCodeKey(admin.userId, "account_delete"))).not.toBeNull()
  })

  test("as the sole member: 409 SOLE_MEMBER, pointing at the workspace deletion", async () => {
    const admin = await soleAdmin()
    const res = await post("delete", admin.bearer, { stepUpCode: await plantCode(admin.userId) })
    expect(res.status).toBe(409)
    const error = (await res.json()) as { error: { code: string; workspaceDeletion?: unknown } }
    expect(error.error.code).toBe("SOLE_MEMBER")
    // Self-hosted: the apps say the workspace goes at once, whatever the host name.
    expect(error.error.workspaceDeletion).toEqual({ timing: "immediate" })
    expect(await orgDeletingAt(admin.orgId)).toBeNull()
  })

  test("as the sole member of a managed server: the refusal says it closes now, deleted 30 days later", async () => {
    _setEdition("managed")
    const admin = await soleAdmin()
    const res = await post("delete", admin.bearer, { stepUpCode: await plantCode(admin.userId) })
    expect(res.status).toBe(409)
    const error = (await res.json()) as { error: { code: string; workspaceDeletion?: unknown } }
    expect(error.error.code).toBe("SOLE_MEMBER")
    expect(error.error.workspaceDeletion).toEqual({ timing: "deferred", afterDays: 30 })
    expect(await redis.get(stepUpCodeKey(admin.userId, "account_delete"))).not.toBeNull()
  })
})

describe("POST /api/auth/account/delete-workspace", () => {
  test("refused with other active members, before the code is spent (409 NOT_SOLE_MEMBER)", async () => {
    const admin = await soleAdmin()
    await minimal.person(admin.orgId, { role: "member" })
    const res = await post("delete-workspace", admin.bearer, {
      stepUpCode: await plantCode(admin.userId),
    })
    expect(res.status).toBe(409)
    expect((await errorOf(res)).code).toBe("NOT_SOLE_MEMBER")
    expect(await redis.get(stepUpCodeKey(admin.userId, "account_delete"))).not.toBeNull()
    expect(await orgDeletingAt(admin.orgId)).toBeNull()
  })

  test("refused for a member who is not an admin", async () => {
    const admin = await soleAdmin()
    const member = await minimal.session(admin.orgId, { role: "member" })
    const res = await post("delete-workspace", member.bearer, {
      stepUpCode: await plantCode(member.userId),
    })
    expect(res.status).toBe(409)
    expect((await errorOf(res)).code).toBe("NOT_SOLE_MEMBER")
  })

  test("a wrong code deletes nothing", async () => {
    const admin = await soleAdmin()
    const code = await plantCode(admin.userId)
    const res = await post("delete-workspace", admin.bearer, {
      stepUpCode: code === "000000" ? "111111" : "000000",
    })
    expect(res.status).toBe(422)
    expect(await orgDeletingAt(admin.orgId)).toBeNull()
  })

  test("self-hosted, sole member: the org's deletion starts, recorded with who asked", async () => {
    const admin = await soleAdmin()
    const res = await post("delete-workspace", admin.bearer, {
      stepUpCode: await plantCode(admin.userId),
    })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown }).data).toEqual({
      deleted: true,
      workspace: "deleting",
    })
    expect(await orgDeletingAt(admin.orgId)).not.toBeNull()
    const [ledger] = await ledgerOf(admin.orgId)
    expect(ledger?.operator).toBe(`self-service:${admin.userId}`)
    expect(ledger?.waivers.map((w) => w.kind)).toContain("without-export")
    expect(sent).toHaveLength(0)
  })

  test("self-hosted: the server's operator org is refused while other orgs exist", async () => {
    const admin = await soleAdmin()
    await minimal.secondOrg({ name: "Another Org" })
    mutableEnv.LIAISON_OPERATOR_ORG_ID = admin.orgId
    resetOperatorOrgCache()
    expect(await resolveOperatorOrgId({ fresh: true })).toBe(admin.orgId)
    const others = await withSystemDb("workspace-delete-test-orgs", async (tx) =>
      extractRows<{ n: number }>(
        await tx.execute(
          drizzleSql`SELECT count(*)::int AS n FROM kernel.organizations WHERE id <> ${admin.orgId}::uuid`,
        ),
      ),
    )
    expect(others[0]?.n ?? 0).toBeGreaterThan(0)
    const res = await post("delete-workspace", admin.bearer, {
      stepUpCode: await plantCode(admin.userId),
    })
    expect(res.status).toBe(409)
    expect((await errorOf(res)).code).toBe("OPERATOR_ORG")
    expect(await orgDeletingAt(admin.orgId)).toBeNull()
  })

  describe("managed edition", () => {
    beforeAll(async () => {
      const identity = {
        ...mintIdentity(),
        keyCiphertext: encryptInstanceKey("a7".repeat(32)),
        state: "registered" as const,
        registeredAt: new Date().toISOString(),
      }
      await withSystemDb("workspace-delete-test-identity", (db) => writeIdentity(db, identity))
    })
    afterAll(async () => {
      await withSystemDb("workspace-delete-test-identity", (db) => deleteIdentity(db))
    })
    beforeEach(() => {
      _setEdition("managed")
      mutableEnv.LIAISON_TEAM_ENDPOINT = ENDPOINT
    })

    test("sole member: org.close_now goes to the control plane, its date comes back", async () => {
      const admin = await soleAdmin()
      control({ ok: true, deleteAfter: "2026-12-29T10:00:00.000Z" })
      const res = await post("delete-workspace", admin.bearer, {
        stepUpCode: await plantCode(admin.userId),
      })
      expect(res.status).toBe(200)
      expect(((await res.json()) as { data: unknown }).data).toEqual({
        deleted: true,
        workspace: "closed",
        deleteAfter: "2026-12-29T10:00:00.000Z",
      })
      expect(sent).toHaveLength(1)
      const [s] = sent as [Sent]
      expect(s.url).toBe(`${ENDPOINT}/cell-billing`)
      expect(s.body.type).toBe("org.close_now")
      expect(s.body.data.orgId).toBe(admin.orgId)
      // The control plane deletes it later; the cell starts no deletion of its own.
      expect(await orgDeletingAt(admin.orgId)).toBeNull()
    })

    test("a moving org: 503 to retry, nothing deleted", async () => {
      const admin = await soleAdmin()
      control({ ok: false, code: "org_moving" })
      const res = await post("delete-workspace", admin.bearer, {
        stepUpCode: await plantCode(admin.userId),
      })
      expect(res.status).toBe(503)
      expect((await errorOf(res)).code).toBe("WORKSPACE_CLOSE_UNAVAILABLE")
      expect(await orgDeletingAt(admin.orgId)).toBeNull()
    })

    test("with other members: refused before any message is sent", async () => {
      const admin = await soleAdmin()
      await minimal.person(admin.orgId, { role: "member" })
      control({ ok: true, deleteAfter: "2026-12-29T10:00:00.000Z" })
      const res = await post("delete-workspace", admin.bearer, {
        stepUpCode: await plantCode(admin.userId),
      })
      expect(res.status).toBe(409)
      expect(sent).toHaveLength(0)
    })
  })
})
