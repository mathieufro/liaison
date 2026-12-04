// SPDX-License-Identifier: FSL-1.1-ALv2
// `run_after`: a later call that needs no value from an earlier parked call (a reply
// announcing what a write did) still runs only after it. The reserved argument places it
// as the dependent step of that call's request; it never reaches the tool's schema,
// handler or stored payload; one approval runs both in order, and a write that fails
// keeps the reply from going out.
import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test"
import { z } from "zod"
import { sql } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import type { ActorContext, UserContext } from "~/db/rls"
import * as jobsModule from "~/infra/jobs/jobs"
import { decideApproval } from "~/modules/approvals/decide"
import { recordStarted, recordSucceeded } from "~/modules/approvals/handler-protocol"
import { toolRegistry } from "~/modules/apps/app-registries"
import { executeTool } from "~/modules/apps/execute-tool"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

// A failure cascade enqueues the agent re-invocation; kernel job workers only register in
// index.ts, so the enqueue is a recorded no-op here (a restored spy, never mock.module).
const enqueueAppJobSpy = spyOn(jobsModule, "enqueueAppJob").mockImplementation(
  (async (_appName: string, jobName: string) =>
    `${jobName}:stub`) as typeof jobsModule.enqueueAppJob,
)

const ORG = "00000000-0000-4000-8000-0000000e5a01"
const USER = "00000000-0000-4000-8000-0000000e5a02"
const THREAD = "00000000-0000-4000-8000-0000000e5a03"
const OTHER_THREAD = "00000000-0000-4000-8000-0000000e5a04"
const actor: ActorContext & UserContext = {
  actorType: "user",
  userId: USER,
  orgId: ORG,
  scopes: ["seq_after:write", "seq_after:approve"],
  dimensionGrants: {},
}

/** Every handler call, in order, with the params it got. */
const calls: Array<{ tool: string; params: Record<string, unknown> }> = []
let moveFails = false

async function recordSelf(toolName: string, result: Record<string, unknown>) {
  const [row] = await sql`SELECT id, decided_by FROM kernel.approval_requests
    WHERE org_id = ${ORG} AND tool_name = ${toolName} AND status = 'approving' LIMIT 1`
  const ctx = { orgId: ORG, approvalRequestId: row.id, approvalDeciderId: row.decided_by, toolName }
  await withPrivilegedDb(ORG, "run-after-rec", (tx) => recordStarted(tx, ctx, toolName))
  await withPrivilegedDb(ORG, "run-after-rec", (tx) => recordSucceeded(tx, ctx, toolName, result))
}

function tool(name: string, handler: (p: Record<string, unknown>) => Promise<unknown>, extra = {}) {
  toolRegistry.set([ORG, "seq_after", name], {
    appName: "seq_after",
    name,
    description: name,
    requiredScopes: ["seq_after:write"],
    gated: true,
    // A strict schema: an unknown key would be refused, so `run_after` must be gone before it.
    params: z
      .object({ fromEmail: z.string(), toEmail: z.string(), text: z.string() })
      .partial()
      .strict(),
    handler: async (p: Record<string, unknown>) => {
      calls.push({ tool: name, params: p })
      return handler(p)
    },
    ...extra,
  } as any)
}

beforeAll(async () => {
  await acquireTestLock()
  await sql`INSERT INTO kernel.organizations (id, name, slug)
    VALUES (${ORG}, 'Run After Org', 'run-after-org') ON CONFLICT DO NOTHING`
  await sql`INSERT INTO kernel.users (id, org_id, email, name, status, password_hash)
    VALUES (${USER}, ${ORG}, 'run-after@test.com', 'Decider', 'active', 'hash') ON CONFLICT DO NOTHING`
  for (const thread of [THREAD, OTHER_THREAD]) {
    await sql`INSERT INTO kernel.threads (id, org_id, handle, type, created_by)
      VALUES (${thread}, ${ORG}, ${`run-after-${thread.slice(-2)}`}, 'agent_chat', ${USER})
      ON CONFLICT DO NOTHING`
    await sql`INSERT INTO kernel.thread_participants (thread_id, user_id, org_id, role)
      VALUES (${thread}, ${USER}, ${ORG}, 'admin') ON CONFLICT DO NOTHING`
    await sql`INSERT INTO kernel.user_thread_state (user_id, thread_id, org_id)
      VALUES (${USER}, ${thread}, ${ORG}) ON CONFLICT DO NOTHING`
  }
  for (const scope of ["seq_after:write", "seq_after:approve"]) {
    await sql`INSERT INTO kernel.user_scope_grants (user_id, org_id, scope)
      VALUES (${USER}, ${ORG}, ${scope}) ON CONFLICT DO NOTHING`
  }
  // The write: moves what one address holds to another. It returns no value a later step needs.
  tool("move", async () => {
    if (moveFails) throw new Error("upstream refused the move")
    const r = { moved: true }
    await recordSelf("seq_after:move", r)
    return r
  })
  // The same write with an output, to sequence on a token from its `outputs`.
  tool(
    "move_with_id",
    async () => {
      const r = { record_id: "rec-1" }
      await recordSelf("seq_after:move_with_id", r)
      return r
    },
    { referenceableOutputs: ["record_id"] },
  )
  // The reply announcing the result: it cites no value of the move.
  tool("reply", async (p) => {
    const r = { sent: p.text }
    await recordSelf("seq_after:reply", r)
    return r
  })
})
afterEach(async () => {
  calls.length = 0
  moveFails = false
  await sql`DELETE FROM kernel.approved_handler_executions WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.messages WHERE org_id = ${ORG}`
  await sql`DELETE FROM kernel.approval_requests WHERE org_id = ${ORG}`
})
afterAll(async () => {
  enqueueAppJobSpy.mockRestore()
  toolRegistry.deleteByPrefix([ORG])
  await releaseTestLock()
})

