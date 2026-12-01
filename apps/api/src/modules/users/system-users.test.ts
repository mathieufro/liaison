// SPDX-License-Identifier: FSL-1.1-ALv2
//
// System users (modules/users/system-user.ts): the erasure's "Deleted user" sentinel and the calls
// document creator "Liaison" are no people. No list, search, picker or count of people shows them,
// nobody can reactivate one or give it a role, and their names still resolve for whoever reads a
// record they author.

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { app } from "~/app"
import { sql } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import { type UserContext, withRlsContext } from "~/db/rls"
import { externalTargetRefusal } from "~/modules/agent/tools/admin-tools"
import { handleUsersSearch } from "~/modules/agent/tools/user-tools"
import { ensureCallDocumentCreator } from "~/modules/calls/call-documents"
import { ensureSentinelUser } from "~/modules/erasure/erase-user"
import { countSeats } from "~/modules/org/caps"
import { assignRole } from "~/modules/permissions/roles"
import { createScope } from "~/modules/permissions/types"
import { listShareMembers } from "~/modules/sharing/targets"
import { getUserPreview, listUsers, reactivateUser } from "~/modules/users/service"
import { SystemUserError } from "~/modules/users/system-user"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

describe("system users", () => {
  let orgId: string
  let admin: minimal.Session
  let member: minimal.Session
  let erasureSentinel: string
  let callsCreator: string
  let seatsBefore: number

  const ctxOf = (s: minimal.Session, scopes: string[]): UserContext => ({
    actorType: "user",
    userId: s.userId,
    orgId,
    scopes,
    dimensionGrants: { "*": ["*"] },
  })

  beforeAll(async () => {
    await acquireTestLock()
    admin = await minimal.adminSession((await createTestOrg()).id)
    orgId = admin.orgId
    member = await minimal.session(orgId, { role: "member" })
    seatsBefore = await withPrivilegedDb(orgId, "test-seats", (tx) => countSeats(tx, orgId))
    ;[erasureSentinel, callsCreator] = await withPrivilegedDb(
      orgId,
      "test-system-users",
      async (tx) => [
        await ensureSentinelUser(tx, orgId),
        await ensureCallDocumentCreator(tx, orgId),
      ],
    )
  })

  afterAll(async () => {
    await releaseTestLock()
  })

  it("both placeholders are created as system users", async () => {
    const rows = await sql`
      SELECT id::text, user_type, status FROM kernel.users
       WHERE id IN (${erasureSentinel}::uuid, ${callsCreator}::uuid) ORDER BY id`
    expect(rows.map((r) => [r.user_type, r.status])).toEqual([
      ["system", "deactivated"],
      ["system", "deactivated"],
    ])
  })

  it("the admin members list, kernel__users_list and the share-target picker leave them out", async () => {
    const ids = await withRlsContext(ctxOf(admin, ["*"]), async (tx) => ({
      people: (await listUsers(tx, { orgId, page: 1, limit: 100 })).rows.map((r) => r.id),
      imported: (await listUsers(tx, { orgId, page: 1, limit: 100, kind: "imported" })).rows.map(
        (r) => r.id,
      ),
      share: (await listShareMembers(tx, orgId)).map((r) => r.userId),
    }))
    for (const list of [ids.people, ids.imported, ids.share]) {
      expect(list).not.toContain(erasureSentinel)
      expect(list).not.toContain(callsCreator)
    }
    expect(ids.people).toContain(member.userId)
  })

  it("users_search finds neither, by name or by email", async () => {
    for (const query of ["Liaison", "Deleted user", "calls-system", "deleted-user-sentinel"]) {
      const found = await withRlsContext(ctxOf(member, ["kernel:users:read"]), (tx) =>
        handleUsersSearch({ query }, { userId: member.userId, orgId, db: tx }),
      )
      const ids = found.items.map((i) => i.id)
      expect(ids).not.toContain(erasureSentinel)
      expect(ids).not.toContain(callsCreator)
    }
  })

  it("they take no seat", async () => {
    const seats = await withPrivilegedDb(orgId, "test-seats", (tx) => countSeats(tx, orgId))
    expect(seats).toBe(seatsBefore)
  })

  it("a member still reads their names, so the records they author name them", async () => {
    const names = await withRlsContext(ctxOf(member, []), async (tx) => [
      (await getUserPreview(tx, { orgId, userId: erasureSentinel }))?.name,
      (await getUserPreview(tx, { orgId, userId: callsCreator }))?.name,
    ])
    expect(names).toEqual(["Deleted user", "Liaison"])
  })

  it("reactivation is refused and they stay deactivated", async () => {
    for (const targetId of [erasureSentinel, callsCreator]) {
      await expect(
        withPrivilegedDb(orgId, "test-reactivate", (tx) =>
          reactivateUser(tx, { targetId, actorId: admin.userId, orgId, actorScopes: ["*"] }),
        ),
      ).rejects.toBeInstanceOf(SystemUserError)
    }
    const rows = await sql`
      SELECT status FROM kernel.users WHERE id IN (${erasureSentinel}::uuid, ${callsCreator}::uuid)`
    expect(rows.map((r) => r.status)).toEqual(["deactivated", "deactivated"])
  })

  it("the reactivate route answers 409 SYSTEM_USER", async () => {
    const res = await app.request(`/api/admin/users/${callsCreator}/reactivate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${admin.bearer}` },
    })
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("SYSTEM_USER")
  })

  it("no role lands on one, and the agent tools refuse it before staging", async () => {
    const [role] =
      await sql`SELECT id::text FROM kernel.roles WHERE org_id = ${orgId}::uuid LIMIT 1`
    const assigned = await withRlsContext(ctxOf(admin, ["*"]), (tx) =>
      assignRole(tx, {
        orgId,
        userId: callsCreator,
        roleId: role.id,
        actorId: admin.userId,
        actorScopes: [createScope("*")],
        actorDimensionGrants: { "*": ["*"] },
      }),
    )
    expect(assigned).toBeNull()
    const [held] = await sql`
      SELECT count(*)::int AS n FROM kernel.user_roles
       WHERE user_id IN (${erasureSentinel}::uuid, ${callsCreator}::uuid)`
    expect(held.n).toBe(0)
    expect((await externalTargetRefusal(orgId, erasureSentinel))?.code).toBe("USER_IS_SYSTEM")
    expect(await externalTargetRefusal(orgId, member.userId)).toBeNull()
  })
})
