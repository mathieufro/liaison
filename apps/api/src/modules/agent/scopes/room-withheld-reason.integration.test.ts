// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE TRUE REASON A TOOL IS NOT USABLE IN A SHARED CONVERSATION (owner rule, 2026-12-01: nothing
// is refused for a reason the person cannot understand).
//
// In a conversation, the agent works with what EVERY person in it may see (the room floor,
// effective-scope.ts). A person who holds the agreements access asks their agent about an
// agreement in a conversation with a colleague who does not: the agreements tools are taken away
// by the room. The agent used to be told the tools were LOCKED for a scope "you do NOT have", and
// offered to request access: false, the person asking has it. The tool results now say how many
// people in the conversation lack it (never who) and that a private answer is available, and never
// offer to request access.
//
// Through the real chat path: runAgentChat with a scripted model (tool_search, then
// list_locked_capabilities, then call_tool on a tool the room withheld), the tool bridge and
// executeTool, in a real conversation of two people. The agreements read is a registered stand-in
// (the bundled app runs in its own suite): what matters is the scope the room takes away. The same searches in the person's direct
// conversation with their agent find the tools usable.

import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test"
import { z } from "zod"
import { createTestOrg } from "~/tests/helpers/org"

const eventBusModule = await import("~/infra/events/event-bus")
spyOn(eventBusModule, "broadcastEphemeral").mockImplementation(async () => {})

const { sql } = await import("~/db")
const { withPrivilegedDb, withSystemDb } = await import("~/db/privileged")
const minimal = await import("~/seed/tiers/minimal")
const { acquireTestLock, releaseTestLock } = await import("~/tests/route-test-setup")
const { ensureAppsForOrg } = await import("~/modules/apps/init")
const { toolRegistry } = await import("~/modules/apps/app-registries")
const { hasScope, loadEffectivePermissions } = await import("~/modules/permissions/permissions")
const { runAgentChat } = await import("~/modules/agent/runtime/agent-service")
const { clearScriptedTurns, setScriptedTurn } = await import(
  "~/modules/agent/providers/scripted-model-provider"
)
const { seedPersonalAgent } = await import("~/seed/factories/agent/agents")
const { creditBalances, modelPricing } = await import("~/db/schema/kernel")

const saved = {
  anthropic: process.env.LIAISON_ANTHROPIC_API_KEY,
  provider: process.env.LIAISON_MODEL_PROVIDER,
}

/** The read scope the colleague lacks and the person asking holds. */
const AGREEMENTS_READ = "agreements:agreements:read"
const OUTSIDER_NAME = "Rowan Outsider"

let orgId: string
let askerId: string
let askerScopes: string[]
let outsiderId: string
let agentId: string
/** The agreements read, by the name the model calls it. */
const agreementsTool = "kernel__qa_agreement_get"

interface TurnTrace {
  results: Array<{ toolName: string; output: unknown }>
}

/** Consume a turn's stream the way the chat route does, then persist it. */
async function drive(r: Awaited<ReturnType<typeof runAgentChat>>): Promise<TurnTrace> {
  const trace: TurnTrace = { results: [] }
  let text = ""
  const steps: Array<{ toolCalls?: unknown[]; toolResults?: unknown[] }> = []
  let calls: unknown[] = []
  let results: unknown[] = []
  for await (const part of r.fullStream as AsyncIterable<{
    type: string
    text?: string
    toolCallId?: string
    toolName?: string
    input?: unknown
    output?: unknown
  }>) {
    if (part.type === "text-delta") text += part.text ?? ""
    if (part.type === "tool-call")
      calls.push({ toolCallId: part.toolCallId, toolName: part.toolName, args: part.input })
    if (part.type === "tool-result") {
      trace.results.push({ toolName: String(part.toolName), output: part.output })
      results.push({ toolCallId: part.toolCallId, result: part.output })
    }
    if (part.type === "finish-step") {
      steps.push({
        toolCalls: calls.length ? calls : undefined,
        toolResults: results.length ? results : undefined,
      })
      calls = []
      results = []
    }
  }
  await r.finalize({
    usage: { promptTokens: 0, completionTokens: 0 },
    finishReason: "stop",
    text,
    steps,
  } as never)
  return trace
}

const askerActor = () => ({
  actorType: "user" as const,
  userId: askerId,
  orgId,
  scopes: askerScopes,
  dimensionGrants: {},
})

/** The person asks their agent in `threadId`: a search, the locked list, then a call. */
async function ask(threadId: string): Promise<TurnTrace> {
  await setScriptedTurn(threadId, [
    {
      toolCalls: [
        { name: "kernel__tool_search", args: { query: "select:kernel__qa_agreement_get" } },
      ],
    },
    {
      toolCalls: [
        { name: "kernel__list_locked_capabilities", args: { query: "qa_agreement_get" } },
      ],
    },
    {
      toolCalls: [
        { name: "kernel__call_tool", args: { name: agreementsTool, arguments: { id: "x" } } },
      ],
    },
    { text: "Done." },
  ])
  try {
    return await drive(
      await runAgentChat({
        threadId,
        content: "Summarise the agreement for us here.",
        actor: askerActor(),
        orgId,
        actingAgentId: agentId,
      }),
    )
  } finally {
    await clearScriptedTurns(threadId)
  }
}

const text = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v))
const outputOf = (trace: TurnTrace, tool: string) =>
  trace.results.find((r) => r.toolName === tool)?.output

