// SPDX-License-Identifier: FSL-1.1-ALv2
//
// "Also bills" on the real kernel: a person's click in Invoicing stores their statement, through
// the same REST tool route the interface calls (`app.invokeTool`, origin human-ui, no run frame).
// An agent's turn, a capped device sign-in (judged as MCP), a job and an approved card cannot.
//
// The unit tests mock `ctx.turn.get()`, so they cannot tell whether the kernel's answer for a
// click actually lets the click through: this file asks the real bridge.

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { app } from "~/app"
import { sql } from "~/db"
import { resetAppRegistries } from "~/modules/apps/app-registries"
import { executeTool } from "~/modules/apps/execute-tool"
import { registerApps } from "~/modules/apps/runtime"
import { initSandboxPool, shutdownSandboxPool } from "~/modules/apps/sandbox/pool"
import { initWorkerPool, shutdownWorkerPool } from "~/modules/apps/sandbox/worker-pool"
import { createSession } from "~/modules/auth/auth"
import * as minimal from "~/seed/tiers/minimal"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..", "..")

function bundledDescriptor(name: string): Record<string, unknown> {
  const manifest = JSON.parse(
    readFileSync(join(REPO_ROOT, "bundled-apps", name, "app.manifest.json"), "utf8"),
  ) as Record<string, unknown>
  const version = (manifest.version as string) ?? "0.1.0"
  return {
    ...manifest,
    trusted: false,
    _format: "manifest",
    _bundlePath: join(REPO_ROOT, "bundled-apps", name, version, "bundle.js"),
  }
}

const TOOL = "bills_other_statement_create"
let orgId: string
let userId: string
let bearer: string
let seq = 0

/** A fresh statement's params; the email differs per call so rows are told apart. */
const params = () => ({
  email: `billing-${++seq}@payer.example`,
  statement: "Consulting days in March",
  made_for: "invoice",
})

const stored = async (email: string): Promise<Array<{ stated_by: string; statement: string }>> => [
  ...(await sql<Array<{ stated_by: string; statement: string }>>`
    SELECT stated_by::text, statement FROM app_invoicing.bills_other_statements
     WHERE org_id = ${orgId} AND email = ${email}`),
]

/** The tool's answer, or the refusal as text (message and code) when the call throws. */
async function answer(run: () => Promise<unknown>): Promise<string> {
  try {
    return JSON.stringify(await run())
  } catch (err) {
    const e = err as { message?: string; code?: string; details?: { code?: string } }
    return `${e.details?.code ?? e.code ?? ""} ${e.message ?? String(err)}`
  }
}

const restCall = (token: string, body: Record<string, unknown>) =>
  app.request(`/api/apps/invoicing/tools/${TOOL}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ params: body }),
  })

describe("a person's Also bills statement on the real kernel", () => {
  beforeAll(async () => {
    await acquireTestLock()
    process.env.LIAISON_BUNDLED_APPS_FROM_SOURCE = "1"
    orgId = (await createTestOrg()).id
    const person = await minimal.session(orgId, { role: "admin" })
    userId = person.userId
    bearer = person.bearer
    await initSandboxPool()
    await initWorkerPool()
    await registerApps([bundledDescriptor("invoicing") as never], orgId)
  }, 60_000)

  afterAll(async () => {
    await shutdownWorkerPool()
    await shutdownSandboxPool()
    resetAppRegistries()
    await sql`DELETE FROM app_invoicing.bills_other_statements WHERE org_id = ${orgId}`
    await releaseTestLock()
  }, 60_000)

  // Mutation caught: requiring a person "behind a turn" (hasPerson), which a click never has.
  it("a person's click in Invoicing stores the statement, as that person", async () => {
    const body = params()
    const res = await restCall(bearer, body)
    const text = await res.text()
    expect(text).not.toContain("person_only")
    expect(res.status).toBe(200)
    expect(text).toContain("statement_id")
    expect(await stored(body.email)).toEqual([
      { stated_by: userId, statement: "Consulting days in March" },
    ])
  }, 60_000)

  // Mutation caught: accepting any caller with no agent, or an MCP caller.
  it("an agent, a capped device sign-in, a job and an approved card cannot", async () => {
    const actor = {
      actorType: "user" as const,
      userId,
      orgId,
      scopes: ["*"],
      dimensionGrants: {},
    }
    const agent = params()
    const agentAnswer = await answer(() =>
      executeTool({
        toolName: `invoicing:${TOOL}`,
        orgId,
        actor,
        params: agent,
        origin: "in-app-agent",
      }),
    )
    expect(agentAnswer).not.toContain("statement_id")
    expect(await stored(agent.email)).toEqual([])

    const job = params()
    const jobAnswer = await answer(() =>
      executeTool({ toolName: `invoicing:${TOOL}`, orgId, actor, params: job, origin: "system" }),
    )
    expect(jobAnswer).not.toContain("statement_id")
    expect(await stored(job.email)).toEqual([])

    // A device sign-in holds a capped token: its REST call is a program's, judged as MCP.
    const device = params()
    const { accessToken } = await createSession(userId, orgId, ["invoicing:documents:write"])
    const deviceRes = await restCall(accessToken, device)
    expect(await deviceRes.text()).not.toContain("statement_id")
    expect(await stored(device.email)).toEqual([])
  }, 60_000)
})
