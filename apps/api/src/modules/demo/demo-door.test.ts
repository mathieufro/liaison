// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The tailored demo's door, end to end through the real middleware: needs,
// Turnstile first, the address rules, the client network, the code and the
// link, and the budget page's endpoints.
//
// This file: needs, the company question, Turnstile, the address rules, the client network, the
// code and the link, and the door's mail channel.
// The door app, its stub seed and the hooks are demo-door-app.test-fixtures.ts; the cases
// are split over two files so no one file holds a unit shard for minutes.

import { describe, expect, it, spyOn } from "bun:test"
import { sql } from "~/db"
import {
  capturedDemoMail,
  ResendEmailProvider,
  registerDemoAlertChannel,
  setDemoSystemMailProvider,
} from "~/infra/email"
import { env } from "~/lib/env"
import { REDIS_PREFIX, redis } from "~/lib/redis"
import { registerKernelAgentTools } from "~/modules/agent/tools/kernel-tools"
import { toolRegistry } from "~/modules/apps/app-registries"
import { createSession } from "~/modules/auth/auth"
import { invalidateAuthCache } from "~/modules/auth/auth-state"
import { registerDemoAlertMailer, sendDemoAlertOnce } from "~/modules/demo/demo-alerts"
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
  start,
  startOk,
  useDemoDoor,
} from "~/modules/demo/demo-door-app.test-fixtures"
import { invalidateDemoMarker, loadDemoMarker } from "~/modules/demo/demo-org"
import { TURNSTILE_TEST_SECRETS } from "~/modules/demo/demo-turnstile"
import {
  DemoVerificationTestAccess,
  demoBudgetEmailKey,
  demoVerifiedIdentity,
} from "~/modules/demo/demo-verification"

useDemoDoor()

describe("A1 needs", () => {
  it("rejects empty, unknown and repeated needs with 400", async () => {
    for (const needs of [[], ["support", "crm"], ["chat", "chat"], undefined]) {
      expect((await start({ needs })).status).toBe(400)
    }
  })

  it("keeps the pick order on the lead and the marker", async () => {
    const s = await startOk({ needs: ["dev", "support", "chat"] })
    expect(s.needs).toEqual(["dev", "support", "chat"])
    const [lead] = await sql<{ needs: string[] }[]>`
      SELECT needs FROM kernel.demo_leads WHERE demo_org_id = ${s.orgId}::uuid`
    expect(lead.needs).toEqual(["dev", "support", "chat"])
    invalidateDemoMarker(s.orgId)
    const marker = (await loadDemoMarker(s.orgId)) as { needs?: string[] } | null
    expect(marker?.needs).toEqual(["dev", "support", "chat"])
  })
})

describe("the company question", () => {
  const entryOnMarker = async (orgId: string) => {
    invalidateDemoMarker(orgId)
    const marker = (await loadDemoMarker(orgId)) as { entry?: unknown } | null
    return marker?.entry
  }

  it("records the answer on the marker, the free text with it", async () => {
    const s = await startOk({ entry: { id: "other", text: "  A bakery\n<b>chain</b>  " } })
    expect(await entryOnMarker(s.orgId)).toEqual({ id: "other", text: "A bakery <b>chain</b>" })
  })

  it("records an entry without text, and drops text sent with one", async () => {
    const s = await startOk({ entry: { id: "software", text: "ignored" } })
    expect(await entryOnMarker(s.orgId)).toEqual({ id: "software" })
  })

  it("is skippable: no answer starts the demo and records nothing", async () => {
    const s = await startOk({})
    expect(s.needs).toEqual(["support", "sales"])
    expect(await entryOnMarker(s.orgId)).toBeUndefined()
  })

  it("refuses an unknown entry and over-long text with 400", async () => {
    for (const entry of [{ id: "crm" }, { id: "other", text: "x".repeat(121) }, "products"]) {
      expect((await start({ entry })).status).toBe(400)
    }
  })

  it("leaves the demo marker itself intact", async () => {
    const s = await startOk({ needs: ["dev"], entry: { id: "software" } })
    invalidateDemoMarker(s.orgId)
    const marker = await loadDemoMarker(s.orgId)
    expect(marker?.variant).toBe("visitor")
    expect(Date.parse(marker?.expiresAt ?? "")).toBeGreaterThan(Date.now())
    expect((marker as { needs?: string[] } | null)?.needs).toEqual(["dev"])
  })
})

