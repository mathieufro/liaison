// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The agent page's routes the native apps call (agents, skills, routines,
// memories, memory files, the picture, routine runs and run now; directory/native-contract.ts), asked as a native app asks them: under test
// every answer of a registered route is checked against its declared contract
// (lib/native-contract.ts).
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test"
import { app } from "~/app"
import { withSystemDb } from "~/db/privileged"
import { routineRuns } from "~/db/schema/kernel"
import { isJobWorkerRegistered, registerJobWorker } from "~/infra/jobs/jobs"
import * as minimal from "~/seed/tiers/minimal"
import { nativeRequest } from "~/tests/helpers/native-request"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

setDefaultTimeout(120_000)

let admin: minimal.Session
/** A 1x1 PNG, base64. */
const ONE_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
const PROBE = process.env.AGENTS_CONTRACT_PROBE === "1"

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
  // Run now enqueues; this process hosts no worker, so the job only needs a handler.
  if (!isJobWorkerRegistered("kernel", "routine-tick"))
    registerJobWorker("kernel", "routine-tick", async () => {})
  admin = await minimal.adminSession((await createTestOrg()).id)
})
afterAll(releaseTestLock)

describe("agent routes answer their native contract", () => {
  it("agents, skills, routines, memories", async () => {
    const agents = await ok("GET", "/agents")
    await ok("GET", "/agents/search?q=a")
    const created = await ok(
      "POST",
      "/agents",
      { handle: "@ops", displayName: "Ops", purpose: "Runs operations", scopeCeiling: [] },
      201,
    )
    const agentId = created?.id ?? created?.agent?.id ?? agents?.[0]?.id
    await ok("GET", `/agents/${agentId}`)
    await ok("GET", `/agents/${agentId}/definition`)
    await ok("GET", `/agents/${agentId}/knowledge`)
    await ok("GET", `/agents/${agentId}/activity`)
    await ok("GET", `/agents/${agentId}/settings`)
    await ok("PATCH", `/agents/${agentId}`, { purpose: "Runs ops" })
    await ok("GET", `/agents/${agentId}/memory/tree`)
    await ok("GET", `/agents/${agentId}/memory/search?q=ops`)

    // The memory tab: write a file by hand, read it, find it, forget a conversation.
    await ok("PATCH", `/agents/${agentId}/memory/file`, {
      path: "project/launch.md",
      content: "The launch is in March.",
    })
    const file = await ok("GET", `/agents/${agentId}/memory/file?path=project/launch.md`)
    expect(file?.content).toContain("March")
    await ok("GET", `/agents/${agentId}/memory/search?q=launch&limit=5`)
    const forgotten = await ask("POST", `/agents/${agentId}/memory/forget`, {
      threadHandle: "no-such-thread",
    })
    expect(forgotten.status).toBe(404)

    // The agent's picture: the image itself as the body, then removed.
    const avatar = await nativeRequest(app, `/api/agents/${agentId}/avatar`, {
      method: "POST",
      token: admin.bearer,
      headers: { "Content-Type": "image/png" },
      body: Uint8Array.from(atob(ONE_PIXEL_PNG), (ch) => ch.charCodeAt(0)),
    })
    const avatarBody = (await avatar.json()) as { data?: { avatarUrl?: string }; error?: unknown }
    expect({ status: avatar.status, error: avatarBody.error }).toEqual({
      status: 200,
      error: undefined,
    })
    expect(avatarBody.data?.avatarUrl).toStartWith("/api/avatars/")
    const removed = await ok("DELETE", `/agents/${agentId}/avatar`)
    expect(removed?.avatarUrl).toBeNull()

    const skill = await ok(
      "POST",
      "/agent/skills",
      {
        name: "weekly-report",
        description: "How to write the weekly report",
        body: "# Weekly report\n\nThree lines.",
        visibility: "personal",
      },
      201,
    )
    await ok("GET", "/agent/skills")
    await ok("PUT", `/agent/skills/${skill?.id}`, {
      name: "weekly-report",
      description: "How to write it",
      body: "# Weekly report\n\nFour lines.",
      visibility: "personal",
    })
    await ok("POST", `/agent/skills/${skill?.id}/fork`, { name: "weekly-report-copy" }, 201)
    await ok("DELETE", `/agent/skills/${skill?.id}`, undefined, 204)
    const appSkills = await ok("GET", "/agent/app-skills")
    const first = Array.isArray(appSkills) ? appSkills[0] : undefined
    if (first) {
      await ok("GET", `/agent/app-skills/${first.app ?? first.appName}/${first.name}`)
      await ok("POST", `/agent/app-skills/${first.app ?? first.appName}/${first.name}/toggle`, {
        scope: "user",
      })
    }

    await ok("GET", "/agent/routines/scope-options")
    const templates = await ok("GET", "/agent/routines/templates")
    const off = (
      templates as Array<{ appName: string; templateKey: string; enabled: boolean }>
    ).find((t) => !t.enabled)
    if (off) {
      const enabled = await ok(
        "POST",
        `/agent/routines/templates/${off.appName}/${off.templateKey}/enable`,
        {},
        201,
      )
      expect(enabled?.templateKey).toBe(off.templateKey)
    }
    await ok("GET", "/agent/routines/events")
    const routine = await ok(
      "POST",
      "/agent/routines",
      {
        name: "morning-digest",
        description: "A digest every morning",
        kind: "recurring",
        cron: "0 8 * * 1-5",
        timezone: "Europe/Paris",
        prompt: "Summarise yesterday.",
        scopes: [],
      },
      201,
    )
    await ok("GET", "/agent/routines")
    await ok("GET", "/agent/routines?visibility=shared")
    await ok("GET", "/agent/routines?includeLastRun=1")
    await ok("PUT", `/agent/routines/${routine?.id}`, { description: "A digest on weekdays" })
    await ok("GET", `/agent/routines/${routine?.id}/runs`)
    const queued = await ok("POST", `/agent/routines/${routine?.id}/run-now`, {}, 202)
    expect(queued?.queued).toBe(true)
    // A run on record: the history lists it and its transcript reads.
    const [run] = await withSystemDb("native-contract-routine-run", (db) =>
      db
        .insert(routineRuns)
        .values({
          orgId: admin.orgId,
          routineId: routine?.id,
          status: "succeeded",
          trigger: "manual",
          startedAt: new Date(Date.now() - 60_000),
        })
        .returning({ id: routineRuns.id }),
    )
    const runs = await ok("GET", `/agent/routines/${routine?.id}/runs?limit=5`)
    expect(runs.map((r: { id: string }) => r.id)).toContain(run!.id)
    const transcript = await ok("GET", `/agent/routines/${routine?.id}/runs/${run!.id}/messages`)
    expect(transcript?.run?.id).toBe(run!.id)
    const noRun = await ask(
      "GET",
      `/agent/routines/${routine?.id}/runs/${crypto.randomUUID()}/messages`,
    )
    expect(noRun.status).toBe(404)
    await ok("DELETE", `/agent/routines/${routine?.id}`, undefined, 204)

    await ok(
      "POST",
      "/agent/memories",
      { type: "project", name: "launch", description: "The launch", content: "In March." },
      201,
    )
    await ok("GET", "/agent/memories")
    await ok("PATCH", "/agent/memories/project/launch", { content: "In April." })
    await ok("DELETE", "/agent/memories/project/launch", undefined, 204)
    await ok("POST", `/agents/${agentId}/archive`)
  })
})
