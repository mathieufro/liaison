// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A route with a native contract that answers something its contract does not
// declare fails under test, through the same success() every handler uses.
// The routes below are test doubles mounted at the seeded routes' real paths,
// so they are checked against the real registered schemas.
import { describe, expect, test } from "bun:test"
import { Hono } from "hono"
import {
  assertNativeErrorResponse,
  assertNativeHttpResponse,
  assertNativeResponse,
  NativeContractViolation,
  nativeTimestamp,
  postgresTimestampTexts,
  unservedNativeContracts,
} from "~/lib/native-contract"
import { nativeContractCheck } from "~/lib/native-contract-check"
import { success } from "~/lib/response"
import "~/modules/auth/native-contract"
import "~/modules/calls/native-contract"
import "~/modules/client-actions/native-contract"
import "~/modules/mail/native-contract"
import "~/modules/portal/native-contract"
import "~/modules/push/native-contract"
import "~/modules/users/native-contract"

/** One double at `path`; the error a violation throws comes back as the 500's body. */
function double(
  method: "get" | "post",
  path: string,
  answer: (c: Parameters<typeof success>[0]) => Response,
) {
  const app = new Hono()
  app.onError((err, c) =>
    c.json({ violation: err instanceof NativeContractViolation, message: err.message }, 500),
  )
  // Mounted the way app.ts mounts modules, so routePath is the full path.
  const sub = new Hono()
  const [prefix, rest] = [
    path.split("/").slice(0, 3).join("/"),
    `/${path.split("/").slice(3).join("/")}`,
  ]
  sub[method](rest === "/" ? "/" : rest, (c) => answer(c))
  app.route(prefix, sub)
  return (init?: RequestInit) => app.request(path, { method: method.toUpperCase(), ...init })
}

const PROFILE = {
  id: "11111111-1111-1111-1111-111111111111",
  name: "Ada",
  email: "ada@example.test",
  avatarUrl: null,
  timezone: null,
  locale: "en",
  status: "active",
  totpEnabled: false,
  orgId: "22222222-2222-2222-2222-222222222222",
  createdAt: new Date("2026-11-01T10:00:00Z"),
  updatedAt: new Date("2026-11-02T10:00:00Z"),
}

describe("native contract checked by success() under test", () => {
  test("login answering without accessToken fails, naming the route and the field", async () => {
    const res = await double("post", "/api/auth/login", (c) => success(c, { refreshToken: "rt" }))()
    expect(res.status).toBe(500)
    const body = (await res.json()) as { violation: boolean; message: string }
    expect(body.violation).toBe(true)
    expect(body.message).toContain("POST /api/auth/login")
    expect(body.message).toContain("accessToken")
  })

  test("login answering a session or a TOTP challenge passes", async () => {
    const session = await double("post", "/api/auth/login", (c) =>
      success(c, { accessToken: "at", refreshToken: "rt" }),
    )()
    expect(session.status).toBe(200)
    const totp = await double("post", "/api/auth/login", (c) =>
      success(c, { totpRequired: true, challengeToken: "ct" }),
    )()
    expect(totp.status).toBe(200)
  })

  test("a field the contract does not declare fails", async () => {
    const res = await double("post", "/api/auth/login", (c) =>
      success(c, { accessToken: "at", userId: "u1" }),
    )()
    expect(res.status).toBe(500)
    expect(((await res.json()) as { message: string }).message).toContain("data.userId")
  })

  test("the profile is checked as the wire carries it (dates as ISO strings)", async () => {
    const ok = await double("get", "/api/users/me", (c) => success(c, PROFILE))()
    expect(ok.status).toBe(200)
    const { email: _email, ...missingEmail } = PROFILE
    const bad = await double("get", "/api/users/me", (c) => success(c, missingEmail))()
    expect(bad.status).toBe(500)
    expect(((await bad.json()) as { message: string }).message).toContain("data.email")
  })

  test("a declared 201 answered as 200 fails", async () => {
    const res = await double("post", "/api/push/tokens", (c) =>
      success(c, { id: PROFILE.id, receiptCredential: "rc" }),
    )()
    expect(res.status).toBe(500)
    expect(((await res.json()) as { message: string }).message).toContain(
      "status 200, declared 201",
    )
    const created = await double("post", "/api/push/tokens", (c) =>
      success(c, { id: PROFILE.id, receiptCredential: "rc" }, undefined, 201),
    )()
    expect(created.status).toBe(201)
  })

  test("a route declaring several statuses accepts each of them and nothing else", async () => {
    const answer = { seq: 3, stored: true }
    for (const status of [201, 200] as const) {
      const res = await double("post", "/api/calls/:id/chunks", (c) =>
        success(c, answer, undefined, status),
      )()
      expect(res.status).toBe(status)
    }
    const accepted = await double("post", "/api/calls/:id/chunks", (c) =>
      success(c, answer, undefined, 202),
    )()
    expect(accepted.status).toBe(500)
    expect(((await accepted.json()) as { message: string }).message).toContain(
      "status 202, declared 201|200",
    )
  })

  test("a route without a contract, and an error status, are not checked", () => {
    expect(() =>
      assertNativeResponse("GET", "/api/not-in-contract", 200, { data: 1 }),
    ).not.toThrow()
    expect(() => assertNativeResponse("POST", "/api/auth/login", 401, { data: {} })).not.toThrow()
  })
})

