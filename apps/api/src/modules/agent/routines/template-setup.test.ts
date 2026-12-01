// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A template enabled from the Routines page takes the same choices the agent's
// `enable_routine_template` takes, after a preview in the words of the agent's
// approval card, and a person who set no timezone gets the org's, not UTC.

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { randomUUID } from "node:crypto"
import { and, eq } from "drizzle-orm"
import { app } from "~/app"
import { createPipeline } from "~/apps/projects/service/create-project"
import { withSystemDb } from "~/db/privileged"
import { type UserContext, withRlsContext } from "~/db/rls"
import { routines as routinesTbl } from "~/db/schema/kernel"
import { env } from "~/lib/env"
import { ensureAppsForOrg } from "~/modules/apps/init"
import { signAccessToken } from "~/modules/auth/jwt"
import { seedOrgRow, seedUserRow } from "~/seed/factories/org/rows"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"
import { DEAL_FOLLOWUPS_TEMPLATE_KEY } from "./kernel-routine-templates"

const SCOPES = [
  "kernel:routines:read",
  "kernel:routines:write",
  "projects:projects:read",
  "projects:projects:write",
  "projects:tasks:read",
  "projects:tasks:write",
  "projects:deals:read",
  "projects:deals:write",
  "mail:conversations:read",
  "mail:conversations:write",
  "mail:accounts:read",
]

let orgId = ""
let seller: UserContext
let pipelineId = ""

const token = (u: UserContext) =>
  signAccessToken(
    {
      userId: u.userId,
      orgId: u.orgId,
      name: "Seller",
      authVersion: 1,
      permissionVersion: 1,
      scopes: u.scopes,
      dimensionGrants: {},
    },
    env.JWT_SECRET,
  )

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: {
      Authorization: `Bearer ${await token(seller)}`,
      "Content-Type": "application/json",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, body: (await res.json()) as { data: unknown } }
}

beforeAll(async () => {
  await acquireTestLock()
  orgId = await seedOrgRow({
    name: "Setup Org",
    slug: `template-setup-${randomUUID()}`,
    timezone: "Europe/Paris",
  })
  // No timezone of their own.
  const userId = await seedUserRow({
    orgId,
    email: `seller-${randomUUID()}@test.com`,
    name: "Seller",
    status: "active",
    passwordHash: "hash",
    authVersion: 1,
    permissionVersion: 1,
  })
  seller = {
    actorType: "user",
    orgId,
    userId,
    scopes: SCOPES,
    dimensionGrants: { "*": ["*"] },
  }
  await ensureAppsForOrg(orgId, {})
  const p = await withRlsContext(seller, (tx) =>
    createPipeline({ tx, orgId, actor: seller, input: { name: "Sales" } }),
  )
  pipelineId = p.id
}, 60_000)

afterAll(async () => {
  await releaseTestLock()
})

describe("enabling Deal follow-ups from the Routines page", () => {
  it("previews its setup and the card for the choices, and enables in the org's timezone", async () => {
    const base = `/api/agent/routines/templates/kernel/${DEAL_FOLLOWUPS_TEMPLATE_KEY}`
    const preview = await call("POST", `${base}/preview`, { quietDays: 10, pipelineId })
    expect(preview.status).toBe(200)
    const data = preview.body.data as {
      card: { title: string; lines: string[] }
      setup: unknown[]
      pipelines: Array<{ id: string; name: string }>
    }
    expect(data.setup).toEqual([
      { key: "time", default: "08:00" },
      { key: "quietDays", default: 7 },
      { key: "pipelineId" },
    ])
    expect(data.pipelines).toEqual([{ id: pipelineId, name: "Sales" }])
    expect(data.card.title).toBe("Create routine: Deal follow-ups")
    expect(data.card.lines).toContain(
      "Looks for: open deals in Sales with nothing from the client for 10 days",
    )
    expect(data.card.lines.some((l) => l.startsWith("Who approves:"))).toBe(true)
    // A preview changes nothing.
    const none = await withSystemDb("template-setup-none", (db) =>
      db.select().from(routinesTbl).where(eq(routinesTbl.orgId, orgId)),
    )
    expect(none).toEqual([])

    const enabled = await call("POST", `${base}/enable`, { quietDays: 10, pipelineId })
    expect(enabled.status).toBe(201)
    const [made] = await withSystemDb("template-setup-made", (db) =>
      db
        .select()
        .from(routinesTbl)
        .where(
          and(
            eq(routinesTbl.orgId, orgId),
            eq(routinesTbl.templateKey, DEAL_FOLLOWUPS_TEMPLATE_KEY),
          ),
        ),
    )
    expect(made?.timezone).toBe("Europe/Paris")
    expect(made?.cron).toBe("0 8 * * 1-5")
    expect(made?.prompt).toContain(
      `projects__deals_followup_candidates with {"quietDays":10,"projectId":"${pipelineId}"}`,
    )
  }, 60_000)
})
