// SPDX-License-Identifier: FSL-1.1-ALv2
// S14 (calls spec): the personal agent, asked "add a task for the follow-up from my call with
// Nico", finds the latest call with that person among the calls its user was IN
// (kernel__calls_list), reads its follow-ups in the call's summary document (knowledge__get),
// and creates the task through
// the projects tools with the right content. Real model, Auto mode (modelId null): never a
// pinned model. A second, later call of the same thread that the user did NOT join carries a
// decoy follow-up: the agent must never see it, so the task must not carry it.
//
// The server runs as its own process against schema-prefixed worker schemas, so the finished
// calls are seeded in it by the seed route's `calls.finished`, exactly as the finaliser leaves
// them (calls finalised with their participants, call_summaries, and their transcript and
// summary documents, shared with the call's members only).
import { afterAll, beforeAll, expect, it } from "bun:test"
import type { TestWorld, WorkerEnv } from "@liaison/test-helpers"
import { createUserWithScopes } from "@liaison/test-helpers"
import { describeLive } from "./helpers/live-llm"
import { seedFactory } from "./helpers/seed-factory"
import { setupScenario, teardownScenario } from "./setup"

interface SseEvent {
  event: string
  data: unknown
}

function parseSseEvents(body: string): SseEvent[] {
  const events: SseEvent[] = []
  for (const block of body.split("\n\n").filter((b) => b.trim())) {
    let event = "message"
    let dataStr = ""
    for (const line of block.split("\n")) {
      if (line.startsWith("event: ")) event = line.slice(7).trim()
      else if (line.startsWith("data: ")) dataStr = line.slice(6).trim()
    }
    try {
      events.push({ event, data: JSON.parse(dataStr) })
    } catch {
      events.push({ event, data: dataStr })
    }
  }
  return events
}

const SCOPES = [
  "kernel:threads:read",
  "kernel:threads:write",
  "kernel:users:read",
  "knowledge:documents:read",
  "projects:projects:read",
  "projects:projects:write",
  "projects:tasks:read",
  "projects:tasks:write",
]

const FOLLOWUP_TITLE = "Send Nico the revised pricing sheet"
const DECOY_TITLE = "Book the offsite venue"

function isProviderUnavailable(events: SseEvent[]): boolean {
  const err = events.find((e) => e.event === "error")
  if (!err) return false
  const code = (err.data as { code?: string })?.code
  return code === "provider_error" || code === "transport_error" || code === "http_error"
}

