// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A WHOLE-COMPANY CLOSURE SAID TO set_away. set_away is one person's days off; the company's days
// off are the projects app's own rows (app_projects.days_off). Both used to take the same dates,
// so "the 25th is a company day off" reached the always-loaded set_away and was written as the
// speaker's own away range. Now the call says whose days they are (wholeCompany), and set_away
// never writes a closure as someone's leave: a holder of the company days-off scope gets that
// tool loaded and named, a person without it gets the missing-access refusal (request access).
// Through the real dispatch (executeTool: params, scopes, the refusal before any gate).

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { sql as drizzleSql } from "drizzle-orm"
import { awaitTimeFeatureSync } from "~/apps/projects/service/time-feature"
import { extractRows } from "~/db"
import { __privileged_db__ as db } from "~/db/connection"
import type { UserContext } from "~/db/rls"
import { withRlsContext } from "~/db/rls"
import { type RunContext, runContextStore } from "~/modules/agent/runtime/run-context"
import { createTurnScopeAccumulator } from "~/modules/agent/scopes/turn-scope-accumulator"
import { executeTool } from "~/modules/apps/execute-tool"
import { ensureAppsForOrg } from "~/modules/apps/init"
import { forgetOrgApps, primeOrgApps } from "~/modules/apps/org-apps"
import { createRpcBridge } from "~/modules/apps/sandbox/rpc-bridge"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

let orgId = ""
let owner: minimal.Session
let member: minimal.Session
let ownerThread = ""
let memberThread = ""

const OWNER_SCOPES = ["kernel:threads:read", "projects:settings:admin", "projects:projects:read"]
const MEMBER_SCOPES = ["kernel:threads:read", "projects:projects:read"]

const actorOf = (s: minimal.Session, scopes: string[]): UserContext => ({
  actorType: "user",
  userId: s.userId,
  orgId,
  scopes,
  dimensionGrants: {},
})

function turn(): RunContext {
  const runId = crypto.randomUUID()
  return {
    runId,
    parentRunId: null,
    rootRunId: runId,
    nestingDepth: 0,
    effectiveScope: ["*"],
    turnScopeAccumulator: createTurnScopeAccumulator(),
    humanTurn: true,
    discoveredTools: new Set<string>(),
  }
}

async function setAwayAs(
  s: minimal.Session,
  scopes: string[],
  threadId: string,
  params: Record<string, unknown>,
  frame: RunContext = turn(),
): Promise<Record<string, any>> {
  const res = await runContextStore.run(frame, () =>
    executeTool({
      toolName: "kernel:set_away",
      orgId,
      actor: actorOf(s, scopes),
      origin: "in-app-agent",
      params,
      threadId,
    }),
  )
  return res as unknown as Record<string, any>
}

const awayRows = async (userId: string) =>
  extractRows<{ id: string }>(
    await db.execute(drizzleSql`
      SELECT id::text FROM kernel.away_ranges WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid`),
  )

async function call(method: string, input: unknown): Promise<Record<string, unknown>> {
  const a: UserContext = { ...actorOf(owner, ["*"]), dimensionGrants: { "*": ["*"] } }
  return withRlsContext(a, async (tx) => {
    const bridge = createRpcBridge(
      "projects",
      a.userId,
      orgId,
      tx,
      { name: "projects" },
      a.scopes,
      "user",
      undefined,
      { origin: "human-ui" } as never,
    )
    return JSON.parse(await bridge[method](JSON.stringify(input))) as Record<string, unknown>
  })
}

beforeAll(async () => {
  await acquireTestLock()
  orgId = (await createTestOrg()).id
  owner = await minimal.adminSession(orgId)
  member = await minimal.session(orgId)
  await ensureAppsForOrg(orgId)
  await primeOrgApps(orgId, 0)
  // Company days off belong to time and budgets, on once a project uses it.
  const made = (await call("projects_createProject", { name: "Closure studio" })) as { id: string }
  await call("projects_updateProject", { projectId: made.id, timeBudgets: true })
  await awaitTimeFeatureSync(orgId)
  await primeOrgApps(orgId, 0)
  ownerThread = await minimal.thread(orgId, owner.userId)
  memberThread = await minimal.thread(orgId, member.userId)
}, 120_000)

afterAll(async () => {
  if (orgId) {
    await db.execute(drizzleSql`DELETE FROM kernel.away_ranges WHERE org_id = ${orgId}::uuid`)
    await db.execute(drizzleSql`DELETE FROM app_projects.days_off WHERE org_id = ${orgId}::uuid`)
    forgetOrgApps(orgId)
  }
  await releaseTestLock()
})

describe("set_away and a whole-company closure", () => {
  it("a holder of the company days-off scope: nothing is set as their own leave, the company tool is loaded", async () => {
    const frame = turn()
    const res = await setAwayAs(
      owner,
      OWNER_SCOPES,
      ownerThread,
      { week: 52, wholeCompany: true },
      frame,
    )
    expect(await awayRows(owner.userId)).toHaveLength(0)
    const answer = (res.data ?? res) as Record<string, any>
    expect(answer).toMatchObject({ ok: false, code: "company_closure" })
    expect(answer.useTool).toBe("projects__days_off_set")
    expect(String(answer.message)).toContain("projects__days_off_set")
    expect(frame.discoveredTools?.has("projects__days_off_set")).toBe(true)
  })

  it("a person without it: the missing-access refusal (request access), never a personal range", async () => {
    // The dispatch throws a refusal as the tool's error, as the agent's bridge reads it.
    const err = (await setAwayAs(member, MEMBER_SCOPES, memberThread, {
      on: "12-25",
      wholeCompany: true,
    }).then(
      () => null,
      (e: unknown) => e,
    )) as Record<string, any> | null
    expect(await awayRows(member.userId)).toHaveLength(0)
    expect(err).not.toBeNull()
    expect(String(err?.message)).toContain("projects__days_off_set")
    expect(err?.status).toBe(403)
    expect(err?.details).toMatchObject({
      missingScope: "projects:settings:admin",
      requestable: true,
      requestWith: "kernel__request_scope",
    })
  })

  it("one person's own days off still run as before", async () => {
    const res = await setAwayAs(member, MEMBER_SCOPES, memberThread, {
      on: "12-24",
      wholeCompany: false,
    })
    expect((res.data ?? res) as Record<string, unknown>).toMatchObject({ ok: true, action: "set" })
    expect(await awayRows(member.userId)).toHaveLength(1)
  })
})