beforeAll(async () => {
  await acquireTestLock()
  process.env.LIAISON_ANTHROPIC_API_KEY = "sk-test-key"
  process.env.LIAISON_MODEL_PROVIDER = "scripted"
  orgId = (await createTestOrg()).id
  await ensureAppsForOrg(orgId, {})
  const asker = await minimal.orgAdmin(orgId)
  askerId = asker.id
  askerScopes = (
    await withPrivilegedDb(orgId, "test-asker-scopes", (tx) =>
      loadEffectivePermissions(tx, askerId, orgId),
    )
  ).scopes
  // A colleague with no agreements access: conversations, nothing more.
  const outsider = await minimal.person(orgId, { name: OUTSIDER_NAME })
  outsiderId = outsider.id
  await minimal.revokeRole(outsiderId, "member")
  for (const scope of ["kernel:threads:read", "kernel:threads:write"]) {
    await minimal.grantScope(outsiderId, scope)
  }
  agentId = (await seedPersonalAgent(orgId, askerId, "assistant")).agentId
  // An agreements read, registered as the app registers its tools: what the room takes away.
  toolRegistry.set([orgId, "kernel", "qa_agreement_get"], {
    appName: "kernel",
    name: "qa_agreement_get",
    description: "Read one agreement: its parties, dates, price and status (test stand-in).",
    requiredScopes: [AGREEMENTS_READ],
    readOnly: true,
    // Found by search, like every app tool.
    deferLoading: true,
    params: z.object({ id: z.string() }),
    handler: async () => ({ title: "Restricted agreement" }),
  })
  await withSystemDb("test-credits", async (tx) => {
    await tx
      .insert(creditBalances)
      .values({
        orgId,
        includedBalance: "10.00000000",
        purchasedBalance: "0.00000000",
        currency: "EUR",
      })
      .onConflictDoNothing()
    await tx
      .insert(modelPricing)
      .values({
        provider: "anthropic",
        modelId: "claude-haiku-4-5",
        displayName: "Claude Haiku 4.5",
        inputCostPerM: "1.00000000",
        outputCostPerM: "5.00000000",
        contextWindow: 200000,
        autoEligible: true,
        tierMinimum: "starter",
      })
      .onConflictDoNothing()
  })
}, 180_000)

afterAll(async () => {
  process.env.LIAISON_ANTHROPIC_API_KEY = saved.anthropic
  process.env.LIAISON_MODEL_PROVIDER = saved.provider
  await sql`DELETE FROM kernel.organizations WHERE id = ${orgId}::uuid`.catch(() => {})
  await releaseTestLock()
})

describe("a tool the conversation's people take away is reported for that reason", () => {
  it("the asker holds the agreements access; the colleague does not", async () => {
    expect(hasScope(AGREEMENTS_READ, askerScopes)).toBe(true)
    const outsider = await withPrivilegedDb(orgId, "test-outsider-scopes", (tx) =>
      loadEffectivePermissions(tx, outsiderId, orgId),
    )
    expect(hasScope(AGREEMENTS_READ, outsider.scopes)).toBe(false)
  })

  it("in a shared conversation, every tool result names the audience, never missing access", async () => {
    const room = await minimal.thread(orgId, askerId, {
      title: "Contracts check",
      participantIds: [outsiderId],
    })
    const trace = await ask(room)

    // tool_search: the agreements tools are not usable here, for the true reason.
    const search = outputOf(trace, "kernel__tool_search") as {
      matches?: Array<Record<string, unknown>>
    }
    const agreements = (search?.matches ?? []).filter((m) => m.name === agreementsTool)
    expect(agreements.length).toBeGreaterThan(0)
    for (const m of agreements) {
      expect(m.withheldByRoom).toBeDefined()
      const hint = m.withheldByRoom as {
        reason: string
        lacking: number
        privateAnswer: { available: boolean }
      }
      expect(hint.reason).toBe("audience")
      expect(hint.lacking).toBe(1)
      expect(hint.privateAnswer.available).toBe(true)
      expect(String(m.description)).not.toContain("you do NOT have")
      expect(String(m.description)).not.toContain("kernel__request_scope")
      expect(String(m.description)).toContain("1 person in this conversation")
      expect(String(m.description)).not.toContain(OUTSIDER_NAME)
    }

    // list_locked_capabilities: nothing to request; the tools are listed as withheld here.
    const locked = outputOf(trace, "kernel__list_locked_capabilities") as {
      locked: Array<{ name: string }>
      withheldHere?: Array<{ name: string }>
      withheldByRoom?: { lacking: number }
    }
    expect(locked.locked.filter((t) => t.name === agreementsTool)).toEqual([])
    expect((locked.withheldHere ?? []).some((t) => t.name === agreementsTool)).toBe(true)
    expect(locked.withheldByRoom?.lacking).toBe(1)
    expect(JSON.stringify(locked)).not.toContain(OUTSIDER_NAME)

    // call_tool on it: refused for the audience, with the private answer, not the access route.
    const called = text(outputOf(trace, "kernel__call_tool"))
    expect(called).toContain("1 person in this conversation")
    expect(called).not.toContain(OUTSIDER_NAME)
    expect(called).toContain("direct")
    expect(called).not.toContain("missing scope")
    expect(called).not.toContain("administrator can do this step")
  }, 120_000)

  it("in the asker's direct conversation with their agent the same tools are usable", async () => {
    const dm = await minimal.agentDm(orgId, askerId)
    const trace = await ask(dm)
    const search = outputOf(trace, "kernel__tool_search") as {
      matches?: Array<Record<string, unknown>>
    }
    const agreements = (search?.matches ?? []).filter((m) => m.name === agreementsTool)
    expect(agreements.length).toBeGreaterThan(0)
    for (const m of agreements) {
      expect(m.locked).toBeUndefined()
      expect(m.withheldByRoom).toBeUndefined()
    }
  }, 120_000)
})