describe("A3 Turnstile first", () => {
  async function counters(ip: string) {
    const keys = await redis.keys(`${REDIS_PREFIX}ratelimit*demo-signup*`)
    const ipKeys = keys.filter((k) => k.includes(ip))
    return {
      global: keys.filter((k) => k.endsWith("demo-signup-global")).length,
      ip: ipKeys.length,
    }
  }

  it("refuses a failing, duplicate, wrong-action, wrong-host or unreachable token with 400", async () => {
    const before = siteverifyCalls.length
    env.TURNSTILE_SECRET_KEY = TURNSTILE_TEST_SECRETS.fail
    expect((await start()).body.error?.code).toBe("turnstile_failed")
    env.TURNSTILE_SECRET_KEY = TURNSTILE_TEST_SECRETS.duplicate
    expect((await start()).body.error?.code).toBe("turnstile_failed")
    env.TURNSTILE_SECRET_KEY = TURNSTILE_TEST_SECRETS.pass
    expect((await start({ turnstileToken: passingTurnstileToken("demo_code") })).status).toBe(400)
    expect((await start({ turnstileToken: "XXXX:demo_start:wrong-host" })).status).toBe(400)
    expect((await start({ turnstileToken: "network-error" })).status).toBe(400)
    expect(siteverifyCalls.length).toBe(before + 5)
  })

  it("spends no signup budget and records no failed attempt for a bad token", async () => {
    const ip = "203.0.113.77"
    const email = addr("victim")
    env.TURNSTILE_SECRET_KEY = TURNSTILE_TEST_SECRETS.fail
    for (let i = 0; i < 5; i++) {
      expect((await start({ email }, { "x-bun-socket-ip": ip })).status).toBe(400)
    }
    const c = await counters(ip)
    expect(c.global).toBe(0)
    expect(c.ip).toBe(0)
    expect((await redis.keys(`*bruteforce*${email}*`)).length).toBe(0)
  })

  it("refuses Start with 503 when no secret is configured, in every environment", async () => {
    env.TURNSTILE_SECRET_KEY = undefined
    const r = await start()
    expect(r.status).toBe(503)
  })
})

