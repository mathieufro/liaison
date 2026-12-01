// SPDX-License-Identifier: FSL-1.1-ALv2
//
// AN AGENT'S DEFAULT MODEL MUST BE ONE THE ORG CAN RUN.
//
// An agent seeded on Claude Sonnet in a workspace whose only key is Google's
// asked for Sonnet on every turn, and every turn failed on the missing
// Anthropic key until someone found the model picker. A default whose provider
// the org has no usable key for now falls back to auto, which picks among the
// providers the org can use; a usable default is left exactly where it was. A
// demo visitor workspace holds no key of its own: every default reads Auto (the
// demo's model).
//
// ── THE MUTATIONS THAT PROVE THESE BITE ────────────────────────────────────
//  * Make `usableDefaultModel` return its input unconditionally: "drops a
//    default the org has no key for" and the composer case fail.
//  * Drop the `usableDefaultModel` call from `getThread`: "tells the composer
//    the default is Auto" fails.
//  * Return null for every default: "keeps a default the org can run" fails,
//    which is the "nothing moves for an org whose default works" promise.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import crypto from "node:crypto"
import { sql } from "~/db"
import { withRlsContext } from "~/db/rls"
import { CryptoContext, encryptSecret } from "~/lib/crypto"
import { byokEncryptionKey } from "~/lib/env"
import { preCheck, usableDefaultModel } from "~/modules/agent/credits/credit-meter"
import { DemoModeTestAccess } from "~/modules/demo/demo-mode"
import { invalidateDemoMarker, visitorMarker } from "~/modules/demo/demo-org"
import { ensureOrg } from "~/modules/provisioning/ensure-org"
import { getThread } from "~/modules/threads/thread"
import { markDemoOrgForTest } from "~/tests/helpers/demo-org"
import { acquireTestLock, clearRedisPatterns, releaseTestLock } from "~/tests/route-test-setup"

const ANTHROPIC_MODEL = "usable-default-anthropic"
const GOOGLE_MODEL = "usable-default-google"

/** Stores a Google key on the org directly (a demo visitor workspace's own save is refused). */
async function storeGoogleKey(orgId: string): Promise<void> {
  const encrypted = encryptSecret("AIza-own-key", byokEncryptionKey, CryptoContext.byokApiKey)
  await sql`UPDATE kernel.organizations SET settings = COALESCE(settings, '{}'::jsonb) ||
    jsonb_build_object('providerKeys', jsonb_build_object('google',
      jsonb_build_object('encrypted', ${encrypted}::text)))
    WHERE id = ${orgId}`
}

