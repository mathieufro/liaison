// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The tailored demo's door, end to end through the real middleware: needs,
// Turnstile first, the address rules, the client network, the code and the
// link, and the budget page's endpoints.
//
// This file: the visitor's scenarios, the welcome popup, budget and notify-managed, the next
// steps dialog, the load harness's signed start, and the demo world.
// The door app, its stub seed and the hooks are demo-door-app.test-fixtures.ts; the cases
// are split over two files so no one file holds a unit shard for minutes.

import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { sql } from "~/db"
import { capturedDemoMail } from "~/infra/email"
import { sinkDetail, sinkLog } from "~/lib/effect-sink"
import { env, envSchema } from "~/lib/env"
import {
  HARNESS_HEADER_NONCE,
  HARNESS_HEADER_SIGNATURE,
  HARNESS_HEADER_TIMESTAMP,
  isLoadOrg,
  LoadHarnessTestAccess,
  signHarnessRequest,
} from "~/lib/load-harness"
import {
  lastCapturedCode,
  passingTurnstileToken,
  siteverifyCalls,
} from "~/modules/demo/demo-door.test-fixtures"
import {
  addr,
  authed,
  demoApp,
  nextIp,
  post,
  type Started,
  seedRequestOf,
  seedRequests,
  start,
  startOk,
  useDemoDoor,
} from "~/modules/demo/demo-door-app.test-fixtures"
import { DemoModeTestAccess } from "~/modules/demo/demo-mode"
import { invalidateDemoMarker, loadDemoMarker, reservedMarker } from "~/modules/demo/demo-org"
import { TURNSTILE_TEST_SECRETS } from "~/modules/demo/demo-turnstile"
import { demoVerifiedIdentity } from "~/modules/demo/demo-verification"
import { DemoWorldsTestAccess } from "~/modules/demo/demo-worlds"
import * as minimal from "~/seed/tiers/minimal"
import { markDemoOrgForTest } from "~/tests/helpers/demo-org"
import { createTestOrg } from "~/tests/helpers/org"

useDemoDoor()

describe("the visitor's scenarios", () => {
  it("needs a session: 401 without one, the picked scenarios with one", async () => {
    const s = await startOk({ needs: ["sales", "support"] })
    expect((await demoApp.request("/api/demo/scenarios")).status).toBe(401)
    expect(
      (await demoApp.request("/api/demo/scenarios/kernel.scenario-sales/retry", { method: "POST" }))
        .status,
    ).toBe(401)
    const res = await demoApp.request("/api/demo/scenarios", { headers: authed(s.accessToken) })
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      data: Array<{ need: string; tourId: string; status: string; beatCount: number }>
    }
    expect(body.data.map((i) => i.need)).toEqual(["sales", "support"])
    expect(body.data.map((i) => i.tourId)).toEqual([
      "kernel.scenario-sales",
      "kernel.scenario-support",
    ])
    expect(body.data.every((i) => i.status === "new" && i.beatCount > 0)).toBe(true)
  })

  it("lists the scenarios of the workspace's own world, never another world's", async () => {
    const s = await startOk({ needs: ["sales", "support"] })
    const marker = await loadDemoMarker(s.orgId)
    expect(marker).not.toBeNull()
    if (!marker) return
    await markDemoOrgForTest(s.orgId, { ...marker, worldId: "saas" })
    invalidateDemoMarker(s.orgId)
    const res = await demoApp.request("/api/demo/scenarios", { headers: authed(s.accessToken) })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Array<{ tourId: string }> }
    expect(body.data.map((i) => i.tourId)).not.toContain("kernel.scenario-sales")
    expect(body.data.map((i) => i.tourId)).not.toContain("kernel.scenario-support")
  })

  it("answers 404 for a regular org and for the reserved review org", async () => {
    const regular = await minimal.session((await createTestOrg()).id)
    const h = authed(regular.bearer)
    expect((await demoApp.request("/api/demo/scenarios", { headers: h })).status).toBe(404)
    const reviewer = await minimal.session((await createTestOrg()).id)
    await markDemoOrgForTest(reviewer.orgId, reservedMarker())
    invalidateDemoMarker()
    const r = authed(reviewer.bearer)
    expect((await demoApp.request("/api/demo/scenarios", { headers: r })).status).toBe(404)
    expect(
      (
        await demoApp.request("/api/demo/scenarios/kernel.scenario-sales/retry", {
          method: "POST",
          headers: r,
        })
      ).status,
    ).toBe(404)
  })
})