describe("A4 address rules", () => {
  it("refuses a disposable inbox with 422, recording no failed attempt", async () => {
    const email = addr("throwaway", "mailinator.com")
    const r = await start({ email })
    expect(r.status).toBe(422)
    expect(r.body.error?.code).toBe("disposable_email")
    expect((await redis.keys(`*bruteforce*${email}*`)).length).toBe(0)
  })

  async function verifyOne(email: string, ip = nextIp()): Promise<number> {
    const r = await start({ email }, { "x-bun-socket-ip": ip })
    if (r.status !== 201) return r.status
    const s = r.body.data as Started
    const code = lastCapturedCode(email)?.code ?? ""
    const res = await demoApp.request("/api/demo/verify", {
      method: "POST",
      headers: { ...authed(s.accessToken), "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    })
    return res.status
  }

  it("caps a registrable domain at 3 verified a day, across its subdomains", async () => {
    expect(await verifyOne(addr("a", "one.capped-co.example"))).toBe(200)
    expect(await verifyOne(addr("b", "two.capped-co.example"))).toBe(200)
    expect(await verifyOne(addr("c", "capped-co.example"))).toBe(200)
    // The fourth address on that registrable domain cannot even start.
    const fourth = await start({ email: addr("d", "three.capped-co.example") })
    expect(fourth.status).toBe(422)
    expect(fourth.body.error?.code).toBe("domain_cap")
  })

  it("caps an alias relay like a small domain, even under a major parent", async () => {
    for (let i = 0; i < 3; i++) expect(await verifyOne(addr("r", "duck.com"))).toBe(200)
    expect((await start({ email: addr("r", "duck.com") })).body.error?.code).toBe("domain_cap")
  })

  it("never caps a major provider by domain", async () => {
    for (let i = 0; i < 4; i++) expect(await verifyOne(addr("g", "gmail.com"))).toBe(200)
  })

  it("caps verifications per network at 2 an hour (the network of the Start)", async () => {
    const ip = (i: number) => `192.0.2.${10 + i}`
    expect(await verifyOne(addr("n", "gmail.com"), ip(1))).toBe(200)
    expect(await verifyOne(addr("n", "gmail.com"), ip(2))).toBe(200)
    expect(await verifyOne(addr("n", "gmail.com"), ip(3))).toBe(429)
  })

  it("caps the box at 12 verified addresses an hour", async () => {
    const saved = env.LIAISON_DEMO_VERIFIED_PER_HOUR
    try {
      for (let i = 0; i < 12; i++) expect(await verifyOne(addr("box", "gmail.com"))).toBe(200)
      expect(await verifyOne(addr("box", "gmail.com"))).toBe(429)
    } finally {
      env.LIAISON_DEMO_VERIFIED_PER_HOUR = saved
    }
  }, 30_000)
})

describe("A2 client network", () => {
  it("records the Start's network and never the verifying request's", async () => {
    const saved = env.LIAISON_DEMO_EDGE_OVERWRITES_XFF
    env.LIAISON_DEMO_EDGE_OVERWRITES_XFF = true
    try {
      const email = addr("net", "gmail.com")
      const r = await start(
        { email },
        { "x-bun-socket-ip": "127.0.0.1", "x-forwarded-for": "198.51.100.200" },
      )
      expect(r.status).toBe(201)
      const s = r.body.data as Started
      const code = lastCapturedCode(email)?.code ?? ""
      const res = await demoApp.request("/api/demo/verify", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${s.accessToken}`,
          "Content-Type": "application/json",
          "x-bun-socket-ip": "127.0.0.1",
          "x-forwarded-for": "2001:db8:99::1",
        },
        body: JSON.stringify({ code }),
      })
      expect(res.status).toBe(200)
      const [lead] = await sql<{ signup_network: string }[]>`
        SELECT signup_network FROM kernel.demo_leads WHERE demo_org_id = ${s.orgId}::uuid`
      expect(lead.signup_network).toBe("198.51.100.0/24")
      expect((await demoVerifiedIdentity(s.orgId))?.network).toBe("198.51.100.0/24")
    } finally {
      env.LIAISON_DEMO_EDGE_OVERWRITES_XFF = saved
    }
  })

  it("refuses a comma X-Forwarded-For behind the declared edge with 400", async () => {
    const saved = env.LIAISON_DEMO_EDGE_OVERWRITES_XFF
    env.LIAISON_DEMO_EDGE_OVERWRITES_XFF = true
    try {
      const r = await start(
        {},
        { "x-bun-socket-ip": "127.0.0.1", "x-forwarded-for": "1.2.3.4, 5.6.7.8" },
      )
      expect(r.status).toBe(400)
    } finally {
      env.LIAISON_DEMO_EDGE_OVERWRITES_XFF = saved
    }
  })
})

describe("A5 code and link", () => {
  function verifyCode(token: string, code: string, extra: Record<string, unknown> = {}) {
    return demoApp.request("/api/demo/verify", {
      method: "POST",
      headers: { ...authed(token), "Content-Type": "application/json" },
      body: JSON.stringify({ code, ...extra }),
    })
  }
  function verifyLink(token: string, turnstileToken?: string) {
    return post("/verify", { token, ...(turnstileToken ? { turnstileToken } : {}) })
  }

  it("mails the code at Start, with no visitor-supplied text", async () => {
    const email = addr("mailed")
    const s = await startOk({ email, name: "<b>Evil</b> Name" })
    expect(s.verification.sent).toBe(true)
    expect(s.verification.emailMasked).toMatch(/^m•••@example\.com$/)
    const mail = [...capturedDemoMail().sent].reverse().find((m) => m.to === email)
    expect(mail).toBeDefined()
    expect(`${mail?.html}${mail?.text}${mail?.subject}`).not.toContain("Evil")
    expect(lastCapturedCode(email)?.code).toMatch(/^\d{6}$/)
  })

  it("verifies by code; another org's code never verifies this org", async () => {
    const a = addr("a")
    const b = addr("b")
    const sa = await startOk({ email: a })
    const sb = await startOk({ email: b })
    const codeB = lastCapturedCode(b)?.code ?? ""
    const codeA = lastCapturedCode(a)?.code ?? ""
    if (codeA !== codeB) expect((await verifyCode(sa.accessToken, codeB)).status).toBe(400)
    expect(await demoVerifiedIdentity(sa.orgId)).toBeNull()
    expect((await verifyCode(sa.accessToken, codeA)).status).toBe(200)
    // The budgets charge a keyed hash of the address, never the address itself.
    expect((await demoVerifiedIdentity(sa.orgId))?.emailNormalized).toBe(demoBudgetEmailKey(a))
    expect(await demoVerifiedIdentity(sb.orgId)).toBeNull()
  })

  // A fresh workspace is seeded behind the start, and the seed's app
  // registrations raise the visitor's permission version. The start's token is
  // then stale: verify answers 401 (the designed answer to a stale token), and a
  // refreshed session verifies. The launch load test counted that 401 once per
  // fresh visitor; it was never a verify that failed after the refresh.
  it("a start's token made stale by the seed's grants answers 401; a fresh session verifies", async () => {
    const email = addr("stale")
    const s = await startOk({ email })
    await sql`UPDATE kernel.users SET permission_version = permission_version + 1 WHERE id = ${s.userId}`
    invalidateAuthCache(s.userId)
    const code = lastCapturedCode(email)?.code ?? ""
    expect((await verifyCode(s.accessToken, code)).status).toBe(401)
    const fresh = await createSession(s.userId, s.orgId)
    expect((await verifyCode(fresh.accessToken, code)).status).toBe(200)
    expect((await demoVerifiedIdentity(s.orgId))?.emailNormalized).toBe(demoBudgetEmailKey(email))
  })

  // The org's tools are registered when its workspace is built, BEFORE its
  // visitor confirms the address, so `web_search` (box key, verified visitors
  // only) is absent then. Verifying must advertise it without a restart, or the
  // agent tells the visitor search is not available in this workspace.
  it("advertises web_search on the box key once the visitor verifies", async () => {
    const savedAlertEmail = env.LIAISON_DEMO_ALERT_EMAIL
    const savedOpenRouter = process.env.OPENROUTER_API_KEY
    const savedExa = process.env.EXA_API_KEY
    env.LIAISON_DEMO_ALERT_EMAIL = "owner@example.com"
    process.env.OPENROUTER_API_KEY = "sk-or-box-key-for-test"
    delete process.env.EXA_API_KEY
    try {
      registerDemoAlertChannel()
      const email = addr("search")
      const s = await startOk({ email })
      await registerKernelAgentTools(s.orgId)
      expect(toolRegistry.get([s.orgId, "kernel", "web_search"])).toBeUndefined()
      const res = await verifyCode(s.accessToken, lastCapturedCode(email)?.code ?? "")
      expect(res.status).toBe(200)
      expect(toolRegistry.get([s.orgId, "kernel", "web_search"])).toBeDefined()
    } finally {
      registerDemoAlertMailer(null)
      env.LIAISON_DEMO_ALERT_EMAIL = savedAlertEmail
      if (savedOpenRouter === undefined) delete process.env.OPENROUTER_API_KEY
      else process.env.OPENROUTER_API_KEY = savedOpenRouter
      if (savedExa === undefined) delete process.env.EXA_API_KEY
      else process.env.EXA_API_KEY = savedExa
    }
  })

  it("counts wrong guesses down and refuses the sixth with 429", async () => {
    const email = addr("guess")
    const s = await startOk({ email })
    const right = lastCapturedCode(email)?.code ?? ""
    const wrong = right === "000000" ? "111111" : "000000"
    for (let left = 4; left >= 0; left--) {
      const res = await verifyCode(s.accessToken, wrong)
      expect(res.status).toBe(400)
      const body = (await res.json()) as {
        error: { code: string; details?: { attemptsLeft: number } }
      }
      expect(body.error.code).toBe("code_invalid")
      expect(body.error.details?.attemptsLeft).toBe(left)
    }
    expect((await verifyCode(s.accessToken, right)).status).toBe(429)
  })

  it("checks at most 5 of 50 parallel wrong guesses", async () => {
    const email = addr("parallel")
    const s = await startOk({ email })
    const right = lastCapturedCode(email)?.code ?? ""
    const wrong = right === "000000" ? "111111" : "000000"
    const results = await Promise.all(
      Array.from({ length: 50 }, async () => {
        const res = await verifyCode(s.accessToken, wrong)
        return ((await res.json()) as { error: { code: string } }).error.code
      }),
    )
    const tally = results.reduce<Record<string, number>>((acc, c) => {
      acc[c] = (acc[c] ?? 0) + 1
      return acc
    }, {})
    expect(tally).toEqual({ code_invalid: 5, code_attempts_exhausted: 45 })
    // The right code is refused too once the allowance is spent.
    expect((await verifyCode(s.accessToken, right)).status).toBe(429)
    expect(await demoVerifiedIdentity(s.orgId)).toBeNull()
  })

  it("accepts the code at 9:59 and expires it at 10:01", async () => {
    const t0 = Date.now()
    DemoVerificationTestAccess.setNow(() => t0)
    const e1 = addr("ttl")
    const s1 = await startOk({ email: e1 })
    DemoVerificationTestAccess.setNow(() => t0 + 9 * 60_000 + 59_000)
    expect((await verifyCode(s1.accessToken, lastCapturedCode(e1)?.code ?? "")).status).toBe(200)

    DemoVerificationTestAccess.setNow(() => t0)
    const e2 = addr("ttl")
    const s2 = await startOk({ email: e2 })
    DemoVerificationTestAccess.setNow(() => t0 + 10 * 60_000 + 1_000)
    const late = await verifyCode(s2.accessToken, lastCapturedCode(e2)?.code ?? "")
    expect(late.status).toBe(410)
  })

  it("refuses the code form without a session, and any org id in the body", async () => {
    const email = addr("nosession")
    const s = await startOk({ email })
    const code = lastCapturedCode(email)?.code ?? ""
    expect((await post("/verify", { code })).status).toBe(401)
    expect((await verifyCode(s.accessToken, code, { orgId: s.orgId })).status).toBe(400)
    expect(await demoVerifiedIdentity(s.orgId)).toBeNull()
  })

  it("verifies by link only with a Turnstile token, and only once", async () => {
    const email = addr("link")
    const s = await startOk({ email })
    const token = lastCapturedCode(email)?.token ?? ""
    expect((await verifyLink(token)).status).toBe(400)
    expect(await demoVerifiedIdentity(s.orgId)).toBeNull()
    expect((await verifyLink(token, passingTurnstileToken("demo_verify"))).status).toBe(200)
    expect(await demoVerifiedIdentity(s.orgId)).not.toBeNull()
    expect((await verifyLink(token, passingTurnstileToken("demo_verify"))).status).toBe(410)
  })

  it("verifies nothing on a GET of the link, whatever it carries", async () => {
    const email = addr("scanner")
    const s = await startOk({ email })
    const token = lastCapturedCode(email)?.token ?? ""
    for (const path of [`/api/demo/verify?t=${encodeURIComponent(token)}`, "/api/demo/verify"]) {
      const res = await demoApp.request(path, { headers: { "x-bun-socket-ip": nextIp() } })
      expect(res.status).toBe(404)
    }
    expect(await demoVerifiedIdentity(s.orgId)).toBeNull()
    // The link still works for the real press afterwards: a GET consumed nothing.
    expect((await verifyLink(token, passingTurnstileToken("demo_verify"))).status).toBe(200)
  })

  it("consumes the link on first use even when the Turnstile check passes later", async () => {
    const email = addr("link2")
    const s = await startOk({ email })
    const token = lastCapturedCode(email)?.token ?? ""
    // A forged MAC names no org and verifies nothing.
    const forged = `${token.split(".").slice(0, 2).join(".")}.AAAA`
    expect((await verifyLink(forged, passingTurnstileToken("demo_verify"))).status).toBe(410)
    expect(await demoVerifiedIdentity(s.orgId)).toBeNull()
  })

  it("re-sends with a fresh Turnstile token, 3 sends per org at most", async () => {
    const email = addr("resend")
    const s = await startOk({ email })
    const resend = () =>
      demoApp.request("/api/demo/verify/send", {
        method: "POST",
        headers: { ...authed(s.accessToken), "Content-Type": "application/json" },
        body: JSON.stringify({ turnstileToken: passingTurnstileToken("demo_code") }),
      })
    // The Start send was the first of three.
    expect((await resend()).status).toBe(200)
    expect((await resend()).status).toBe(200)
    const fourth = await resend()
    expect(fourth.status).toBe(429)
    expect(((await fourth.json()) as { error: { code: string } }).error.code).toBe(
      "code_send_limited",
    )
  })

  it("limits code sends to 3 per IP per hour", async () => {
    const ip = "203.0.113.5"
    for (let i = 0; i < 3; i++) {
      const s = await startOk({}, { "x-bun-socket-ip": `203.0.113.${50 + i}` })
      const res = await demoApp.request("/api/demo/verify/send", {
        method: "POST",
        headers: { ...authed(s.accessToken, ip), "Content-Type": "application/json" },
        body: JSON.stringify({ turnstileToken: passingTurnstileToken("demo_code") }),
      })
      expect(res.status).toBe(200)
    }
    const s = await startOk()
    const res = await demoApp.request("/api/demo/verify/send", {
      method: "POST",
      headers: { ...authed(s.accessToken, ip), "Content-Type": "application/json" },
      body: JSON.stringify({ turnstileToken: passingTurnstileToken("demo_code") }),
    })
    expect(res.status).toBe(429)
  })

  it("answers 503 demo_mail_unavailable with no mail channel, the org still created", async () => {
    env.LIAISON_DEMO_MAIL_CAPTURE = false
    try {
      const s = await startOk()
      expect(s.verification.sent).toBe(false)
      const res = await demoApp.request("/api/demo/verify/send", {
        method: "POST",
        headers: { ...authed(s.accessToken), "Content-Type": "application/json" },
        body: JSON.stringify({ turnstileToken: passingTurnstileToken("demo_code") }),
      })
      expect(res.status).toBe(503)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        "demo_mail_unavailable",
      )
      // The budget read says no code is waiting, so the page never claims one was sent.
      const budget = await demoApp.request("/api/demo/budget", { headers: authed(s.accessToken) })
      expect(((await budget.json()) as { data: { codeSent: boolean } }).data.codeSent).toBe(false)
    } finally {
      env.LIAISON_DEMO_MAIL_CAPTURE = true
    }
  })
})

describe("the door's mail channel and the spend engine's owner alert", () => {
  it("counts a code send the provider refuses toward the owner's failure alert", async () => {
    const s = await startOk()
    setDemoSystemMailProvider({
      send: async () => {
        throw new Error("provider refused")
      },
      verify: async () => true,
    })
    try {
      const res = await demoApp.request("/api/demo/verify/send", {
        method: "POST",
        headers: { ...authed(s.accessToken), "Content-Type": "application/json" },
        body: JSON.stringify({ turnstileToken: passingTurnstileToken("demo_code") }),
      })
      expect(res.status).toBe(503)
      const hour = Math.floor(Date.now() / 3_600_000)
      expect(Number(await redis.get(`demo:b:alert:code-fail:${hour}`))).toBe(1)
    } finally {
      setDemoSystemMailProvider(undefined)
    }
  })

  it("a Start whose code mail the provider refuses says not sent, and no code is on record", async () => {
    // Walk D: the provider refused the mail (an unverified sending domain),
    // the Start said sent:false, yet the budget read said a code was waiting,
    // so the band claimed "We sent a 6-digit code".
    setDemoSystemMailProvider({
      send: async () => {
        throw new Error("provider refused")
      },
      verify: async () => true,
    })
    try {
      const s = await startOk()
      expect(s.verification.sent).toBe(false)
      const budget = await demoApp.request("/api/demo/budget", { headers: authed(s.accessToken) })
      expect(((await budget.json()) as { data: { codeSent: boolean } }).data.codeSent).toBe(false)
      expect(await redis.exists(`demo:code:${s.orgId}`)).toBe(0)
    } finally {
      setDemoSystemMailProvider(undefined)
    }
  })

  // Live walk 2026-10-24: the box logged "Email sent (resend)" with the code mail's subject,
  // "NNNNNN is your Liaison demo code", at info on every send: whoever reads the logs held
  // live codes. A code send logs the template and the recipient's domain, nothing else.
  it("no log line of a code send carries the code, the link or the address", async () => {
    const sent: Array<{ subject: string; text?: string }> = []
    setDemoSystemMailProvider(
      new ResendEmailProvider({
        apiKey: "re_test_demo_door",
        from: "Liaison demo <noreply@example.com>",
        fetch: async (_url, init) => {
          sent.push(JSON.parse(String(init.body)))
          return new Response(JSON.stringify({ id: "m1" }), { status: 200 })
        },
      }),
    )
    const { rootLogger } = await import("~/lib/logger")
    const proto = Object.getPrototypeOf(rootLogger.child({ service: "email" }))
    const lines: string[] = []
    const spies = (["trace", "debug", "info", "warn", "error", "fatal"] as const).map((level) => {
      const spy = spyOn(proto, level)
      spy.mockImplementation(function (this: unknown, ...args: unknown[]) {
        lines.push(JSON.stringify(args))
      })
      return spy
    })
    const email = addr("logged")
    try {
      const s = await startOk({ email })
      expect(s.verification.sent).toBe(true)
    } finally {
      for (const spy of spies) spy.mockRestore()
      setDemoSystemMailProvider(undefined)
    }
    const mail = sent.at(-1)
    const code = mail?.subject.match(/\d{6}/)?.[0] ?? ""
    const link = mail?.text?.match(/https?:\/\/\S+/)?.[0] ?? ""
    expect(code).toMatch(/^\d{6}$/)
    expect(link).not.toBe("")
    const sendLines = lines.filter((l) => l.includes("Email sent (resend)"))
    expect(sendLines.length).toBe(1)
    expect(sendLines[0]).toContain('"template":"demo.verification-code"')
    expect(sendLines[0]).toContain('"toDomain":"example.com"')
    for (const line of lines) {
      expect(line).not.toContain(code)
      expect(line).not.toContain(link)
      expect(line).not.toContain(email)
    }
  })

  it("sends the owner alert through the demo mail channel once it is registered", async () => {
    const savedAlertEmail = env.LIAISON_DEMO_ALERT_EMAIL
    env.LIAISON_DEMO_ALERT_EMAIL = "owner@example.com"
    try {
      registerDemoAlertChannel()
      await sendDemoAlertOnce("integration_wiring", { subject: "Wiring alert", text: "EUR 1 < 2" })
      const sent = capturedDemoMail().sent.filter((m) => m.subject === "Wiring alert")
      expect(sent.map((m) => m.to)).toEqual(["owner@example.com"])
      expect(sent[0]?.html).toBe("<p>EUR 1 &lt; 2</p>")
    } finally {
      registerDemoAlertMailer(null)
      env.LIAISON_DEMO_ALERT_EMAIL = savedAlertEmail
    }
  })

  it("registers no alert sender on a box with no demo mail channel", async () => {
    env.LIAISON_DEMO_MAIL_CAPTURE = false
    const savedKeys = [env.LIAISON_DEMO_MAIL_RESEND_API_KEY, env.SYSTEM_RESEND_API_KEY] as const
    env.LIAISON_DEMO_MAIL_RESEND_API_KEY = undefined
    env.SYSTEM_RESEND_API_KEY = ""
    const savedAlertEmail = env.LIAISON_DEMO_ALERT_EMAIL
    env.LIAISON_DEMO_ALERT_EMAIL = "owner@example.com"
    try {
      registerDemoAlertChannel()
      const before = capturedDemoMail().sent.length
      await sendDemoAlertOnce("integration_no_channel", { subject: "Nobody", text: "x" })
      expect(capturedDemoMail().sent.length).toBe(before)
    } finally {
      registerDemoAlertMailer(null)
      env.LIAISON_DEMO_MAIL_CAPTURE = true
      env.LIAISON_DEMO_MAIL_RESEND_API_KEY = savedKeys[0]
      env.SYSTEM_RESEND_API_KEY = savedKeys[1]
      env.LIAISON_DEMO_ALERT_EMAIL = savedAlertEmail
    }
  })
})
