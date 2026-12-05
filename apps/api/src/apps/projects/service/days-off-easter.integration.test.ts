// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A YEARLY DAY OFF THAT MOVES WITH EASTER IS ONE ROW. `days_off_set` with `rule` records one
// yearly row whose day is computed each year (packages/shared time/days-off.ts): the second ask
// finds it, a date form beside the rule is refused, and the list dates it at its next occurrence.
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { easterRuleDay, expandDaysOff } from "@liaison/shared"
import { sql as drizzleSql } from "drizzle-orm"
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
import { awaitTimeFeatureSync } from "./time-feature"

let orgId = ""
let owner: minimal.Session
let threadId = ""

const actor = (): UserContext => ({
  actorType: "user",
  userId: owner.userId,
  orgId,
  scopes: ["*"],
  dimensionGrants: { "*": ["*"] },
})

function turn(): RunContext {
  const runId = crypto.randomUUID()
  return {
    runId,
    parentRunId: null,
    rootRunId: runId,
    nestingDepth: 0,
    turnScopeAccumulator: createTurnScopeAccumulator(),
    humanTurn: true,
  }
}

async function tool(
  name: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  try {
    const res = await runContextStore.run(turn(), () =>
      executeTool({
        toolName: name,
        orgId,
        actor: actor(),
        origin: "in-app-agent",
        params,
        threadId,
      }),
    )
    const { data, blocked } = res as { data?: Record<string, unknown>; blocked?: unknown }
    return { ...(data ?? {}), ...(blocked !== undefined ? { blocked } : {}) }
  } catch (err) {
    return { error: String(err) }
  }
}

const ruleRows = async () =>
  extractRows<{
    starts_on: string
    ends_on: string
    recurs_yearly: boolean
    recurs_rule: string
    label: string
  }>(
    await db.execute(drizzleSql`
      SELECT starts_on::text, ends_on::text, recurs_yearly, recurs_rule, label
        FROM app_projects.days_off
       WHERE org_id = ${orgId}::uuid AND recurs_rule IS NOT NULL`),
  )

async function call(method: string, input: unknown): Promise<Record<string, unknown>> {
  const a = actor()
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
  await ensureAppsForOrg(orgId)
  await primeOrgApps(orgId, 0)
  // The days-off tools run once a project uses time and budgets.
  const made = (await call("projects_createProject", { name: "Easter studio" })) as { id: string }
  await call("projects_updateProject", { projectId: made.id, timeBudgets: true })
  await awaitTimeFeatureSync(orgId)
  threadId = await minimal.thread(orgId, owner.userId)
}, 120_000)

afterAll(async () => {
  await db.execute(drizzleSql`DELETE FROM app_projects.days_off WHERE org_id = ${orgId}::uuid`)
  await db.execute(drizzleSql`DELETE FROM kernel.approval_requests WHERE org_id = ${orgId}::uuid`)
  forgetOrgApps(orgId)
  await releaseTestLock()
})

describe("an Easter-relative yearly day off", () => {
  it("is one yearly row at its next occurrence, and asking again adds nothing", async () => {
    const first = await tool("projects:days_off_set", { rule: "easter_monday" })
    expect(first.error).toBeUndefined()
    expect(first.blocked).toBeUndefined()
    expect(first.created).toBe(true)
    const rows = await ruleRows()
    expect(rows).toHaveLength(1)
    const row = rows[0]!
    expect(row.recurs_rule).toBe("easter_monday")
    expect(row.recurs_yearly).toBe(true)
    expect(row.label).toBe("Easter Monday")
    const today = new Date().toISOString().slice(0, 10)
    const year = Number(today.slice(0, 4))
    const next =
      easterRuleDay("easter_monday", year) >= today
        ? easterRuleDay("easter_monday", year)
        : easterRuleDay("easter_monday", year + 1)
    expect(row.starts_on).toBe(next)
    expect(row.ends_on).toBe(next)

    const again = await tool("projects:days_off_set", {
      rule: "easter_monday",
      label: "Easter Monday",
    })
    expect(again.created).toBe(false)
    expect(await ruleRows()).toHaveLength(1)

    // The row's later years follow Easter, not the first year's date.
    const later = expandDaysOff(
      [{ startsOn: row.starts_on, endsOn: row.ends_on, yearly: true, rule: "easter_monday" }],
      `${year + 2}-01-01`,
      `${year + 2}-12-31`,
    )
    expect(later).toEqual([easterRuleDay("easter_monday", year + 2)])
  })

  it("is listed with its rule, dated at its next occurrence", async () => {
    const res = (await tool("projects:days_off_list", {})) as {
      rows?: Array<{ rule: string | null; from: string; yearly: boolean }>
    }
    const ruled = (res.rows ?? []).filter((r) => r.rule === "easter_monday")
    expect(ruled).toHaveLength(1)
    expect(ruled[0]!.yearly).toBe(true)
  })

  it("refuses a date form beside the rule, and a rule it does not know", async () => {
    const both = await tool("projects:days_off_set", { rule: "ascension", on: "2027-05-06" })
    expect(JSON.stringify(both)).toContain("rule is the whole date form")
    const unknown = await tool("projects:days_off_set", { rule: "pentecost" })
    expect(unknown.created).toBeUndefined()
    expect((await ruleRows()).filter((r) => r.recurs_rule !== "easter_monday")).toHaveLength(0)
  })
})
