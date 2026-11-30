// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The rest of the native contract check: refusals (the error envelope, checked
// on the way out by middleware/native-contract-check.ts), `paginated()`, a
// route with several success statuses, a declared `meta`, a union's
// discriminator, and a text/event-stream route's events. Test doubles mounted
// at the real registered paths, as in native-contract.test.ts.
import { describe, expect, test } from "bun:test"
import { Hono } from "hono"
import {
  assertNativeErrorResponse,
  assertNativeStreamEvent,
  NativeContractViolation,
} from "~/lib/native-contract"
import { nativeContractCheck } from "~/lib/native-contract-check"
import { paginated, success } from "~/lib/response"
import { nativeContractErrorCheck } from "~/middleware/native-contract-check"
import "~/modules/auth/native-contract"
import "~/modules/threads/native-contract"
import "~/modules/agent/native-contract"
import "~/modules/approvals/native-contract"

type Answer = (c: Parameters<typeof success>[0]) => Response | Promise<Response>

/** One double at `path` (mounted as app.ts mounts modules), behind the error check. */
function double(method: "get" | "post", mount: string, route: string, answer: Answer) {
  const app = new Hono()
  // In the envelope, as errorHandler answers: the error check then lets the 500 through.
  app.onError((err, c) =>
    c.json(
      {
        error: {
          message: err.message,
          code: err instanceof NativeContractViolation ? "VIOLATION" : "OTHER",
        },
      },
      500,
    ),
  )
  // Both checks, as app.ts mounts them in tests.
  app.use("/api/*", nativeContractErrorCheck)
  app.use("/api/*", nativeContractCheck)
  const sub = new Hono()
  sub[method](route, (c) => answer(c))
  app.route(mount, sub)
  return (path: string) => app.request(path, { method: method.toUpperCase() })
}

const violation = async (res: Response) => {
  expect(res.status).toBe(500)
  const body = (await res.json()) as { error: { message: string; code: string } }
  expect(body.error.code).toBe("VIOLATION")
  return body.error.message
}

const THREAD_ROW = {
  id: "t1",
  handle: "general",
  title: "General",
  type: "thread",
  isPinned: false,
  isPinnedByUser: false,
  isMuted: false,
  notifyAllPosts: false,
  tainted: false,
  discoverable: true,
  topic: null,
  description: null,
  createdFrom: null,
  participants: [
    { participantType: "user", id: "u1", name: "Ada", avatarUrl: null, agentId: null },
    {
      participantType: "agent",
      id: "a1",
      name: "Support",
      avatarUrl: null,
      agentId: "a1",
      role: "member",
      seatOrigin: null,
    },
  ],
  lastMessage: null,
  unreadCount: 0,
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
}

describe("the error envelope of a contract route", () => {
  test("an HTTP error with the envelope passes, extra error fields included", async () => {
    const get = double("get", "/api/threads", "/:threadId", (c) =>
      c.json({ error: { message: "Thread not found", code: "NOT_FOUND", ref: "x" } }, 404),
    )
    expect((await get("/api/threads/t1")).status).toBe(404)
  })

  test("a refusal in another shape fails (the raw zod validator's body)", async () => {
    const get = double("get", "/api/threads", "/:threadId", (c) =>
      c.json({ success: false, error: { issues: [] } }, 400),
    )
    expect(await violation(await get("/api/threads/t1"))).toContain("GET /api/threads/:threadId")
  })

  test("a refusal that is not JSON fails; a route without a contract is not checked", async () => {
    const text = double("get", "/api/threads", "/:threadId", (c) => c.text("nope", 404))
    expect(await violation(await text("/api/threads/t1"))).toContain("no JSON error envelope")
    const other = double("get", "/api/elsewhere", "/:id", (c) => c.text("nope", 404))
    expect((await other("/api/elsewhere/1")).status).toBe(404)
    expect(() => assertNativeErrorResponse("GET", "/api/elsewhere/:id", 404, "x")).not.toThrow()
  })

  test("a declared refusal status answers only its declared codes (refresh: 409 REFRESH_RACE)", () => {
    const race = { error: { message: "retry", code: "REFRESH_RACE" } }
    expect(() => assertNativeErrorResponse("POST", "/api/auth/refresh", 409, race)).not.toThrow()
    for (const body of [
      { error: { message: "retry", code: "CONFLICT" } },
      { error: { message: "retry" } },
    ]) {
      expect(() => assertNativeErrorResponse("POST", "/api/auth/refresh", 409, body)).toThrow(
        NativeContractViolation,
      )
    }
    // An undeclared status is checked against the envelope only.
    expect(() =>
      assertNativeErrorResponse("POST", "/api/auth/refresh", 401, { error: { message: "no" } }),
    ).not.toThrow()
  })
  test("a published error field is type-checked: SOLE_MEMBER's workspaceDeletion timing", () => {
    const route = ["POST", "/api/auth/account/delete", 409] as const
    const sole = (workspaceDeletion: unknown) => ({
      error: { message: "delete the workspace", code: "SOLE_MEMBER", workspaceDeletion },
    })
    for (const ok of [{ timing: "immediate" }, { timing: "deferred", afterDays: 30 }]) {
      expect(() => assertNativeErrorResponse(...route, sole(ok))).not.toThrow()
    }
    for (const bad of [
      { timing: "deferred" },
      { timing: "later" },
      { timing: "immediate", afterDays: 30 },
    ]) {
      expect(() => assertNativeErrorResponse(...route, sole(bad))).toThrow(NativeContractViolation)
    }
  })
})

