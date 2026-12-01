// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The AI settings and credit routes the native apps call (native-contract.ts),
// asked as a native app asks them: under test every answer of a registered route
// is checked against its declared contract (lib/native-contract.ts).
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test"
import { eq } from "drizzle-orm"
import { app } from "~/app"
import { withSystemDb } from "~/db/privileged"
import { modelPricing } from "~/db/schema/kernel"
import * as minimal from "~/seed/tiers/minimal"
import { nativeRequest } from "~/tests/helpers/native-request"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

setDefaultTimeout(120_000)

let admin: minimal.Session
const MODEL = `native-contract-${crypto.randomUUID().slice(0, 8)}`

async function ask(method: string, path: string, json?: unknown) {
  const res = await nativeRequest(app, `/api${path}`, {
    method,
    token: admin.bearer,
    ...(json !== undefined ? { json } : {}),
  })
  return { status: res.status, body: await res.text() }
}

async function ok(method: string, path: string, json?: unknown, status = 200): Promise<any> {
  const res = await nativeRequest(app, `/api${path}`, {
    method,
    token: admin.bearer,
    ...(json !== undefined ? { json } : {}),
  })
  const body = (await res.json()) as { data?: unknown; error?: unknown }
  expect({ route: `${method} ${path}`, status: res.status, error: body.error }).toEqual({
    route: `${method} ${path}`,
    status,
    error: undefined,
  })
  return body.data
}

beforeAll(async () => {
  await acquireTestLock()
  admin = await minimal.adminSession((await createTestOrg()).id)
  // A catalogue row, so the model lists are not empty.
  await withSystemDb("native-contract-model", (db) =>
    db.insert(modelPricing).values({
      provider: "anthropic",
      modelId: MODEL,
      displayName: "Contract model",
      inputCostPerM: "1",
      outputCostPerM: "2",
      contextWindow: 200_000,
    }),
  )
})
afterAll(async () => {
  await withSystemDb("native-contract-model", (db) =>
    db.delete(modelPricing).where(eq(modelPricing.modelId, MODEL)),
  )
  await releaseTestLock()
})

describe("AI settings and credit routes answer their native contract", () => {
  it("models, keys, transcription, history, credits", async () => {
    const state = await ok("GET", "/settings/ai/models")
    expect(JSON.stringify(state.models)).toContain(MODEL)
    await ok("PATCH", "/settings/ai/models", { defaultReasoningLevel: "low" })
    await ok("PATCH", "/settings/ai/models", { defaultReasoningLevel: null, blockedHosts: null })
    await ok("GET", "/settings/ai/keys")
    await ok("GET", "/settings/ai/transcription")
    await ok("PATCH", "/settings/ai/transcription", { modelKey: null })
    await ok("GET", "/settings/ai/history")
    await ok("PATCH", "/settings/ai/history", { warmCompaction: true })
    await ok("GET", "/credits/models")
    await ok("GET", "/credits/balance")
    await ok("GET", "/credits/transactions?limit=5")
    await ok("GET", "/credits/usage?period=daily&from=2026-11-01&to=2026-11-30")
  })

  it("keys, added models, own servers, OpenRouter's catalogue", async () => {
    // No key stored: removing one is done, re-checking one is not found.
    expect((await ask("DELETE", "/settings/ai/keys/openai")).status).toBe(204)
    expect((await ask("POST", "/settings/ai/keys/openai/validate")).status).not.toBe(200)
    // A model that is not in the list (its key carries a slash).
    expect((await ask("DELETE", "/settings/ai/models/openrouter/acme/none")).status).toBe(404)
    // The catalogue: OpenRouter's models, or (no key on this server) a call to add one.
    expect([200, 412]).toContain(
      (await ask("GET", "/settings/ai/openrouter/catalogue?q=claude&toolsOnly=true")).status,
    )
    expect(
      (await ask("POST", "/settings/ai/openrouter/models", { upstreamId: "acme/none" })).status,
    ).not.toBe(201)

    process.env.LIAISON_ALLOW_PRIVATE_MODEL_SERVERS = "true"
    try {
      const server = await ok(
        "POST",
        "/settings/ai/servers",
        { name: "Lab box", baseURL: "http://127.0.0.1:9/v1", apiKey: "sk-lab-secret" },
        201,
      )
      expect(server?.keySet).toBe(true)
      expect(JSON.stringify(server)).not.toContain("sk-lab-secret")
      expect((await ask("DELETE", `/settings/ai/servers/${server.id}`)).status).toBe(204)
    } finally {
      delete process.env.LIAISON_ALLOW_PRIVATE_MODEL_SERVERS
    }
  })
})
