// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Two identical gated calls made at the same moment stage ONE approval. An agent
// that fires the same gated call twice in one step (parallel tool calls) used to
// get two cards for one action: both calls looked for a waiting approval before
// either had written its own, both found none, and both inserted. Approving the
// second card ran the action a second time. The staging now re-checks under a
// lock on the call's identity in the transaction that writes the row, so the
// second call answers with the first call's approval, for every gated tool:
// a tool with a dedupe key (one waiting approval per key) and a tool without one
// (one waiting approval per identical call in a conversation) alike.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { randomUUID } from "node:crypto"
import { sql as drizzleSql } from "drizzle-orm"
import { z } from "zod"
import { extractRows } from "~/db"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import { type RunContext, runContextStore } from "~/modules/agent/runtime/run-context"
import { createTurnScopeAccumulator } from "~/modules/agent/scopes/turn-scope-accumulator"
import { approvalDedupeKeyRegistry, toolRegistry } from "~/modules/apps/app-registries"
import { insertSql } from "~/seed/factories/org/test-rows"

const { executeTool } = await import("~/modules/apps/execute-tool")

const APP = "racer"
let orgId: string
let userId: string
let runs = 0

function registerTool(name: string, dedupeKey: string | null): void {
  toolRegistry.set([orgId, APP, name], {
    appName: APP,
    name,
    description: name,
    requiredScopes: [`${APP}:items:write`],
    gated: true,
    noAutoApprove: true,
    approvalImpact: "external",
    params: z.object({ guardKey: z.string().optional(), note: z.string() }).passthrough(),
    handler: async () => {
      runs++
      return { ok: true }
    },
  } as never)
  if (dedupeKey) approvalDedupeKeyRegistry.set([orgId, APP, name], dedupeKey)
}

async function newThread(): Promise<string> {
  const id = randomUUID()
  await withSystemDb("approval-staging-race-thread", async (tx) => {
    await tx.execute(
      drizzleSql.raw(
        insertSql("kernel.threads", {
          id,
          org_id: orgId,
          handle: `race-${id.slice(0, 8)}`,
          type: "agent_chat",
          created_by: userId,
          tainted: false,
        }),
      ),
    )
    await tx.execute(
      drizzleSql.raw(
        insertSql("kernel.thread_participants", { thread_id: id, user_id: userId, org_id: orgId }),
      ),
    )
  })
  return id
}

beforeAll(async () => {
  const slug = `approval-staging-race-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  await withSystemDb("approval-staging-race-fixture", async (tx) => {
    orgId = randomUUID()
    userId = randomUUID()
    await tx.execute(
      drizzleSql.raw(insertSql("kernel.organizations", { id: orgId, name: "Staging Race", slug })),
    )
    await tx.execute(
      drizzleSql.raw(
        insertSql("kernel.users", {
          id: userId,
          org_id: orgId,
          email: `racer-${slug}@x.test`,
          name: "racer",
          status: "active",
          password_hash: "h",
          auth_version: 1,
          permission_version: 1,
        }),
      ),
    )
  })
  registerTool("keyed_send", "guardKey")
  registerTool("plain_send", null)
})

afterAll(() => {
  toolRegistry.delete([orgId, APP, "keyed_send"])
  toolRegistry.delete([orgId, APP, "plain_send"])
  approvalDedupeKeyRegistry.delete([orgId, APP, "keyed_send"])
})

function call(tool: string, params: Record<string, unknown>, threadId?: string) {
  return executeTool({
    toolName: `${APP}:${tool}`,
    orgId,
    actor: {
      actorType: "user",
      userId,
      orgId,
      scopes: [`${APP}:items:write`],
      dimensionGrants: {},
    } as never,
    params,
    origin: "in-app-agent",
    ...(threadId ? { threadId } : {}),
  })
}

function turnFrame(): RunContext {
  const runId = randomUUID()
  return {
    runId,
    parentRunId: null,
    rootRunId: runId,
    nestingDepth: 0,
    turnScopeAccumulator: createTurnScopeAccumulator(),
  }
}

/** Every approval still waiting for this tool: pending, or a deferred step of a request. */
async function waiting(tool: string, match: { key?: string; note?: string }) {
  return withPrivilegedDb(orgId, "approval-staging-race-read", async (tx) =>
    extractRows<{ id: string; status: string }>(
      await tx.execute(drizzleSql`
        SELECT id, status FROM kernel.approval_requests
        WHERE org_id = ${orgId} AND tool_name = ${`${APP}:${tool}`}
          AND status IN ('pending', 'deferred')
          ${match.key ? drizzleSql`AND tool_params->>'guardKey' = ${match.key}` : drizzleSql``}
          ${match.note ? drizzleSql`AND tool_params->>'note' = ${match.note}` : drizzleSql``}`),
    ),
  )
}

describe("two identical gated calls at the same moment", () => {
  it("a tool with a dedupe key stages one approval and both callers get its handle", async () => {
    const params = { guardKey: `ver-${randomUUID()}`, note: "send v3" }
    const [a, b] = await Promise.all([call("keyed_send", params), call("keyed_send", params)])
    expect(a.blocked?.reason).toBe("gated")
    expect(b.blocked?.reason).toBe("gated")
    const rows = await waiting("keyed_send", { key: params.guardKey })
    expect(rows.length).toBe(1)
    expect(a.blocked!.approvalRequestId).toBe(rows[0]!.id)
    expect(b.blocked!.approvalRequestId).toBe(rows[0]!.id)
    expect(runs).toBe(0)
  })

  it("a tool without a dedupe key, in one conversation, stages one approval", async () => {
    const threadId = await newThread()
    const params = { note: `plain-${randomUUID()}` }
    const [a, b] = await Promise.all([
      call("plain_send", params, threadId),
      call("plain_send", params, threadId),
    ])
    const rows = await waiting("plain_send", { note: params.note })
    expect(rows.length).toBe(1)
    expect(a.blocked!.approvalRequestId).toBe(rows[0]!.id)
    expect(b.blocked!.approvalRequestId).toBe(rows[0]!.id)
    expect(runs).toBe(0)
  })

  it("an agent's two parallel calls in one step stage one approval, not a request and a step", async () => {
    const threadId = await newThread()
    const params = { guardKey: `ver-${randomUUID()}`, note: "send v3" }
    const [a, b] = await runContextStore.run(turnFrame(), () =>
      Promise.all([call("keyed_send", params, threadId), call("keyed_send", params, threadId)]),
    )
    const rows = await waiting("keyed_send", { key: params.guardKey })
    expect(rows.map((r) => r.status)).toEqual(["pending"])
    expect(a.blocked!.approvalRequestId).toBe(rows[0]!.id)
    expect(b.blocked!.approvalRequestId).toBe(rows[0]!.id)
    expect(runs).toBe(0)
  })

  it("different calls still stage their own approvals", async () => {
    const threadId = await newThread()
    const [a, b] = await Promise.all([
      call("plain_send", { note: `one-${randomUUID()}` }, threadId),
      call("plain_send", { note: `two-${randomUUID()}` }, threadId),
    ])
    expect(a.blocked!.approvalRequestId).not.toBe(b.blocked!.approvalRequestId)
  })
})
