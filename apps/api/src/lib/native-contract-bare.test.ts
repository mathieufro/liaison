// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The opt-in shapes of the native contract for a protocol older than the
// envelope (lib/native-contract.ts): a bare success body (`bareResponse`),
// refusals with their own bodies (`errorBodies`), and a route that answers JSON
// or bytes (`binaryResponse` with a JSON `response`). Test doubles mounted at
// the real registered paths of the token-bound Read and sign steps.
import { describe, expect, test } from "bun:test"
import { Hono } from "hono"
import { NativeContractViolation } from "~/lib/native-contract"
import { nativeContractCheck } from "~/lib/native-contract-check"
import { nativeContractErrorCheck } from "~/middleware/native-contract-check"
import "~/modules/client-actions/native-contract"

const PREFIX = "/api/public/client-actions"

/** One double at `PREFIX/step`, behind both checks, as app.ts mounts them in tests. */
function double(step: string, answer: () => Response) {
  const app = new Hono()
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
  app.use("/api/*", nativeContractErrorCheck)
  app.use("/api/*", nativeContractCheck)
  const sub = new Hono()
  sub.post(`/${step}`, () => answer())
  app.route(PREFIX, sub)
  return () => app.request(`${PREFIX}/${step}`, { method: "POST" })
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

const violation = async (res: Response) => {
  expect(res.status).toBe(500)
  const body = (await res.json()) as { error: { message: string; code: string } }
  expect(body.error.code).toBe("VIOLATION")
  return body.error.message
}

const SENDER = { name: "Ada", org: "Acme" }
const OPEN = {
  state: "open",
  kind: "sign",
  sender: SENDER,
  title: "Order form",
  ref: "abcd1234",
  valid_until: "2026-12-01T10:00:00.000Z",
  summary: [{ k: "Total", v: "100" }],
  invited_email_masked: "a***@example.com",
  phrase: null,
  steps: ["read", "identity", "sign"],
}

describe("bare success bodies", () => {
  test("a bare body that matches passes as is, without the envelope", async () => {
    const res = await double("open", () => json(200, OPEN))()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(OPEN)
  })

  test("each page state is its own branch", async () => {
    const signed = {
      state: "signed",
      sender: SENDER,
      next: "email_copy",
      copy: "sent",
      copy_to: "a***@example.com",
      client_space_url: null,
    }
    expect((await double("open", () => json(200, signed))()).status).toBe(200)
    const ended = { state: "ended", sender: SENDER, next: "ask_sender", call_ended: true }
    expect((await double("open", () => json(200, ended))()).status).toBe(200)
  })

  test("the envelope itself is refused on a bare route", async () => {
    expect(await violation(await double("open", () => json(200, { data: OPEN }))())).toContain(
      "open",
    )
  })

  test("a field the contract does not declare is refused", async () => {
    const msg = await violation(await double("open", () => json(200, { ...OPEN, token: "x" }))())
    expect(msg).toContain("token: not declared")
  })

  test("a missing field is refused", async () => {
    const { title: _title, ...rest } = OPEN
    await violation(await double("open", () => json(200, rest))())
  })
})

describe("declared refusal bodies", () => {
  test("a refusal without a message passes when its status declares that body", async () => {
    const res = await double("code", () => json(409, { error: { code: "DOCUMENT_NOT_SHOWN" } }))()
    expect(res.status).toBe(409)
  })

  test("a page frame and `down` pass where declared", async () => {
    const frame = { state: "expired", sender: SENDER, next: "ask_sender" }
    expect((await double("seen", () => json(410, frame))()).status).toBe(410)
    expect((await double("seen", () => json(503, { state: "down" }))()).status).toBe(503)
  })

  test("a declared refusal body with an undeclared field is refused", async () => {
    const msg = await violation(
      await double("code", () => json(409, { error: { code: "DOCUMENT_NOT_SHOWN", hint: "x" } }))(),
    )
    expect(msg).toContain("status 409")
  })

  test("a declared status answered with another shape is refused", async () => {
    await violation(await double("seen", () => json(410, { error: { code: "not_found" } }))())
  })

  test("a status with no declared body still answers the error envelope", async () => {
    // 418 is not declared on /seen: the standard envelope check applies (a message is required).
    await violation(await double("seen", () => json(418, { error: { code: "teapot" } }))())
    const ok = await double("seen", () => json(418, { error: { message: "no", code: "teapot" } }))()
    expect(ok.status).toBe(418)
  })
})

describe("JSON or bytes", () => {
  test("a declared binary media type passes unread", async () => {
    const pdf = () =>
      new Response(new Uint8Array([37, 80, 68, 70]), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      })
    expect((await double("document", pdf)()).status).toBe(200)
  })

  test("the JSON answer of the same route is checked against its schema", async () => {
    const pages = {
      format: "pages",
      content: [{ n: 1, sha256: "ab", text: null }],
      pages_sha256: "cd",
    }
    expect((await double("document", () => json(200, pages))()).status).toBe(200)
    await violation(await double("document", () => json(200, { format: "pages" }))())
  })

  test("an undeclared media type is refused", async () => {
    const png = () =>
      new Response(new Uint8Array([1]), { status: 200, headers: { "content-type": "image/png" } })
    expect(await violation(await double("document", png)())).toContain("image/png")
  })
})