describe("the welcome popup's answer", () => {
  function welcome(token: string, choice?: unknown) {
    return demoApp.request("/api/demo/scenarios/welcome", {
      method: choice === undefined ? "GET" : "POST",
      headers: { ...authed(token), "Content-Type": "application/json" },
      ...(choice === undefined ? {} : { body: JSON.stringify({ choice }) }),
    })
  }

  it("is none at first, then the recorded choice, read back from the database", async () => {
    const s = await startOk({ needs: ["support"] })
    expect((await demoApp.request("/api/demo/scenarios/welcome")).status).toBe(401)
    const first = await welcome(s.accessToken)
    expect(first.status).toBe(200)
    expect(((await first.json()) as { data: unknown }).data).toEqual({ choice: null })
    expect((await welcome(s.accessToken, "browse")).status).toBe(200)
    // Not the process cache: what a reload on any process reads.
    invalidateDemoMarker()
    const after = await welcome(s.accessToken)
    expect(((await after.json()) as { data: unknown }).data).toEqual({ choice: "browse" })
    // The rest of the marker is untouched (the expiry still binds).
    const marker = await loadDemoMarker(s.orgId)
    expect(marker?.variant).toBe("visitor")
    expect(typeof marker?.expiresAt).toBe("string")
    expect(marker?.needs).toEqual(["support"])
  })

  it("refuses a choice it does not know, and answers 404 outside a visitor org", async () => {
    const s = await startOk({ needs: ["support"] })
    expect((await welcome(s.accessToken, "later")).status).toBe(400)
    const regular = await minimal.session((await createTestOrg()).id)
    expect((await welcome(regular.bearer)).status).toBe(404)
    expect((await welcome(regular.bearer, "browse")).status).toBe(404)
  })
})