describe("an agent's default model", () => {
  let visitorOrgId: string
  let normalOrgId: string

  beforeAll(async () => {
    await acquireTestLock()
    visitorOrgId = (await ensureOrg({ slug: "usable-default-visitor", name: "Visitor" })).orgId
    normalOrgId = (await ensureOrg({ slug: "usable-default-normal", name: "Normal" })).orgId
    await markDemoOrgForTest(visitorOrgId, visitorMarker(24))
    // Both auto-eligible and the cheapest in the catalog, so auto mode's pick
    // is one of these two and the assertion says which provider it chose.
    await sql`
      INSERT INTO kernel.model_pricing
        (model_id, provider, display_name, input_cost_per_m, output_cost_per_m,
         context_window, tier_minimum, auto_eligible)
      VALUES
        (${ANTHROPIC_MODEL}, 'anthropic', 'Usable Default Anthropic', '0.0000001', '0.0000001', 200000, 'starter', true),
        (${GOOGLE_MODEL}, 'google', 'Usable Default Google', '0.0000002', '0.0000002', 200000, 'starter', true)`
  })

  afterAll(async () => {
    DemoModeTestAccess.set(null)
    await sql`DELETE FROM kernel.model_pricing WHERE model_id IN (${ANTHROPIC_MODEL}, ${GOOGLE_MODEL})`
    await releaseTestLock()
  })

  afterEach(async () => {
    invalidateDemoMarker()
    await sql`UPDATE kernel.organizations SET settings = settings - 'providerKeys'
              WHERE id IN (${visitorOrgId}, ${normalOrgId})`
    await clearRedisPatterns(["demo:*"])
  })

  it("drops every default on a demo visitor workspace, even one on a key it stored", async () => {
    DemoModeTestAccess.set(true)
    await storeGoogleKey(visitorOrgId)
    // The box holds an Anthropic key, but a visitor org may not reach it, and
    // the stored Google key is never read for it.
    expect(await usableDefaultModel(visitorOrgId, ANTHROPIC_MODEL)).toBeNull()
    expect(await usableDefaultModel(visitorOrgId, GOOGLE_MODEL)).toBeNull()
  })

  it("drops a default the org has no key for, and auto then runs on its own key", async () => {
    DemoModeTestAccess.set(false)
    const saved = process.env.LIAISON_ANTHROPIC_API_KEY
    const savedGoogle = process.env.GOOGLE_API_KEY
    process.env.LIAISON_ANTHROPIC_API_KEY = ""
    process.env.GOOGLE_API_KEY = ""
    try {
      await storeGoogleKey(normalOrgId)
      expect(await usableDefaultModel(normalOrgId, ANTHROPIC_MODEL)).toBeNull()
      expect(await usableDefaultModel(normalOrgId, GOOGLE_MODEL)).toBe(GOOGLE_MODEL)
      // Null is auto mode, and auto picks among the providers the org can use.
      const turn = await preCheck(
        normalOrgId,
        await usableDefaultModel(normalOrgId, ANTHROPIC_MODEL),
      )
      expect(turn.allowed).toBe(true)
      if (!turn.allowed) return
      expect(turn.model.provider).toBe("google")
    } finally {
      process.env.LIAISON_ANTHROPIC_API_KEY = saved
      if (savedGoogle === undefined) delete process.env.GOOGLE_API_KEY
      else process.env.GOOGLE_API_KEY = savedGoogle
    }
  })

  it("keeps a default the org can run, and leaves unknown and empty defaults alone", async () => {
    DemoModeTestAccess.set(true)
    // A normal org on the demo box reaches the box's keys: nothing moves.
    expect(await usableDefaultModel(normalOrgId, ANTHROPIC_MODEL)).toBe(ANTHROPIC_MODEL)
    expect(await usableDefaultModel(normalOrgId, GOOGLE_MODEL)).toBe(GOOGLE_MODEL)
    // The pre-check answers an unknown model ("Model not available"), not this.
    expect(await usableDefaultModel(normalOrgId, "not-in-the-catalog")).toBe("not-in-the-catalog")
    expect(await usableDefaultModel(normalOrgId, null)).toBeNull()
    DemoModeTestAccess.set(false)
    invalidateDemoMarker()
    // With demo mode off a marked org is a normal org too.
    expect(await usableDefaultModel(visitorOrgId, ANTHROPIC_MODEL)).toBe(ANTHROPIC_MODEL)
  })

  it("drops a default on any org whose provider has no key at all", async () => {
    DemoModeTestAccess.set(false)
    const saved = process.env.LIAISON_ANTHROPIC_API_KEY
    process.env.LIAISON_ANTHROPIC_API_KEY = ""
    try {
      expect(await usableDefaultModel(normalOrgId, ANTHROPIC_MODEL)).toBeNull()
      expect(await usableDefaultModel(normalOrgId, GOOGLE_MODEL)).toBe(GOOGLE_MODEL)
    } finally {
      process.env.LIAISON_ANTHROPIC_API_KEY = saved
    }
  })

  it("tells the composer the default is Auto when the agent's model cannot run", async () => {
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO kernel.users (org_id, email, password_hash, name, status)
      VALUES (${visitorOrgId}, ${`chip-${crypto.randomUUID()}@t.co`}, 'x', 'Chip', 'active')
      RETURNING id`
    const [agent] = await sql<{ id: string }[]>`
      INSERT INTO kernel.agents (org_id, kind, handle, display_name, scope_ceiling, system_prompt, model_preference)
      VALUES (${visitorOrgId}, 'role', ${`@chip-${crypto.randomUUID().slice(0, 8)}`}, 'Chip', '{}', '', ${ANTHROPIC_MODEL})
      RETURNING id`
    const [thread] = await sql<{ id: string }[]>`
      INSERT INTO kernel.threads (org_id, handle, created_by)
      VALUES (${visitorOrgId}, ${`chip-${crypto.randomUUID()}`}, ${user.id})
      RETURNING id`
    await sql`INSERT INTO kernel.thread_participants (thread_id, user_id, org_id, participant_type)
      VALUES (${thread.id}, ${user.id}, ${visitorOrgId}, 'user')`
    await sql`INSERT INTO kernel.thread_participants (thread_id, agent_id, org_id, participant_type)
      VALUES (${thread.id}, ${agent.id}, ${visitorOrgId}, 'agent')`
    const read = () =>
      withRlsContext(
        {
          actorType: "user",
          userId: user.id,
          orgId: visitorOrgId,
          scopes: ["*"],
          dimensionGrants: {},
        },
        (tx) => getThread(tx, { orgId: visitorOrgId, userId: user.id, threadId: thread.id }),
      )
    DemoModeTestAccess.set(true)
    expect((await read())?.agentDefaultModelId).toBeNull()
    DemoModeTestAccess.set(false)
    invalidateDemoMarker()
    expect((await read())?.agentDefaultModelId).toBe(ANTHROPIC_MODEL)
  })
})
