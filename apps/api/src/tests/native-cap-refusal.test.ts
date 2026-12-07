// SPDX-License-Identifier: FSL-1.1-ALv2
//
// S14: what the phone apps get when the workspace's credits are spent. The
// iOS and Android apps carry no purchase surface (App Store 3.1.1), so a
// refused turn from a native session says "Your workspace admin can manage
// this on the web", with no link, no price and no plan to buy, through BOTH
// paths a turn can start from: the chat route and a message posted to the
// conversation (the path the apps' composer uses). A browser session keeps its
// own wording (the web draws its Billing link from the row's code).
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { OUT_OF_CREDITS_CODE } from "@liaison/shared"
import { app } from "~/app"
import { sql } from "~/db"
import { _setEdition } from "~/lib/edition"
import { env } from "~/lib/env"
import { NATIVE_MODE_HEADER } from "~/lib/response"
import { MANAGED_ON_WEB } from "~/modules/agent/runtime/native-app-copy"
import { signAccessToken } from "~/modules/auth/jwt"
import { clearTestCreditPricing, setTestCreditPricing } from "~/tests/helpers/credit-pricing"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

const ORIG_ANTHROPIC_KEY = process.env.LIAISON_ANTHROPIC_API_KEY

/** A link, a price or a way to buy: none may reach a native session. */
const PURCHASE_WORDS =
  /https?:\/\/|www\.|\/billing|[€$£]\s?\d|\d\s?[€$£]|\b(EUR|USD)\b|upgrade|purchase|\bbuy\b|top[ -]?up|subscribe|checkout|\bpro\b|\bplan\b/i

const NATIVE = { [NATIVE_MODE_HEADER]: "1" }

let n = 0

/** A fresh org whose credits are spent, one person and their 1:1 agent chat. */
async function cappedOrg() {
  n += 1
  const suffix = String(n).padStart(4, "0")
  const orgId = `00000000-0000-4000-8000-0000ce01${suffix}`
  const userId = `00000000-0000-4000-8000-0000ce02${suffix}`
  const threadId = `00000000-0000-4000-8000-0000ce03${suffix}`
  await sql`INSERT INTO kernel.organizations (id, name, slug) VALUES (${orgId}, ${`Capped ${n}`}, ${`capped-native-${n}`})`
  await sql`INSERT INTO kernel.users (id, org_id, email, name) VALUES (${userId}, ${orgId}, ${`capped-${n}@test.com`}, 'Capped User')`
  await sql`INSERT INTO kernel.threads (id, org_id, handle, type, created_by) VALUES (${threadId}, ${orgId}, ${`capped-chat-${n}`}, 'agent_chat', ${userId})`
  await sql`INSERT INTO kernel.thread_participants (thread_id, user_id, org_id) VALUES (${threadId}, ${userId}, ${orgId})`
  await sql`INSERT INTO kernel.credit_balances (org_id, included_balance, purchased_balance, currency) VALUES (${orgId}, '0.00000000', '0.00000000', 'EUR')`
  const bearer = await signAccessToken(
    {
      userId,
      orgId,
      name: "Capped",
      authVersion: 1,
      permissionVersion: 1,
      scopes: ["*"],
      dimensionGrants: {},
    },
    env.JWT_SECRET,
  )
  return { threadId, bearer }
}

type Row = { content: string; metadata: Record<string, unknown> | null }

/** The thread's system rows, waited for (a posted message's turn runs after the answer). */
async function refusalRows(threadId: string, timeoutMs = 10_000): Promise<Row[]> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const rows = await sql<Row[]>`
      SELECT content, metadata FROM kernel.messages
      WHERE thread_id = ${threadId} AND author_type = 'system'`
    if (rows.length > 0 || Date.now() > end) return rows
    await Bun.sleep(50)
  }
}

/** The native refusal: the reason, then the managed-on-web line, and nothing to buy. */
function expectNativeRefusal(row: Row) {
  expect(row.content).toBe(`Out of agent usage. ${MANAGED_ON_WEB}`)
  expect(row.content).not.toMatch(PURCHASE_WORDS)
  // Still coded, so the row is drawn once as the conversation's system line.
  expect(row.metadata?.turnRefusal).toBe(true)
  expect(row.metadata?.billingRefusal).toBe(OUT_OF_CREDITS_CODE)
}

describe("native-session credit cap refusal (S14)", () => {
  beforeAll(async () => {
    await acquireTestLock()
    // Credits are managed-edition behaviour.
    _setEdition("managed")
    await setTestCreditPricing()
    // A model Auto can pick, so the refusal is the credits' and not "no model".
    await sql`INSERT INTO kernel.model_pricing (provider, model_id, display_name, input_cost_per_m, output_cost_per_m, context_window, auto_eligible, tier_minimum) VALUES ('anthropic', 'claude-haiku-4-5', 'Claude Haiku 4.5', '1.00000000', '5.00000000', 200000, true, 'starter') ON CONFLICT DO NOTHING`
    process.env.LIAISON_ANTHROPIC_API_KEY = "sk-test-key"
  })

  afterAll(async () => {
    if (ORIG_ANTHROPIC_KEY !== undefined) process.env.LIAISON_ANTHROPIC_API_KEY = ORIG_ANTHROPIC_KEY
    else delete process.env.LIAISON_ANTHROPIC_API_KEY
    await clearTestCreditPricing()
    _setEdition(null)
    await releaseTestLock()
  })

  it("chat route, native session: 402 with no link or price, the row says an admin manages it on the web", async () => {
    const { threadId, bearer } = await cappedOrg()
    const res = await app.request("/api/agent/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}`, ...NATIVE },
      body: JSON.stringify({ threadId, content: "How do I get more credits?" }),
    })
    expect(res.status).toBe(402)
    const body = (await res.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe("CREDITS_EXHAUSTED")
    expect(JSON.stringify(body)).not.toMatch(PURCHASE_WORDS)
    const rows = await refusalRows(threadId)
    expect(rows).toHaveLength(1)
    expectNativeRefusal(rows[0]!)
  })

  it("a message posted from the app: its refused turn says the same, with nothing to buy", async () => {
    const { threadId, bearer } = await cappedOrg()
    const res = await app.request(`/api/threads/${threadId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}`, ...NATIVE },
      body: JSON.stringify({
        content: "How do I get more credits?",
        correlationId: crypto.randomUUID(),
      }),
    })
    expect(res.status).toBe(200)
    const rows = await refusalRows(threadId)
    expect(rows).toHaveLength(1)
    expectNativeRefusal(rows[0]!)
  })

  it("a browser session keeps its own wording (the web links the row to Billing)", async () => {
    const { threadId, bearer } = await cappedOrg()
    const res = await app.request(`/api/threads/${threadId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
      body: JSON.stringify({
        content: "How do I get more credits?",
        correlationId: crypto.randomUUID(),
      }),
    })
    expect(res.status).toBe(200)
    const rows = await refusalRows(threadId)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.content).toBe("Out of agent usage")
    expect(rows[0]!.metadata?.billingRefusal).toBe(OUT_OF_CREDITS_CODE)
  })
})