/** Like double(), with the app-level check app.ts mounts under test, and any method. */
function checked(
  method: "get" | "post" | "delete",
  path: string,
  answer: (c: Parameters<typeof success>[0]) => Response,
) {
  const app = new Hono()
  app.onError((err, c) =>
    c.json({ violation: err instanceof NativeContractViolation, message: err.message }, 500),
  )
  app.use("/api/*", nativeContractCheck)
  const sub = new Hono()
  sub.use("*", async (_c, next) => next())
  sub[method]("/tokens", (c) => answer(c))
  sub.get("/me", (c) => answer(c))
  sub.get("/image-proxy", (c) => answer(c))
  app.route(path.split("/").slice(0, 3).join("/"), sub)
  return () => app.request(path, { method: method.toUpperCase() })
}

describe("timestamps on the native wire are ISO 8601", () => {
  test("the shared timestamp schema takes ISO with a zone and refuses Postgres text", () => {
    for (const ok of [
      "2026-12-02T14:03:11.123Z",
      "2026-12-02T14:03:11.123456Z",
      "2026-12-02T15:03:11+01:00",
    ]) {
      expect(nativeTimestamp.safeParse(ok).success).toBe(true)
    }
    for (const bad of ["2026-12-02 14:03:11.123+00", "2026-12-02T14:03:11", "2026-12-02", ""]) {
      expect(nativeTimestamp.safeParse(bad).success).toBe(false)
    }
  })

  test("Postgres timestamp text is found anywhere in an answer, ISO and prose are not", () => {
    expect(
      postgresTimestampTexts({
        a: "2026-12-02T14:03:11.123Z",
        b: "met on 2026-12-02 14:03",
        list: [{ at: "2026-12-02 14:03:11.123456+00" }],
        naive: "2026-12-02 14:03:11",
      }),
    ).toEqual([
      'list.0.at: Postgres timestamp text "2026-12-02 14:03:11.123456+00", expected ISO 8601',
      'naive: Postgres timestamp text "2026-12-02 14:03:11", expected ISO 8601',
    ])
  })

  test("a field typed as a plain string still fails on Postgres timestamp text", () => {
    const person = {
      userId: "u1",
      name: "Ada",
      email: "ada@example.test",
      title: null,
      invitedAt: "2026-11-01T10:00:00.000Z",
      lastSignInAt: null,
      status: "active",
      totpEnabled: false,
      keepsWhatTheySawBefore: false,
    }
    const route = "/api/contacts/companies/:id/portal/people"
    expect(() => assertNativeResponse("GET", route, 200, { data: [person] })).not.toThrow()
    expect(() =>
      assertNativeResponse("GET", route, 200, {
        data: [{ ...person, invitedAt: "2026-11-01 10:00:00.123+00" }],
      }),
    ).toThrow('data.0.invitedAt: Postgres timestamp text "2026-11-01 10:00:00.123+00"')
  })

  test("a field typed as a timestamp refuses Postgres text by its schema", async () => {
    const res = await double("get", "/api/users/me", (c) =>
      success(c, { ...PROFILE, createdAt: "2026-11-01 10:00:00+00" }),
    )()
    expect(res.status).toBe(500)
    expect(((await res.json()) as { message: string }).message).toContain("data.createdAt")
  })
})