describe("lists, statuses and unions", () => {
  test("a declared meta is checked strictly: a missing cursor fails", async () => {
    const ok = double("get", "/api/threads", "/", (c) =>
      success(c, [THREAD_ROW], { cursor: null, hasMore: false }),
    )
    expect((await ok("/api/threads")).status).toBe(200)
    const bad = double("get", "/api/threads", "/", (c) => success(c, [THREAD_ROW], { hasMore: 1 }))
    const message = await violation(await bad("/api/threads"))
    expect(message).toContain("meta.cursor")
  })

  test("removing a field from a list row fails", async () => {
    const { unreadCount: _gone, ...row } = THREAD_ROW
    const bad = double("get", "/api/threads", "/", (c) =>
      success(c, [row], { cursor: null, hasMore: false }),
    )
    expect(await violation(await bad("/api/threads"))).toContain("data.0.unreadCount")
  })

  test("paginated() answers are checked too", async () => {
    const bad = double("get", "/api/approvals", "/", (c) =>
      paginated(c, [{ id: "x" }], { limit: 10, total: 1 }),
    )
    expect(await violation(await bad("/api/approvals"))).toContain("GET /api/approvals")
  })

  test("a route declaring 200 and 201 accepts both and refuses a third", async () => {
    const dm = { id: "t1", handle: "dm-ada", created: true }
    for (const status of [200, 201] as const) {
      const post = double("post", "/api/threads", "/dm", (c) => success(c, dm, undefined, status))
      expect((await post("/api/threads/dm")).status).toBe(status)
    }
    const accepted = double("post", "/api/threads", "/dm", (c) => success(c, dm, undefined, 202))
    expect(await violation(await accepted("/api/threads/dm"))).toContain("declared 200|201")
  })

  test("an event-stream route passes the app-level check as a stream, and fails as anything else", async () => {
    const stream = double("get", "/api/agent", "/turns/:turnId/events", (c) =>
      c.body("event: ping\ndata: {}\n\n", 200, { "Content-Type": "text/event-stream" }),
    )
    expect((await stream("/api/agent/turns/t1/events")).status).toBe(200)
    const json = double("get", "/api/agent", "/turns/:turnId/events", (c) => c.json({ data: 1 }))
    expect(await violation(await json("/api/agent/turns/t1/events"))).toContain(
      "declared an event stream",
    )
  })

  test("the app-level check judges the route that answered, not every route the URL matches", async () => {
    // `/discoverable` answers a list and has no contract of its own; the URL
    // also matches the registered `/:threadId`, whose contract is one thread.
    const app = new Hono()
    app.use("/api/*", nativeContractCheck)
    const sub = new Hono()
    sub.get("/discoverable", (c) => c.json({ data: [] }))
    sub.get("/:threadId", (c) => c.json({ data: [] }))
    app.route("/api/threads", sub)
    expect((await app.request("/api/threads/discoverable")).status).toBe(200)
    let thrown: unknown
    app.onError((err, c) => {
      thrown = err
      return c.text("violation", 500)
    })
    expect((await app.request("/api/threads/t1")).status).toBe(500)
    expect(thrown).toBeInstanceOf(NativeContractViolation)
  })

  test("a union is read by its discriminator: a thread read without `access` fails", async () => {
    const preview = {
      id: "t1",
      handle: "general",
      title: "General",
      topic: null,
      description: null,
      discoverable: true,
      participantCount: 2,
      agentCount: 0,
      agents: [],
    }
    const ok = double("get", "/api/threads", "/:threadId", (c) =>
      success(c, { ...preview, access: "preview" }),
    )
    expect((await ok("/api/threads/t1")).status).toBe(200)
    const bad = double("get", "/api/threads", "/:threadId", (c) => success(c, preview))
    expect(await violation(await bad("/api/threads/t1"))).toContain("access")
  })

  test("stream-state: idle, and a live run with its seq", async () => {
    const run = {
      agentId: "a1",
      turnId: "m1",
      askId: "m1",
      state: "streaming",
      content: "Hel",
      reasoning: "",
      reasoningStreaming: false,
      toolCalls: [{ toolCallId: "c1", toolName: "kernel__x", args: {}, status: "running" }],
      timeline: [{ kind: "tool", toolCallId: "c1", itemId: "c1" }],
      startedAt: 1,
      seq: 7,
    }
    const idle = double("get", "/api/agent", "/stream-state/:threadId", (c) =>
      success(c, { active: false }),
    )
    expect((await idle("/api/agent/stream-state/t1")).status).toBe(200)
    const live = double("get", "/api/agent", "/stream-state/:threadId", (c) =>
      success(c, { active: true, ...run, streams: [run] }),
    )
    expect((await live("/api/agent/stream-state/t1")).status).toBe(200)
    const { seq: _seq, ...noSeq } = run
    const bad = double("get", "/api/agent", "/stream-state/:threadId", (c) =>
      success(c, { active: true, ...noSeq, streams: [] }),
    )
    expect(await violation(await bad("/api/agent/stream-state/t1"))).toContain("seq")
  })
})

describe("a text/event-stream route's events", () => {
  const ROUTE = "/api/agent/turns/:turnId/events"

  test("declared events pass; an undeclared event or field fails", () => {
    expect(() =>
      assertNativeStreamEvent("GET", ROUTE, "attached", { turnId: "m1", threadId: "t1" }),
    ).not.toThrow()
    expect(() =>
      assertNativeStreamEvent("GET", ROUTE, "done", { messageId: null, text: "Hi" }),
    ).not.toThrow()
    expect(() => assertNativeStreamEvent("GET", ROUTE, "ping", {})).toThrow(NativeContractViolation)
    expect(() =>
      assertNativeStreamEvent("GET", ROUTE, "text-delta", { delta: "x", extra: 1 }),
    ).toThrow(/extra/)
    expect(() => assertNativeStreamEvent("GET", ROUTE, "done", { text: "Hi" })).toThrow(/messageId/)
  })
})
