// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The same gated call twice in one conversation while the first still waits
// re-surfaces the first approval instead of staging a second card (walk
// 2026-12-01: one contact's tag edit chained as a step of the turn's request
// AND staged again on its own, so the person approved one change twice).

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { randomUUID } from "node:crypto"
import { sql as drizzleSql } from "drizzle-orm"
import { z } from "zod"
import { extractRows } from "~/db"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import { toolRegistry } from "~/modules/apps/app-registries"
import { insertSql } from "~/seed/factories/org/test-rows"
import * as minimal from "~/seed/tiers/minimal"

const { executeTool } = await import("~/modules/apps/execute-tool")

let orgId: string
let userId: string
let threadId: string
let otherThreadId: string
let runs = 0

beforeAll(async () => {
  const slug = `identical-approval-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  orgId = randomUUID()
  userId = randomUUID()
  await withSystemDb("identical-approval-fixture", async (tx) => {
    await tx.execute(
      drizzleSql.raw(insertSql("kernel.organizations", { id: orgId, name: "Dedupe", slug })),
    )
    await tx.execute(
      drizzleSql.raw(
        insertSql("kernel.users", {
          id: userId,
          org_id: orgId,
          email: `tom-${slug}@x.test`,
          name: "Tom",
          status: "active",
          password_hash: "h",
          auth_version: 1,
          permission_version: 1,
        }),
      ),
    )
  })
  threadId = await minimal.thread(orgId, userId)
  otherThreadId = await minimal.thread(orgId, userId)
  toolRegistry.set([orgId, "dedupe", "tag"], {
    appName: "dedupe",
    name: "tag",
    description: "Tag a contact",
    requiredScopes: ["dedupe:tags:write"],
    gated: true,
    params: z.object({ contactId: z.string(), tags: z.array(z.string()) }),
    handler: async () => {
      runs++
      return { ok: true }
    },
  } as never)
})

afterAll(() => {
  toolRegistry.delete([orgId, "dedupe", "tag"])
})

function stage(params: { contactId: string; tags: string[] }, thread = threadId) {
  return executeTool({
    toolName: "dedupe:tag",
    orgId,
    actor: {
      actorType: "user",
      userId,
      orgId,
      scopes: ["dedupe:tags:write"],
      dimensionGrants: {},
    } as never,
    params,
    threadId: thread,
    origin: "in-app-agent",
  })
}

async function waiting(): Promise<number> {
  const rows = await withPrivilegedDb(orgId, "identical-approval-read", async (tx) =>
    extractRows<{ n: number }>(
      await tx.execute(drizzleSql`
        SELECT count(*)::int AS n FROM kernel.approval_requests
         WHERE org_id = ${orgId} AND tool_name = 'dedupe:tag'
           AND status IN ('pending', 'deferred')`),
    ),
  )
  return rows[0]?.n ?? 0
}

describe("the same gated call again while it waits", () => {
  it("re-surfaces the waiting approval; a different change or another conversation gets its own", async () => {
    const first = await stage({ contactId: "c-claire", tags: ["hot"] })
    const firstId = first.blocked?.approvalRequestId
    expect(firstId).toBeString()
    const repeat = await stage({ contactId: "c-claire", tags: ["hot"] })
    expect(repeat.blocked?.approvalRequestId).toBe(firstId!)
    expect(await waiting()).toBe(1)

    const other = await stage({ contactId: "c-marc", tags: ["hot"] })
    expect(other.blocked?.approvalRequestId).toBeString()
    // A second change in the turn joins the request as a step, not as a copy of the first.
    const marcAgain = await stage({ contactId: "c-marc", tags: ["hot"] })
    expect(marcAgain.blocked?.approvalRequestId).toBe(other.blocked?.approvalRequestId ?? "")
    expect(await waiting()).toBe(2)

    const elsewhere = await stage({ contactId: "c-claire", tags: ["hot"] }, otherThreadId)
    expect(elsewhere.blocked?.approvalRequestId).not.toBe(firstId!)
    expect(await waiting()).toBe(3)
    expect(runs).toBe(0)
  }, 60_000)
})