describe("native contract checked at the app level under test", () => {
  test("a declared 204 answering an empty body passes", async () => {
    const res = await checked("delete", "/api/push/tokens", (c) => c.body(null, 204))()
    expect(res.status).toBe(204)
  })

  test("a declared 204 answering a body fails", async () => {
    const res = await checked("delete", "/api/push/tokens", (c) =>
      c.json({ data: { ok: true } }, 204 as never),
    )()
    expect(res.status).toBe(500)
    const body = (await res.json()) as { violation: boolean; message: string }
    expect(body.violation).toBe(true)
    expect(body.message).toContain("DELETE /api/push/tokens")
    expect(body.message).toContain("answered a body, declared none")
  })

  test("a declared 204 answered as 200 fails", async () => {
    const res = await checked("delete", "/api/push/tokens", (c) => c.body(null, 200))()
    expect(res.status).toBe(500)
    expect(((await res.json()) as { message: string }).message).toContain(
      "status 200, declared 204",
    )
  })

  test("an answer built with c.json instead of success() is still checked", async () => {
    const { email: _email, ...missingEmail } = PROFILE
    const bad = await checked("get", "/api/users/me", (c) => c.json({ data: missingEmail }))()
    expect(bad.status).toBe(500)
    expect(((await bad.json()) as { message: string }).message).toContain("data.email")
    const ok = await checked("get", "/api/users/me", (c) => c.json({ data: PROFILE }))()
    expect(ok.status).toBe(200)
    expect(((await ok.json()) as { data: { email: string } }).data.email).toBe(PROFILE.email)
  })

  test("a registered route answering something other than JSON fails", async () => {
    const res = await checked("get", "/api/users/me", (c) => c.text("hello"))()
    expect(res.status).toBe(500)
    expect(((await res.json()) as { message: string }).message).toContain("answered no JSON body")
  })
})

describe("a write sent again with its Idempotency-Key", () => {
  const DECIDE = "/api/public/client-actions/decide"
  const answer = (body: unknown, replay: boolean) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        ...(replay ? { "Idempotent-Replay": "true" } : {}),
      },
    })

  test("a replay answers ids and a state only, and passes without the fields it never keeps", async () => {
    await assertNativeHttpResponse("POST", DECIDE, answer({ state: "signed" }, true))
    // The same body without the replay header is an answer missing a declared field.
    await expect(
      assertNativeHttpResponse("POST", DECIDE, answer({ state: "signed" }, false)),
    ).rejects.toThrow("copy_to")
  })

  test("a replay carrying more than ids and a state fails", async () => {
    await expect(
      assertNativeHttpResponse(
        "POST",
        DECIDE,
        answer({ state: "signed", copy_to: "a***@example.test" }, true),
      ),
    ).rejects.toThrow("copy_to")
  })

  test("the key layer's own refusals pass on a route with its own refusal bodies; another code does not", () => {
    const refusal = (code: string) => ({ error: { message: "m", code } })
    assertNativeErrorResponse("POST", DECIDE, 400, refusal("invalid_idempotency_key"))
    assertNativeErrorResponse("POST", DECIDE, 409, refusal("idempotency_in_flight"))
    assertNativeErrorResponse("POST", DECIDE, 422, refusal("idempotency_conflict"))
    expect(() =>
      assertNativeErrorResponse("POST", DECIDE, 400, refusal("idempotency_conflict")),
    ).toThrow(NativeContractViolation)
  })
})

describe("a route that answers raw bytes", () => {
  const image = (type: string) => () =>
    new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "Content-Type": type } })

  test("an answer of a declared media range passes, its bytes untouched", async () => {
    const res = await checked("get", "/api/mail/image-proxy", image("image/png"))()
    expect(res.status).toBe(200)
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([1, 2, 3])
  })

  test("an answer of another media type fails", async () => {
    const res = await checked("get", "/api/mail/image-proxy", image("text/html; charset=utf-8"))()
    expect(res.status).toBe(500)
    expect(((await res.json()) as { message: string }).message).toContain(
      "answered text/html, declared image/*",
    )
  })
})

describe("every registered contract is served by a mounted route", () => {
  test("a registration with no matching route is named", () => {
    expect(unservedNativeContracts([{ method: "GET", path: "/api/users/me" }])).toContain(
      "POST /api/auth/login",
    )
    expect(unservedNativeContracts([{ method: "GET", path: "/api/users/me" }])).not.toContain(
      "GET /api/users/me",
    )
    // Same path, wrong method: still unserved.
    expect(unservedNativeContracts([{ method: "POST", path: "/api/users/me" }])).toContain(
      "GET /api/users/me",
    )
  })
})