describe("A7 budget and notify-managed", () => {
  it("reports the budget and refuses notify-managed until verified, then is idempotent", async () => {
    const email = addr("notify")
    const s = await startOk({ email })
    const budget = await demoApp.request("/api/demo/budget", { headers: authed(s.accessToken) })
    expect(budget.status).toBe(200)
    const b = (await budget.json()) as {
      data: { verified: boolean; budget: { capMicroEur: number }; byok?: unknown }
    }
    expect(b.data.verified).toBe(false)
    // The Start mailed a code, and the read says so (a reload keeps the truth).
    expect((b.data as { codeSent?: boolean }).codeSent).toBe(true)
    expect(b.data.budget.capMicroEur).toBe(Math.round(env.LIAISON_DEMO_BUDGET_PER_EMAIL_EUR * 1e6))
    // A demo workspace holds no key of its own: the read reports none.
    expect(b.data.byok).toBeUndefined()

    const notify = () => post("/notify-managed", {}, authed(s.accessToken))
    const refused = await notify()
    expect(refused.status).toBe(403)
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("not_verified")

    const code = lastCapturedCode(email)?.code ?? ""
    await demoApp.request("/api/demo/verify", {
      method: "POST",
      headers: { ...authed(s.accessToken), "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    })
    expect((await notify()).status).toBe(200)
    const [first] = await sql<{ notify_managed_at: string }[]>`
      SELECT notify_managed_at FROM kernel.demo_leads WHERE demo_org_id = ${s.orgId}::uuid`
    expect((await notify()).status).toBe(200)
    const [second] = await sql<{ notify_managed_at: string }[]>`
      SELECT notify_managed_at FROM kernel.demo_leads WHERE demo_org_id = ${s.orgId}::uuid`
    expect(first.notify_managed_at).toBeTruthy()
    expect(String(second.notify_managed_at)).toBe(String(first.notify_managed_at))
  })

  it("404s every visitor endpoint for a regular (non-demo) org", async () => {
    const regular = await minimal.session((await createTestOrg()).id)
    const h = authed(regular.bearer)
    expect((await demoApp.request("/api/demo/budget", { headers: h })).status).toBe(404)
    expect((await post("/notify-managed", {}, h)).status).toBe(404)
    expect(
      (await post("/verify/send", { turnstileToken: passingTurnstileToken("demo_code") }, h))
        .status,
    ).toBe(404)
    expect((await post("/verify", { code: "123456" }, h)).status).toBe(404)
    expect(await demoVerifiedIdentity(regular.orgId)).toBeNull()
  })
})

describe("the next steps dialog: recap and once-only opening", () => {
  it("counts the visitor's agent actions and decisions since the workspace started", async () => {
    const s = await startOk({ needs: ["support"] })
    const h = authed(s.accessToken)
    const marker = await loadDemoMarker(s.orgId)
    const startedAt = marker?.createdAt ?? ""
    const empty = await demoApp.request("/api/demo/recap", { headers: h })
    expect(empty.status).toBe(200)
    expect(((await empty.json()) as { data: unknown }).data).toEqual({
      startedAt,
      agentActions: 0,
      approvalsDecided: 0,
    })

    const agentId = crypto.randomUUID()
    const tag = agentId.slice(0, 8)
    await sql`INSERT INTO kernel.agents (id, org_id, kind, handle, display_name, owner_user_id)
      VALUES (${agentId}, ${s.orgId}, 'personal', ${`@recap-${tag}`}, 'Recap', ${s.userId})`
    const [thread] = await sql<{ id: string }[]>`
      INSERT INTO kernel.threads (org_id, handle, type, created_by)
      VALUES (${s.orgId}, ${`recap-${tag}`}, 'thread', ${s.userId}) RETURNING id`
    const insert = (meta: unknown, at: string) => sql`
      INSERT INTO kernel.messages
        (thread_id, org_id, author_id, author_type, author_agent_id, content, metadata, created_at, required_scopes)
      VALUES (${thread!.id}, ${s.orgId}, ${s.userId}, 'agent', ${agentId}, 'x', ${JSON.stringify(meta)}::jsonb, ${at}::timestamptz, '{}')`
    const now = new Date().toISOString()
    await insert({ toolCalls: [{ toolName: "a" }, { toolName: "b" }] }, now)
    await insert({ toolCalls: [{ toolName: "c" }] }, now)
    await insert({ other: true }, now)
    // Before the workspace was the visitor's (a pooled seed): not theirs.
    await insert({ toolCalls: [{ toolName: "seed" }] }, "2000-01-01T00:00:00Z")
    const approval = (decidedBy: string | null, decidedAt: string | null) => sql`
      INSERT INTO kernel.approval_requests (
        org_id, handle, thread_id, originating_thread_id, tool_name, tool_params,
        current_payload, expires_at, requested_by, status, reason, summary, decided_by, decided_at
      ) VALUES (
        ${s.orgId}, ${`recap-${crypto.randomUUID().slice(0, 8)}`}, ${thread!.id}, ${thread!.id},
        'test:echo', '{}'::jsonb, '{}'::jsonb, now() + interval '1 hour', ${s.userId},
        ${decidedBy ? "approved" : "pending"}, 'gated', '{"kind":"decide","title":"t","lines":[]}'::jsonb,
        ${decidedBy}, ${decidedAt}::timestamptz
      )`
    await approval(s.userId, now)
    await approval(null, null)
    await approval(s.userId, "2000-01-01T00:00:00Z")

    const read = await demoApp.request("/api/demo/recap", { headers: h })
    expect(((await read.json()) as { data: unknown }).data).toEqual({
      startedAt,
      agentActions: 3,
      approvalsDecided: 1,
    })
  })

  it("remembers on the marker that the dialog opened by itself, and hands back the address", async () => {
    const email = addr("nextsteps")
    const s = await startOk({ email })
    const h = authed(s.accessToken)
    const read = async () =>
      (
        (await (await demoApp.request("/api/demo/budget", { headers: h })).json()) as {
          data: { nextStepsShown: boolean; email: string | null }
        }
      ).data
    expect(await read()).toMatchObject({ nextStepsShown: false, email })
    expect((await post("/next-steps/shown", {}, h)).status).toBe(200)
    // What a reload on any process reads, not this process's cache.
    invalidateDemoMarker()
    expect((await read()).nextStepsShown).toBe(true)
    expect((await loadDemoMarker(s.orgId))?.expiresAt).toBeTruthy()
  })

  it("404s both routes outside a visitor org", async () => {
    const regular = await minimal.session((await createTestOrg()).id)
    const h = authed(regular.bearer)
    expect((await demoApp.request("/api/demo/recap", { headers: h })).status).toBe(404)
    expect((await post("/next-steps/shown", {}, h)).status).toBe(404)
  })
})

describe("A9 the load harness's signed start", () => {
  const KEY = "k".repeat(48)

  /** A start whose exact bytes are signed with `key` (as the harness client does). */
  async function signedStart(
    body: Record<string, unknown>,
    opts: { key?: string; nonce?: string; tamper?: boolean; ip?: string } = {},
  ) {
    const raw = JSON.stringify({ name: "Load", needs: ["support"], turnstileToken: "-", ...body })
    const timestamp = Date.now()
    const nonce = opts.nonce ?? `n${crypto.randomUUID().replaceAll("-", "")}`
    const signature = signHarnessRequest(
      { method: "POST", path: "/api/demo/orgs", timestamp, nonce, body: raw },
      opts.key ?? KEY,
    )
    const res = await demoApp.request("/api/demo/orgs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-bun-socket-ip": opts.ip ?? nextIp(),
        [HARNESS_HEADER_TIMESTAMP]: String(timestamp),
        [HARNESS_HEADER_NONCE]: nonce,
        [HARNESS_HEADER_SIGNATURE]: signature,
      },
      body: opts.tamper ? raw.replace('"Load"', '"Lode"') : raw,
    })
    return {
      status: res.status,
      body: (await res.json()) as { data?: Started; error?: { code?: string } },
    }
  }

  afterEach(() => LoadHarnessTestAccess.setKey(undefined))

  it("a box without the key answers a harness header 404, as if the route were not there, and creates nothing", async () => {
    LoadHarnessTestAccess.setKey(null)
    const email = addr("load", "load.invalid")
    const r = await signedStart({ email })
    expect(r.status).toBe(404)
    expect((await sql`SELECT 1 FROM kernel.demo_leads WHERE email = ${email}`).length).toBe(0)
  })

  it("a signed start skips Turnstile, makes a load org, and its code goes to the sink, never to a mailbox", async () => {
    LoadHarnessTestAccess.setKey(KEY)
    env.TURNSTILE_SECRET_KEY = TURNSTILE_TEST_SECRETS.fail
    const calls = siteverifyCalls.length
    const since = Date.now()
    const email = addr("load", "load.invalid")
    const r = await signedStart({ email })
    expect(r.status).toBe(201)
    expect(siteverifyCalls.length).toBe(calls)
    const orgId = r.body.data!.orgId
    expect(await isLoadOrg(orgId)).toBe(true)
    expect((await loadDemoMarker(orgId))?.synthetic).toBe(true)
    expect(r.body.data!.verification.sent).toBe(true)
    expect(capturedDemoMail().sent.some((m) => m.to === email)).toBe(false)
    const entry = (await sinkLog(since)).find((e) => e.orgId === orgId && e.kind === "demo-code")
    expect(entry).toBeDefined()
    expect(await sinkDetail(orgId, "demo-code", entry!.key)).toMatch(/^\d{6}$/)
  })

  it("a replayed, tampered or wrongly keyed signature is refused as a 404, like an absent key (never a 403)", async () => {
    LoadHarnessTestAccess.setKey(KEY)
    const nonce = `n${crypto.randomUUID().replaceAll("-", "")}`
    expect((await signedStart({ email: addr("load", "load.invalid") }, { nonce })).status).toBe(201)
    expect((await signedStart({ email: addr("load", "load.invalid") }, { nonce })).status).toBe(404)
    expect(
      (await signedStart({ email: addr("load", "load.invalid") }, { tamper: true })).status,
    ).toBe(404)
    expect(
      (await signedStart({ email: addr("load", "load.invalid") }, { key: "w".repeat(48) })).status,
    ).toBe(404)
    LoadHarnessTestAccess.setKey(null)
    expect((await signedStart({ email: addr("load", "load.invalid") })).status).toBe(404)
  })

  it("the harness address and the signature go together: unsigned .invalid and a signed real address are both refused", async () => {
    LoadHarnessTestAccess.setKey(KEY)
    const unsigned = await start({ email: addr("load", "load.invalid") })
    expect(unsigned.status).toBe(422)
    const signedReal = await signedStart({ email: addr("person") })
    expect(signedReal.status).toBe(422)
  })

  // The launch-day load run must not starve real visitors: signed starts have
  // their own lane (LIAISON_DEMO_SYNTHETIC_*), and unsigned starts keep every
  // visitor limit, which no signed start spends.
  describe("the load lane has its own budget, apart from visitors'", () => {
    const saved = {
      signups: env.LIAISON_DEMO_SIGNUPS_PER_HOUR,
      maxOrgs: env.LIAISON_DEMO_MAX_VISITOR_ORGS,
      verified: env.LIAISON_DEMO_VERIFIED_PER_HOUR,
      codes: env.LIAISON_DEMO_CODE_SENDS_PER_HOUR,
      synthPerHour: env.LIAISON_DEMO_SYNTHETIC_PER_HOUR,
      synthMaxOrgs: env.LIAISON_DEMO_SYNTHETIC_MAX_ORGS,
    }
    afterEach(() => {
      env.LIAISON_DEMO_SIGNUPS_PER_HOUR = saved.signups
      env.LIAISON_DEMO_MAX_VISITOR_ORGS = saved.maxOrgs
      env.LIAISON_DEMO_VERIFIED_PER_HOUR = saved.verified
      env.LIAISON_DEMO_CODE_SENDS_PER_HOUR = saved.codes
      env.LIAISON_DEMO_SYNTHETIC_PER_HOUR = saved.synthPerHour
      env.LIAISON_DEMO_SYNTHETIC_MAX_ORGS = saved.synthMaxOrgs
    })

    /** Verify a signed start's workspace with the code the sink holds. */
    async function verifySynthetic(started: Started, since: number): Promise<number> {
      const entry = (await sinkLog(since)).find(
        (e) => e.orgId === started.orgId && e.kind === "demo-code",
      )
      const code = entry ? await sinkDetail(started.orgId, "demo-code", entry.key) : null
      const res = await demoApp.request("/api/demo/verify", {
        method: "POST",
        headers: { ...authed(started.accessToken), "Content-Type": "application/json" },
        body: JSON.stringify({ code: code ?? "" }),
      })
      return res.status
    }

    it("signed starts spend their own hourly signups, never the visitors': a full load lane leaves the visitor door open, and the visitor ceiling still holds", async () => {
      LoadHarnessTestAccess.setKey(KEY)
      env.LIAISON_DEMO_SIGNUPS_PER_HOUR = 1
      env.LIAISON_DEMO_SYNTHETIC_PER_HOUR = 3
      for (let i = 0; i < 3; i++) {
        expect((await signedStart({ email: addr("load", "load.invalid") })).status).toBe(201)
      }
      expect((await signedStart({ email: addr("load", "load.invalid") })).status).toBe(429)
      expect((await start()).status).toBe(201)
      expect((await start()).status).toBe(429)
    })

    it("synthetic workspaces have their own cap and never count against the visitors'", async () => {
      LoadHarnessTestAccess.setKey(KEY)
      const { countVisitorOrgs } = await import("~/modules/demo/demo-expiry")
      const before = await countVisitorOrgs()
      env.LIAISON_DEMO_MAX_VISITOR_ORGS = before.total + 1
      env.LIAISON_DEMO_SYNTHETIC_MAX_ORGS = before.synthetic + 1
      expect((await signedStart({ email: addr("load", "load.invalid") })).status).toBe(201)
      expect((await signedStart({ email: addr("load", "load.invalid") })).status).toBe(503)
      expect((await start()).status).toBe(201)
      expect((await start()).status).toBe(503)
    })

    it("synthetic code sends and verifications are counted apart: the visitor ceilings still hold for visitors alone", async () => {
      LoadHarnessTestAccess.setKey(KEY)
      env.LIAISON_DEMO_CODE_SENDS_PER_HOUR = 1
      env.LIAISON_DEMO_VERIFIED_PER_HOUR = 1
      env.LIAISON_DEMO_SYNTHETIC_PER_HOUR = 2
      const since = Date.now()
      // Two synthetic visitors from one network: the per-network caps are a
      // visitor's, the lane's own hourly count is the load run's.
      const ip = "198.18.0.7"
      const a = await signedStart({ email: addr("load", "load.invalid") }, { ip })
      const b = await signedStart({ email: addr("load", "load.invalid") }, { ip })
      expect(a.body.data!.verification.sent).toBe(true)
      expect(b.body.data!.verification.sent).toBe(true)
      expect(await verifySynthetic(a.body.data!, since)).toBe(200)
      expect(await verifySynthetic(b.body.data!, since)).toBe(200)
      // A visitor still gets the box's one code and one verification this hour.
      const email = addr("person", "gmail.com")
      const v = await startOk({ email })
      expect(v.verification.sent).toBe(true)
      const res = await demoApp.request("/api/demo/verify", {
        method: "POST",
        headers: { ...authed(v.accessToken), "Content-Type": "application/json" },
        body: JSON.stringify({ code: lastCapturedCode(email)?.code ?? "" }),
      })
      expect(res.status).toBe(200)
      // And the visitor ceiling holds for the next visitor.
      expect((await startOk()).verification.sent).toBe(false)
    })
  })

  // L2: the harness reads a load org's sunk code back over a signed route.
  describe("the signed sink read", () => {
    /** A signed GET of `path` (the exact empty body is signed). */
    async function signedGet(
      path: string,
      opts: { key?: string; unsigned?: boolean; ip?: string } = {},
    ) {
      const timestamp = Date.now()
      const nonce = `n${crypto.randomUUID().replaceAll("-", "")}`
      const headers: Record<string, string> = { "x-bun-socket-ip": opts.ip ?? nextIp() }
      if (!opts.unsigned) {
        headers[HARNESS_HEADER_TIMESTAMP] = String(timestamp)
        headers[HARNESS_HEADER_NONCE] = nonce
        headers[HARNESS_HEADER_SIGNATURE] = signHarnessRequest(
          { method: "GET", path, timestamp, nonce, body: "" },
          opts.key ?? KEY,
        )
      }
      const res = await demoApp.request(path, { method: "GET", headers })
      return {
        status: res.status,
        body: (await res.json().catch(() => ({}))) as {
          data?: {
            orgId: string
            demoCode: string | null
            effects: Array<{ kind: string; key: string; count: number }>
          }
          error?: { code?: string }
        },
      }
    }
    const sinkPath = (orgId: string) => `/api/demo/harness/orgs/${orgId}/sink`

    it("a load org's sunk code reads back signed, and verifies the workspace; its effects carry their counts", async () => {
      LoadHarnessTestAccess.setKey(KEY)
      const started = await signedStart({ email: addr("load", "load.invalid") })
      expect(started.status).toBe(201)
      const org = started.body.data!
      const read = await signedGet(sinkPath(org.orgId))
      expect(read.status).toBe(200)
      expect(read.body.data!.demoCode).toMatch(/^\d{6}$/)
      const codes = read.body.data!.effects.filter((e) => e.kind === "demo-code")
      expect(codes.length).toBe(1)
      expect(codes[0]!.count).toBe(1)
      const res = await demoApp.request("/api/demo/verify", {
        method: "POST",
        headers: { ...authed(org.accessToken), "Content-Type": "application/json" },
        body: JSON.stringify({ code: read.body.data!.demoCode }),
      })
      expect(res.status).toBe(200)
    })

    it("only a valid signature skips the per-peer 600/h poll budget; a refused one still spends it", async () => {
      LoadHarnessTestAccess.setKey(KEY)
      const missing = sinkPath(crypto.randomUUID())
      // 650 signed reads from one peer: every one is answered by the route
      // (404 for an org that is not there), none is a 429.
      const signedIp = "198.18.5.1"
      const statuses = new Set<number>()
      for (let i = 0; i < 650; i++)
        statuses.add((await signedGet(missing, { ip: signedIp })).status)
      expect([...statuses]).toEqual([404])
      // 650 reads with a wrong key from another peer: the 601st is a 429.
      const badIp = "198.18.5.2"
      let last = 0
      for (let i = 0; i < 601; i++) {
        last = (await signedGet(missing, { ip: badIp, key: "w".repeat(48) })).status
      }
      expect(last).toBe(429)
    }, 60_000)

    it("an org's sink read is its own log: a doubled effect is found whatever else the box logged", async () => {
      LoadHarnessTestAccess.setKey(KEY)
      const started = await signedStart({ email: addr("load", "load.invalid") })
      const orgId = started.body.data!.orgId
      const { recordSinkEffect } = await import("~/lib/effect-sink")
      await recordSinkEffect(orgId, "mail", "twice")
      await recordSinkEffect(orgId, "mail", "twice")
      await recordSinkEffect(orgId, "mail", "once")
      const other = crypto.randomUUID()
      for (let i = 0; i < 50; i++) await recordSinkEffect(other, "mail", `noise-${i}`)
      const read = await signedGet(sinkPath(orgId))
      expect(read.status).toBe(200)
      const byKey = Object.fromEntries(read.body.data!.effects.map((e) => [e.key, e.count]))
      expect(byKey.twice).toBe(2)
      expect(byKey.once).toBe(1)
      expect(read.body.data!.effects.every((e) => !e.key.startsWith("noise-"))).toBe(true)
    })

    it("never a real visitor's code: an ordinary org is a 404 even signed, with a code on record", async () => {
      LoadHarnessTestAccess.setKey(KEY)
      const email = addr("person", "gmail.com")
      const visitor = await startOk({ email })
      const code = lastCapturedCode(email)?.code
      expect(code).toMatch(/^\d{6}$/)
      const read = await signedGet(sinkPath(visitor.orgId))
      expect(read.status).toBe(404)
      expect(JSON.stringify(read.body)).not.toContain(code!)
      expect((await signedGet(sinkPath("not-a-uuid"))).status).toBe(404)
    })

    it("without the key, without a signature or with a wrong one it is the same 404 (never a 403 that says the harness is on)", async () => {
      LoadHarnessTestAccess.setKey(KEY)
      const started = await signedStart({ email: addr("load", "load.invalid") })
      const orgId = started.body.data!.orgId
      expect((await signedGet(sinkPath(orgId), { unsigned: true })).status).toBe(404)
      const wrong = await signedGet(sinkPath(orgId), { key: "w".repeat(48) })
      expect(wrong.status).toBe(404)
      expect(wrong.body.error?.code).not.toBe("harness_refused")
      LoadHarnessTestAccess.setKey(null)
      expect((await signedGet(sinkPath(orgId))).status).toBe(404)
    })
  })

  it("an ordinary start on a box with the key is untouched: Turnstile runs, the org is not a load org", async () => {
    LoadHarnessTestAccess.setKey(KEY)
    const calls = siteverifyCalls.length
    const s = await startOk()
    expect(siteverifyCalls.length).toBeGreaterThan(calls)
    expect(await isLoadOrg(s.orgId)).toBe(false)
    expect((await loadDemoMarker(s.orgId))?.synthetic).toBeUndefined()
  })
})

describe("the demo world", () => {
  const savedWorlds = env.LIAISON_DEMO_WORLDS

  /** What the worlds variable reads as when the box does not set it. */
  const unsetWorlds = () => envSchema.shape.LIAISON_DEMO_WORLDS.parse(undefined)

  /** Run these worlds, as if each had its seed pack. */
  function runWorlds(worlds: string): void {
    DemoWorldsTestAccess.setSeedable(["products", "saas", "studio"])
    env.LIAISON_DEMO_WORLDS = worlds
  }

  afterEach(() => {
    env.LIAISON_DEMO_WORLDS = savedWorlds
    DemoWorldsTestAccess.setSeedable(null)
    DemoModeTestAccess.set(true)
  })

  const markerOf = async (orgId: string) => {
    invalidateDemoMarker(orgId)
    return (await loadDemoMarker(orgId)) as Record<string, unknown> | null
  }

  it("a signup body naming a world is ignored and the marker holds the world derived from the entry", async () => {
    runWorlds("products,saas")
    const s = await startOk({
      entry: { id: "software" },
      worldId: "studio",
      world: "studio",
      needs: ["money", "support"],
    })
    const marker = await markerOf(s.orgId)
    expect(marker?.worldId).toBe("saas")
    expect(marker?.worldMonth).toMatch(/^\d{4}-\d{2}$/)
    expect(marker?.needs).toEqual(["money", "support"])
    const seeded = await seedRequestOf(s.orgId)
    expect(seeded.worldId).toBe("saas")

    // A body naming a world with no entry still opens the default world.
    const plain = await startOk({ worldId: "saas", needs: ["support"] })
    expect((await markerOf(plain.orgId))?.worldId).toBe("products")
    expect((await seedRequestOf(plain.orgId)).worldId).toBe("products")
  })

  it("an entry whose world this box does not run opens the products world", async () => {
    runWorlds("products")
    const s = await startOk({ entry: { id: "software" }, needs: ["support", "dev"] })
    const marker = await markerOf(s.orgId)
    expect(marker?.worldId).toBe("products")
    expect("worldMonth" in (marker ?? {})).toBe(false)
    expect(s.needs).toEqual(["support", "dev"])
  })

  it("with the worlds variable unset every entry opens the products world", async () => {
    env.LIAISON_DEMO_WORLDS = unsetWorlds()
    for (const id of ["products", "software", "expertise", "other"]) {
      const s = await startOk({ entry: { id }, needs: ["support"] })
      expect((await markerOf(s.orgId))?.worldId).toBe("products")
    }
  })

  it("a software signup asking only for commerce answers 422 and creates nothing", async () => {
    runWorlds("products,saas")
    const email = addr(`stale-tab-${Date.now()}-`)
    const before = seedRequests.length
    const r = await start({ email, entry: { id: "software" }, needs: ["commerce"] })
    expect(r.status).toBe(422)
    expect(r.body.error?.code).toBe("needs_not_in_world")
    expect((r.body.error as { message?: string }).message).toBeTruthy()
    const leads = await sql`SELECT 1 FROM kernel.demo_leads WHERE email = ${email}`
    expect(leads.length).toBe(0)
    await Bun.sleep(100)
    expect(seedRequests.length).toBe(before)

    // A need of another world beside one of its own is dropped, not refused.
    const mixed = await startOk({ entry: { id: "software" }, needs: ["commerce", "support"] })
    expect(mixed.needs).toEqual(["support"])
    expect((await markerOf(mixed.orgId))?.needs).toEqual(["support"])
    // The products world refuses the software world's need the same way.
    const other = await start({ entry: { id: "products" }, needs: ["money"] })
    expect(other.status).toBe(422)
  })

  it("the door route answers only the enabled worlds, needs no session and is absent off demo", async () => {
    const door = async () => {
      const res = await demoApp.request("/api/demo/door", {
        headers: { "x-bun-socket-ip": nextIp() },
      })
      return { status: res.status, body: (await res.json().catch(() => null)) as unknown }
    }
    env.LIAISON_DEMO_WORLDS = unsetWorlds()
    expect(await door()).toEqual({ status: 200, body: { data: { worlds: ["products"] } } })
    runWorlds("saas,products")
    expect(await door()).toEqual({ status: 200, body: { data: { worlds: ["products", "saas"] } } })
    // A world named in the env with no seed pack is not offered.
    DemoWorldsTestAccess.setSeedable(["products", "saas"])
    env.LIAISON_DEMO_WORLDS = "products,saas,studio"
    expect((await door()).body).toEqual({ data: { worlds: ["products", "saas"] } })
    DemoModeTestAccess.set(false)
    expect((await door()).status).toBe(404)
  })

  it("a member of a visitor org reads its world, a non-demo org gets 404", async () => {
    runWorlds("products,saas")
    const world = (token?: string) =>
      demoApp.request("/api/demo/world", {
        headers: token ? authed(token) : { "x-bun-socket-ip": nextIp() },
      })
    const saas = await startOk({ entry: { id: "software" }, needs: ["money"] })
    const res = await world(saas.accessToken)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { worldId: "saas" } })
    const products = await startOk({ needs: ["support"] })
    expect(await (await world(products.accessToken)).json()).toEqual({
      data: { worldId: "products" },
    })

    const regular = await minimal.session((await createTestOrg()).id)
    expect((await world(regular.bearer)).status).toBe(404)
    const reserved = await minimal.adminSession((await createTestOrg()).id)
    await markDemoOrgForTest(reserved.orgId, reservedMarker())
    expect((await world(reserved.bearer)).status).toBe(404)
    expect((await world()).status).toBe(401)
  })

  it("the free text of an other answer reaches no log line, no prompt and no seed dump", async () => {
    const { rootLogger } = await import("~/lib/logger")
    const proto = Object.getPrototypeOf(rootLogger.child({ module: "demo-signup" }))
    const lines: unknown[][] = []
    const spies = (["trace", "debug", "info", "warn", "error", "fatal"] as const).map((level) => {
      const spy = spyOn(proto, level)
      spy.mockImplementation(function (this: unknown, ...args: unknown[]) {
        lines.push(args)
      })
      return spy
    })
    const email = addr(`free-text-${Date.now()}-`)
    let orgId = ""
    try {
      const s = await startOk({
        email,
        entry: { id: "other", text: "ZZFREE bakery chain" },
        needs: ["support"],
      })
      orgId = s.orgId
      await seedRequestOf(orgId)
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    for (const line of lines) expect(JSON.stringify(line)).not.toContain("ZZFREE")
    const entryLines = lines.filter((l) => l[1] === "demo door entry")
    expect(entryLines).toEqual([[{ demoEntry: "other" }, "demo door entry"]])
    // The seed is handed nothing of the answer, so nothing it writes can hold it.
    expect(JSON.stringify(await seedRequestOf(orgId))).not.toContain("ZZFREE")
    // No table but the marker: the lead row holds none of it.
    const leads = await sql<{ row: unknown }[]>`
      SELECT to_jsonb(l) AS row FROM kernel.demo_leads l WHERE email = ${email}`
    expect(leads.length).toBe(1)
    expect(JSON.stringify(leads[0]?.row)).not.toContain("ZZFREE")
    expect(JSON.stringify((await markerOf(orgId))?.entry)).toContain("ZZFREE")
    // No prompt: the answer is read back only by the door's own routes, never
    // by the agent's context or any other server code.
    const readers: string[] = []
    const root = new URL("../..", import.meta.url).pathname
    for await (const rel of new Bun.Glob("**/*.ts").scan({ cwd: root })) {
      if (rel.includes(".test.")) continue
      const text = await Bun.file(`${root}${rel}`).text()
      if (/demoEntryOf\(|marker\??\.entry\b/.test(text)) readers.push(rel)
    }
    expect(readers.sort()).toEqual(["modules/demo/demo-org.ts", "modules/demo/routes.ts"])
  })
})