function call(name: string, params: Record<string, unknown>, threadId = THREAD) {
  return executeTool({
    toolName: `seq_after:${name}`,
    orgId: ORG,
    actor,
    params,
    origin: "in-app-agent",
    threadId,
  })
}

async function rowOf(id: string) {
  const [r] = await sql<
    {
      status: string
      bundle_id: string | null
      depends_on_id: string | null
      current_payload: Record<string, unknown>
    }[]
  >`SELECT status, bundle_id, depends_on_id, current_payload
    FROM kernel.approval_requests WHERE id = ${id}`
  return r
}

const MOVE = { fromEmail: "old@example.com", toEmail: "new@example.com" }
const REPLY = "Your subscription is now on new@example.com."

describe("run_after", () => {
  it("a reply with run_after joins the parked write's request as its dependent step; one approval runs both in order", async () => {
    const move = await call("move", MOVE)
    const moveId = move.blocked?.approvalRequestId ?? ""
    expect(moveId).toMatch(/^[0-9a-f-]{36}$/)
    // A write with no outputs still tells the agent how to make a step wait for it.
    expect(move.blocked?.hint).toContain(`run_after: "${moveId}"`)

    const reply = await call("reply", { text: REPLY, run_after: moveId })
    const replyId = reply.blocked?.approvalRequestId ?? ""
    expect(reply.blocked?.sequenced).toBe(true)
    const row = await rowOf(replyId)
    expect(row.status).toBe("deferred")
    expect(row.bundle_id).toBe(moveId)
    expect(row.depends_on_id).toBe(moveId)
    // The reserved argument is the platform's: never part of the payload the card shows and runs.
    expect(row.current_payload).toEqual({ text: REPLY })
    expect(calls).toHaveLength(0)

    await decideApproval({ orgId: ORG, requestId: moveId, actor, decision: "approve" })

    expect((await rowOf(moveId)).status).toBe("approved")
    expect((await rowOf(replyId)).status).toBe("approved")
    expect(calls.map((c) => c.tool)).toEqual(["move", "reply"])
    expect(calls[1]?.params).toEqual({ text: REPLY })
  })

  it("takes a token from the earlier call's outputs, or a list naming steps of one request", async () => {
    const move = await call("move_with_id", MOVE)
    const moveId = move.blocked?.approvalRequestId ?? ""
    const token = move.blocked?.outputs?.record_id ?? ""
    expect(move.blocked?.hint).toContain(`run_after: "${token}"`)
    const reply = await call("reply", { text: REPLY, run_after: [token, moveId] })
    const row = await rowOf(reply.blocked?.approvalRequestId ?? "")
    expect(row.depends_on_id).toBe(moveId)
    expect(row.current_payload).toEqual({ text: REPLY })
  })

  it("a write that fails keeps the reply from going out", async () => {
    moveFails = true
    const moveId = (await call("move", MOVE)).blocked?.approvalRequestId ?? ""
    const replyId = (await call("reply", { text: REPLY, run_after: moveId })).blocked
      ?.approvalRequestId as string
    await decideApproval({ orgId: ORG, requestId: moveId, actor, decision: "approve" }).catch(
      () => undefined,
    )
    expect(calls.map((c) => c.tool)).toEqual(["move"])
    expect(["deferred", "cancelled"]).toContain((await rowOf(replyId)).status)
    expect((await rowOf(moveId)).status).not.toBe("approved")
  })

  it("refuses a value that names no step, and a step of another conversation, staging nothing", async () => {
    const refusal = (p: Promise<unknown>) =>
      p.then(
        () => null,
        (err: Error & { code?: string }) => err,
      )
    const bad = await refusal(call("reply", { text: REPLY, run_after: "the move above" }))
    expect(bad?.code).toBe("invalid_ref")
    expect(bad?.message).toContain("run_after")

    const elsewhere = (await call("move", MOVE, OTHER_THREAD)).blocked?.approvalRequestId ?? ""
    const cross = await refusal(call("reply", { text: REPLY, run_after: elsewhere }))
    expect(cross?.code).toBe("invalid_ref")
    expect(cross?.message).toContain("not found in this conversation")
    const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n
      FROM kernel.approval_requests WHERE org_id = ${ORG} AND tool_name = 'seq_after:reply'`
    expect(n).toBe(0)
  })
})