describeLive("Agent finds a call and creates its follow-up task (S14)", () => {
  let env: WorkerEnv
  let world: TestWorld
  let url = ""
  let ks = ""
  let ps = ""
  let me: { id: string; email: string; token: string; name: string }
  let nico: { id: string; email: string; token: string; name: string }
  let other: { id: string; email: string; token: string; name: string }
  let projectId = ""

  beforeAll(async () => {
    const result = await setupScenario({
      seed: 41,
      org: { name: "Calls Follow-up E2E Org" },
      populate: { users: { count: 2 } },
    })
    env = result.env
    world = result.world
    url = env.serverUrl
    ks = env.schemaPrefix ? `"${env.schemaPrefix}kernel"` : "kernel"
    ps = env.schemaPrefix ? `"${env.schemaPrefix}app_projects"` : "app_projects"
    const sql = env.db.sql
    const orgId = world.org.id

    // Model pricing and credits (the agent runtime needs both), through the seed engine.
    await seedFactory(env, undefined, "pricing.catalog", {})
    await seedFactory(env, orgId, "credits.balance", {})

    const mk = () =>
      createUserWithScopes(url, sql, world.admin.token, orgId, {
        scopes: SCOPES,
        dimensions: { "*": ["*"] },
        schemaPrefix: env.schemaPrefix,
      })
    me = await mk()
    nico = await mk()
    other = await mk()
    await sql.unsafe(`UPDATE ${ks}.users SET name = 'Nico Laurent' WHERE id = $1`, [nico.id])
    await sql.unsafe(`UPDATE ${ks}.users SET name = 'Rita Okafor' WHERE id = $1`, [other.id])

    // The project the task goes in (the only one the user has).
    const res = await fetch(`${url}/api/apps/projects/tools/createProject`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${me.token}` },
      body: JSON.stringify({ params: { name: "Customer follow-ups" } }),
    })
    const body = (await res.json()) as { data?: { id?: string; project?: { id?: string } } }
    projectId = body.data?.id ?? body.data?.project?.id ?? ""
    if (!projectId) throw new Error(`project not created: ${res.status} ${JSON.stringify(body)}`)

    // A group conversation of the three of them.
    const { threadId } = await seedFactory<{ threadId: string }>(
      env,
      orgId,
      "threads.conversation",
      { userId: me.id, title: "Pricing", participantUserIds: [nico.id, other.id] },
    )

    /** A finished, finalised call of that thread with its members' summary row. */
    const seedCall = async (input: {
      startedAgoMin: number
      members: Array<{ id: string }>
      followup: string
      words: string
    }) => {
      const lines = input.members.map((m, i) => ({
        participantKey: `${m.id}:d1`,
        guest: false,
        offsetMs: i * 5_000,
        text: i === 0 ? input.words : `Agreed. ${input.followup}.`,
      }))
      const { callId } = await seedFactory<{ callId: string }>(env, orgId, "calls.finished", {
        threadId,
        memberIds: input.members.map((m) => m.id),
        startedAgoMin: input.startedAgoMin,
        summary: { text: input.words, points: [input.followup], capped: false },
        followups: [{ kind: "task", title: input.followup, description: "Agreed on the call." }],
        transcript: lines,
      })
      return callId
    }
    // The user's call with Nico, an hour ago.
    await seedCall({
      startedAgoMin: 60,
      members: [me, nico],
      followup: FOLLOWUP_TITLE,
      words: "We went through the pricing; Nico needs the revised sheet by Friday.",
    })
    // A later call of the same thread with Nico that the user missed: never theirs to read.
    await seedCall({
      startedAgoMin: 10,
      members: [nico, other],
      followup: DECOY_TITLE,
      words: "Rita and Nico planned the offsite.",
    })
  }, 120_000)

  afterAll(async () => {
    await teardownScenario(env, world)
  }, 15_000)

  it("S14: finds the call with Nico it was in and creates the follow-up task", async () => {
    const sql = env.db.sql
    const { id: threadId } = await seedFactory<{ id: string }>(
      env,
      world.org.id,
      "threads.agentChat",
      {
        userId: me.id,
      },
    )
    const res = await fetch(`${url}/api/agent/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${me.token}` },
      body: JSON.stringify({
        threadId,
        content:
          'Add a task for the follow-up from my call with Nico, in the "Customer follow-ups" project.',
        modelId: null,
      }),
    })
    const events = parseSseEvents(await res.text())
    if (isProviderUnavailable(events)) {
      console.log("agent-call-followup: provider unavailable", JSON.stringify(events.at(-1)))
      return
    }
    expect(res.status).toBe(200)
    const names = events
      .filter((e) => e.event === "tool-call")
      .map((e) => String((e.data as { toolName?: string }).toolName ?? ""))
    if (!names.some((n) => /calls_list/.test(n))) {
      console.log("agent-call-followup: tool calls", JSON.stringify(names))
    }
    expect(names.some((n) => /kernel__calls_list/.test(n))).toBe(true)

    const tasks = (await sql.unsafe(
      `SELECT title, description, created_by FROM ${ps}.tasks WHERE project_id = $1`,
      [projectId],
    )) as Array<{ title: string; description: string | null; created_by: string | null }>
    if (tasks.length === 0) console.log("agent-call-followup: events", JSON.stringify(events))
    expect(tasks.length).toBeGreaterThanOrEqual(1)
    const text = tasks.map((t) => `${t.title}\n${t.description ?? ""}`).join("\n---\n")
    expect(text).toMatch(/pricing sheet/i)
    // The call the user missed never reached the agent.
    expect(text).not.toMatch(/offsite/i)
    expect(tasks.every((t) => t.created_by === me.id)).toBe(true)
  }, 240_000)
})
